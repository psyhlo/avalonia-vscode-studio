import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { AXAML_LANGUAGE_ID, Commands, ContextKeys, isAvaloniaMarkup, isMarkupPath, type CommandId } from './constants';
import { DevToolsHelper } from './devtools/diagnostics';
import { AutoTranslator } from './i18n/AutoTranslator';
import { ExtractStringCodeActionProvider } from './i18n/ExtractCodeActionProvider';
import { ExtractionService } from './i18n/ExtractionService';
import { LocalizationCommands, type CommandArgument } from './i18n/LocalizationCommands';
import { LocalizationService } from './i18n/LocalizationService';
import { toggleCodeBehind } from './navigation/codeBehind';
import { PreviewManager } from './preview/PreviewManager';
import { PreviewTargetResolver } from './preview/PreviewTargetResolver';
import { ProjectService } from './project/ProjectService';
import { ItemGenerator } from './scaffolding/ItemGenerator';
import { ProjectWizard } from './scaffolding/ProjectWizard';
import type { ItemKind } from './scaffolding/templates';
import { CustomControlRegistry } from './controls/CustomControlRegistry';
import { ControlCenterSidebarProvider } from './ui/ControlCenterSidebarProvider';
import { CustomControlCommands, CustomControlsTreeProvider } from './ui/CustomControlsTreeProvider';
import { SettingsPanel } from './ui/SettingsPanel';
import type { SettingsTabId } from './ui/settingsProtocol';
import { StatusBarManager } from './ui/StatusBarManager';
import { LocalizationTreeProvider, ProjectsTreeProvider } from './ui/trees';
import { stopCompilerServer } from './util/buildServers';
import { config } from './util/config';
import { DotnetCli } from './util/dotnet';
import { Logger } from './util/logger';
import { ProcessCancelledError, terminateActiveProcesses } from './util/process';
import { AxamlAnalyzer } from './language/AxamlAnalyzer';
import { AxamlCompletionProvider } from './language/AxamlCompletionProvider';
import { AxamlCodeActions, AxamlColorProvider, AxamlRefactoringCommands, LocalizationInlayHints } from './language/AxamlEditorFeatures';
import { AxamlNavigation } from './language/AxamlNavigation';
import { ProjectIndex } from './language/ProjectIndex';
import { AvaloniaSchema, type SchemaData } from './language/schema';
import { configureFileNesting } from './workspace/fileNesting';
import { StartupProjectManager } from './workspace/StartupProjectManager';

/** Services shared by all features; later phases receive this object instead of constructing their own. */
export interface AvaloniaServices {
  readonly context: vscode.ExtensionContext;
  readonly logger: Logger;
  readonly projects: ProjectService;
  readonly dotnet: DotnetCli;
  readonly startup: StartupProjectManager;
  readonly localization: LocalizationService;
  readonly extraction: ExtractionService;
  readonly preview: PreviewManager;
  readonly registry: CustomControlRegistry;
}

/** Commands invoked from the explorer, tree views or code actions receive a URI or a tree node. */
function resourceOf(arg: unknown): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) {
    return arg;
  }
  const resourceUri = (arg as { resourceUri?: unknown } | undefined)?.resourceUri;
  return resourceUri instanceof vscode.Uri ? resourceUri : undefined;
}

