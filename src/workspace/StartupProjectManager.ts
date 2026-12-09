import * as vscode from 'vscode';
import { Commands, ContextKeys, StateKeys, TASK_TYPE } from '../constants';
import { platformOf } from '../project/msbuild';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import { config } from '../util/config';
import { buildEnvironment, noteBuild } from '../util/buildServers';
import type { Logger } from '../util/logger';
import { displayPath, ensureTrusted } from '../util/workspace';
import { dotnetArgsFor, pickDefaultStartupProject } from './launchArgs';

const PLATFORM_ICONS: Record<ReturnType<typeof platformOf>, string> = {
  desktop: '$(device-desktop)',
  browser: '$(globe)',
  android: '$(device-mobile)',
  ios: '$(device-mobile)',
  macos: '$(device-desktop)',
};

/**
 * Tracks the active startup project and target framework, shows them in the status bar,
 * and builds/runs the selection as VS Code tasks.
 */
export class StartupProjectManager implements vscode.Disposable {
  private readonly projectItem = vscode.window.createStatusBarItem('avalonia.startupProject', vscode.StatusBarAlignment.Left, 50);
  private readonly frameworkItem = vscode.window.createStatusBarItem('avalonia.targetFramework', vscode.StatusBarAlignment.Left, 49);
  private readonly disposables: vscode.Disposable[] = [];
  private candidates: AvaloniaProject[] = [];
  private current: AvaloniaProject | undefined;
  private refreshing: Promise<void> | undefined;
  private needsRefresh = false;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private lastSelection = '';

