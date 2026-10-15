import * as vscode from 'vscode';
import { Commands, PENDING_COMMANDS } from '../constants';
import type { LocalizationService } from '../i18n/LocalizationService';
import type { HomeState, HomeToHost, HostToHome } from '../i18n/protocol';
import { platformOf } from '../project/msbuild';
import type { ProjectService } from '../project/ProjectService';
import type { Logger } from '../util/logger';
import type { StartupProjectManager } from '../workspace/StartupProjectManager';
import { webviewHtml, webviewRoots } from './webviewHtml';

const ALLOWED_COMMANDS = new Set<string>(Object.values(Commands));

/** The sidebar "Home" panel: startup project, quick actions and a localization summary. */
export class HomeViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'avalonia.home';

  private view: vscode.WebviewView | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly projects: ProjectService,
    private readonly startup: StartupProjectManager,
    private readonly localization: LocalizationService,
    private readonly logger: Logger,
  ) {
    this.disposables.push(
      projects.onDidChangeProjects(() => this.refresh()),
      startup.onDidChange(() => this.refresh()),
      localization.onDidChangeResources(() => this.refresh()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.refresh()),
    );
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: webviewRoots(this.extensionUri) };
    view.webview.html = webviewHtml(view.webview, this.extensionUri, 'home', 'Avalonia');
    view.webview.onDidReceiveMessage((message: HomeToHost) => void this.handle(message), undefined, this.disposables);
    view.onDidChangeVisibility(() => view.visible && this.refresh(), undefined, this.disposables);
  }

  /** Debounced state push. */
  refresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => void this.push(), 200);
  }

  private async handle(message: HomeToHost): Promise<void> {
    if (message.type === 'ready') {
      await this.push();
      return;
    }
    const [command, query] = message.command.split('?');
    if (!ALLOWED_COMMANDS.has(command)) {
      this.logger.warn(`Home view requested an unknown command: ${command}`);
      return;
    }
    const params = new URLSearchParams(query ?? '');
    const culture = params.get('culture');
    await vscode.commands.executeCommand(command, ...(culture !== null ? [{ culture, filter: 'missing' }] : []));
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
      }

      const state: HomeState = {
        hasProject: projects.length > 0,
        startup: startup
          ? { name: startup.name, framework, avaloniaVersion: startup.avaloniaVersion, platform: platformOf(framework ?? '') }
          : undefined,
        localization,
        pending: [...PENDING_COMMANDS.keys()],
        trusted: vscode.workspace.isTrusted,
      };
      void this.view.webview.postMessage({ type: 'state', state } satisfies HostToHome);
    } catch (error) {
      this.logger.error('Failed to refresh the Home view', error);
    }
  }
}
