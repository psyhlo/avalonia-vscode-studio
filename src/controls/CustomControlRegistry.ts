import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AxamlAnalyzer } from '../language/AxamlAnalyzer';
import type { IndexedClass, ProjectIndex } from '../language/ProjectIndex';
import type { AvaloniaSchema } from '../language/schema';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import type { Logger } from '../util/logger';
import { exists, readText, relativeUriPath } from '../util/workspace';
import { classifyControl, findThemeDefinitions, isIncludedBy, needsTheme, type ControlKind } from './controlAnalysis';
import { isAppMarkup, isMarkupPath, MARKUP_GLOB } from '../constants';
import { parseAxamlRoot } from '../xaml/xmlText';

const EXCLUDE = '**/{bin,obj,node_modules,.git,.vs}/**';

export interface ControlProperty {
  readonly name: string;
  readonly kind: 'styled' | 'direct' | 'attached';
  readonly type?: string;
  readonly offset: number;
}

export interface ControlTheme {
  readonly uri: vscode.Uri;
  readonly offset: number;
  readonly kind: 'ControlTheme' | 'Style';
  /** Merged into App.axaml (or defined there), so it applies at runtime. */
  readonly inAppScope: boolean;
  /** A Styles/ResourceDictionary file without `x:Class`, which the previewer can merge by its URI. */
  readonly injectable: boolean;
  /** `avares://Assembly/Path/File.axaml` of the file. */
  readonly source: string;
  /** Root element of the file: merged as resources (ResourceDictionary) or as styles (Styles). */
  readonly fileKind: 'resources' | 'styles';
}

export interface CustomControl {
  readonly name: string;
  readonly namespace: string;
  readonly fullName: string;
  readonly project: AvaloniaProject;
  readonly uri: vscode.Uri;
  readonly offset: number;
  /** Declared base type as written. */
  readonly baseType: string;
  /** Nearest Avalonia base type (e.g. `TemplatedControl`). */
  readonly avaloniaBase: string;
  readonly kind: ControlKind;
  readonly properties: readonly ControlProperty[];
  readonly hasRender: boolean;
  readonly hasOnApplyTemplate: boolean;
  /** No usable parameterless constructor (DI-style controls): the designer cannot create it. */
  readonly needsArguments: boolean;
  /** The `.axaml` of a UserControl/Window with this class as `x:Class`. */
  readonly markupUri?: vscode.Uri;
  readonly themes: readonly ControlTheme[];
  /** A templated control without any ControlTheme/Style renders nothing (0×0). */
  readonly missingTheme: boolean;
}

/**
 * Discovers custom Avalonia controls in the workspace's projects: classes deriving (directly or through
 * project base classes) from Avalonia controls, their Avalonia properties and their themes.
 */
export class CustomControlRegistry implements vscode.Disposable {
  private cache: Promise<CustomControl[]> | undefined;
  private themesCache: Promise<Map<string, ControlTheme[]>> | undefined;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [this.changeEmitter];

  /** Fires after controls were re-discovered because sources changed. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly projects: ProjectService,
    private readonly index: ProjectIndex,
    private readonly analyzer: AxamlAnalyzer,
    private readonly logger: Logger,
  ) {
    this.disposables.push(
      index.onDidChange((uri) => this.invalidate(uri)),
      projects.onDidChangeProjects(() => this.invalidate()),
    );
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }

  invalidate(changedUri?: vscode.Uri): void {
    this.cache = undefined;
    // Editing a `.cs` file does not change ControlTheme/Style declarations in `.axaml` files.
    if (!changedUri || !changedUri.path.toLowerCase().endsWith('.cs')) {
      this.themesCache = undefined;
    }
    this.changeEmitter.fire();
  }

  controls(): Promise<CustomControl[]> {
    if (!this.cache) {
      const pending = this.discover().catch((error) => {
        if (this.cache === pending) {
          this.cache = undefined;
        }
        this.logger.error('Custom control discovery failed', error);
        return [];
      });
      this.cache = pending;
    }
    return this.cache;
  }

  get schema(): AvaloniaSchema {
    return this.analyzer.schema;
  }

  async find(fullName: string): Promise<CustomControl | undefined> {
    return (await this.controls()).find((c) => c.fullName === fullName);
  }

  /**
   * Theme files that App.axaml does not merge; the previewer injects them so templated controls render.
   * With `usedBy`, only themes of those controls (full names) are returned.
   */
  async unmergedThemes(usedBy?: ReadonlySet<string>): Promise<ControlTheme[]> {
    const seen = new Set<string>();
    const result: ControlTheme[] = [];
    for (const control of await this.controls()) {
      if (usedBy && !usedBy.has(control.fullName)) {
        continue;
      }
      for (const theme of control.themes) {
        if (!theme.inAppScope && theme.injectable && !seen.has(theme.source)) {
          seen.add(theme.source);
          result.push(theme);
        }
      }
    }
    return result;
  }

  /** Controls declared in a C# file (for "preview this .cs file"). */
  async inFile(uri: vscode.Uri): Promise<CustomControl[]> {
    return (await this.controls()).filter((c) => c.uri.toString() === uri.toString());
  }

