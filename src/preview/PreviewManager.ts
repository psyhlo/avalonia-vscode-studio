import * as path from 'node:path';
import * as vscode from 'vscode';
import { AXAML_LANGUAGE_ID, ContextKeys } from '../constants';
import type { LocalizationService } from '../i18n/LocalizationService';
import { webviewHtml, webviewRoots } from '../ui/webviewHtml';
import { config } from '../util/config';
import type { DotnetCli } from '../util/dotnet';
import type { Logger } from '../util/logger';
import { ProcessCancelledError } from '../util/process';
import { displayPath } from '../util/workspace';
import { InputModifier, MouseButton, pointerMoved, pointerPressed, pointerReleased, scroll, textInput, type FrameData } from './designerProtocol';
import { DesignerSession } from './DesignerSession';
import { DEVICE_PRESETS, type HostToPreview, type PreviewModifier, type PreviewProblem, type PreviewSettings, type PreviewStatus, type PreviewToHost } from './previewProtocol';
import { parseBuildErrors, xamlProjectPath } from './previewTargets';
import { PreviewSetupError, type PreviewTarget, type PreviewTargetResolver } from './PreviewTargetResolver';
import { remap, shadowCopy, shadowDirectoryFor } from './shadowCopy';
import { transformForPreview, type PreviewTheme } from './xamlTransforms';

const SETTINGS_KEY = 'avalonia.preview.settings';
const UPDATE_DELAY_MS = 250;

const MODIFIERS: Record<PreviewModifier, InputModifier> = {
  alt: InputModifier.Alt,
  control: InputModifier.Control,
  shift: InputModifier.Shift,
  meta: InputModifier.Windows,
};

export type PreviewStateChange =
  | { readonly kind: 'status'; readonly status: PreviewStatus; readonly message?: string }
  | { readonly kind: 'problem'; readonly problem: PreviewProblem | undefined }
  | { readonly kind: 'frame'; readonly width: number; readonly height: number };

function isPreviewable(document: vscode.TextDocument | undefined): document is vscode.TextDocument {
  return !!document && document.uri.scheme === 'file' && (document.languageId === AXAML_LANGUAGE_ID || /\.(axaml|xaml|paml)$/i.test(document.uri.path));
}

/**
 * The live AXAML preview: a webview panel that follows the active AXAML editor, backed by one designer
 * host process per executable project. Edits are sent on every change (debounced) without rebuilding.
 */
