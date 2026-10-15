import * as vscode from 'vscode';
import { Commands, PENDING_COMMANDS } from '../constants';
import type { LocalizationService } from '../i18n/LocalizationService';
import type { HomeState, HomeToHost, HostToHome } from '../i18n/protocol';
import type { PreviewManager } from '../preview/PreviewManager';
import { platformOf } from '../project/msbuild';
import type { ProjectService } from '../project/ProjectService';
import type { Logger } from '../util/logger';
import type { StartupProjectManager } from '../workspace/StartupProjectManager';
import { webviewHtml, webviewRoots } from './webviewHtml';

const ALLOWED_COMMANDS = new Set<string>(Object.values(Commands));

/**
 * "Quick Actions & Project" panel of the Avalonia Control Center: action cards, startup project / preview theme /
 * preview culture switchers, the preview host status badge and a localization summary.
 */
export class ControlCenterSidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'avalonia.home';

  private view: vscode.WebviewView | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly projects: ProjectService,
    private readonly startup: StartupProjectManager,
    private readonly localization: LocalizationService,
    private readonly preview: PreviewManager,
    private readonly logger: Logger,
  ) {
    this.disposables.push(
      projects.onDidChangeProjects(() => this.refresh()),
      startup.onDidChange(() => this.refresh()),
      localization.onDidChangeResources(() => this.refresh()),
      preview.onDidChangeHostStatus(() => this.refresh()),
      preview.onDidChangeSettings(() => this.refresh()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.refresh()),
    );
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: webviewRoots(this.extensionUri) };
    view.webview.html = webviewHtml(view.webview, this.extensionUri, 'home', 'Avalonia Control Center');
    view.webview.onDidReceiveMessage((message: HomeToHost) => void this.handle(message), undefined, this.disposables);
    view.onDidChangeVisibility(() => view.visible && this.refresh(), undefined, this.disposables);
  }

  /** Debounced state push. */
  refresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => void this.push(), 150);
  }

  private async handle(message: HomeToHost): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.push();
        return;
      case 'selectStartup':
        await this.startup.selectByUri(message.id);
        return;
      case 'previewSettings':
        await this.preview.applySettings({
          ...this.preview.currentSettings,
          ...(message.themeFamily ? { themeFamily: message.themeFamily } : {}),
          ...(message.culture !== undefined ? { culture: message.culture } : {}),
        });
        return;
      case 'command': {
        const [command, query] = message.command.split('?');
        if (!ALLOWED_COMMANDS.has(command)) {
          this.logger.warn(`Control Center requested an unknown command: ${command}`);
          return;
        }
        const params = new URLSearchParams(query ?? '');
        const culture = params.get('culture');
        await vscode.commands.executeCommand(command, ...(culture !== null ? [{ culture, filter: 'missing' }] : []));
        return;
      }
    }
  }

  private async push(): Promise<void> {
    if (!this.view) {
      return;
    }
    try {
      await this.startup.refresh();
      const projects = await this.projects.findAllProjects({ avaloniaOnly: true });
      const startup = this.startup.startupProject;
      const framework = this.startup.targetFramework;

      let localization: HomeState['localization'];
      let cultures: { value: string; label: string }[] = [{ value: '', label: 'Default language' }];
      const sets = projects.length > 0 ? await this.localization.resolveAll() : [];
      const set = sets.find((s) => s.initialized) ?? sets[0];
      if (set) {
        const table = set.initialized ? await this.localization.load(set) : undefined;
        localization = {
          project: set.project.name,
          format: set.format,
          initialized: set.initialized,
          keys: table?.entries.size ?? 0,
          cultures: (table?.cultures ?? []).map((culture) => ({
            name: culture || set.defaultCulture,
            missing: [...table!.entries.values()].filter((entry) => !entry.values.get(culture)?.trim()).length,
          })),
        };
        if (table) {
          cultures = table.cultures.map((c) => ({ value: c, label: c === '' ? `${set.defaultCulture} (default)` : c }));
        }
      }

      const settings = this.preview.currentSettings;
      const state: HomeState = {
        hasProject: projects.length > 0,
        startup: startup ? { name: startup.name, framework, avaloniaVersion: startup.avaloniaVersion, platform: platformOf(framework ?? '') } : undefined,
        localization,
        pending: [...PENDING_COMMANDS.keys()],
        trusted: vscode.workspace.isTrusted,
        projects: this.startup.executableProjects.map((p) => ({ id: p.uri.toString(), name: p.name, platform: platformOf(p.targetFrameworks[0] ?? '') })),
        startupId: startup?.uri.toString(),
        host: this.preview.status,
        preview: {
          themeFamily: settings.themeFamily ?? 'Fluent',
          simpleAvailable: projects.some((p) => p.packages.has('avalonia.themes.simple')),
          culture: settings.culture,
          cultures,
        },
      };
      void this.view.webview.postMessage({ type: 'state', state } satisfies HostToHome);
    } catch (error) {
      this.logger.error('Failed to refresh the Control Center', error);
    }
  }
}
