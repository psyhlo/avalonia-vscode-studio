import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import type { Logger } from '../util/logger';
import { readText, relativeUriPath } from '../util/workspace';
import { decodeXmlEntities } from '../xaml/xmlText';
import { localName, tokenizeXml } from '../xaml/xmlTokenizer';
import { outlineCSharp, type ClassInfo } from './csharpOutline';
import { isMarkupPath, MARKUP_AND_CSHARP_GLOB, MARKUP_GLOB } from '../constants';

const EXCLUDE = '**/{bin,obj,node_modules,.git,.vs}/**';
const IGNORED_PATH_SEGMENT = /(?:^|\/)(?:bin|obj|node_modules|\.git|\.vs)(?:\/|$)/i;

export interface IndexedClass extends ClassInfo {
  readonly uri: vscode.Uri;
}

export interface ResourceDefinition {
  readonly key: string;
  /** Element type of the resource, e.g. `SolidColorBrush`, `StreamGeometry`, `x:String`. */
  readonly element: string;
  readonly uri: vscode.Uri;
  readonly offset: number;
  /** Text content or `Color`/`Data` value, for previews. */
  readonly value?: string;
}

interface ProjectEntry {
  readonly dirUri: vscode.Uri;
  classScan?: Promise<void>;
  readonly classesByFile: Map<string, IndexedClass[]>;
  readonly dirtyClassUris: Map<string, vscode.Uri>;
  readonly deletedClassUris: Set<string>;
  resourceScan?: Promise<void>;
  readonly resourcesByFile: Map<string, ResourceDefinition[]>;
  readonly dirtyResourceUris: Map<string, vscode.Uri>;
  readonly deletedResourceUris: Set<string>;
}

/**
 * Lazily built, incrementally updated per-file index of a project's C# classes and AXAML resources.
 * File edits re-parse only the changed file instead of rescanning the entire project.
 */
export class ProjectIndex implements vscode.Disposable {
  private readonly entries = new Map<string, ProjectEntry>();
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly disposables: vscode.Disposable[] = [this.changeEmitter];
  private changeTimer: NodeJS.Timeout | undefined;
  private disposed = false;

  /** Fires (debounced) after a C# or AXAML file of an indexed project changed. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly projects: ProjectService,
    private readonly logger: Logger,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher(MARKUP_AND_CSHARP_GLOB);
    this.disposables.push(
      watcher,
      watcher.onDidChange((uri) => this.invalidate(uri, 'change')),
      watcher.onDidCreate((uri) => this.invalidate(uri, 'create')),
      watcher.onDidDelete((uri) => this.invalidate(uri, 'delete')),
      // Unsaved edits matter for completions in the same file.
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length > 0 && (isMarkupPath(event.document.uri.path) || /\.cs$/i.test(event.document.uri.path))) {
          this.invalidate(event.document.uri, 'change');
        }
      }),
    );
  }

  dispose(): void {
    this.disposed = true;
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
      this.changeTimer = undefined;
    }
    vscode.Disposable.from(...this.disposables).dispose();
  }

  private invalidate(uri: vscode.Uri, kind: 'change' | 'create' | 'delete'): void {
    if (this.disposed || IGNORED_PATH_SEGMENT.test(uri.path)) {
      return;
    }
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
    }
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined;
      if (!this.disposed) {
        this.changeEmitter.fire(uri);
      }
    }, 400);

    const isCs = uri.path.toLowerCase().endsWith('.cs');
    const fileKey = uri.toString();
    for (const entry of this.entries.values()) {
      if (relativeUriPath(entry.dirUri, uri) === undefined) {
        continue;
      }
      if (isCs) {
        if (kind === 'delete') {
          entry.dirtyClassUris.delete(fileKey);
          entry.deletedClassUris.add(fileKey);
        } else {
          entry.deletedClassUris.delete(fileKey);
          entry.dirtyClassUris.set(fileKey, uri);
        }
      } else {
        if (kind === 'delete') {
          entry.dirtyResourceUris.delete(fileKey);
          entry.deletedResourceUris.add(fileKey);
        } else {
          entry.deletedResourceUris.delete(fileKey);
          entry.dirtyResourceUris.set(fileKey, uri);
        }
      }
    }
  }

  private entry(project: AvaloniaProject): ProjectEntry {
    const key = project.dirUri.toString();
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        dirUri: project.dirUri,
        classesByFile: new Map(),
        dirtyClassUris: new Map(),
        deletedClassUris: new Set(),
        resourcesByFile: new Map(),
        dirtyResourceUris: new Map(),
        deletedResourceUris: new Set(),
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  /** Classes declared in the project (and in projects it references). */
  async classes(project: AvaloniaProject): Promise<IndexedClass[]> {
    const own = this.ownClasses(project);
    const referenced = await Promise.all(
      project.projectReferences.map(async (include) => {
        const uri = vscode.Uri.joinPath(project.dirUri, ...include.replace(/\\/g, '/').split('/'));
        const other = await this.projects.loadProject(uri);
        return other ? this.ownClasses(other) : [];
      }),
    );
    return [...(await own), ...referenced.flat()];
  }

