import * as path from 'node:path';
import * as vscode from 'vscode';
import { ensureResxDesignerItems } from '../project/csprojEdit';
import { supportsFileScopedNamespaces } from '../project/msbuild';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import { addResourceInclude } from '../scaffolding/appRegistration';
import { withEol } from '../scaffolding/templates';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { combineNamespace } from '../util/naming';
import { detectEol, displayPath, exists, readText, relativeUriPath, replaceFileContent, writeText } from '../util/workspace';
import { lineColumnAt } from '../xaml/xmlTokenizer';
import {
  createStringDictionary,
  generateLocalizer,
  parseStringDictionary,
  removeDictionaryEntry,
  renameDictionaryEntry,
  setDictionaryValue,
} from './axamlStrings';
import { cultureFromFileName, isValidCultureName } from './cultures';
import { findUsages } from './refactor';
import { createResx, generateDesigner, parseDesigner, parseResx, removeResxEntry, renameResxEntry, setResxValue } from './resx';
import type { LocalizationFormat, LocalizationTarget } from './types';
import { APP_MARKUP_GLOB, MARKUP_AND_CSHARP_GLOB } from '../constants';

const EXCLUDE = '**/{bin,obj,node_modules,.git,.vs}/**';
export const LOCALIZER_CLASS = 'Localizer';

export interface CultureFile {
  /** `''` for the neutral (default-language) file. */
  readonly culture: string;
  readonly uri: vscode.Uri;
}

/** The localization resources of one project: existing or planned (when `initialized` is false). */
export interface LocalizationSet {
  readonly project: AvaloniaProject;
  readonly format: LocalizationFormat;
  readonly dirUri: vscode.Uri;
  readonly baseName: string;
  readonly defaultCulture: string;
  readonly target: LocalizationTarget;
  /** Existing culture files, neutral first. */
  readonly files: readonly CultureFile[];
  readonly initialized: boolean;
}

export interface TranslationEntry {
  readonly values: Map<string, string>;
  readonly comment?: string;
}

export interface TranslationTable {
  readonly cultures: readonly string[];
  readonly entries: Map<string, TranslationEntry>;
}

export interface UsageLocation {
  readonly uri: vscode.Uri;
  readonly line: number;
  readonly character: number;
  readonly start: number;
  readonly end: number;
}

/** A value change for one culture; `value: undefined` removes the entry. */
export interface ResourceChange {
  readonly culture: string;
  readonly key: string;
  readonly value: string | undefined;
}

