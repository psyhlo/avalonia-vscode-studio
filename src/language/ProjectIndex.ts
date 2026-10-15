import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import type { Logger } from '../util/logger';
import { readText } from '../util/workspace';
import { decodeXmlEntities } from '../xaml/xmlText';
import { localName, tokenizeXml } from '../xaml/xmlTokenizer';
import { outlineCSharp, type ClassInfo } from './csharpOutline';
import { isMarkupPath, MARKUP_AND_CSHARP_GLOB, MARKUP_GLOB } from '../constants';

const EXCLUDE = '**/{bin,obj,node_modules,.git,.vs}/**';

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
  classes?: Promise<IndexedClass[]>;
  resources?: Promise<ResourceDefinition[]>;
}

/**
 * Lazily built, cached index of a project's C# classes and AXAML resources. Entries are dropped when a
 * file of the project changes, so the next query re-reads only what is needed.
 */
export class ProjectIndex implements vscode.Disposable {
  private readonly entries = new Map<string, ProjectEntry>();
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly disposables: vscode.Disposable[] = [this.changeEmitter];
  private changeTimer: NodeJS.Timeout | undefined;

  /** Fires (debounced) after a C# or AXAML file of an indexed project changed. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly projects: ProjectService,
    private readonly logger: Logger,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher(MARKUP_AND_CSHARP_GLOB);
    const invalidate = (uri: vscode.Uri) => this.invalidate(uri);
    this.disposables.push(
      watcher,
      watcher.onDidChange(invalidate),
      watcher.onDidCreate(invalidate),
      watcher.onDidDelete(invalidate),
      // Unsaved edits matter for completions in the same file.
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (isMarkupPath(event.document.uri.path) || /\.cs$/i.test(event.document.uri.path)) {
          this.invalidate(event.document.uri);
        }
      }),
    );
  }

  dispose(): void {
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
    }
    vscode.Disposable.from(...this.disposables).dispose();
  }

  private invalidate(uri: vscode.Uri): void {
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
    }
    this.changeTimer = setTimeout(() => this.changeEmitter.fire(uri), 400);
    const isCs = uri.path.toLowerCase().endsWith('.cs');
    for (const [dir, entry] of this.entries) {
      if (uri.toString().startsWith(dir)) {
        if (isCs) {
          entry.classes = undefined;
        } else {
          entry.resources = undefined;
        }
      }
    }
  }

  private entry(project: AvaloniaProject): ProjectEntry {
    const key = project.dirUri.toString() + '/';
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {};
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

  private ownClasses(project: AvaloniaProject): Promise<IndexedClass[]> {
    const entry = this.entry(project);
    entry.classes ??= (async () => {
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, '**/*.cs'), EXCLUDE, 5000);
      const result: IndexedClass[] = [];
      for (const file of files) {
        try {
          for (const info of outlineCSharp(await readText(file))) {
            result.push({ ...info, uri: file });
          }
        } catch (error) {
          this.logger.trace(`Index: could not outline ${file.fsPath}: ${String(error)}`);
        }
      }
      return result;
    })();
    return entry.classes;
  }

  /** `x:Key` resources defined in the project's AXAML files. */
  resources(project: AvaloniaProject): Promise<ResourceDefinition[]> {
    const entry = this.entry(project);
    entry.resources ??= (async () => {
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, MARKUP_GLOB), EXCLUDE, 5000);
      const result: ResourceDefinition[] = [];
      for (const file of files) {
        const text = await readText(file);
        const tokens = tokenizeXml(text);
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
      }
      return result;
    })();
    return entry.resources;
  }

  /** Finds a class by CLR namespace and name. */
  async findClass(project: AvaloniaProject, namespace: string | undefined, name: string): Promise<IndexedClass | undefined> {
    const classes = await this.classes(project);
    return classes.find((c) => c.name === name && (namespace === undefined || c.namespace === namespace)) ?? classes.find((c) => c.name === name);
  }

  /** Code-behind class of an AXAML file, from its `x:Class`. */
  async codeBehindClass(project: AvaloniaProject, xClass: string): Promise<IndexedClass | undefined> {
    const dot = xClass.lastIndexOf('.');
    return this.findClass(project, dot > 0 ? xClass.slice(0, dot) : '', dot > 0 ? xClass.slice(dot + 1) : xClass);
  }

  /** All members of a class including members of base classes declared in the project. */
  async membersWithBases(project: AvaloniaProject, cls: IndexedClass): Promise<IndexedClass['members']> {
    const classes = await this.classes(project);
    const members: IndexedClass['members'] = [];
    const seen = new Set<string>();
    let current: IndexedClass | undefined = cls;
    const visited = new Set<IndexedClass>();
    while (current && !visited.has(current)) {
      visited.add(current);
      for (const member of current.members) {
        if (!seen.has(member.name)) {
          seen.add(member.name);
          members.push(member);
        }
      }
      const baseName: string | undefined = current.baseTypes[0];
      current = baseName ? classes.find((c) => c.name === baseName) : undefined;
    }
    return members;
  }

  /** Display path for a class location. */
  static describe(cls: IndexedClass): string {
    return `${cls.namespace ? `${cls.namespace}.` : ''}${cls.name} (${path.posix.basename(cls.uri.path)})`;
  }
}