  private async indexCSharpFile(file: vscode.Uri): Promise<IndexedClass[] | undefined> {
    try {
      const text = await readText(file);
      return outlineCSharp(text).map((info) => ({ ...info, uri: file }));
    } catch (error) {
      this.logger.trace(`Index: could not outline ${file.fsPath}: ${String(error)}`);
      return undefined;
    }
  }

  private async ownClasses(project: AvaloniaProject): Promise<IndexedClass[]> {
    const entry = this.entry(project);
    if (!entry.classScan) {
      const scan = (async () => {
        const files = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, '**/*.cs'), EXCLUDE, 5000);
        entry.classesByFile.clear();
        for (const file of files) {
          const parsed = await this.indexCSharpFile(file);
          if (parsed) {
            entry.classesByFile.set(file.toString(), parsed);
          }
        }
      })().catch((error) => {
        if (entry.classScan === scan) {
          entry.classScan = undefined;
        }
        throw error;
      });
      entry.classScan = scan;
    }
    await entry.classScan;

    if (entry.deletedClassUris.size > 0) {
      for (const fileKey of entry.deletedClassUris) {
        entry.classesByFile.delete(fileKey);
      }
      entry.deletedClassUris.clear();
    }
    if (entry.dirtyClassUris.size > 0) {
      const dirty = [...entry.dirtyClassUris.entries()];
      entry.dirtyClassUris.clear();
      for (const [fileKey, file] of dirty) {
        const parsed = await this.indexCSharpFile(file);
        if (parsed) {
          entry.classesByFile.set(fileKey, parsed);
        } else {
          entry.classesByFile.delete(fileKey);
        }
      }
    }
    return [...entry.classesByFile.values()].flat();
  }

  private async indexResourceFile(file: vscode.Uri): Promise<ResourceDefinition[] | undefined> {
    try {
      const text = await readText(file);
      const tokens = tokenizeXml(text);
      const result: ResourceDefinition[] = [];
      tokens.forEach((token, index) => {
        if (token.type !== 'startTag') {
          return;
        }
        const keyAttr = token.attributes.find((a) => localName(a.name) === 'Key' && a.name.includes(':'));
        if (!keyAttr || keyAttr.rawValue.startsWith('{')) {
          return;
        }
        const valueAttr = token.attributes.find((a) => a.name === 'Color' || a.name === 'Data');
        const next = tokens[index + 1];
        const textValue = !token.selfClosing && next?.type === 'text' ? decodeXmlEntities(next.raw).trim() : undefined;
        result.push({
          key: decodeXmlEntities(keyAttr.rawValue),
          element: token.name,
          uri: file,
          offset: keyAttr.valueStart,
          value: valueAttr ? decodeXmlEntities(valueAttr.rawValue) : textValue || undefined,
        });
      });
      return result;
    } catch (error) {
      this.logger.trace(`Index: could not read resources from ${file.fsPath}: ${String(error)}`);
      return undefined;
    }
  }

  /** `x:Key` resources defined in the project's AXAML files. */
  async resources(project: AvaloniaProject): Promise<ResourceDefinition[]> {
    const entry = this.entry(project);
    if (!entry.resourceScan) {
      const scan = (async () => {
        const files = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, MARKUP_GLOB), EXCLUDE, 5000);
        entry.resourcesByFile.clear();
        for (const file of files) {
          const parsed = await this.indexResourceFile(file);
          if (parsed) {
            entry.resourcesByFile.set(file.toString(), parsed);
          }
        }
      })().catch((error) => {
        if (entry.resourceScan === scan) {
          entry.resourceScan = undefined;
        }
        throw error;
      });
      entry.resourceScan = scan;
    }
    await entry.resourceScan;

    if (entry.deletedResourceUris.size > 0) {
      for (const fileKey of entry.deletedResourceUris) {
        entry.resourcesByFile.delete(fileKey);
      }
      entry.deletedResourceUris.clear();
    }
    if (entry.dirtyResourceUris.size > 0) {
      const dirty = [...entry.dirtyResourceUris.entries()];
      entry.dirtyResourceUris.clear();
      for (const [fileKey, file] of dirty) {
        const parsed = await this.indexResourceFile(file);
        if (parsed) {
          entry.resourcesByFile.set(fileKey, parsed);
        } else {
          entry.resourcesByFile.delete(fileKey);
        }
      }
    }
    return [...entry.resourcesByFile.values()].flat();
  }

  /** Finds a class by CLR namespace and name. */
  async findClass(project: AvaloniaProject, namespace: string | undefined, name: string): Promise<IndexedClass | undefined> {
    const classes = await this.classes(project);
    return (
      classes.find((c) => c.name === name && (namespace === undefined || c.namespace === namespace)) ?? classes.find((c) => c.name === name)
    );
  }

  /** Code-behind class of an AXAML file, from its `x:Class`. */
  async codeBehindClass(project: AvaloniaProject, xClass: string): Promise<IndexedClass | undefined> {
    const dot = xClass.lastIndexOf('.');
    return this.findClass(project, dot > 0 ? xClass.slice(0, dot) : '', dot > 0 ? xClass.slice(dot + 1) : xClass);
  }

  /** All members of a class (including partial declarations and project base classes). */
  async membersWithBases(project: AvaloniaProject, cls: IndexedClass): Promise<IndexedClass['members']> {
    const classes = await this.classes(project);
    const byName = new Map<string, IndexedClass[]>();
    for (const c of classes) {
      const list = byName.get(c.name) ?? [];
      list.push(c);
      byName.set(c.name, list);
    }

    const members: IndexedClass['members'] = [];
    const seenMembers = new Set<string>();
    const visitedTypes = new Set<string>();
    const queue: { name: string; namespace?: string }[] = [{ name: cls.name, namespace: cls.namespace }];

    while (queue.length > 0) {
      const next = queue.shift()!;
      const candidates = byName.get(next.name) ?? [];
      const parts = next.namespace !== undefined ? candidates.filter((c) => c.namespace === next.namespace) : candidates;
      const effectiveParts = parts.length > 0 ? parts : candidates;
      if (effectiveParts.length === 0) {
        continue;
      }
      const typeKey = `${effectiveParts[0].namespace}.${effectiveParts[0].name}`;
      if (visitedTypes.has(typeKey)) {
        continue;
      }
      visitedTypes.add(typeKey);
      for (const part of effectiveParts) {
        for (const member of part.members) {
          if (!seenMembers.has(member.name)) {
            seenMembers.add(member.name);
            members.push(member);
          }
        }
        for (const baseName of part.baseTypes) {
          if (byName.has(baseName)) {
            queue.push({ name: baseName });
          }
        }
      }
    }
    return members;
  }

  /** Display path for a class location. */
  static describe(cls: IndexedClass): string {
    return `${cls.namespace ? `${cls.namespace}.` : ''}${cls.name} (${path.posix.basename(cls.uri.path)})`;
  }
}
