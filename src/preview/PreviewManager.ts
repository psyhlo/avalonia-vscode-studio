import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AXAML_LANGUAGE_ID, ContextKeys } from '../constants';
import type { CustomControl, CustomControlRegistry } from '../controls/CustomControlRegistry';
import { AVALONIA_XMLNS } from '../language/AxamlAnalyzer';
import { parseAxamlRoot } from '../xaml/xmlText';
import type { LocalizationService } from '../i18n/LocalizationService';
import { webviewHtml, webviewRoots } from '../ui/webviewHtml';
import { config } from '../util/config';
import type { DotnetCli } from '../util/dotnet';
import type { Logger } from '../util/logger';
import { ProcessCancelledError } from '../util/process';
import { displayPath, exists, readText, relativeUriPath } from '../util/workspace';
import { lineColumnAt } from '../xaml/xmlTokenizer';
import { InputModifier, MouseButton, pointerMoved, pointerPressed, pointerReleased, scroll, textInput, type FrameData } from './designerProtocol';
import { DesignerSession } from './DesignerSession';
import { applySandbox, controlsMentioned, elementFullName, isolatedControlXaml, usedTypes, type ResourceIncludeRef } from './DesignTimeSandbox';
import {
  DEVICE_PRESETS,
  type HostStatus,
  type HostToPreview,
  type PreviewModifier,
  type PreviewProblem,
  type PreviewSettings,
  type PreviewStatus,
  type PreviewToHost,
  type ThemeFamily,
  type WireframeItem,
} from './previewProtocol';
import { parseBuildErrors, xamlProjectPath, type BuildError } from './previewTargets';
import { PreviewSetupError, type PreviewTarget, type PreviewTargetResolver } from './PreviewTargetResolver';
import { remap, shadowCopy, shadowDirectoryFor } from './shadowCopy';
import { transformForPreview, type PreviewTheme } from './xamlTransforms';

const SETTINGS_KEY = 'avalonia.preview.settings';
const UPDATE_DELAY_MS = 250;
const AUTO_BUILD_DELAY_MS = 800;
/** How long to wait for the webview to acknowledge a frame before sending the next one anyway. */
const FRAME_ACK_TIMEOUT_MS = 1500;
const MAX_WIREFRAME_RETRIES = 4;

const MODIFIERS: Record<PreviewModifier, InputModifier> = {
  alt: InputModifier.Alt,
  control: InputModifier.Control,
  shift: InputModifier.Shift,
  meta: InputModifier.Windows,
};

export type PreviewStateChange =
  | { readonly kind: 'status'; readonly status: PreviewStatus; readonly message?: string }
  | { readonly kind: 'problem'; readonly problem: PreviewProblem | undefined }
  | { readonly kind: 'frame'; readonly width: number; readonly height: number; readonly frame: FrameData }
  | { readonly kind: 'wireframes'; readonly items: readonly WireframeItem[] };

/** What the preview shows: an AXAML document, or a C# control rendered in a generated host. */
type PreviewSource = { readonly kind: 'document'; readonly document: vscode.TextDocument } | { readonly kind: 'control'; readonly control: CustomControl };

function isPreviewable(document: vscode.TextDocument | undefined): document is vscode.TextDocument {
  return !!document && document.uri.scheme === 'file' && (document.languageId === AXAML_LANGUAGE_ID || /\.(axaml|xaml|paml)$/i.test(document.uri.path));
}

function sourceUri(source: PreviewSource): vscode.Uri {
  return source.kind === 'document' ? source.document.uri : source.control.uri;
}

/**
 * The live AXAML preview. One webview panel follows the active AXAML editor (or shows a C# control in
 * isolation), backed by one designer host per executable project. XAML edits are sent live; C# changes
 * trigger a background build (the designer runs from a shadow copy, so the old preview stays up meanwhile).
 * Custom controls that cannot be created are replaced by wireframes instead of failing the whole preview.
 */