  private async discover(): Promise<CustomControl[]> {
    const projects = await this.projects.findAllProjects({ avaloniaOnly: true });
    const controls: CustomControl[] = [];
    const seen = new Set<string>();
    this.themesCache ??= this.collectThemes(projects);
    const themes = await this.themesCache;

    for (const project of projects) {
      const classes = await this.index.classes(project);
      const partsByFullName = new Map<string, IndexedClass[]>();
      for (const c of classes) {
        const fullKey = `${c.namespace}.${c.name}`;
        const list = partsByFullName.get(fullKey) ?? [];
        list.push(c);
        partsByFullName.set(fullKey, list);
      }
      for (const cls of classes) {
        // Classes of referenced projects are reported by their own project.
        const key = `${cls.uri.toString()}#${cls.name}`;
        if (seen.has(key) || relativeUriPath(project.dirUri, cls.uri) === undefined) {
          continue;
        }
        const parts = partsByFullName.get(`${cls.namespace}.${cls.name}`) ?? [cls];
        const control = await this.toControl(project, cls, parts, themes);
        if (control) {
          seen.add(key);
          controls.push(control);
        }
      }
    }
    return controls.sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  private async toControl(
    project: AvaloniaProject,
    cls: IndexedClass,
    parts: readonly IndexedClass[],
    themes: Map<string, ControlTheme[]>,
  ): Promise<CustomControl | undefined> {
    const avaloniaBase = await this.analyzer.schemaBase(project, cls);
    if (!avaloniaBase) {
      return undefined;
    }
    let kind = classifyControl(this.analyzer.schema.chain(avaloniaBase).map((c) => c.name));
    if (!kind) {
      return undefined;
    }
    const members = await this.index.membersWithBases(project, cls);
    const allOwn = parts.flatMap((p) => p.members);
    const constructors = allOwn.filter((m) => m.kind === 'constructor' && !m.isStatic);
    const fullName = cls.namespace ? `${cls.namespace}.${cls.name}` : cls.name;

    // Code-behind of a view (`Foo.axaml.cs`). Views derive from UserControl or Window, but also from
    // templated bases such as ContentPage/TabbedPage; their markup is the template, so they need no theme.
    let markupUri: vscode.Uri | undefined;
    const candidate = cls.uri.with({ path: cls.uri.path.replace(/\.cs$/i, '') });
    if (isMarkupPath(candidate.path) && (await exists(candidate)) && parseAxamlRoot(await readText(candidate))?.xClass === fullName) {
      markupUri = candidate;
      if (kind !== 'window') {
        kind = 'user';
      }
    }
    const controlThemes = themes.get(fullName) ?? [];
    return {
      name: cls.name,
      namespace: cls.namespace,
      fullName,
      project,
      uri: cls.uri,
      offset: cls.offset,
      baseType: cls.baseTypes[0] ?? avaloniaBase,
      avaloniaBase,
      kind,
      properties: allOwn
        .filter((m) => m.kind === 'avaloniaProperty')
        .map((m) => ({ name: m.name, kind: m.propertyKind ?? 'styled', type: m.type, offset: m.offset })),
      hasRender: members.some((m) => m.kind === 'method' && m.name === 'Render' && m.isOverride),
      hasOnApplyTemplate: members.some((m) => m.kind === 'method' && m.name === 'OnApplyTemplate' && m.isOverride),
      needsArguments: constructors.length > 0 && !constructors.some((c) => (c.parameters ?? '').trim() === '' && c.isPublic),
      markupUri,
      themes: controlThemes,
      // Not missing when the control draws itself or reuses its base's theme (`StyleKeyOverride => typeof(Button)`).
      missingTheme:
        needsTheme(kind) &&
        controlThemes.length === 0 &&
        !markupUri &&
        !members.some(
          (m) => (m.kind === 'method' && m.name === 'Render' && m.isOverride) || (m.kind === 'property' && m.name === 'StyleKeyOverride'),
        ),
    };
  }

  /** ControlTheme/Style definitions by target type full name, with whether App.axaml includes them. */
  private async collectThemes(projects: readonly AvaloniaProject[]): Promise<Map<string, ControlTheme[]>> {
    const result = new Map<string, ControlTheme[]>();
    for (const project of projects) {
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, MARKUP_GLOB), EXCLUDE, 5000);
      const app = files.find((f) => isAppMarkup(path.posix.basename(f.path)));
      const appText = app ? await readText(app) : '';
      for (const file of files) {
        let text: string;
        try {
          text = await readText(file);
        } catch {
          continue;
        }
        if (!/ControlTheme|Selector=/.test(text)) {
          continue;
        }
        const relative = relativeUriPath(project.dirUri, file) ?? '';
        const inAppScope = file.toString() === app?.toString() || isIncludedBy(appText, relative);
        const root = parseAxamlRoot(text);
        const fileKind = root?.localName === 'Styles' ? 'styles' : 'resources';
        // Only plain Styles/ResourceDictionary files can be merged by URI; views scope their styles to
        // themselves and `x:Class` files are instantiated from code (`new TransparentStyles()`).
        const injectable = (root?.localName === 'Styles' || root?.localName === 'ResourceDictionary') && !root.xClass;
        const source = `avares://${project.assemblyName}/${relative}`;
        for (const definition of findThemeDefinitions(text)) {
          if (!definition.namespace) {
            continue;
          }
          const key = `${definition.namespace}.${definition.name}`;
          const list = result.get(key) ?? [];
          list.push({ uri: file, offset: definition.offset, kind: definition.kind, inAppScope, injectable, source, fileKind });
          result.set(key, list);
        }
      }
    }
    return result;
  }
}
