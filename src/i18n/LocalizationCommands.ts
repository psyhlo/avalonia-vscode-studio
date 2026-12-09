import * as vscode from 'vscode';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { displayPath } from '../util/workspace';
import type { AutoTranslator } from './AutoTranslator';
import type { ExtractionService } from './ExtractionService';
import { isValidKey } from './keys';
import type { LocalizationService, LocalizationSet } from './LocalizationService';
import type { StudioFilter } from './protocol';
import { isExtractable } from './refactor';
import { TranslationStudioPanel } from './TranslationStudioPanel';
import type { LocalizationFormat } from './types';

/** Arguments the localization commands accept from the explorer, tree views, code actions and the Home view. */
export type CommandArgument =
  vscode.Uri | { resourceUri?: vscode.Uri } | { project?: vscode.Uri; culture?: string; filter?: StudioFilter } | undefined;

function uriOf(arg: CommandArgument): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) {
    return arg;
  }
  if (arg && 'resourceUri' in arg && arg.resourceUri instanceof vscode.Uri) {
    return arg.resourceUri;
  }
  if (arg && 'project' in arg && arg.project instanceof vscode.Uri) {
    return arg.project;
  }
  return undefined;
}

export class LocalizationCommands {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly projects: ProjectService,
    private readonly localization: LocalizationService,
    private readonly extraction: ExtractionService,
    private readonly translator: AutoTranslator,
    private readonly logger: Logger,
  ) {}

  private get services() {
    return { localization: this.localization, extraction: this.extraction, translator: this.translator, logger: this.logger };
  }

  /** Project for a command: from the argument, the active editor, the only project, or a picker. */
  private async resolveProject(arg: CommandArgument): Promise<AvaloniaProject | undefined> {
    const uri = uriOf(arg) ?? vscode.window.activeTextEditor?.document.uri;
    if (uri) {
      const project = await this.projects.findProjectForUri(uri);
      if (project?.isAvalonia) {
        return project;
      }
    }
    const sets = await this.localization.resolveAll();
    if (sets.length <= 1) {
      if (sets.length === 0) {
        void vscode.window.showInformationMessage('No Avalonia projects were found in this workspace.');
      }
      return sets[0]?.project;
    }
    const picked = await vscode.window.showQuickPick(
      sets.map((set) => ({
        label: set.project.name,
        description: set.initialized ? `${set.format} · ${set.files.length} language(s)` : 'not localized',
        detail: displayPath(set.project.uri),
        project: set.project,
      })),
      { title: 'Select an Avalonia project' },
    );
    return picked?.project;
  }

  async openTranslationManager(arg?: CommandArgument): Promise<void> {
    const project = await this.resolveProject(arg);
    const options = arg && !(arg instanceof vscode.Uri) && 'culture' in arg ? arg : {};
    await TranslationStudioPanel.show(this.extensionUri, this.services, {
      project: project?.uri,
      tab: 'translations',
      culture: options.culture,
      filter: options.filter,
    });
  }

  /** Opens the Extract tab, scanning the given file/folder or the whole project. */
  async extractStrings(arg?: CommandArgument): Promise<void> {
    const project = await this.resolveProject(arg);
    if (!project) {
      return;
    }
    const uri = uriOf(arg);
    const scope = uri && !uri.path.toLowerCase().endsWith('.csproj') ? uri : undefined;
    await TranslationStudioPanel.show(this.extensionUri, this.services, { project: project.uri, tab: 'extract', scanScope: scope });
  }

  async addLanguage(arg?: CommandArgument): Promise<void> {
    const project = await this.resolveProject(arg);
    if (!project) {
      return;
    }
    const panel = await TranslationStudioPanel.show(this.extensionUri, this.services, { project: project.uri, tab: 'translations' });
    await panel.addLanguage();
  }

  /** Quick-fix flow: extract the literal at `offset` (or the cursor) after confirming its key. */
  async extractAtCursor(uriArg?: vscode.Uri, offsetArg?: number): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const uri = uriArg ?? editor?.document.uri;
    if (!uri) {
      return;
    }
    const document = await vscode.workspace.openTextDocument(uri);
    const offset =
      offsetArg ?? (editor && editor.document.uri.toString() === uri.toString() ? document.offsetAt(editor.selection.active) : 0);

    const project = await this.projects.findProjectForUri(uri);
    if (!project?.isAvalonia) {
      void vscode.window.showWarningMessage('This file does not belong to an Avalonia project.');
      return;
    }
    let set = await this.localization.resolve(project);
    const items = await this.extraction.scan(set, uri);
    const item = items.find((i) => offset >= i.source.candidate.start && offset <= i.source.candidate.end);
    if (!item) {
      void vscode.window.showInformationMessage('No localizable string at the cursor.');
      return;
    }

    let supported = item.supported;
    if (!set.initialized) {
      const format = await this.pickFormat(project);
      if (!format) {
        return;
      }
      set = await this.localization.initialize(set, format);
      supported = item.source.language === 'axaml' || isExtractable(item.source.candidate, set.format);
    }
    if (!supported) {
      void vscode.window.showWarningMessage(
        item.note ?? 'Attribute arguments must be constants; switch to the resx format to localize them.',
      );
      return;
    }

    const table = await this.localization.load(set);
    const key = await vscode.window.showInputBox({
      title: `Extract "${item.value.length > 40 ? `${item.value.slice(0, 40)}…` : item.value}"`,
      prompt: `Resource key in ${set.baseName}.${set.format}`,
      value: item.key,
      valueSelection: [0, item.key.length],
      validateInput: (value) => {
        const trimmed = value.trim();
        if (!isValidKey(trimmed)) {
          return 'Use letters, digits and underscores; do not start with a digit.';
        }
        const existing = table.entries.get(trimmed)?.values.get('');
        if (existing !== undefined && existing !== item.value) {
          return `'${trimmed}' already exists with the text "${existing}".`;
        }
        return undefined;
      },
    });
    if (!key) {
      return;
    }
    const result = await this.extraction.apply(set, [{ ...item, supported }], new Map([[item.id, key.trim()]]));
    if (result.skippedFiles.length > 0) {
      void vscode.window.showWarningMessage('The file changed while extracting; nothing was replaced. Try again.');
      return;
    }
    void vscode.window.setStatusBarMessage(`$(check) Extracted to ${set.baseName}.${set.format} as ${key.trim()}`, 4000);
  }

  private async pickFormat(project: AvaloniaProject): Promise<LocalizationFormat | undefined> {
    const preferred = config.i18nFormat(project.uri);
    const options = [
      { label: '.resx resources', description: '{x:Static lang:Strings.Key} · strongly typed', format: 'resx' as const },
      { label: 'AXAML dictionaries', description: '{DynamicResource Key} · switch language at runtime', format: 'axaml' as const },
    ].sort((a) => (a.format === preferred ? -1 : 1));
    const picked = await vscode.window.showQuickPick(options, {
      title: `Set up localization for ${project.name}`,
      placeHolder: 'How should translated strings be stored?',
    });
    return picked?.format;
  }

  async configureTranslation(): Promise<void> {
    if (await this.translator.configure()) {
      void vscode.window.showInformationMessage(
        'Avalonia: auto-translate is configured. Use the ✨ button in a language column of the Translation Studio.',
      );
    }
  }

  /** Current localization set of a project (used by the sidebar). */
  resolveSet(project: AvaloniaProject): Promise<LocalizationSet> {
    return this.localization.resolve(project);
  }
}