/** Discovers, creates and edits localization resources, keeping open editors and generated code in sync. */
export class LocalizationService implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly disposables: vscode.Disposable[] = [this.changeEmitter];
  private readonly writeLocks = new Map<string, Promise<void>>();
  private debounce: NodeJS.Timeout | undefined;
  private revisionCounter = 0;

  /** Incremented immediately on every resource change (the event below is debounced). Lets caches detect staleness. */
  get revision(): number {
    return this.revisionCounter;
  }

  /** Fires (debounced) when a resource file changes, whether edited here, in a text editor or on disk. */
  readonly onDidChangeResources = this.changeEmitter.event;

  constructor(
    private readonly projects: ProjectService,
    private readonly logger: Logger,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{resx,axaml}');
    const onChange = (uri: vscode.Uri) => {
      if (/[\\/](bin|obj)[\\/]/.test(uri.fsPath) || !this.looksLikeResourceFile(uri)) {
        return;
      }
      this.notify(uri);
    };
    this.disposables.push(watcher, watcher.onDidChange(onChange), watcher.onDidCreate(onChange), watcher.onDidDelete(onChange));
  }

  dispose(): void {
    if (this.debounce) {
      clearTimeout(this.debounce);
    }
    vscode.Disposable.from(...this.disposables).dispose();
  }

  // -------------------------------------------------------------------------------------------
  // Discovery

  async resolve(project: AvaloniaProject): Promise<LocalizationSet> {
    const scope = project.uri;
    const configuredFormat = config.i18nFormat(scope);
    const configuredBase = config.i18nResourceBaseName(scope);
    const configuredDir = vscode.Uri.joinPath(project.dirUri, ...config.i18nResourceDirectory(scope).split('/').filter(Boolean));

    // 1. Configured location; 2. configured base name anywhere in the project; 3. any neutral .resx with a designer.
    let neutral: vscode.Uri | undefined;
    for (const format of [configuredFormat, configuredFormat === 'resx' ? 'axaml' : 'resx'] as const) {
      const candidate = vscode.Uri.joinPath(configuredDir, `${configuredBase}.${format}`);
      if (await exists(candidate)) {
        neutral = candidate;
        break;
      }
    }
    if (!neutral) {
      const found = await vscode.workspace.findFiles(
        new vscode.RelativePattern(project.dirUri, `**/${configuredBase}.{resx,axaml}`),
        EXCLUDE,
        5,
      );
      neutral = found.sort((a, b) => a.path.length - b.path.length)[0];
    }
    if (!neutral) {
      const designers = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, '**/*.Designer.cs'), EXCLUDE, 20);
      for (const designer of designers) {
        const resx = designer.with({ path: designer.path.replace(/\.Designer\.cs$/i, '.resx') });
        if (await exists(resx)) {
          neutral = resx;
          break;
        }
      }
    }

    if (!neutral) {
      return this.plannedSet(project, configuredFormat, configuredDir, configuredBase);
    }
    const format: LocalizationFormat = neutral.path.toLowerCase().endsWith('.resx') ? 'resx' : 'axaml';
    const dirUri = vscode.Uri.joinPath(neutral, '..');
    const baseName = path.posix.basename(neutral.path).replace(/\.(resx|axaml)$/i, '');
    const set = await this.plannedSet(project, format, dirUri, baseName);
    const files = await this.cultureFiles(dirUri, baseName, format);
    return { ...set, files, initialized: true, target: await this.targetFor(project, format, dirUri, baseName) };
  }

  private async plannedSet(project: AvaloniaProject, format: LocalizationFormat, dirUri: vscode.Uri, baseName: string): Promise<LocalizationSet> {
    return {
      project,
      format,
      dirUri,
      baseName,
      defaultCulture: config.i18nDefaultCulture(project.uri),
      target: await this.targetFor(project, format, dirUri, baseName),
      files: [],
      initialized: false,
    };
  }

  private async targetFor(project: AvaloniaProject, format: LocalizationFormat, dirUri: vscode.Uri, baseName: string): Promise<LocalizationTarget> {
    let namespace = this.projects.namespaceForFolder(project, dirUri);
    let className = baseName;
    if (format === 'resx') {
      const designer = vscode.Uri.joinPath(dirUri, `${baseName}.Designer.cs`);
      if (await exists(designer)) {
        const parsed = parseDesigner(await readText(designer));
        namespace = parsed.namespace ?? namespace;
        className = parsed.className ?? className;
      }
    }
    return { format, namespace, className, xmlnsPrefix: config.i18nXmlnsPrefix(project.uri), localizerClass: LOCALIZER_CLASS };
  }

  private async cultureFiles(dirUri: vscode.Uri, baseName: string, format: LocalizationFormat): Promise<CultureFile[]> {
    let entries: [string, vscode.FileType][] = [];
    try {
      entries = await vscode.workspace.fs.readDirectory(dirUri);
    } catch {
      return [];
    }
    const files: CultureFile[] = [];
    for (const [name, type] of entries) {
      if (type !== vscode.FileType.File) {
        continue;
      }
      const culture = cultureFromFileName(name, baseName, format);
      if (culture !== undefined) {
        files.push({ culture, uri: vscode.Uri.joinPath(dirUri, name) });
      }
    }
    return files.sort((a, b) => (a.culture === '' ? -1 : b.culture === '' ? 1 : a.culture.localeCompare(b.culture)));
  }

  /** Resolved sets of all Avalonia projects that can host UI strings (libraries and apps). */
  async resolveAll(): Promise<LocalizationSet[]> {
    const projects = await this.projects.findAllProjects({ avaloniaOnly: true });
    // Platform heads (Desktop/Browser/Android/iOS) referencing a shared project rarely own UI strings.
    const owners = projects.filter((p) => !(p.isExecutable && p.projectReferences.length > 0 && projects.length > 1));
    return Promise.all((owners.length > 0 ? owners : projects).map((p) => this.resolve(p)));
  }

  // -------------------------------------------------------------------------------------------
  // Creation

  /** Serializes read-modify-write mutations per project so rapid edits never overwrite each other. */
  private enqueue<T>(project: AvaloniaProject, action: () => Promise<T>): Promise<T> {
    const key = project.uri.toString();
    const previous = this.writeLocks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(action);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.writeLocks.set(key, tail);
    void tail.finally(() => {
      if (this.writeLocks.get(key) === tail) {
        this.writeLocks.delete(key);
      }
    });
    return next;
  }

  /** Creates the neutral resource file and its plumbing (designer + csproj items, or Localizer + App.axaml). */
  async initialize(set: LocalizationSet, format: LocalizationFormat = set.format): Promise<LocalizationSet> {
    if (set.initialized) {
      return set;
    }
    const planned = format === set.format ? set : await this.plannedSet(set.project, format, set.dirUri, set.baseName);
    if (relativeUriPath(set.project.dirUri, planned.dirUri) === undefined) {
      throw new Error('Localization resource directory must be inside the project folder.');
    }
    const eol = detectEol(await readText(set.project.uri));
    await vscode.workspace.fs.createDirectory(planned.dirUri);
    const neutral = vscode.Uri.joinPath(planned.dirUri, `${planned.baseName}.${format}`);
    if (!(await exists(neutral))) {
      await this.write(neutral, format === 'resx' ? createResx(eol) : createStringDictionary(eol));
    }

    const resourcePath = relativeUriPath(set.project.dirUri, neutral);
    if (format === 'resx') {
      const csproj = await readText(set.project.uri);
      const updated = resourcePath ? ensureResxDesignerItems(csproj, resourcePath) : undefined;
      if (updated && updated !== csproj) {
        await replaceFileContent(set.project.uri, updated);
      }
    } else {
      const localizer = vscode.Uri.joinPath(planned.dirUri, `${LOCALIZER_CLASS}.cs`);
      if (!(await exists(localizer))) {
        const content = generateLocalizer({
          namespace: planned.target.namespace,
          className: LOCALIZER_CLASS,
          assemblyName: set.project.assemblyName,
          folder: relativeUriPath(set.project.dirUri, planned.dirUri) ?? '',
          baseName: planned.baseName,
          defaultCulture: planned.defaultCulture,
          fileScopedNamespace: supportsFileScopedNamespaces(set.project),
        });
        await this.write(localizer, withEol(content, eol));
      }
      await this.registerDictionary(set.project, `avares://${set.project.assemblyName}/${resourcePath}`);
    }

    const resolved = await this.resolve(set.project);
    if (format === 'resx') {
      await this.regenerateDesigner(resolved);
    }
    this.logger.info(`Initialized ${format} localization in ${displayPath(neutral)}`);
    return resolved;
  }

  private async registerDictionary(project: AvaloniaProject, source: string): Promise<void> {
    const [app] = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, APP_MARKUP_GLOB), EXCLUDE, 1);
    if (!app) {
      void vscode.window.showWarningMessage(`No App.axaml found in ${project.name}. Merge <ResourceInclude Source="${source}" /> into your application resources.`);
      return;
    }
    const text = await readText(app);
    const result = addResourceInclude(text, source);
    if (result?.changed) {
      await replaceFileContent(app, result.text);
    }
  }

  async addLanguage(set: LocalizationSet, culture: string): Promise<LocalizationSet> {
    if (!isValidCultureName(culture)) {
      throw new Error(`Invalid culture code '${culture}'.`);
    }
    return this.enqueue(set.project, async () => {
      const ready = await this.initialize(set);
      const uri = vscode.Uri.joinPath(ready.dirUri, `${ready.baseName}.${culture}.${ready.format}`);
      if (await exists(uri)) {
        throw new Error(`${displayPath(uri)} already exists.`);
      }
      const eol = detectEol(await readText(ready.files[0]?.uri ?? ready.project.uri));
      await this.write(uri, ready.format === 'resx' ? createResx(eol) : createStringDictionary(eol));
      this.logger.info(`Added language ${culture}: ${displayPath(uri)}`);
      return this.resolve(ready.project);
    });
  }

  // -------------------------------------------------------------------------------------------
  // Reading and editing

  async load(set: LocalizationSet): Promise<TranslationTable> {
    const entries = new Map<string, TranslationEntry>();
    const cultures: string[] = [];
    for (const file of set.files) {
      cultures.push(file.culture);
      const text = await readText(file.uri);
      const parsed =
        set.format === 'resx'
          ? parseResx(text).entries.filter((e) => e.isString).map((e) => ({ key: e.key, value: e.value, comment: e.comment }))
          : parseStringDictionary(text).entries.map((e) => ({ key: e.key, value: e.value, comment: undefined }));
      for (const item of parsed) {
        let entry = entries.get(item.key);
        if (!entry) {
          entry = { values: new Map(), comment: file.culture === '' ? item.comment : undefined };
          entries.set(item.key, entry);
        }
        entry.values.set(file.culture, item.value);
      }
    }
    return { cultures, entries };
  }

  /** Applies value changes, writing each file once, then regenerates the designer if needed. */
  async applyChanges(set: LocalizationSet, changes: readonly ResourceChange[]): Promise<void> {
    return this.enqueue(set.project, async () => {
      const byCulture = new Map<string, ResourceChange[]>();
      for (const change of changes) {
        const list = byCulture.get(change.culture) ?? [];
        list.push(change);
        byCulture.set(change.culture, list);
      }
      for (const [culture, list] of byCulture) {
        const file = set.files.find((f) => f.culture === culture);
        if (!file) {
          throw new Error(`No resource file for culture '${culture || set.defaultCulture}'.`);
        }
        let text = await readText(file.uri);
        for (const change of list) {
          if (change.value === undefined) {
            text = set.format === 'resx' ? removeResxEntry(text, change.key) : removeDictionaryEntry(text, change.key);
          } else {
            text = set.format === 'resx' ? setResxValue(text, change.key, change.value) : setDictionaryValue(text, change.key, change.value);
          }
        }
        await this.write(file.uri, text);
      }
      if (set.format === 'resx' && byCulture.has('')) {
        await this.regenerateDesigner(set);
      }
    });
  }

  async deleteKey(set: LocalizationSet, key: string): Promise<void> {
    const table = await this.load(set);
    const changes = [...(table.entries.get(key)?.values.keys() ?? [])].map((culture) => ({ culture, key, value: undefined }));
    await this.applyChanges(set, changes);
  }

  /** Renames a key in every culture file and in every AXAML/C# reference. */
  async renameKey(set: LocalizationSet, oldKey: string, newKey: string): Promise<number> {
    return this.enqueue(set.project, async () => {
      const usages = (await this.findUsages(set)).get(oldKey) ?? [];
      if (usages.length > 0) {
        const edit = new vscode.WorkspaceEdit();
        for (const usage of usages) {
          const document = await vscode.workspace.openTextDocument(usage.uri);
          edit.replace(usage.uri, new vscode.Range(document.positionAt(usage.start), document.positionAt(usage.end)), newKey);
        }
        const applied = await vscode.workspace.applyEdit(edit);
        if (!applied) {
          throw new Error(`Could not update source references for '${oldKey}'.`);
        }
        await Promise.all([...new Set(usages.map((u) => u.uri.toString()))].map(async (uri) => (await vscode.workspace.openTextDocument(vscode.Uri.parse(uri))).save()));
      }
      for (const file of set.files) {
        const text = await readText(file.uri);
        const renamed = set.format === 'resx' ? renameResxEntry(text, oldKey, newKey) : renameDictionaryEntry(text, oldKey, newKey);
        if (renamed !== text) {
          await this.write(file.uri, renamed);
        }
      }
      if (set.format === 'resx') {
        await this.regenerateDesigner(set);
      }
      return usages.length;
    });
  }

  async regenerateDesigner(set: LocalizationSet): Promise<void> {
    const neutral = set.files.find((f) => f.culture === '');
    if (set.format !== 'resx' || !neutral) {
      return;
    }
    const entries = parseResx(await readText(neutral.uri)).entries.filter((e) => e.isString);
    const designerUri = vscode.Uri.joinPath(set.dirUri, `${set.baseName}.Designer.cs`);
    const existing = (await exists(designerUri)) ? await readText(designerUri) : undefined;
    const relativeDir = relativeUriPath(set.project.dirUri, set.dirUri) ?? '';
    const resourceName = `${combineNamespace(set.project.rootNamespace, relativeDir.split('/').filter(Boolean))}.${set.baseName}`;
    const content = generateDesigner({
      namespace: set.target.namespace,
      className: set.target.className,
      resourceName,
      entries: entries.map((e) => ({ key: e.key, value: e.value })),
      accessModifier: existing ? parseDesigner(existing).access ?? 'public' : 'public',
    });
    const eol = existing ? detectEol(existing) : detectEol(await readText(neutral.uri));
    const final = withEol(content, eol);
    if (final !== existing) {
      await this.write(designerUri, final);
    }
  }

  /** Finds references to resource keys across the project's AXAML and C# files. */
  async findUsages(set: LocalizationSet): Promise<Map<string, UsageLocation[]>> {
    const result = new Map<string, UsageLocation[]>();
    const files = await vscode.workspace.findFiles(new vscode.RelativePattern(set.project.dirUri, MARKUP_AND_CSHARP_GLOB), EXCLUDE, 5000);
    const own = new Set(set.files.map((f) => f.uri.toString()));
    for (const file of files) {
      if (own.has(file.toString()) || /\.Designer\.cs$/i.test(file.path) || path.posix.basename(file.path) === `${LOCALIZER_CLASS}.cs`) {
        continue;
      }
      const text = await readText(file);
      for (const usage of findUsages(text, file.path.endsWith('.cs') ? 'csharp' : 'axaml', set.target)) {
        const { line, column } = lineColumnAt(text, usage.start);
        const list = result.get(usage.key) ?? [];
        list.push({ uri: file, line: line - 1, character: column - 1, start: usage.start, end: usage.end });
        result.set(usage.key, list);
      }
    }
    return result;
  }

  /** `.resx` files, and `.axaml` files named like the configured string dictionaries (`Strings.axaml`, `Strings.de.axaml`). */
  private looksLikeResourceFile(uri: vscode.Uri): boolean {
    const name = path.posix.basename(uri.path);
    if (name.toLowerCase().endsWith('.resx')) {
      return true;
    }
    const baseName = config.i18nResourceBaseName(uri);
    return cultureFromFileName(name, baseName, 'axaml') !== undefined;
  }

  private notify(uri: vscode.Uri): void {
    this.revisionCounter++;
    if (this.debounce) {
      clearTimeout(this.debounce);
    }
    this.debounce = setTimeout(() => this.changeEmitter.fire(uri), 250);
  }

  /** Writes a resource file: through the editor when it is open (keeps undo), directly otherwise. */
  private async write(uri: vscode.Uri, text: string): Promise<void> {
    const open = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
    if (open) {
      await replaceFileContent(uri, text);
    } else {
      await writeText(uri, text);
    }
    this.notify(uri);
  }
}
