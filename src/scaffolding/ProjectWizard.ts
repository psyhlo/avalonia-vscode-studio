import * as os from 'node:os';
import * as vscode from 'vscode';
import { config } from '../util/config';
import type { DotnetCli } from '../util/dotnet';
import type { Logger } from '../util/logger';
import { validateProjectName } from '../util/naming';
import { ProcessCancelledError } from '../util/process';
import { ensureTrusted } from '../util/workspace';
import { parseTemplateHelp } from './templateHelp';

const SAFE_FRAMEWORK = /^net\d[\w.-]*$/i;

interface ProjectTemplate {
  readonly shortName: string;
  readonly label: string;
  readonly detail: string;
}

const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    shortName: 'avalonia.mvvm',
    label: 'Avalonia MVVM App',
    detail: 'Desktop application using the Model-View-ViewModel pattern.',
  },
  {
    shortName: 'avalonia.xplat',
    label: 'Avalonia Cross Platform App',
    detail: 'Shared project plus Desktop, Browser, Android and iOS heads.',
  },
  {
    shortName: 'avalonia.app',
    label: 'Avalonia App',
    detail: 'Single-project desktop application with code-behind.',
  },
];

/** Interactive wrapper around `dotnet new` for the Avalonia project templates. */
export class ProjectWizard {
  constructor(
    private readonly dotnet: DotnetCli,
    private readonly logger: Logger,
  ) {}

  async run(): Promise<void> {
    if (!(await ensureTrusted('creating an Avalonia project'))) {
      return;
    }
    if (!(await this.dotnet.ensureAvailable())) {
      return;
    }

    const installed = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Avalonia: checking installed templates…', cancellable: true },
      (_progress, token) => this.dotnet.installedAvaloniaTemplates(token),
    );
    if (!PROJECT_TEMPLATES.some((template) => installed.has(template.shortName))) {
      if (!(await this.installTemplates())) {
        return;
      }
    }

    const template = await vscode.window.showQuickPick(
      PROJECT_TEMPLATES.map((t) => ({ label: t.label, description: t.shortName, detail: t.detail, template: t })),
      { title: 'Create Avalonia Project (1/4)', placeHolder: 'Select a project template', matchOnDetail: true },
    );
    if (!template) {
      return;
    }

    const name = await vscode.window.showInputBox({
      title: 'Create Avalonia Project (2/4)',
      prompt: 'Project name (also used as the root namespace)',
      value: 'AvaloniaApp',
      validateInput: validateProjectName,
    });
    if (!name) {
      return;
    }
    const projectName = name.trim();

    const parentPick = await vscode.window.showOpenDialog({
      title: 'Create Avalonia Project (3/4): select the parent folder',
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir()),
      openLabel: 'Create Here',
    });
    if (!parentPick?.[0]) {
      return;
    }
    const target = vscode.Uri.joinPath(parentPick[0], projectName);
    if (await this.isNonEmptyDirectory(target)) {
      void vscode.window.showErrorMessage(`The folder ${target.fsPath} already exists and is not empty.`);
      return;
    }

    const args = ['new', template.template.shortName, '--name', projectName, '--output', target.fsPath];
    const extra = await this.pickTemplateOptions(template.template.shortName);
    if (!extra) {
      return;
    }
    args.push(...extra);

    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Creating ${projectName}…`, cancellable: true },
        (_progress, token) => this.dotnet.runChecked(args, { token, echo: true, timeoutMs: 600_000 }),
      );
    } catch (error) {
      if (error instanceof ProcessCancelledError) {
        return;
      }
      this.logger.error('Project creation failed', error);
      this.logger.show();
      throw error;
    }

    await this.openCreatedProject(target);
  }

  private async installTemplates(): Promise<boolean> {
    const install = 'Install Templates';
    const choice = await vscode.window.showInformationMessage(
      'The Avalonia project templates (Avalonia.Templates) are not installed.',
      { modal: true, detail: 'They will be installed with "dotnet new install Avalonia.Templates".' },
      install,
    );
    if (choice !== install) {
      return false;
    }
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Installing Avalonia.Templates…', cancellable: true },
        (_progress, token) => this.dotnet.installAvaloniaTemplates(token),
      );
      return true;
    } catch (error) {
      if (!(error instanceof ProcessCancelledError)) {
        this.logger.error('Template installation failed', error);
        this.logger.show();
        void vscode.window.showErrorMessage(
          `Failed to install Avalonia.Templates: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return false;
    }
  }

  /** Asks for the framework and MVVM toolkit when the installed template version supports them. Returns `undefined` on cancel. */
  private async pickTemplateOptions(shortName: string): Promise<string[] | undefined> {
    const help = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Avalonia: reading options for ${shortName}…`, cancellable: true },
      (_progress, token) => this.dotnet.templateHelp(shortName, token),
    );
    const options = parseTemplateHelp(help);
    const args: string[] = [];

    if (options.supportsMvvm) {
      const toolkits = options.mvvmToolkits?.length ? options.mvvmToolkits : ['CommunityToolkit', 'ReactiveUI'];
      const preferred = config.mvvmToolkit();
      const ordered = [...toolkits].sort((a, b) => (a === preferred ? -1 : b === preferred ? 1 : 0));
      const toolkit = await vscode.window.showQuickPick(ordered, {
        title: 'Create Avalonia Project (4/4): MVVM toolkit',
        placeHolder: 'Select the MVVM toolkit',
      });
      if (!toolkit) {
        return undefined;
      }
      args.push('--mvvm', toolkit);
    }

    if (options.supportsFramework) {
      const configured = config.defaultFramework();
      let framework: string | undefined = configured || undefined;
      if (!framework && options.frameworks && options.frameworks.length > 1) {
        const sorted = [...options.frameworks].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        framework = await vscode.window.showQuickPick(sorted, {
          title: 'Create Avalonia Project (4/4): target framework',
          placeHolder: 'Select the target framework',
        });
        if (!framework) {
          return undefined;
        }
      }
      if (framework) {
        if (!SAFE_FRAMEWORK.test(framework)) {
          throw new Error(`Invalid target framework '${framework}' in avalonia.project.defaultFramework.`);
        }
        args.push('--framework', framework);
      }
    }
    return args;
  }

  private async isNonEmptyDirectory(uri: vscode.Uri): Promise<boolean> {
    try {
      return (await vscode.workspace.fs.readDirectory(uri)).length > 0;
    } catch {
      return false;
    }
  }

  private async openCreatedProject(target: vscode.Uri): Promise<void> {
    const openNew = 'Open in New Window';
    const openHere = 'Open';
    const addToWorkspace = 'Add to Workspace';
    const actions = vscode.workspace.workspaceFolders?.length ? [openHere, openNew, addToWorkspace] : [openHere, openNew];
    const choice = await vscode.window.showInformationMessage(`Avalonia project created in ${target.fsPath}.`, ...actions);
    if (choice === openHere) {
      await vscode.commands.executeCommand('vscode.openFolder', target, { forceNewWindow: false });
    } else if (choice === openNew) {
      await vscode.commands.executeCommand('vscode.openFolder', target, { forceNewWindow: true });
    } else if (choice === addToWorkspace) {
      const count = vscode.workspace.workspaceFolders?.length ?? 0;
      vscode.workspace.updateWorkspaceFolders(count, 0, { uri: target });
    }
  }
}