export class PreviewManager implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private document: vscode.TextDocument | undefined;
  private session: DesignerSession | undefined;
  private target: PreviewTarget | undefined;
  private starting: Promise<void> | undefined;
  private updateTimer: NodeJS.Timeout | undefined;
  private pendingFrame: FrameData | undefined;
  private frameInFlight = false;
  private devicePixelRatio = 1;
  private settings: PreviewSettings;
  private translations: Map<string, string> | undefined;
  /** Strongly typed resource class of the owner project (`Strings`), for `{x:Static}` substitution. */
  private resourceClass = 'Strings';
  /** Owner assembly inside the shadow copy the designer runs from. */
  private assemblyPath: string | undefined;
  private stale = false;
  private readonly disposables: vscode.Disposable[] = [];
  private buildCancellation: vscode.CancellationTokenSource | undefined;
  private readonly stateEmitter = new vscode.EventEmitter<PreviewStateChange>();

  /** Status, problem and frame notifications (used by tests and diagnostics). */
  readonly onDidChangeState = this.stateEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly resolver: PreviewTargetResolver,
    private readonly dotnet: DotnetCli,
    private readonly localization: LocalizationService,
    private readonly logger: Logger,
  ) {
    const initialDevice = config.section().get<string>('preview.defaultDevice', 'fit');
    this.settings = context.workspaceState.get<PreviewSettings>(SETTINGS_KEY) ?? {
      theme: config.section().get<PreviewTheme>('preview.defaultTheme', 'Default'),
      culture: '',
      device: DEVICE_PRESETS.some((d) => d.id === initialDevice) ? initialDevice : 'design',
    };

    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (isPreviewable(editor?.document)) {
          if (this.panel) {
            void this.show(editor!.document, false);
          } else if (config.section().get<boolean>('preview.autoOpen', false)) {
            void this.open(editor!.document, vscode.ViewColumn.Beside);
          }
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (this.document && event.document.uri.toString() === this.document.uri.toString()) {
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
    );
  }

  dispose(): void {
    this.stopSession();
    this.panel?.dispose();
    this.stateEmitter.dispose();
    vscode.Disposable.from(...this.disposables).dispose();
  }

  // -------------------------------------------------------------------------------------------
  // Commands

  async open(document: vscode.TextDocument | undefined, column: vscode.ViewColumn): Promise<void> {
    const target = document ?? vscode.window.activeTextEditor?.document;
    if (!isPreviewable(target)) {
      void vscode.window.showInformationMessage('Open an .axaml file to preview it.');
      return;
    }
    if (!this.panel) {
      this.createPanel(column);
    } else {
      this.panel.reveal(column, true);
    }
    await this.show(target, true);
  }

  async rebuild(): Promise<void> {
    if (!this.document) {
      return;
    }
    this.stopSession();
    this.target = undefined;
    await this.ensureSession(true);
  }

  // -------------------------------------------------------------------------------------------
  // Panel

  private createPanel(column: vscode.ViewColumn): void {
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
    panel.webview.onDidReceiveMessage((message: PreviewToHost) => void this.handle(message), undefined, this.disposables);
    panel.onDidChangeViewState(
      (event) => void vscode.commands.executeCommand('setContext', ContextKeys.previewActive, event.webviewPanel.active),
      undefined,
      this.disposables,
    );
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.document = undefined;
      this.stopSession();
      void vscode.commands.executeCommand('setContext', ContextKeys.previewActive, false);
    });
    this.panel = panel;
    void vscode.commands.executeCommand('setContext', ContextKeys.previewActive, true);
  }

  private post(message: HostToPreview): void {
    void this.panel?.webview.postMessage(message);
  }

  private setStatus(status: PreviewStatus, message?: string): void {
    this.post({ type: 'status', status, message });
    this.stateEmitter.fire({ kind: 'status', status, message });
  }

  private problem(problem: PreviewProblem | undefined): void {
    this.post({ type: 'problem', problem });
    this.stateEmitter.fire({ kind: 'problem', problem });
  }

  /** Switches the preview to `document`, restarting the host only when the host project changes. */
  private async show(document: vscode.TextDocument, force: boolean): Promise<void> {
    if (!force && this.document?.uri.toString() === document.uri.toString()) {
      return;
    }
    this.document = document;
    this.translations = undefined;
    if (this.panel) {
      this.panel.title = `Preview ${path.posix.basename(document.uri.path)}`;
    }
    try {
      const { host } = await this.resolver.findHost(document.uri);
      if (this.target && this.target.host.uri.toString() !== host.uri.toString()) {
        this.stopSession();
        this.target = undefined;
      }
    } catch (error) {
      this.reportSetupError(error);
      return;
    }
    await this.sendConfig();
    await this.ensureSession(false);
  }

  private async sendConfig(): Promise<void> {
    const document = this.document;
    if (!document) {
      return;
    }
    let cultures: { value: string; label: string }[] = [{ value: '', label: 'Default language' }];
    let projectName = '';
    try {
      const { owner, host } = await this.resolver.findHost(document.uri);
      projectName = owner.name;
      const set = await this.localization.resolve(owner);
      if (set.initialized) {
        cultures = set.files.map((f) => ({ value: f.culture, label: f.culture === '' ? `${set.defaultCulture} (default)` : f.culture }));
      }
      this.post({
        type: 'config',
        file: displayPath(document.uri),
        project: projectName,
        host: host.uri.toString() !== owner.uri.toString() ? host.name : undefined,
        cultures,
        settings: this.settings,
      });
    } catch {
      this.post({ type: 'config', file: displayPath(document.uri), project: projectName, cultures, settings: this.settings });
    }
  }

  // -------------------------------------------------------------------------------------------
  // Session lifecycle

  private ensureSession(forceBuild: boolean): Promise<void> {
    if (this.session?.isRunning && !forceBuild) {
      this.sendXaml();
      return Promise.resolve();
    }
    this.starting ??= this.startSession(forceBuild).finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async startSession(forceBuild: boolean): Promise<void> {
    const document = this.document;
    if (!document) {
      return;
    }
    if (!vscode.workspace.isTrusted) {
      this.problem({
        kind: 'setup',
        title: 'Workspace not trusted',
        message: 'The previewer runs your application code, so it needs a trusted workspace.',
        action: 'trust',
      });
      this.setStatus('error');
      return;
    }
    this.problem(undefined);
    try {
      this.setStatus('resolving', 'Evaluating project…');
      const target = await this.resolver.resolve(document.uri);
      this.target = target;

      const stale = forceBuild || (await this.resolver.isStale(target));
      if (stale) {
        if (!forceBuild && !config.section().get<boolean>('preview.buildBeforePreview', true)) {
          this.stale = true;
        } else if (!(await this.build(target))) {
          return;
        }
      }
      this.stale = false;

      this.setStatus('starting', `Starting previewer (${target.host.name}, ${target.framework})…`);
      // Run from a private copy of bin/ so the user's builds are not blocked by locked assemblies.
      const outputDir = path.dirname(target.targetPath);
      const shadowDir = shadowDirectoryFor(outputDir);
      const copied = await shadowCopy(outputDir, shadowDir);
      this.logger.trace(`Preview shadow copy: ${copied} file(s) updated in ${shadowDir}`);
      const session = new DesignerSession({
        dotnetPath: config.dotnetPath(),
        hostAppPath: target.hostAppPath,
        runtimeConfigPath: remap(target.runtimeConfigPath, outputDir, shadowDir),
        depsFilePath: remap(target.depsFilePath, outputDir, shadowDir),
        targetPath: remap(target.targetPath, outputDir, shadowDir),
        cwd: shadowDir,
        dpi: 96 * this.devicePixelRatio,
      });
      this.assemblyPath = remap(target.ownerAssemblyPath, outputDir, shadowDir);
      session.on('log', (text) => this.logger.trace(`[designer] ${text.trimEnd()}`));
      session.on('frame', (frame) => this.onFrame(frame));
      session.on('result', (result) => {
        if (result.error) {
          this.problem({
            kind: 'xaml',
            title: result.exceptionType ? result.exceptionType.split('.').pop()! : 'XAML error',
            message: (result.message ?? result.error).split(/\r?\n/)[0],
            details: result.error,
            line: result.line,
            column: result.column,
          });
          this.setStatus('error');
        } else {
          this.problem(undefined);
          this.setStatus(this.stale ? 'stale' : 'ready', this.stale ? 'Code changed since the last build. Rebuild to update the preview.' : undefined);
        }
      });
      session.on('exit', ({ code, output }) => {
        if (this.session === session) {
          this.session = undefined;
          this.problem({ kind: 'host', title: 'The previewer stopped', message: `The designer process exited with code ${code}.`, details: output, action: 'rebuild' });
          this.setStatus('error');
        }
      });
      await session.start();
      this.session = session;
      this.setStatus('rendering', 'Rendering…');
      await this.prepareTranslations();
      this.sendXaml();
    } catch (error) {
      if (error instanceof ProcessCancelledError) {
        this.setStatus('error', 'Build cancelled.');
        return;
      }
      this.reportSetupError(error);
    }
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
    this.setStatus('error');
  }

  /** Builds the host project. The designer must not run while building (it locks the output on Windows). */
  private async build(target: PreviewTarget): Promise<boolean> {
    this.stopSession();
    this.setStatus('building', `Building ${target.host.name} (${target.framework})…`);
    this.buildCancellation = new vscode.CancellationTokenSource();
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `$(sync~spin) Avalonia: building ${target.host.name}` },
      () =>
        this.dotnet.run(['build', target.host.uri.fsPath, '-f', target.framework, '-nologo', '-v', 'q', '-clp:NoSummary'], {
          cwd: target.host.dirUri.fsPath,
          token: this.buildCancellation!.token,
          echo: true,
          timeoutMs: 600_000,
        }),
    );
    this.buildCancellation.dispose();
    this.buildCancellation = undefined;
    if (result.exitCode === 0) {
      return true;
    }
    const errors = parseBuildErrors(result.stdout + result.stderr);
    this.problem({
      kind: 'build',
      title: `Build failed (${errors.length || 'see log'} error${errors.length === 1 ? '' : 's'})`,
      message: `${target.host.name} could not be built, so the preview cannot be updated.`,
      items: errors.slice(0, 50).map((e) => ({
        label: `${e.file ? `${path.basename(e.file)}${e.line ? `(${e.line})` : ''}: ` : ''}${e.code ? `${e.code} ` : ''}${e.message}`,
        file: e.file,
        line: e.line,
        column: e.column,
      })),
      details: errors.length === 0 ? (result.stdout + result.stderr).trim().slice(-3000) : undefined,
      action: 'rebuild',
    });
    this.setStatus('error');
    return false;
  }

  private stopSession(): void {
    this.buildCancellation?.cancel();
    if (this.updateTimer) {
      clearTimeout(this.updateTimer);
      this.updateTimer = undefined;
    }
    this.session?.dispose();
    this.session = undefined;
    this.pendingFrame = undefined;
    this.frameInFlight = false;
  }

  private onSaved(document: vscode.TextDocument): void {
    if (!this.target || !/\.(cs|csproj|resx)$/i.test(document.uri.path)) {
      return;
    }
    const dirs = [this.target.owner.dirUri.fsPath, this.target.host.dirUri.fsPath].map((d) => d.toLowerCase() + path.sep);
    if (dirs.some((dir) => document.uri.fsPath.toLowerCase().startsWith(dir))) {
      this.stale = true;
      if (this.session?.isRunning) {
        this.setStatus('stale', 'Code changed since the last build. Rebuild to update the preview.');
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
      void this.prepareTranslations().then(() => this.sendXaml());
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

  private sendXaml(): void {
    const session = this.session;
    const target = this.target;
    const document = this.document;
    if (!session?.isRunning || !target || !document) {
      return;
    }
    const size = this.deviceSize();
    const translations = this.settings.culture ? this.translations : undefined;
    const xaml = transformForPreview(document.getText(), {
      size,
      theme: this.settings.theme,
      translate: translations ? (key) => translations.get(key) : undefined,
      className: this.resourceClass,
    });
    session.update(xaml, this.assemblyPath ?? target.ownerAssemblyPath, xamlProjectPath(target.owner.dirUri.fsPath, document.uri.fsPath));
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
    // Copy out of the socket buffer so the webview gets a compact, transferable array.
    const data = new Uint8Array(frame.data.byteLength);
    data.set(frame.data);
    this.post({ type: 'frame', width: frame.width, height: frame.height, stride: frame.stride, scale: frame.dpiX / 96, data });
    this.stateEmitter.fire({ kind: 'frame', width: frame.width, height: frame.height });
  }

  /** Applies preview settings as if chosen in the toolbar. */
  async applySettings(settings: PreviewSettings): Promise<void> {
    await this.handle({ type: 'settings', settings });
  }

  // -------------------------------------------------------------------------------------------
  // Webview messages

  private async handle(message: PreviewToHost): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.devicePixelRatio = Math.max(1, Math.min(3, message.devicePixelRatio || 1));
        await this.sendConfig();
        return;
      case 'frameDrawn':
        this.frameInFlight = false;
        this.flushFrame();
        return;
      case 'settings': {
        const cultureChanged = message.settings.culture !== this.settings.culture;
        this.settings = message.settings;
        await this.context.workspaceState.update(SETTINGS_KEY, this.settings);
        if (cultureChanged) {
          this.translations = undefined;
        }
        this.scheduleUpdate();
        return;
      }
      case 'rebuild':
        await this.rebuild();
        return;
      case 'openLocation': {
        const uri = message.file ? vscode.Uri.file(message.file) : this.document?.uri;
        if (uri) {
          const position = new vscode.Position(Math.max(0, message.line - 1), Math.max(0, (message.column ?? 1) - 1));
          const column = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString())?.viewColumn ?? vscode.ViewColumn.One;
          await vscode.window.showTextDocument(uri, { selection: new vscode.Range(position, position), viewColumn: column });
        }
        return;
      }
      case 'action':
        if (message.action === 'trust') {
          await vscode.commands.executeCommand('workbench.trust.manage');
        } else if (message.action === 'settings') {
          await vscode.commands.executeCommand('workbench.action.openSettings', 'avalonia.preview');
        } else {
          this.logger.show(false);
        }
        return;
      case 'pointer': {
        const mods = message.modifiers.map((m) => MODIFIERS[m]);
        if (message.buttons & 1) {
          mods.push(InputModifier.LeftMouseButton);
        }
        if (message.buttons & 2) {
          mods.push(InputModifier.RightMouseButton);
        }
        const button = message.button === 0 ? MouseButton.Left : message.button === 2 ? MouseButton.Right : message.button === 1 ? MouseButton.Middle : MouseButton.None;
        const encoded =
          message.kind === 'move'
            ? pointerMoved(message.x, message.y, mods)
            : message.kind === 'down'
              ? pointerPressed(button, message.x, message.y, mods)
              : pointerReleased(button, message.x, message.y, mods);
        this.session?.sendRaw(encoded);
        return;
      }
      case 'wheel':
        this.session?.sendRaw(scroll(message.x, message.y, message.deltaX, message.deltaY, message.modifiers.map((m) => MODIFIERS[m])));
        return;
      case 'text':
        this.session?.sendRaw(textInput(message.text));
        return;
    }
  }
}
