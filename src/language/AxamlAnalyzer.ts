import * as vscode from 'vscode';
import type { LocalizationService, LocalizationSet, TranslationTable } from '../i18n/LocalizationService';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import { clrNamespaceOf, parseAxamlRoot, type AxamlRootInfo } from '../xaml/xmlText';
import { localName } from '../xaml/xmlTokenizer';
import type { ElementInfo } from './axamlContext';
import type { MemberInfo } from './csharpOutline';
import type { IndexedClass, ProjectIndex } from './ProjectIndex';
import type { AttributeInfo, AvaloniaSchema } from './schema';

export const AVALONIA_XMLNS = 'https://github.com/avaloniaui';
export const XAML_XMLNS = 'http://schemas.microsoft.com/winfx/2006/xaml';

/** An element type: an Avalonia type from the schema and/or a class from the project. */
export interface ResolvedType {
  /** Schema type name (for project classes: the nearest Avalonia base type). */
  readonly schemaName?: string;
  readonly projectClass?: IndexedClass;
  /** Display name. */
  readonly name: string;
}

export interface DocumentInfo {
  readonly project?: AvaloniaProject;
  readonly root?: AxamlRootInfo;
}

/** Shared AXAML resolution used by completion, hover, definitions and code actions. */
export class AxamlAnalyzer implements vscode.Disposable {
  private tables = new Map<string, { revision: number; value: Promise<{ set: LocalizationSet; table: TranslationTable } | undefined> }>();
  private readonly subscription: vscode.Disposable;

  constructor(
    readonly schema: AvaloniaSchema,
    readonly index: ProjectIndex,
    private readonly projects: ProjectService,
    private readonly localization: LocalizationService,
  ) {
    this.subscription = localization.onDidChangeResources(() => this.tables.clear());
  }

  dispose(): void {
    this.subscription.dispose();
    this.tables.clear();
  }

  async documentInfo(document: vscode.TextDocument): Promise<DocumentInfo> {
    const project = document.uri.scheme === 'file' ? await this.projects.findProjectForUri(document.uri) : undefined;
    return { project, root: parseAxamlRoot(document.getText()) };
  }

  /** CLR namespace for an xmlns prefix, or `'avalonia'` / `'x'` for the framework namespaces. */
  namespaceOf(root: AxamlRootInfo | undefined, prefix: string | undefined): string | 'avalonia' | 'x' | undefined {
    const uri = root?.namespaces.get(prefix ?? '') ?? (prefix === undefined ? AVALONIA_XMLNS : undefined);
    if (uri === AVALONIA_XMLNS) {
      return 'avalonia';
    }
    if (uri === XAML_XMLNS) {
      return 'x';
    }
    return clrNamespaceOf(uri);
  }

  /** Resolves `Button`, `local:Card` or the owner of `Grid.RowDefinitions`. */
  async resolveType(qualified: string, info: DocumentInfo): Promise<ResolvedType | undefined> {
    const colon = qualified.indexOf(':');
    const prefix = colon >= 0 ? qualified.slice(0, colon) : undefined;
    let name = colon >= 0 ? qualified.slice(colon + 1) : qualified;
    if (name.includes('.')) {
      name = name.split('.')[0];
    }
    const ns = this.namespaceOf(info.root, prefix);
    if (ns === 'avalonia' || (ns === undefined && prefix === undefined)) {
      return this.schema.type(name) ? { schemaName: name, name } : undefined;
    }
    if (ns === 'x' || !ns || !info.project) {
      return undefined;
    }
    const cls = await this.index.findClass(info.project, ns, name);
    if (!cls) {
      return prefix === undefined && this.schema.type(name) ? { schemaName: name, name } : undefined;
    }
    return { projectClass: cls, schemaName: await this.schemaBase(info.project, cls), name };
  }

  /** Nearest Avalonia base type of a project class (following project base classes). */
  async schemaBase(project: AvaloniaProject, cls: IndexedClass): Promise<string | undefined> {
    const classes = await this.index.classes(project);
    let current: IndexedClass | undefined = cls;
    const seen = new Set<IndexedClass>();
    while (current && !seen.has(current)) {
      seen.add(current);
      for (const base of current.baseTypes) {
        if (this.schema.type(base)) {
          return base;
        }
      }
      current = classes.find((c) => c.name === current!.baseTypes[0]);
    }
    return undefined;
  }

