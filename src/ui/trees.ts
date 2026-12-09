import * as path from 'node:path';
import * as vscode from 'vscode';
import type { LocalizationService } from '../i18n/LocalizationService';
import { platformOf } from '../project/msbuild';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import { displayPath } from '../util/workspace';
import type { StartupProjectManager } from '../workspace/StartupProjectManager';

const PLATFORM_ICONS: Record<ReturnType<typeof platformOf>, string> = {
  desktop: 'device-desktop',
  browser: 'globe',
  android: 'device-mobile',
  ios: 'device-mobile',
  macos: 'device-desktop',
};

/** Tree node; `resourceUri` lets commands invoked from the tree know which project or file is meant. */
class Node extends vscode.TreeItem {
  constructor(
    label: string | vscode.TreeItemLabel,
    collapsible: vscode.TreeItemCollapsibleState,
    readonly children: () => Promise<Node[]> | Node[] = () => [],
  ) {
    super(label, collapsible);
  }
}

abstract class TreeProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  protected readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  protected readonly disposables: vscode.Disposable[] = [this.changeEmitter];

  refresh(): void {
    this.changeEmitter.fire();
  }

  getTreeItem(node: Node): vscode.TreeItem {
    return node;
  }

  getChildren(node?: Node): Promise<Node[]> | Node[] {
    return node ? node.children() : this.roots();
  }

  protected abstract roots(): Promise<Node[]>;

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }
}

/** Avalonia projects with their target frameworks and key packages. */
export class ProjectsTreeProvider extends TreeProvider {
  static readonly viewId = 'avalonia.projects';

  constructor(
    private readonly projects: ProjectService,
    private readonly startup: StartupProjectManager,
  ) {
    super();
    this.disposables.push(
      projects.onDidChangeProjects(() => this.refresh()),
      startup.onDidChange(() => this.refresh()),
    );
  }

  protected async roots(): Promise<Node[]> {
    const projects = await this.projects.findAllProjects({ avaloniaOnly: true });
    await vscode.commands.executeCommand('setContext', 'avalonia.projectCount', projects.length);
    return projects.map((project) => this.projectNode(project));
  }

  private projectNode(project: AvaloniaProject): Node {
    const isStartup = this.startup.startupProject?.uri.toString() === project.uri.toString();
    const node = new Node(project.name, vscode.TreeItemCollapsibleState.Collapsed, () => this.details(project));
    node.resourceUri = project.uri;
    node.id = project.uri.toString();
    node.description = [
      isStartup ? 'startup' : undefined,
      project.targetFrameworks.join(', '),
      project.avaloniaVersion ? `Avalonia ${project.avaloniaVersion}` : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
    node.tooltip = new vscode.MarkdownString(
      `**${project.name}**${isStartup ? ' (startup project)' : ''}\n\n${displayPath(project.uri)}\n\n` +
        `Root namespace: \`${project.rootNamespace}\`  \nOutput: ${project.isExecutable ? (project.outputType ?? 'app') : 'library'}`,
    );
    const icon = project.isExecutable ? PLATFORM_ICONS[platformOf(project.targetFrameworks[0] ?? '')] : 'library';
    node.iconPath = new vscode.ThemeIcon(isStartup ? 'star-full' : icon);
    node.contextValue = project.isExecutable
      ? isStartup
        ? 'avaloniaProject.startup'
        : 'avaloniaProject.executable'
      : 'avaloniaProject.library';
    return node;
  }

  private details(project: AvaloniaProject): Node[] {
    const nodes: Node[] = [];
    const open = new Node('Project file', vscode.TreeItemCollapsibleState.None);
    open.description = path.posix.basename(project.uri.path);
    open.iconPath = new vscode.ThemeIcon('file-code');
    open.command = { command: 'vscode.open', title: 'Open', arguments: [project.uri] };
    nodes.push(open);

    for (const tfm of project.targetFrameworks) {
      const node = new Node(tfm, vscode.TreeItemCollapsibleState.None);
      node.iconPath = new vscode.ThemeIcon(PLATFORM_ICONS[platformOf(tfm)]);
      node.description = 'target framework';
      nodes.push(node);
    }

    const packages = [...project.packages.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (packages.length > 0) {
      nodes.push(
        new Node(`Packages (${packages.length})`, vscode.TreeItemCollapsibleState.Collapsed, () =>
          packages.map((pkg) => {
            const node = new Node(pkg.name, vscode.TreeItemCollapsibleState.None);
            node.description = pkg.version ?? '';
            node.iconPath = new vscode.ThemeIcon('package');
            node.tooltip = pkg.condition ? `Condition: ${pkg.condition}` : undefined;
            return node;
          }),
        ),
      );
      nodes[nodes.length - 1].iconPath = new vscode.ThemeIcon('references');
    }
    return nodes;
  }
}

/** Localization resources per project: languages and missing translations. */
export class LocalizationTreeProvider extends TreeProvider {
  static readonly viewId = 'avalonia.localization';

  constructor(
    projects: ProjectService,
    private readonly localization: LocalizationService,
  ) {
    super();
    this.disposables.push(
      projects.onDidChangeProjects(() => this.refresh()),
      localization.onDidChangeResources(() => this.refresh()),
    );
  }

  protected async roots(): Promise<Node[]> {
    const sets = await this.localization.resolveAll();
    const nodes: Node[] = [];
    for (const set of sets) {
      if (!set.initialized) {
        const node = new Node(set.project.name, vscode.TreeItemCollapsibleState.None);
        node.description = 'not localized';
        node.iconPath = new vscode.ThemeIcon('circle-outline');
        node.resourceUri = set.project.uri;
        node.contextValue = 'avaloniaLocalization.none';
        node.tooltip = 'Extract hard-coded strings to start localizing this project.';
        node.command = { command: 'avalonia.i18n.openTranslationManager', title: 'Open', arguments: [{ project: set.project.uri }] };
        nodes.push(node);
        continue;
      }
      const table = await this.localization.load(set);
      const node = new Node(set.project.name, vscode.TreeItemCollapsibleState.Expanded, () =>
        table.cultures.map((culture) => {
          const name = culture || set.defaultCulture;
          const missing = [...table.entries.values()].filter((entry) => !entry.values.get(culture)?.trim()).length;
          const total = table.entries.size;
          const percent = total === 0 ? 100 : Math.floor(((total - missing) * 100) / total);
          const child = new Node(`${name}: ${percent}%`, vscode.TreeItemCollapsibleState.None);
          child.description = missing > 0 ? `[${missing} missing]` : culture === '' ? 'default' : 'complete';
          child.iconPath = new vscode.ThemeIcon(
            missing > 0 ? 'warning' : 'pass',
            new vscode.ThemeColor(missing > 0 ? 'problemsWarningIcon.foreground' : 'testing.iconPassed'),
          );
          child.resourceUri = set.files.find((f) => f.culture === culture)?.uri;
          child.contextValue = 'avaloniaLocalization.culture';
          child.tooltip = child.resourceUri ? displayPath(child.resourceUri) : undefined;
          child.command = {
            command: 'avalonia.i18n.openTranslationManager',
            title: 'Open',
            arguments: [{ project: set.project.uri, culture, filter: missing > 0 ? 'missing' : 'all' }],
          };
          return child;
        }),
      );
      node.id = `loc:${set.project.uri.toString()}`;
      node.description = `${table.entries.size} keys · ${set.format}`;
      node.iconPath = new vscode.ThemeIcon('globe');
      node.resourceUri = set.project.uri;
      node.contextValue = 'avaloniaLocalization.project';
      nodes.push(node);
    }
    return nodes;
  }
}
