// Shared identifiers. This module must stay free of `vscode` imports so it can be unit-tested.

export const AXAML_LANGUAGE_ID = 'axaml';

/** Avalonia markup files. `.xaml` is accepted by Avalonia too (ControlCatalog uses it throughout). */
export const MARKUP_GLOB = '**/*.{axaml,paml,xaml}';
/** Markup plus C# sources, for scanners that read both. */
export const MARKUP_AND_CSHARP_GLOB = '**/*.{axaml,paml,xaml,cs}';
/** `App.axaml` (or `App.xaml`) of an application project. */
export const APP_MARKUP_GLOB = '**/App.{axaml,paml,xaml}';

export function isMarkupPath(path: string): boolean {
  return /\.(axaml|paml|xaml)$/i.test(path);
}

/** True for markup declaring the Avalonia XML namespace (distinguishes Avalonia `.xaml` from WPF/MAUI). */
export function isAvaloniaMarkup(text: string): boolean {
  return /xmlns(?::[\w.-]+)?\s*=\s*["']https:\/\/github\.com\/avaloniaui["']/.test(text);
}

export function isAppMarkup(fileName: string): boolean {
  return /^App\.(axaml|paml|xaml)$/i.test(fileName);
}

export const CONFIG_SECTION = 'avalonia';
export const OUTPUT_CHANNEL_NAME = 'Avalonia';
export const TASK_TYPE = 'avalonia';

export const Commands = {
  previewOpenToSide: 'avalonia.preview.openToSide',
  previewOpen: 'avalonia.preview.open',
  previewRefresh: 'avalonia.preview.refresh',
  previewCleanRebuild: 'avalonia.preview.cleanRebuild',
  previewSelectCulture: 'avalonia.preview.selectCulture',

  i18nExtractStrings: 'avalonia.i18n.extractStrings',
  i18nExtractStringAtCursor: 'avalonia.i18n.extractStringAtCursor',
  i18nOpenTranslationManager: 'avalonia.i18n.openTranslationManager',
  i18nAddLanguage: 'avalonia.i18n.addLanguage',
  i18nConfigureTranslation: 'avalonia.i18n.configureTranslation',
  i18nScanActiveFile: 'avalonia.i18n.scanActiveFile',

  controlsPreview: 'avalonia.controls.preview',
  controlsInsert: 'avalonia.controls.insert',
  controlsGoToDefinition: 'avalonia.controls.goToDefinition',
  controlsGoToTheme: 'avalonia.controls.goToTheme',
  controlsRefresh: 'avalonia.controls.refresh',
  controlsReveal: 'avalonia.controls.reveal',

  openSettings: 'avalonia.settings.open',

  projectCreate: 'avalonia.project.create',
  itemNew: 'avalonia.item.new',
  itemNewWindow: 'avalonia.item.newWindow',
  itemNewUserControl: 'avalonia.item.newUserControl',
  itemNewTemplatedControl: 'avalonia.item.newTemplatedControl',
  itemNewResourceDictionary: 'avalonia.item.newResourceDictionary',
  itemNewStyles: 'avalonia.item.newStyles',

  toggleCodeBehind: 'avalonia.navigation.toggleCodeBehind',

  generateViewModel: 'avalonia.mvvm.generateViewModel',
  extractUserControl: 'avalonia.refactor.extractUserControl',
  wrapWith: 'avalonia.refactor.wrapWith',

  selectStartupProject: 'avalonia.build.selectStartupProject',
  selectTargetFramework: 'avalonia.build.selectTargetFramework',
  build: 'avalonia.build.build',
  run: 'avalonia.build.run',

  ensureDevTools: 'avalonia.devtools.ensureDiagnostics',
  configureFileNesting: 'avalonia.workspace.configureFileNesting',
  showOutput: 'avalonia.showOutput',
  refreshViews: 'avalonia.views.refresh',
} as const;

export type CommandId = (typeof Commands)[keyof typeof Commands];

export const ContextKeys = {
  hasAvaloniaProject: 'avalonia.hasAvaloniaProject',
  hasStartupProject: 'avalonia.hasStartupProject',
  previewActive: 'avalonia.previewActive',
  activeEditorIsControl: 'avalonia.activeEditorIsControl',
} as const;

export const StateKeys = {
  startupProject: 'avalonia.startupProject',
  targetFramework: 'avalonia.targetFramework',
  fileNestingApplied: 'avalonia.fileNesting.applied.v1',
} as const;

export const AVALONIA_TEMPLATES_PACKAGE = 'Avalonia.Templates';

/**
 * Commands contributed in package.json whose implementation lands in a later phase.
 * Each phase removes its entries from this table as it registers the real handlers,
 * so a declared command never fails with "command not found".
 */
export const PENDING_COMMANDS: ReadonlyMap<CommandId, string> = new Map<CommandId, string>([]);