  /** Attributes of a resolved type: schema members plus Avalonia/CLR properties declared in project classes. */
  async attributes(type: ResolvedType, info: DocumentInfo): Promise<Map<string, AttributeInfo>> {
    const result = new Map<string, AttributeInfo>();
    if (type.projectClass && info.project) {
      for (const member of await this.index.membersWithBases(info.project, type.projectClass)) {
        if (member.kind === 'avaloniaProperty' || (member.kind === 'property' && member.isPublic) || member.kind === 'event') {
          if (!result.has(member.name)) {
            result.set(member.name, {
              name: member.name,
              type: member.type ?? 'object',
              kind: member.kind === 'event' ? 'event' : member.kind === 'avaloniaProperty' ? 'styled' : 'clr',
              declaringType: type.projectClass.name,
            });
          }
        }
      }
    }
    if (type.schemaName) {
      for (const [name, attribute] of this.schema.attributes(type.schemaName)) {
        if (!result.has(name)) {
          result.set(name, attribute);
        }
      }
    }
    return result;
  }

  /** Type of an attribute (`Grid.Row` style attached names included). */
  async attributeInfo(element: ElementInfo, attribute: string, info: DocumentInfo): Promise<AttributeInfo | undefined> {
    if (attribute.includes('.') && !attribute.includes(':')) {
      return this.schema.attribute('', attribute);
    }
    const type = await this.resolveType(element.name, info);
    return type ? (await this.attributes(type, info)).get(localName(attribute)) : undefined;
  }

  /** The class bound by the nearest `x:DataType` on the element or its ancestors. */
  async dataContextClass(chain: readonly ElementInfo[], info: DocumentInfo): Promise<IndexedClass | undefined> {
    if (!info.project) {
      return undefined;
    }
    const xPrefix = [...(info.root?.namespaces ?? [])].find(([, uri]) => uri === XAML_XMLNS)?.[0] ?? 'x';
    for (const element of chain) {
      const attr = element.tag.attributes.find((a) => a.name === `${xPrefix}:DataType` || a.name === 'DataType');
      if (!attr) {
        continue;
      }
      const value = attr.rawValue.replace(/^\{x:Type\s+|\}$/g, '').trim();
      const resolved = await this.resolveType(value, info);
      return resolved?.projectClass;
    }
    return undefined;
  }

  /** Walks a binding path (`User.Address.City`) through project classes; returns the class owning the last segment. */
  async resolvePath(
    start: IndexedClass,
    segments: readonly string[],
    project: AvaloniaProject,
  ): Promise<{ owner: IndexedClass; member?: MemberInfo } | undefined> {
    let owner: IndexedClass | undefined = start;
    let member: MemberInfo | undefined;
    for (let i = 0; i < segments.length; i++) {
      if (!owner) {
        return undefined;
      }
      const name = segments[i].replace(/\[.*$/, '');
      member = (await this.index.membersWithBases(project, owner)).find((m) => m.name === name);
      if (i === segments.length - 1) {
        return { owner, member };
      }
      const typeName: string | undefined = member?.type?.replace(/\?$/, '').replace(/<.*$/, '').replace(/^.*\./, '');
      owner = typeName ? await this.index.findClass(project, undefined, typeName) : undefined;
    }
    return { owner: owner!, member };
  }

  /** Localization table for the document's project (cached until resources change). */
  translations(project: AvaloniaProject): Promise<{ set: LocalizationSet; table: TranslationTable } | undefined> {
    const key = project.uri.toString();
    const cached = this.tables.get(key);
    // The revision changes synchronously on every write, so a cache entry never outlives the data it was built from.
    if (cached && cached.revision === this.localization.revision) {
      return cached.value;
    }
    const value = (async () => {
      const set = await this.localization.resolve(project);
      return set.initialized ? { set, table: await this.localization.load(set) } : undefined;
    })().catch((error) => {
      if (this.tables.get(key)?.value === value) {
        this.tables.delete(key);
      }
      throw error;
    });
    this.tables.set(key, { revision: this.localization.revision, value });
    return value;
  }
}