export class PreviewManager implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private source: PreviewSource | undefined;
  private session: DesignerSession | undefined;
  private target: PreviewTarget | undefined;
  private starting: Promise<void> | undefined;
  private updateTimer: NodeJS.Timeout | undefined;
  private autoBuildTimer: NodeJS.Timeout | undefined;
  private pendingFrame: FrameData | undefined;
  private frameInFlight = false;
  private frameWatchdog: NodeJS.Timeout | undefined;
  private devicePixelRatio = 1;
  private settings: PreviewSettings;
  private translations: Map<string, string> | undefined;
  private resourceClass = 'Strings';
  private assemblyPath: string | undefined;
  private stale = false;
  private building = false;
  /** Custom controls rendered as wireframes, with the reason (build errors, runtime failures). */
  private broken = new Map<string, string>();
  private retries = 0;
  /** The previewed XAML before sandboxing: which custom controls the user's markup references. */
  private lastXaml: string | undefined;
  private themeNotice: string | undefined;
  private hostStatus: HostStatus = 'idle';
  private hostMessage: string | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private panelDisposables: vscode.Disposable[] = [];
  private buildCancellation: vscode.CancellationTokenSource | undefined;
  private generation = 0;
  private xamlSequence = 0;
  private disposed = false;
  private readonly stateEmitter = new vscode.EventEmitter<PreviewStateChange>();
  private readonly hostStatusEmitter = new vscode.EventEmitter<{ status: HostStatus; message?: string }>();
  private readonly settingsEmitter = new vscode.EventEmitter<PreviewSettings>();

  /** Status, problem and frame notifications (used by tests and diagnostics). */
  readonly onDidChangeState = this.stateEmitter.event;
  /** Idle / compiling / ready / error, for the sidebar and status bar. */
  readonly onDidChangeHostStatus = this.hostStatusEmitter.event;
  readonly onDidChangeSettings = this.settingsEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly resolver: PreviewTargetResolver,
    private readonly dotnet: DotnetCli,
    private readonly localization: LocalizationService,
    private readonly registry: CustomControlRegistry,
    private readonly logger: Logger,
  ) {
    const section = config.section();
    const initialDevice = section.get<string>('preview.defaultDevice', 'fit');
    this.settings = context.workspaceState.get<PreviewSettings>(SETTINGS_KEY) ?? {
      theme: section.get<PreviewTheme>('preview.defaultTheme', 'Default'),
      themeFamily: section.get<ThemeFamily>('preview.themeFamily', 'Fluent'),
      culture: section.get<string>('preview.defaultCulture', ''),
      device: DEVICE_PRESETS.some((d) => d.id === initialDevice) ? initialDevice : 'design',
      inspector: false,
    };

    this.disposables.push(
      this.stateEmitter,
      this.hostStatusEmitter,
      this.settingsEmitter,
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (isPreviewable(editor?.document)) {
          if (this.panel) {
            void this.show({ kind: 'document', document: editor!.document }, false).catch((error) => this.logger.error('Preview switch failed', error));
          } else if (config.section().get<boolean>('preview.autoOpen', false)) {
            void this.open(editor!.document, vscode.ViewColumn.Beside).catch((error) => this.logger.error('Preview auto-open failed', error));
          }
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (this.source?.kind === 'document' && event.document.uri.toString() === this.source.document.uri.toString()) {
          this.scheduleUpdate();
        }
      }),
      vscode.workspace.onDidSaveTextDocument((document) => this.onSaved(document)),
      localization.onDidChangeResources(() => {
        this.translations = undefined;
        if (this.settings.culture) {
          this.scheduleUpdate();
        }
      }),
      // Theme files and controls changed: re-render with the new sandbox.
      registry.onDidChange(() => this.scheduleUpdate()),
    );
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopSession();
    vscode.Disposable.from(...this.panelDisposables).dispose();
    this.panelDisposables = [];
    this.panel?.dispose();
    vscode.Disposable.from(...this.disposables).dispose();
  }

  private shadowRoot(): string {
    return path.join(this.context.globalStorageUri.fsPath, 'preview-shadow');
  }

  get currentSettings(): PreviewSettings {
    return this.settings;
  }

  get status(): { status: HostStatus; message?: string } {
    return { status: this.hostStatus, message: this.hostMessage };
  }

  // -------------------------------------------------------------------------------------------
  // Commands

  async open(document: vscode.TextDocument | undefined, column: vscode.ViewColumn): Promise<void> {
    const target = document ?? vscode.window.activeTextEditor?.document;
    if (target && target.languageId === 'csharp') {
      // A C# file: preview the custom control it declares.
      const controls = await this.registry.inFile(target.uri);
      if (controls.length > 0) {
        const control =
          controls.length === 1
            ? controls[0]
            : (await vscode.window.showQuickPick(controls.map((c) => ({ label: c.name, description: c.baseType, control: c })), { title: 'Preview which control?' }))?.control;
        if (control) {
          await this.openControl(control, column);
        }
        return;
      }
    }
    if (!isPreviewable(target)) {
      void vscode.window.showInformationMessage('Open an .axaml file, or a C# file declaring a custom control, to preview it.');
      return;
    }
    this.ensurePanel(column);
    await this.show({ kind: 'document', document: target }, true);
  }

  /** Previews a C# control on its own (its markup file for UserControls and Windows). */
  async openControl(control: CustomControl, column: vscode.ViewColumn = vscode.ViewColumn.Beside): Promise<void> {
    if (control.markupUri) {
      await this.open(await vscode.workspace.openTextDocument(control.markupUri), column);
      return;
    }
    if (control.kind === 'window') {
      void vscode.window.showInformationMessage(`${control.name} is a Window without AXAML; it cannot be hosted inside another element.`);
      return;
    }
    this.ensurePanel(column);
    await this.show({ kind: 'control', control }, true);
  }

  async rebuild(): Promise<void> {
    if (!this.source) {
      return;
    }
    const previous = this.stopSession();
    await previous?.disposeAndWait();
    this.target = undefined;
    this.broken.clear();
    await this.ensureSession(true);
  }

  /** Stops the host, deletes its shadow copy and rebuilds without incremental state. */
  async cleanRebuild(): Promise<void> {
    if (!this.source) {
      void vscode.window.showInformationMessage('Open the preview first (there is no preview host running).');
      return;
    }
    const previousTarget = this.target;
    const previous = this.stopSession();
    await previous?.disposeAndWait();
    if (previousTarget) {
      await fs.rm(shadowDirectoryFor(path.dirname(previousTarget.targetPath), this.shadowRoot()), { recursive: true, force: true }).catch(() => undefined);
    }
    this.target = undefined;
    this.broken.clear();
    await this.ensureSession(true, true);
  }

  /** Applies preview settings as if chosen in the toolbar (also used by the sidebar and status bar). */
  async applySettings(settings: PreviewSettings): Promise<void> {
    await this.handle({ type: 'settings', settings });
  }

  // -------------------------------------------------------------------------------------------
  // Panel

  private ensurePanel(column: vscode.ViewColumn): void {
    if (this.panel) {
      this.panel.reveal(column, true);
      return;
    }
    const panel = vscode.window.createWebviewPanel('avalonia.preview', 'Avalonia Preview', { viewColumn: column, preserveFocus: true }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: webviewRoots(this.context.extensionUri),
    });
    panel.iconPath = {
      light: vscode.Uri.joinPath(this.context.extensionUri, 'media', 'avalonia-light.svg'),
      dark: vscode.Uri.joinPath(this.context.extensionUri, 'media', 'avalonia-dark.svg'),
    };
    panel.webview.html = webviewHtml(panel.webview, this.context.extensionUri, 'preview', 'Avalonia Preview');
    vscode.Disposable.from(...this.panelDisposables).dispose();
    this.panelDisposables = [
      panel.webview.onDidReceiveMessage((message: PreviewToHost) => {
        void this.handle(message).catch((error) => this.logger.error('Preview message handling failed', error));
      }),
      panel.onDidChangeViewState((event) => void vscode.commands.executeCommand('setContext', ContextKeys.previewActive, event.webviewPanel.active)),
      panel.onDidDispose(() => {
        vscode.Disposable.from(...this.panelDisposables).dispose();
        this.panelDisposables = [];
        this.panel = undefined;
        this.source = undefined;
        this.stopSession();
        this.setHostStatus('idle');
        void vscode.commands.executeCommand('setContext', ContextKeys.previewActive, false);
      }),
    ];
    this.panel = panel;
    void vscode.commands.executeCommand('setContext', ContextKeys.previewActive, true);
  }

  private post(message: HostToPreview): void {
    if (!this.disposed) {
      void this.panel?.webview.postMessage(message);
    }
  }

  private setStatus(status: PreviewStatus, message?: string): void {
    this.post({ type: 'status', status, message });
    this.stateEmitter.fire({ kind: 'status', status, message });
    const host: HostStatus =
      status === 'building' ? 'compiling' : status === 'error' ? 'error' : status === 'ready' || status === 'stale' ? 'ready' : this.hostStatus;
    this.setHostStatus(host, message);
  }

  private setHostStatus(status: HostStatus, message?: string): void {
    if (status !== this.hostStatus || message !== this.hostMessage) {
      this.hostStatus = status;
      this.hostMessage = message;
      this.hostStatusEmitter.fire({ status, message });
    }
  }

  private problem(problem: PreviewProblem | undefined): void {
    this.post({ type: 'problem', problem });
    this.stateEmitter.fire({ kind: 'problem', problem });
  }

  private reportUntrusted(): void {
    this.problem({
      kind: 'setup',
      title: 'Workspace not trusted',
      message: 'The previewer runs your application code, so it needs a trusted workspace.',
      action: 'trust',
    });
    this.setStatus('error');
  }

  /** Switches the preview to `source`, restarting the host only when the host project changes. */
  private async show(source: PreviewSource, force: boolean): Promise<void> {
    const sameSource = this.source && sourceUri(this.source).toString() === sourceUri(source).toString() && this.source.kind === source.kind;
    if (!force && sameSource) {
      return;
    }
    this.logger.trace(`Preview: show ${sourceUri(source).fsPath}${force ? ' (forced)' : ''}`);
    this.source = source;
    this.translations = undefined;
    this.retries = 0;
    if (this.panel) {
      this.panel.title = source.kind === 'document' ? `Preview ${path.posix.basename(source.document.uri.path)}` : `Preview ${source.control.name}`;
    }
    if (!vscode.workspace.isTrusted) {
      await this.sendConfig();
      this.reportUntrusted();
      return;
    }
    try {
      const { host } = await this.resolver.findHost(sourceUri(source));
      if (this.disposed || this.source !== source) {
        return;
      }
      if (this.target && this.target.host.uri.toString() !== host.uri.toString()) {
        this.stopSession();
        this.target = undefined;
        this.broken.clear();
      }
    } catch (error) {
      if (this.source === source) {
        this.reportSetupError(error);
      }
      return;
    }
    await this.sendConfig();
    if (this.disposed || this.source !== source) {
      return;
    }
    this.logger.trace(`Preview: ${this.session?.isRunning ? 'updating the running host' : this.starting ? 'waiting for the host that is starting' : 'starting a host'}`);
    await this.ensureSession(false);
  }

  private async sendConfig(): Promise<void> {
    const source = this.source;
    if (!source) {
      return;
    }
    const file = source.kind === 'document' ? displayPath(source.document.uri) : `${source.control.name} (${displayPath(source.control.uri)})`;
    let cultures: { value: string; label: string }[] = [{ value: '', label: 'Default language' }];
    if (!vscode.workspace.isTrusted) {
      this.post({ type: 'config', file, project: '', cultures, settings: this.settings });
      return;
    }
    try {
      const { owner, host } = await this.resolver.findHost(sourceUri(source));
      if (this.disposed || this.source !== source) {
        return;
      }
      const set = await this.localization.resolve(owner);
      if (set.initialized) {
        cultures = set.files.map((f) => ({ value: f.culture, label: f.culture === '' ? `${set.defaultCulture} (default)` : f.culture }));
      }
      this.post({
        type: 'config',
        file,
        project: owner.name,
        host: host.uri.toString() !== owner.uri.toString() ? host.name : undefined,
        cultures,
        settings: this.settings,
        simpleAvailable: owner.packages.has('avalonia.themes.simple') || host.packages.has('avalonia.themes.simple'),
      });
    } catch {
      this.post({ type: 'config', file, project: '', cultures, settings: this.settings });
    }
  }

  // -------------------------------------------------------------------------------------------
  // Session lifecycle

  private ensureSession(forceBuild: boolean, noIncremental = false): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    if (this.session?.isRunning && !forceBuild) {
      void this.sendXaml().catch((error) => this.logger.error('Preview update failed', error));
      return Promise.resolve();
    }
    if (this.starting && !forceBuild) {
      return this.starting;
    }
    const gen = ++this.generation;
    const promise = this.startSession(gen, forceBuild, noIncremental).finally(() => {
      if (this.starting === promise) {
        this.starting = undefined;
      }
    });
    this.starting = promise;
    return promise;
  }

  private async startSession(gen: number, forceBuild: boolean, noIncremental = false): Promise<void> {
    const source = this.source;
    if (!source || this.disposed || gen !== this.generation) {
      return;
    }
    if (!vscode.workspace.isTrusted) {
      this.reportUntrusted();
      return;
    }
    this.problem(undefined);
    try {
      this.setStatus('resolving', 'Evaluating project…');
      const target = await this.resolver.resolve(sourceUri(source));
      if (this.disposed || gen !== this.generation) {
        return;
      }
      this.target = target;

      const stale = forceBuild || (await this.resolver.isStale(target));
      if (this.disposed || gen !== this.generation) {
        return;
      }
      if (stale) {
        if (!forceBuild && !config.section().get<boolean>('preview.buildBeforePreview', true)) {
          this.stale = true;
        } else if (!(await this.build(target, noIncremental)) && !(await exists(vscode.Uri.file(target.targetPath)))) {
          return;
        }
      }
      if (this.disposed || gen !== this.generation) {
        return;
      }
      await this.launch(target, gen);
    } catch (error) {
      if (this.disposed || gen !== this.generation) {
        return;
      }
      if (error instanceof ProcessCancelledError) {
        this.setStatus('error', 'Build cancelled.');
        return;
      }
      this.reportSetupError(error);
    }
  }

  /** Starts a designer host from a fresh shadow copy of the host project's output. */
  private async launch(target: PreviewTarget, gen: number): Promise<void> {
    if (this.disposed || gen !== this.generation) {
      return;
    }
    this.setStatus('starting', `Starting previewer (${target.host.name}, ${target.framework})…`);
    const outputDir = path.dirname(target.targetPath);
    const shadowDir = shadowDirectoryFor(outputDir, this.shadowRoot());
    // The previous host must exit (releasing its locks on the shadow copy) before the copy is refreshed.
    const previous = this.session;
    this.session = undefined;
    await previous?.disposeAndWait();
    if (this.disposed || gen !== this.generation) {
      return;
    }
    const copied = await shadowCopy(outputDir, shadowDir);
    if (this.disposed || gen !== this.generation) {
      return;
    }
    this.logger.trace(`Preview shadow copy: ${copied} file(s) updated in ${shadowDir}`);
    if (!(await fs.stat(path.join(shadowDir, 'Avalonia.Base.dll')).catch(() => undefined))) {
      // Not fatal: the designer can still resolve Avalonia from the NuGet folders below.
      this.logger.warn(
        `Avalonia.Base.dll is not in the build output of ${target.host.name} (${outputDir}); resolving Avalonia from NuGet folders: ${target.packageFolders.join(', ') || 'none found'}.`,
      );
    }
    const session = new DesignerSession({
      dotnetPath: config.dotnetPath(),
      hostAppPath: target.hostAppPath,
      runtimeConfigPath: remap(target.runtimeConfigPath, outputDir, shadowDir),
      depsFilePath: remap(target.depsFilePath, outputDir, shadowDir),
      targetPath: remap(target.targetPath, outputDir, shadowDir),
      probingPaths: target.packageFolders,
      cwd: shadowDir,
      dpi: 96 * this.devicePixelRatio,
      port: config.section().get<number>('preview.transportPort', 0) || undefined,
    });
    this.assemblyPath = remap(target.ownerAssemblyPath, outputDir, shadowDir);
    session.on('log', (text) => this.logger.trace(`[designer] ${text.trimEnd()}`));
    session.on('frame', (frame) => this.onFrame(frame));
    session.on('result', (result) => {
      void this.onResult(result).catch((error) => this.logger.error('Preview result handling failed', error));
    });
    session.on('exit', ({ code, output }) => {
      if (this.session === session) {
        this.session = undefined;
        this.problem({ kind: 'host', title: 'The previewer stopped', message: `The designer process exited with code ${code}.`, details: output, action: 'rebuild' });
        this.setStatus('error', 'The designer process stopped');
      }
    });
    await session.start();
    if (this.disposed || gen !== this.generation || !this.panel) {
      session.dispose();
      return;
    }
    this.session = session;
    this.setStatus('rendering', 'Rendering…');
    await this.prepareTranslations();
    if (this.disposed || gen !== this.generation) {
      return;
    }
    await this.sendXaml();
  }

  private async onResult(result: { error?: string; exceptionType?: string; message?: string; line?: number; column?: number }): Promise<void> {
    if (!result.error) {
      this.retries = 0;
      const wireframes = await this.wireframeItems();
      if (this.broken.size > 0 && wireframes.length > 0) {
        this.problem({
          kind: 'warning',
          title: `${wireframes.length} control${wireframes.length === 1 ? '' : 's'} shown as wireframe`,
          message: wireframes.map((w) => `${w.name}: ${w.reason}`).join('\n'),
        });
      } else if (this.themeNotice) {
        this.problem({ kind: 'warning', title: this.themeNotice, message: 'The preview shows the application theme instead.' });
      } else if (!this.building) {
        this.problem(undefined);
      }
      this.setStatus(this.stale ? 'stale' : 'ready', this.stale ? 'Code changed since the last build. Rebuild to update the preview.' : undefined);
      return;
    }
    // A custom control failed to instantiate: render it as a wireframe and try again.
    if (this.wireframesEnabled() && this.retries < MAX_WIREFRAME_RETRIES && this.lastXaml) {
      const candidates = [...usedTypes(this.lastXaml)].filter((name) => !this.broken.has(name));
      const culprits = controlsMentioned(result.error, candidates);
      if (culprits.length > 0) {
        this.retries++;
        const reason = (result.message ?? result.error).split(/\r?\n/)[0].replace(/^.*?Exception:\s*/, '').slice(0, 160);
        culprits.forEach((name) => this.broken.set(name, reason));
        this.logger.info(`Preview: rendering ${culprits.join(', ')} as wireframe (${reason})`);
        await this.sendXaml();
        return;
      }
    }
    this.problem({
      kind: 'xaml',
      title: result.exceptionType ? result.exceptionType.split('.').pop()! : 'XAML error',
      message: (result.message ?? result.error).split(/\r?\n/)[0],
      details: result.error,
      line: this.source?.kind === 'document' ? result.line : undefined,
      column: result.column,
    });
    this.setStatus('error', 'XAML error');
  }

  private reportSetupError(error: unknown): void {
    this.logger.error('Preview failed', error);
    const setup = error instanceof PreviewSetupError;
    this.problem({
      kind: setup ? 'setup' : 'host',
      title: setup ? 'Cannot preview this file' : 'The previewer could not start',
      message: error instanceof Error ? error.message.split('\n')[0] : String(error),
      details: setup ? (error as PreviewSetupError).details : error instanceof Error ? error.message : undefined,
      action: setup ? undefined : 'rebuild',
    });
    this.setStatus('error', 'The previewer could not start');
  }

  /**
   * Builds the host project while the current preview keeps running from its shadow copy. On failure with
   * a previous output available, controls in files with errors become wireframes and the old build is used.
   */
  private async build(target: PreviewTarget, noIncremental = false): Promise<boolean> {
    this.building = true;
    this.setStatus('building', `Compiling ${target.host.name} (${target.framework})…`);
    this.buildCancellation?.cancel();
    this.buildCancellation?.dispose();
    const cancellation = new vscode.CancellationTokenSource();
    this.buildCancellation = cancellation;
    try {
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: `$(sync~spin) Avalonia: building ${target.host.name}` },
        () =>
          this.dotnet.run(
            ['build', target.host.uri.fsPath, '-f', target.framework, '-nologo', '-v', 'q', '-clp:NoSummary', ...(noIncremental ? ['--no-incremental'] : [])],
            { cwd: target.host.dirUri.fsPath, token: cancellation.token, echo: true, timeoutMs: 600_000 },
          ),
      );
      // Controls broken by an earlier build are healthy again once it succeeds.
      for (const [name, reason] of this.broken) {
        if (reason.startsWith('build error')) {
          this.broken.delete(name);
        }
      }
      if (result.exitCode === 0) {
        this.stale = false;
        return true;
      }
      const errors = parseBuildErrors(result.stdout + result.stderr);
      const canFallBack = this.wireframesEnabled() && (await exists(vscode.Uri.file(target.targetPath)));
      if (canFallBack) {
        await this.markBrokenFromBuild(errors);
      }
      this.problem({
        kind: canFallBack ? 'warning' : 'build',
        title: `Build failed (${errors.length || 'see log'} error${errors.length === 1 ? '' : 's'})`,
        message: canFallBack
          ? 'Showing the last successful build; controls with errors are drawn as wireframes.'
          : `${target.host.name} could not be built, so the preview cannot be updated.`,
        items: errors.slice(0, 50).map((e) => ({
          label: `${e.file ? `${path.basename(e.file)}${e.line ? `(${e.line})` : ''}: ` : ''}${e.code ? `${e.code} ` : ''}${e.message}`,
          file: e.file,
          line: e.line,
          column: e.column,
        })),
        details: errors.length === 0 ? (result.stdout + result.stderr).trim().slice(-3000) : undefined,
        action: 'rebuild',
      });
      this.setStatus('error', 'Build failed');
      this.stale = true;
      return false;
    } finally {
      this.building = false;
      cancellation.dispose();
      if (this.buildCancellation === cancellation) {
        this.buildCancellation = undefined;
      }
    }
  }

  /** Controls declared in files that failed to compile (or newer than the last good build) become wireframes. */
  private async markBrokenFromBuild(errors: readonly BuildError[]): Promise<void> {
    const errorFiles = new Map<string, BuildError>();
    for (const error of errors) {
      if (error.file) {
        errorFiles.set(path.normalize(error.file).toLowerCase(), error);
      }
    }
    for (const control of await this.registry.controls()) {
      const error = errorFiles.get(path.normalize(control.uri.fsPath).toLowerCase());
      if (error) {
        this.broken.set(control.fullName, `build error ${error.code ?? ''} at line ${error.line ?? '?'}: ${error.message}`.replace(/\s+/g, ' '));
      }
    }
  }

  private wireframesEnabled(): boolean {
    return config.section().get<boolean>('preview.wireframeFallback', true);
  }

  private stopSession(): DesignerSession | undefined {
    this.generation++;
    this.buildCancellation?.cancel();
    for (const timer of [this.updateTimer, this.autoBuildTimer]) {
      if (timer) {
        clearTimeout(timer);
      }
    }
    this.updateTimer = undefined;
    this.autoBuildTimer = undefined;
    const previous = this.session;
    this.session = undefined;
    previous?.dispose();
    this.pendingFrame = undefined;
    this.frameInFlight = false;
    clearTimeout(this.frameWatchdog);
    this.frameWatchdog = undefined;
    return previous;
  }

  private onSaved(document: vscode.TextDocument): void {
    if (!this.target || !/\.(cs|csproj|resx)$/i.test(document.uri.path)) {
      return;
    }
    const dirs = [this.target.owner.dirUri.fsPath, this.target.host.dirUri.fsPath].map((d) => d.replace(/[\\/]+$/, '').toLowerCase() + path.sep);
    if (!dirs.some((dir) => document.uri.fsPath.toLowerCase().startsWith(dir))) {
      return;
    }
    this.stale = true;
    if (!config.section().get<boolean>('preview.autoBuildOnSave', true)) {
      if (this.session?.isRunning) {
        this.setStatus('stale', 'Code changed since the last build. Rebuild to update the preview.');
      }
      return;
    }
    // Background incremental build; the running preview stays up until the new host is ready.
    if (this.autoBuildTimer) {
      clearTimeout(this.autoBuildTimer);
    }
    this.autoBuildTimer = setTimeout(() => {
      this.autoBuildTimer = undefined;
      void this.backgroundBuild().catch((error) => this.logger.error('Preview background build failed', error));
    }, AUTO_BUILD_DELAY_MS);
  }

  private async backgroundBuild(): Promise<void> {
    const target = this.target;
    if (!target || this.building || this.starting || this.disposed || !vscode.workspace.isTrusted) {
      return;
    }
    const gen = this.generation;
    const ok = await this.build(target);
    if (this.disposed || gen !== this.generation || this.target !== target) {
      return;
    }
    if (ok || (await exists(vscode.Uri.file(target.targetPath)))) {
      try {
        await this.launch(target, gen);
      } catch (error) {
        if (!this.disposed && gen === this.generation) {
          this.reportSetupError(error);
        }
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // XAML and frames

  private scheduleUpdate(): void {
    if (this.updateTimer) {
      clearTimeout(this.updateTimer);
    }
    this.updateTimer = setTimeout(() => {
      this.updateTimer = undefined;
      void this.prepareTranslations()
        .then(() => this.sendXaml())
        .catch((error) => this.logger.error('Preview update failed', error));
    }, UPDATE_DELAY_MS);
  }

  private async prepareTranslations(): Promise<void> {
    if (!this.settings.culture || this.translations || !this.target) {
      return;
    }
    const set = await this.localization.resolve(this.target.owner);
    this.resourceClass = set.target.className;
    const table = await this.localization.load(set);
    const culture = this.settings.culture;
    const neutralCulture = culture.split('-')[0];
    this.translations = new Map();
    for (const [key, entry] of table.entries) {
      const value = entry.values.get(culture) || entry.values.get(neutralCulture);
      if (value) {
        this.translations.set(key, value);
      }
    }
  }

  /** Theme files App.axaml does not merge of the controls in use, plus configured global preview resources. */
  private async includes(target: PreviewTarget, used: ReadonlySet<string>): Promise<ResourceIncludeRef[]> {
    const result: ResourceIncludeRef[] = (await this.registry.unmergedThemes(used)).map((theme) => ({ source: theme.source, kind: theme.fileKind }));
    for (const entry of config.section(target.owner.uri).get<string[]>('preview.globalResources', [])) {
      const segments = entry
        .replace(/\\/g, '/')
        .split('/')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s !== '.');
      if (segments.length === 0 || segments.some((s) => s === '..')) {
        this.logger.warn(`Preview: rejected invalid global resource path '${entry}'.`);
        continue;
      }
      const relative = segments.join('/');
      const uri = vscode.Uri.joinPath(target.owner.dirUri, ...segments);
      if (relativeUriPath(target.owner.dirUri, uri) === undefined) {
        this.logger.warn(`Preview: global resource '${entry}' escapes the project folder.`);
        continue;
      }
      if (!(await exists(uri))) {
        this.logger.warn(`Preview: global resource ${relative} not found in ${target.owner.name}.`);
        continue;
      }
      const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      result.push({ source: `avares://${target.owner.assemblyName}/${relative}`, kind: /<Styles\b/.test(text.slice(0, 600)) ? 'styles' : 'resources' });
    }
    return result;
  }

  private async sendXaml(): Promise<void> {
    const seq = ++this.xamlSequence;
    const session = this.session;
    const target = this.target;
    const source = this.source;
    if (!session?.isRunning || !target || !source || this.disposed) {
      return;
    }
    const controls = new Map((await this.registry.controls()).map((c) => [c.fullName, c]));
    const wireframes = new Map<string, string>(this.broken);
    if (this.wireframesEnabled()) {
      for (const control of controls.values()) {
        if (control.needsArguments && !wireframes.has(control.fullName)) {
          wireframes.set(control.fullName, 'no public parameterless constructor (needs DI)');
        }
      }
    } else {
      wireframes.clear();
    }
    const family = this.settings.themeFamily ?? 'Fluent';
    const hasPackage = (id: string) => target.owner.packages.has(id) || target.host.packages.has(id);
    const simpleAvailable = hasPackage('avalonia.themes.simple');
    const fluentAvailable = hasPackage('avalonia.themes.fluent');
    // Shown after a successful render instead of silently previewing the application theme.
    this.themeNotice =
      family === 'Simple' && !simpleAvailable
        ? 'Simple theme not available: add the Avalonia.Themes.Simple package to preview it'
        : family === 'HighContrast' && !fluentAvailable
          ? 'High contrast needs the Fluent theme: add the Avalonia.Themes.Fluent package to preview it'
          : undefined;
    const sandbox = {
      includes: await this.includes(target, source.kind === 'document' ? usedTypes(source.document.getText()) : new Set([source.control.fullName])),
      simpleTheme: family === 'Simple' && simpleAvailable,
      highContrast: family === 'HighContrast' && fluentAvailable,
      wireframes,
      inspect: this.settings.inspector ? new Set([...controls.keys()]) : undefined,
    };

    let xaml: string;
    let projectPath: string;
    if (source.kind === 'document') {
      this.lastXaml = source.document.getText();
      xaml = applySandbox(this.lastXaml, sandbox);
      projectPath = xamlProjectPath(target.owner.dirUri.fsPath, source.document.uri.fsPath);
    } else {
      const control = controls.get(source.control.fullName) ?? source.control;
      this.lastXaml = isolatedControlXaml({ name: control.name, namespace: control.namespace, kind: control.kind });
      xaml = wireframes.has(control.fullName)
        ? applySandbox(isolatedControlXaml({ name: control.name, namespace: control.namespace, kind: control.kind }), { wireframes })
        : isolatedControlXaml(
            {
              name: control.name,
              namespace: control.namespace,
              kind: control.kind,
              stringProperties: control.properties.filter((p) => p.kind !== 'attached' && /^string\??$/.test(p.type ?? '')).map((p) => p.name),
            },
            sandbox,
          );
      projectPath = `/__AvaloniaStudioPreview/${control.name}.axaml`;
    }
    const translations = this.settings.culture ? this.translations : undefined;
    const theme = family === 'HighContrast' ? 'Dark' : this.settings.theme;
    const finalXaml = transformForPreview(xaml, {
      size: this.deviceSize(),
      theme,
      translate: translations ? (key) => translations.get(key) : undefined,
      className: this.resourceClass,
      wrapContent: source.kind === 'document' ? await this.rootContentWrappable(xaml) : true,
    });
    if (this.disposed || seq !== this.xamlSequence || this.session !== session || !session.isRunning) {
      return;
    }
    session.update(finalXaml, this.assemblyPath ?? target.ownerAssemblyPath, projectPath);
    const items = await this.wireframeItems(wireframes);
    if (this.disposed || seq !== this.xamlSequence) {
      return;
    }
    this.post({ type: 'wireframes', items });
    this.stateEmitter.fire({ kind: 'wireframes', items });
  }

  /** Whether the root's content can be wrapped in a theme scope; unknown custom roots are assumed to be. */
  private async rootContentWrappable(xaml: string): Promise<boolean> {
    const root = parseAxamlRoot(xaml);
    if (!root) {
      return false;
    }
    let typeName: string | undefined;
    if (root.namespaces.get(root.prefix ?? '') === AVALONIA_XMLNS) {
      typeName = root.localName;
    } else if (root.prefix) {
      const fullName = elementFullName(`${root.prefix}:${root.localName}`, root.namespaces);
      typeName = fullName ? (await this.registry.find(fullName))?.avaloniaBase : undefined;
    }
    return typeName === undefined || this.registry.schema.contentTakesAnyControl(typeName);
  }

  /** Wireframed controls that the current document actually uses, with source locations. */
  private async wireframeItems(wireframes: ReadonlyMap<string, string> = this.broken): Promise<WireframeItem[]> {
    if (!this.lastXaml || wireframes.size === 0) {
      return [];
    }
    const used = usedTypes(this.lastXaml);
    const items: WireframeItem[] = [];
    for (const control of await this.registry.controls()) {
      const reason = wireframes.get(control.fullName);
      if (!reason || (!used.has(control.fullName) && this.source?.kind !== 'control')) {
        continue;
      }
      const lineFromReason = /line (\d+)/.exec(reason);
      let line = lineFromReason ? Number(lineFromReason[1]) : 1;
      if (!lineFromReason) {
        try {
          line = lineColumnAt(await readText(control.uri), control.offset).line;
        } catch {
          line = 1;
        }
      }
      items.push({
        name: control.name,
        reason,
        file: control.uri.fsPath,
        line,
      });
    }
    return items;
  }

  private deviceSize(): { width: number; height: number } | undefined {
    if (this.settings.device === 'custom') {
      return this.settings.customSize;
    }
    const preset = DEVICE_PRESETS.find((d) => d.id === this.settings.device);
    return preset ? { width: preset.width, height: preset.height } : undefined;
  }

  /** Frames are forwarded one at a time; while the webview draws, only the newest frame is kept. */
  private onFrame(frame: FrameData): void {
    this.pendingFrame = frame;
    if (!this.frameInFlight) {
      this.flushFrame();
    }
  }

  private flushFrame(): void {
    const frame = this.pendingFrame;
    if (!frame || !this.panel) {
      return;
    }
    this.pendingFrame = undefined;
    this.frameInFlight = true;
    const data = new Uint8Array(frame.data.byteLength);
    data.set(frame.data);
    const panel = this.panel;
    void panel.webview.postMessage({ type: 'frame', width: frame.width, height: frame.height, stride: frame.stride, scale: frame.dpiX / 96, data } satisfies HostToPreview).then(
      (delivered) => {
        if (!delivered && this.panel === panel) {
          this.frameDone();
        }
      },
      () => this.frameDone(),
    );
    // Never wait forever for the webview's acknowledgement: a lost one would freeze the preview.
    clearTimeout(this.frameWatchdog);
    this.frameWatchdog = setTimeout(() => this.frameDone(), FRAME_ACK_TIMEOUT_MS);
    this.stateEmitter.fire({ kind: 'frame', width: frame.width, height: frame.height, frame });
  }

  /** The webview drew (or could not receive) the last frame: send the newest pending one, if any. */
  private frameDone(): void {
    clearTimeout(this.frameWatchdog);
    this.frameWatchdog = undefined;
    if (this.frameInFlight) {
      this.frameInFlight = false;
      this.flushFrame();
    }
  }

  // -------------------------------------------------------------------------------------------
  // Webview messages

  private async handle(message: PreviewToHost): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.devicePixelRatio = Math.max(1, Math.min(3, message.devicePixelRatio || 1));
        // A (re)loaded webview has no frame in flight.
        this.frameDone();
        await this.sendConfig();
        return;
      case 'frameDrawn':
        this.frameDone();
        return;
      case 'settings': {
        const sanitized = sanitizePreviewSettings(message.settings, this.settings);
        const cultureChanged = sanitized.culture !== this.settings.culture;
        this.settings = sanitized;
        await this.context.workspaceState.update(SETTINGS_KEY, this.settings);
        if (cultureChanged) {
          this.translations = undefined;
        }
        this.settingsEmitter.fire(this.settings);
        if (this.panel) {
          await this.sendConfig();
        }
        this.scheduleUpdate();
        return;
      }
      case 'pickCustomSize': {
        const current = this.settings.customSize ? `${this.settings.customSize.width}x${this.settings.customSize.height}` : '1280x800';
        const input = await vscode.window.showInputBox({
          title: 'Custom Preview Resolution',
          prompt: 'Enter width × height in device-independent pixels (e.g. 1280x800)',
          value: current,
          validateInput: (value) =>
            /^\s*(\d{2,5})\s*[x×*, ]\s*(\d{2,5})\s*$/i.test(value) ? undefined : 'Enter dimensions like 1280x800 (width and height between 50 and 10000).',
        });
        const match = input ? /^\s*(\d{2,5})\s*[x×*, ]\s*(\d{2,5})\s*$/i.exec(input) : null;
        if (match) {
          await this.applySettings({
            ...this.settings,
            device: 'custom',
            customSize: {
              width: Math.max(50, Math.min(10_000, Number(match[1]))),
              height: Math.max(50, Math.min(10_000, Number(match[2]))),
            },
          });
        }
        return;
      }
      case 'rebuild':
        await this.rebuild();
        return;
      case 'openLocation': {
        let uri: vscode.Uri | undefined;
        if (typeof message.file === 'string' && message.file.length > 0) {
          const candidate = vscode.Uri.file(message.file);
          if (vscode.workspace.getWorkspaceFolder(candidate)) {
            uri = candidate;
          } else {
            this.logger.warn(`Preview refused to open file outside workspace: ${message.file}`);
          }
        } else if (this.source) {
          uri = sourceUri(this.source);
        }
        if (uri) {
          const line = Number.isFinite(message.line) ? Math.max(0, Math.trunc(message.line) - 1) : 0;
          const columnIdx = Number.isFinite(message.column) ? Math.max(0, Math.trunc(message.column!) - 1) : 0;
          const position = new vscode.Position(line, columnIdx);
          const column = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString())?.viewColumn ?? vscode.ViewColumn.One;
          await vscode.window.showTextDocument(uri, { selection: new vscode.Range(position, position), viewColumn: column });
        }
        return;
      }
      case 'action':
        if (message.action === 'trust') {
          await vscode.commands.executeCommand('workbench.trust.manage');
        } else if (message.action === 'settings') {
          await vscode.commands.executeCommand('avalonia.settings.open', 'preview');
        } else {
          this.logger.show(false);
        }
        return;
      case 'pointer': {
        const mods = parseModifiers(message.modifiers);
        if (message.buttons & 1) {
          mods.push(InputModifier.LeftMouseButton);
        }
        if (message.buttons & 2) {
          mods.push(InputModifier.RightMouseButton);
        }
        const button = message.button === 0 ? MouseButton.Left : message.button === 2 ? MouseButton.Right : message.button === 1 ? MouseButton.Middle : MouseButton.None;
        const x = Number.isFinite(message.x) ? message.x : 0;
        const y = Number.isFinite(message.y) ? message.y : 0;
        const encoded =
          message.kind === 'move'
            ? pointerMoved(x, y, mods)
            : message.kind === 'down'
              ? pointerPressed(button, x, y, mods)
              : pointerReleased(button, x, y, mods);
        this.session?.sendRaw(encoded);
        return;
      }
      case 'wheel': {
        const mods = parseModifiers(message.modifiers);
        const x = Number.isFinite(message.x) ? message.x : 0;
        const y = Number.isFinite(message.y) ? message.y : 0;
        const dx = Number.isFinite(message.deltaX) ? message.deltaX : 0;
        const dy = Number.isFinite(message.deltaY) ? message.deltaY : 0;
        this.session?.sendRaw(scroll(x, y, dx, dy, mods));
        return;
      }
      case 'text':
        if (typeof message.text === 'string') {
          this.session?.sendRaw(textInput(message.text));
        }
        return;
    }
  }
}

