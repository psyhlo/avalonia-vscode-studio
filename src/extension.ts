import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { AXAML_LANGUAGE_ID, Commands, type CommandId } from './constants';
import { DevToolsHelper } from './devtools/diagnostics';
import { AutoTranslator } from './i18n/AutoTranslator';
import { ExtractStringCodeActionProvider } from './i18n/ExtractCodeActionProvider';
import { ExtractionService } from './i18n/ExtractionService';
import { LocalizationCommands, type CommandArgument } from './i18n/LocalizationCommands';
import { LocalizationService } from './i18n/LocalizationService';
import { toggleCodeBehind } from './navigation/codeBehind';
import { registerPendingCommands } from './pendingFeatures';
import { PreviewManager } from './preview/PreviewManager';
import { PreviewTargetResolver } from './preview/PreviewTargetResolver';
import { ProjectService } from './project/ProjectService';
import { ItemGenerator } from './scaffolding/ItemGenerator';
import { ProjectWizard } from './scaffolding/ProjectWizard';
import type { ItemKind } from './scaffolding/templates';
import { HomeViewProvider } from './ui/HomeViewProvider';
import { LocalizationTreeProvider, ProjectsTreeProvider } from './ui/trees';
import { DotnetCli } from './util/dotnet';
import { Logger } from './util/logger';
import { ProcessCancelledError } from './util/process';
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
  const extraction = new ExtractionService(localization, logger);
  const translator = new AutoTranslator(context.secrets, logger);
  context.subscriptions.push(logger, projects, startup, localization);

  const preview = new PreviewManager(context, new PreviewTargetResolver(projects, startup, dotnet), dotnet, localization, logger);
  const services: AvaloniaServices = { context, logger, projects, dotnet, startup, localization, extraction, preview };
  logger.info(`Avalonia Studio ${context.extension.packageJSON.version as string} activating.`);

  const register = (command: CommandId, handler: (...args: any[]) => unknown) => {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, async (...args: unknown[]) => {
        try {
          return await handler(...args);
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
  register(Commands.i18nAddLanguage, (arg?: CommandArgument) => i18n.addLanguage(arg));
  register(Commands.i18nExtractStringAtCursor, (uri?: vscode.Uri, offset?: number) => i18n.extractAtCursor(uri instanceof vscode.Uri ? uri : undefined, offset));
  register(Commands.i18nConfigureTranslation, () => i18n.configureTranslation());
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      [{ language: AXAML_LANGUAGE_ID, scheme: 'file' }, { language: 'csharp', scheme: 'file' }],
      new ExtractStringCodeActionProvider(),
      ExtractStringCodeActionProvider.metadata,
    ),
  );

  // Live preview
  context.subscriptions.push(preview);
  const previewDocument = async (arg: unknown) => {
    const uri = resourceOf(arg);
    return uri ? vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  };
  register(Commands.previewOpenToSide, async (arg?: unknown) => preview.open(await previewDocument(arg), vscode.ViewColumn.Beside));
  register(Commands.previewOpen, async (arg?: unknown) => preview.open(await previewDocument(arg), vscode.ViewColumn.Active));
  register(Commands.previewRefresh, () => preview.rebuild());

  // Language intelligence (schema generated from the Avalonia assemblies by tools/schema-gen)
  const schema = new AvaloniaSchema(JSON.parse(readFileSync(context.asAbsolutePath('data/avalonia-schema.json'), 'utf8')) as SchemaData);
  const index = new ProjectIndex(projects, logger);
  const analyzer = new AxamlAnalyzer(schema, index, projects, localization);
  const navigation = new AxamlNavigation(analyzer);
  const inlayHints = new LocalizationInlayHints(analyzer);
  const refactorings = new AxamlRefactoringCommands(analyzer, items);
  const axaml: vscode.DocumentSelector = [{ language: AXAML_LANGUAGE_ID, scheme: 'file' }];
  const csharp: vscode.DocumentSelector = [{ language: 'csharp', scheme: 'file' }];
  context.subscriptions.push(
    index,
    vscode.languages.registerCompletionItemProvider(axaml, new AxamlCompletionProvider(analyzer), ...AxamlCompletionProvider.triggerCharacters),
    vscode.languages.registerHoverProvider(axaml, navigation),
    vscode.languages.registerDefinitionProvider([...axaml, ...csharp], navigation),
    vscode.languages.registerColorProvider(axaml, new AxamlColorProvider(analyzer)),
    vscode.languages.registerInlayHintsProvider([...axaml, ...csharp], inlayHints),
    vscode.languages.registerCodeActionsProvider(axaml, new AxamlCodeActions(), AxamlCodeActions.metadata),
    localization.onDidChangeResources(() => inlayHints.refresh()),
  );
  register(Commands.wrapWith, (uri?: vscode.Uri, start?: number, end?: number, container?: string) =>
    refactorings.wrapWith(uri instanceof vscode.Uri ? uri : undefined, start, end, container),
  );
  register(Commands.extractUserControl, (uri?: vscode.Uri, start?: number, end?: number, name?: string) =>
    refactorings.extractUserControl(uri instanceof vscode.Uri ? uri : undefined, start, end, name),
  );
  register(Commands.generateViewModel, (uri?: unknown) => refactorings.generateViewModel(resourceOf(uri)));
  logger.info(`Loaded Avalonia ${schema.version} schema (${Object.keys(schema.data.types).length} types).`);

  // Sidebar
  const home = new HomeViewProvider(context.extensionUri, projects, startup, localization, logger);
  const projectsTree = new ProjectsTreeProvider(projects, startup);
  const localizationTree = new LocalizationTreeProvider(projects, localization);
  context.subscriptions.push(
    home,
    projectsTree,
    localizationTree,
    vscode.window.registerWebviewViewProvider(HomeViewProvider.viewId, home),
    vscode.window.registerTreeDataProvider(ProjectsTreeProvider.viewId, projectsTree),
    vscode.window.registerTreeDataProvider(LocalizationTreeProvider.viewId, localizationTree),
  );
  register(Commands.refreshViews, () => {
    home.refresh();
    projectsTree.refresh();
    localizationTree.refresh();
  });

  // Workspace
  register(Commands.configureFileNesting, () => configureFileNesting(context, logger, true));
  register(Commands.showOutput, () => logger.show(false));

  registerPendingCommands(context);

  // Background initialization: never block activation on workspace scanning.
  void startup.refresh();
  void configureFileNesting(context, logger, false).catch((error) => logger.error('Configuring file nesting failed', error));

  return services;
}

export function deactivate(): void {
  // All resources are disposed through context.subscriptions.
}