  /** Fires when the startup project or target framework changes. */
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly projects: ProjectService,
    private readonly logger: Logger,
  ) {
    this.projectItem.name = 'Avalonia Startup Project';
    this.projectItem.command = Commands.selectStartupProject;
    this.frameworkItem.name = 'Avalonia Target Framework';
    this.frameworkItem.command = Commands.selectTargetFramework;
    this.disposables.push(
      this.changeEmitter,
      this.projectItem,
      this.frameworkItem,
      projects.onDidChangeProjects(() => void this.refresh()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.refresh()),
    );
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }

  get startupProject(): AvaloniaProject | undefined {
    return this.current;
  }

  /** Executable Avalonia projects that can be selected as startup project. */
  get executableProjects(): readonly AvaloniaProject[] {
    return this.candidates;
  }

  /** Selects a startup project by its project file URI (used by the sidebar dropdown). */
  async selectByUri(uri: string): Promise<void> {
    const project = this.candidates.find((p) => p.uri.toString() === uri);
    if (project) {
      await this.setProject(project);
    }
  }

  get targetFramework(): string | undefined {
    if (!this.current) {
      return undefined;
    }
    const stored = this.context.workspaceState.get<string>(StateKeys.targetFramework);
    return stored && this.current.targetFrameworks.includes(stored) ? stored : this.current.targetFrameworks[0];
  }

  /** Rediscovers projects. Concurrent calls coalesce and re-run once if invalidated mid-flight. */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.needsRefresh = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.needsRefresh = false;
        await this.doRefresh();
      } while (this.needsRefresh);
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    try {
      const avalonia = await this.projects.findAllProjects({ avaloniaOnly: true });
      this.candidates = avalonia.filter((p) => p.isExecutable);
      await vscode.commands.executeCommand('setContext', ContextKeys.hasAvaloniaProject, avalonia.length > 0);

      const storedPath = this.context.workspaceState.get<string>(StateKeys.startupProject);
      this.current = this.candidates.find((p) => p.uri.toString() === storedPath) ?? pickDefaultStartupProject(this.candidates);
      this.logger.trace(`Discovered ${avalonia.length} Avalonia project(s), ${this.candidates.length} executable.`);
    } catch (error) {
      this.logger.error('Project discovery failed', error);
    }
    await this.updateStatusBar();
  }

  async selectProject(resource?: vscode.Uri): Promise<void> {
    await this.refresh();
    if (resource instanceof vscode.Uri && resource.path.toLowerCase().endsWith('.csproj')) {
      const project = await this.projects.loadProject(resource);
      if (!project?.isAvalonia || !project.isExecutable) {
        void vscode.window.showWarningMessage(`${displayPath(resource)} is not an executable Avalonia project.`);
        return;
      }
      await this.setProject(project);
      return;
    }

    if (this.candidates.length === 0) {
      void vscode.window.showInformationMessage('No executable Avalonia projects were found in this workspace.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      this.candidates.map((project) => ({
        label: `${PLATFORM_ICONS[platformOf(project.targetFrameworks[0] ?? '')]} ${project.name}`,
        description: displayPath(project.uri),
        detail: project.targetFrameworks.join(', ') || undefined,
        picked: project === this.current,
        project,
      })),
      { title: 'Select Avalonia Startup Project', placeHolder: this.current ? `Current: ${this.current.name}` : undefined },
    );
    if (picked) {
      await this.setProject(picked.project);
    }
  }

  async selectFramework(): Promise<void> {
    await this.refresh();
    const project = this.current;
    if (!project) {
      await this.selectProject();
      return;
    }
    if (project.targetFrameworks.length <= 1) {
      void vscode.window.showInformationMessage(
        `${project.name} targets a single framework (${project.targetFrameworks[0] ?? 'unknown'}).`,
      );
      return;
    }
    const current = this.targetFramework;
    const picked = await vscode.window.showQuickPick(
      project.targetFrameworks.map((tfm) => ({
        label: `${PLATFORM_ICONS[platformOf(tfm)]} ${tfm}`,
        description: tfm === current ? 'current' : undefined,
        tfm,
      })),
      { title: `Target Framework for ${project.name}` },
    );
    if (picked) {
      await this.context.workspaceState.update(StateKeys.targetFramework, picked.tfm);
      await this.updateStatusBar();
    }
  }

  /** Builds the startup project, or `projectUri` when given (e.g. from the Projects view). */
  async build(projectUri?: vscode.Uri): Promise<void> {
    await this.execute('build', projectUri);
  }

  /** Runs the startup project, or `projectUri` when given (e.g. from the Projects view). */
  async run(projectUri?: vscode.Uri): Promise<void> {
    await this.execute('run', projectUri);
  }

  private async execute(command: 'build' | 'run', projectUri?: vscode.Uri): Promise<void> {
    if (!(await ensureTrusted(command === 'build' ? 'Building' : 'Running'))) {
      return;
    }
    await this.refresh();
    let project: AvaloniaProject | undefined;
    let framework: string | undefined;
    if (projectUri && projectUri.toString() !== this.current?.uri.toString()) {
      project = await this.projects.loadProject(projectUri);
      framework = project?.targetFrameworks[0];
    } else {
      if (!this.current) {
        await this.selectProject();
      }
      project = this.current;
      framework = this.targetFramework;
    }
    if (!project) {
      return;
    }
    const args = dotnetArgsFor(command, project.uri.fsPath, framework);
    const folder = vscode.workspace.getWorkspaceFolder(project.uri) ?? vscode.TaskScope.Workspace;
    const task = new vscode.Task(
      { type: TASK_TYPE, command, project: project.uri.fsPath, framework },
      folder,
      `${command} ${project.name}${framework ? ` (${framework})` : ''}`,
      'avalonia',
      new vscode.ProcessExecution(config.dotnetPath(), args, {
        cwd: project.dirUri.fsPath,
        env: buildEnvironment() as Record<string, string>,
      }),
      '$msCompile',
    );
    task.group = command === 'build' ? vscode.TaskGroup.Build : undefined;
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true, panel: vscode.TaskPanelKind.Dedicated };
    this.logger.info(`Starting task: dotnet ${args.join(' ')}`);
    noteBuild();
    await vscode.tasks.executeTask(task);
  }

  private async setProject(project: AvaloniaProject): Promise<void> {
    this.current = project;
    await this.context.workspaceState.update(StateKeys.startupProject, project.uri.toString());
    if (!project.targetFrameworks.includes(this.context.workspaceState.get<string>(StateKeys.targetFramework) ?? '')) {
      await this.context.workspaceState.update(StateKeys.targetFramework, undefined);
    }
    await this.updateStatusBar();
  }

  private async updateStatusBar(): Promise<void> {
    const project = this.current;
    await vscode.commands.executeCommand('setContext', ContextKeys.hasStartupProject, project !== undefined);
    const framework = this.targetFramework;
    const selection = `${project?.uri.toString() ?? ''}|${framework ?? ''}`;
    if (selection !== this.lastSelection) {
      this.lastSelection = selection;
      this.changeEmitter.fire();
    }
    if (!project) {
      this.projectItem.hide();
      this.frameworkItem.hide();
      return;
    }
    this.projectItem.text = `$(flame) Avalonia: ${project.name}`;
    this.projectItem.tooltip = new vscode.MarkdownString(
      `**Avalonia startup project**\n\n${displayPath(project.uri)}` +
        (project.avaloniaVersion ? `\n\nAvalonia ${project.avaloniaVersion}` : '') +
        '\n\nClick to change.',
    );
    this.projectItem.show();

    if (framework) {
      this.frameworkItem.text = `$(versions) ${framework}`;
      this.frameworkItem.tooltip =
        project.targetFrameworks.length > 1 ? 'Avalonia target framework. Click to change.' : 'Avalonia target framework';
      this.frameworkItem.show();
    } else {
      this.frameworkItem.hide();
    }
  }
}