function parseModifiers(list: readonly PreviewModifier[] | undefined): InputModifier[] {
  if (!Array.isArray(list)) {
    return [];
  }
  const result: InputModifier[] = [];
  for (const mod of list as readonly PreviewModifier[]) {
    if (typeof mod === 'string' && Object.prototype.hasOwnProperty.call(MODIFIERS, mod)) {
      result.push(MODIFIERS[mod]);
    }
  }
  return result;
}

function sanitizePreviewSettings(incoming: PreviewSettings, fallback: PreviewSettings): PreviewSettings {
  const theme: PreviewTheme = incoming.theme === 'Light' || incoming.theme === 'Dark' || incoming.theme === 'Default' ? incoming.theme : fallback.theme;
  const themeFamily: ThemeFamily =
    incoming.themeFamily === 'Fluent' || incoming.themeFamily === 'Simple' || incoming.themeFamily === 'HighContrast'
      ? incoming.themeFamily
      : (fallback.themeFamily ?? 'Fluent');
  const customSize =
    incoming.customSize &&
    Number.isFinite(incoming.customSize.width) &&
    Number.isFinite(incoming.customSize.height) &&
    incoming.customSize.width > 0 &&
    incoming.customSize.height > 0
      ? {
          width: Math.max(50, Math.min(10_000, Math.round(incoming.customSize.width))),
          height: Math.max(50, Math.min(10_000, Math.round(incoming.customSize.height))),
        }
      : fallback.customSize;
  return {
    theme,
    themeFamily,
    inspector: Boolean(incoming.inspector),
    culture: typeof incoming.culture === 'string' ? incoming.culture : fallback.culture,
    device: typeof incoming.device === 'string' ? incoming.device : fallback.device,
    customSize,
  };
}