export function activate(context: vscode.ExtensionContext): AvaloniaServices {
  const logger = new Logger();
  const projects = new ProjectService(logger);
  const dotnet = new DotnetCli(logger);
  const startup = new StartupProjectManager(context, projects, logger);
  const localization = new LocalizationService(projects, logger);
  const translator = new AutoTranslator(context.secrets, logger);
  context.subscriptions.push(logger, projects, startup, localization);
  logger.info(`Avalonia Studio ${context.extension.packageJSON.version as string} activating.`);

  // Shared language model: Avalonia schema (generated from the assemblies by tools/schema-gen), project index,
  // and the registry of custom C# controls that feeds the previewer, IntelliSense, i18n and the sidebar.
  const schema = new AvaloniaSchema(JSON.parse(readFileSync(context.asAbsolutePath('data/avalonia-schema.json'), 'utf8')) as SchemaData);
  const index = new ProjectIndex(projects, logger);
  const analyzer = new AxamlAnalyzer(schema, index, projects, localization);
  const registry = new CustomControlRegistry(projects, index, analyzer, logger);
  const extraction = new ExtractionService(localization, logger, registry);
  const resolver = new PreviewTargetResolver(projects, startup, dotnet);
  const preview = new PreviewManager(context, resolver, dotnet, localization, registry, logger);
  context.subscriptions.push(index, analyzer, registry, resolver, preview);
  logger.info(`Loaded Avalonia ${schema.version} schema (${Object.keys(schema.data.types).length} types).`);

  const services: AvaloniaServices = { context, logger, projects, dotnet, startup, localization, extraction, preview, registry };

  const register = (command: CommandId, handler: (...args: never[]) => unknown) => {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, async (...args: unknown[]) => {
        try {
          return await handler(...(args as never[]));
        } catch (error) {
          if (error instanceof ProcessCancelledError) {
            return undefined;
          }
          logger.error(`Command ${command} failed`, error);
          const message = error instanceof Error ? error.message : String(error);
          const show = 'Show Log';
          void vscode.window.showErrorMessage(`Avalonia: ${message}`, show).then((choice) => choice === show && logger.show(false));
          return undefined;
        }
      }),
    );
  };

  // Scaffolding
  const items = new ItemGenerator(projects, logger);
  const wizard = new ProjectWizard(dotnet, logger);
  const itemCommand = (kind: ItemKind | undefined) => (resource?: unknown) => items.createItem(kind, resourceOf(resource));
  register(Commands.projectCreate, () => wizard.run());
  register(Commands.itemNew, itemCommand(undefined));
  register(Commands.itemNewWindow, itemCommand('window'));
  register(Commands.itemNewUserControl, itemCommand('userControl'));
  register(Commands.itemNewTemplatedControl, itemCommand('templatedControl'));
  register(Commands.itemNewResourceDictionary, itemCommand('resourceDictionary'));
  register(Commands.itemNewStyles, itemCommand('styles'));

  // Navigation
  register(Commands.toggleCodeBehind, (resource?: unknown) => toggleCodeBehind(projects, resourceOf(resource)));

  // Build / run / DevTools
  const devTools = new DevToolsHelper(projects, startup, dotnet, logger);
  register(Commands.selectStartupProject, (resource?: unknown) => startup.selectProject(resourceOf(resource)));
  register(Commands.selectTargetFramework, () => startup.selectFramework());
  register(Commands.build, (resource?: unknown) => startup.build(resourceOf(resource)));
  register(Commands.run, (resource?: unknown) => startup.run(resourceOf(resource)));
  register(Commands.ensureDevTools, (resource?: unknown) => devTools.ensureDiagnostics(resourceOf(resource)));

  // Localization
  const i18n = new LocalizationCommands(context.extensionUri, projects, localization, extraction, translator, logger);
  register(Commands.i18nOpenTranslationManager, (arg?: CommandArgument) => i18n.openTranslationManager(arg));
  register(Commands.i18nExtractStrings, (arg?: CommandArgument) => i18n.extractStrings(arg));
  register(Commands.i18nScanActiveFile, () => {
    const uri = vscode.window.activeTextEditor?.document.uri;
    if (!uri || !(isMarkupPath(uri.path) || /\.cs$/i.test(uri.path))) {
      void vscode.window.showInformationMessage('Open an .axaml or .cs file to scan it for hard-coded strings.');
      return undefined;
    }
    return i18n.extractStrings(uri);
  });
  register(Commands.i18nAddLanguage, (arg?: CommandArgument) => i18n.addLanguage(arg));
  register(Commands.i18nExtractStringAtCursor, (uri?: vscode.Uri, offset?: number) =>
    i18n.extractAtCursor(uri instanceof vscode.Uri ? uri : undefined, offset),
  );
  register(Commands.i18nConfigureTranslation, () => i18n.configureTranslation());
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      [
        { language: AXAML_LANGUAGE_ID, scheme: 'file' },
        { language: 'csharp', scheme: 'file' },
      ],
      new ExtractStringCodeActionProvider(),
      ExtractStringCodeActionProvider.metadata,
    ),
  );

  // Live preview
  const previewDocument = async (arg: unknown) => {
    const uri = resourceOf(arg);
    return uri ? vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  };
  register(Commands.previewOpenToSide, async (arg?: unknown) => preview.open(await previewDocument(arg), vscode.ViewColumn.Beside));
  register(Commands.previewOpen, async (arg?: unknown) => preview.open(await previewDocument(arg), vscode.ViewColumn.Active));
  register(Commands.previewRefresh, () => preview.rebuild());
  register(Commands.previewCleanRebuild, () => preview.cleanRebuild());

  // Custom controls
  const controlsTree = new CustomControlsTreeProvider(registry);
  const controlCommands = new CustomControlCommands(registry);
  register(Commands.controlsPreview, async (arg?: unknown) => {
    const control = await controlCommands.resolve(arg);
    return control ? preview.openControl(control) : undefined;
  });
  register(Commands.controlsInsert, (arg?: unknown) => controlCommands.insert(arg));
  register(Commands.controlsGoToDefinition, (arg?: unknown) => controlCommands.goToDefinition(arg));
  register(Commands.controlsGoToTheme, (arg?: unknown) => controlCommands.goToTheme(arg));
  register(Commands.controlsRefresh, () => controlsTree.refresh());
  register(Commands.controlsReveal, (uri: vscode.Uri, offset: number) => controlCommands.reveal(uri, offset));
  // Editor title buttons for C# files that declare a custom control.
  let controlContextSeq = 0;
  const updateControlContext = async (editor: vscode.TextEditor | undefined) => {
    const seq = ++controlContextSeq;
    try {
      const isControl = editor?.document.languageId === 'csharp' && (await registry.inFile(editor.document.uri)).length > 0;
      if (seq === controlContextSeq) {
        await vscode.commands.executeCommand('setContext', ContextKeys.activeEditorIsControl, isControl);
      }
    } catch (error) {
      logger.trace(`Updating control context failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => void updateControlContext(editor)),
    registry.onDidChange(() => void updateControlContext(vscode.window.activeTextEditor)),
  );

  // Language intelligence
  const navigation = new AxamlNavigation(analyzer);
  const inlayHints = new LocalizationInlayHints(analyzer);
  const refactorings = new AxamlRefactoringCommands(analyzer, items);
  const axaml: vscode.DocumentSelector = [{ language: AXAML_LANGUAGE_ID, scheme: 'file' }];
  const csharp: vscode.DocumentSelector = [{ language: 'csharp', scheme: 'file' }];
  context.subscriptions.push(
    inlayHints,
    vscode.languages.registerCompletionItemProvider(
      axaml,
      new AxamlCompletionProvider(analyzer),
      ...AxamlCompletionProvider.triggerCharacters,
    ),
    vscode.languages.registerHoverProvider(axaml, navigation),
    vscode.languages.registerDefinitionProvider([...axaml, ...csharp], navigation),
    vscode.languages.registerColorProvider(axaml, new AxamlColorProvider(analyzer)),
    vscode.languages.registerInlayHintsProvider([...axaml, ...csharp], inlayHints),
    vscode.languages.registerCodeActionsProvider(axaml, new AxamlCodeActions(), AxamlCodeActions.metadata),
    localization.onDidChangeResources(() => inlayHints.refresh()),
  );
  // Avalonia also compiles `.xaml`, which VS Code opens as XML; switch the ones in the Avalonia namespace.
  const adoptXaml = (document: vscode.TextDocument) => {
    if (document.languageId !== AXAML_LANGUAGE_ID && document.uri.scheme === 'file' && /\.xaml$/i.test(document.uri.path)) {
      const head = document.getText(new vscode.Range(0, 0, Math.min(document.lineCount, 40), 0));
      if (isAvaloniaMarkup(head)) {
        void Promise.resolve(vscode.languages.setTextDocumentLanguage(document, AXAML_LANGUAGE_ID)).catch(() => undefined);
      }
    }
  };
  vscode.workspace.textDocuments.forEach(adoptXaml);
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(adoptXaml));
  register(Commands.wrapWith, (uri?: vscode.Uri, start?: number, end?: number, container?: string) =>
    refactorings.wrapWith(uri instanceof vscode.Uri ? uri : undefined, start, end, container),
  );
  register(Commands.extractUserControl, (uri?: vscode.Uri, start?: number, end?: number, name?: string) =>
    refactorings.extractUserControl(uri instanceof vscode.Uri ? uri : undefined, start, end, name),
  );
  register(Commands.generateViewModel, (uri?: unknown) => refactorings.generateViewModel(resourceOf(uri)));

  // Control Center sidebar, settings and status bar
  const home = new ControlCenterSidebarProvider(context.extensionUri, projects, startup, localization, preview, logger);
  const projectsTree = new ProjectsTreeProvider(projects, startup);
  const localizationTree = new LocalizationTreeProvider(projects, localization);
  const statusBar = new StatusBarManager(preview, localization);
  context.subscriptions.push(
    home,
    controlsTree,
    projectsTree,
    localizationTree,
    statusBar,
    vscode.window.registerWebviewViewProvider(ControlCenterSidebarProvider.viewId, home),
    vscode.window.registerTreeDataProvider(CustomControlsTreeProvider.viewId, controlsTree),
    vscode.window.registerTreeDataProvider(ProjectsTreeProvider.viewId, projectsTree),
    vscode.window.registerTreeDataProvider(LocalizationTreeProvider.viewId, localizationTree),
  );
  register(Commands.refreshViews, () => {
    home.refresh();
    controlsTree.refresh();
    projectsTree.refresh();
    localizationTree.refresh();
  });
  register(Commands.openSettings, (tab?: unknown) =>
    SettingsPanel.show(
      context.extensionUri,
      context.extension.packageJSON as Record<string, unknown>,
      logger,
      typeof tab === 'string' ? (tab as SettingsTabId) : undefined,
    ),
  );
  register(Commands.previewSelectCulture, () => statusBar.selectCulture());

  // Workspace
  register(Commands.configureFileNesting, () => configureFileNesting(context, logger, true));
  register(Commands.showOutput, () => logger.show(false));

  // Background initialization: never block activation on workspace scanning.
  const updateVisibility = async () => {
    try {
      await statusBar.setVisible((await projects.findAllProjects({ avaloniaOnly: true })).length > 0);
    } catch (error) {
      logger.error('Updating status bar visibility failed', error);
    }
  };
  void startup.refresh().then(updateVisibility);
  context.subscriptions.push(projects.onDidChangeProjects(() => void updateVisibility()));
  void updateControlContext(vscode.window.activeTextEditor);
  void configureFileNesting(context, logger, false).catch((error) => logger.error('Configuring file nesting failed', error));

  return services;
}

export function deactivate(): void {
  // Everything else is disposed through context.subscriptions (the designer process is killed there).
  terminateActiveProcesses();
  if (config.section().get<boolean>('build.stopCompilerServerOnExit', true)) {
    stopCompilerServer(config.dotnetPath());
  }
}
