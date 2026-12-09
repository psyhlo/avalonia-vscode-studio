import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CustomControl, CustomControlRegistry } from '../controls/CustomControlRegistry';
import { insertControlEdits } from '../controls/controlAnalysis';
import { displayPath } from '../util/workspace';
import { isMarkupPath } from '../constants';

const KIND_ICONS: Record<CustomControl['kind'], string> = {
  window: 'window',
  user: 'symbol-class',
  templated: 'symbol-interface',
  panel: 'layout',
  items: 'list-unordered',
  content: 'symbol-class',
  control: 'symbol-misc',
};

const PROPERTY_LABELS: Record<string, string> = { styled: 'StyledProperty', direct: 'DirectProperty', attached: 'AttachedProperty' };

/** Tree node; `control` is set on control nodes so commands invoked from the tree receive it. */
export class ControlNode extends vscode.TreeItem {
  constructor(
    label: string,
    collapsible: vscode.TreeItemCollapsibleState,
    readonly children: () => ControlNode[] | Promise<ControlNode[]> = () => [],
    readonly control?: CustomControl,
  ) {
    super(label, collapsible);
  }
}

function openAt(uri: vscode.Uri, offset: number, title = 'Open'): vscode.Command {
  return { command: 'avalonia.controls.reveal', title, arguments: [uri, offset] };
}

/** "Discovered Custom Controls": custom C# controls grouped by project and namespace. */
export class CustomControlsTreeProvider implements vscode.TreeDataProvider<ControlNode>, vscode.Disposable {
  static readonly viewId = 'avalonia.customControls';

  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly disposables: vscode.Disposable[] = [this.changeEmitter];

  constructor(private readonly registry: CustomControlRegistry) {
    this.disposables.push(registry.onDidChange(() => this.changeEmitter.fire()));
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }

  refresh(): void {
    this.registry.invalidate();
  }

  getTreeItem(node: ControlNode): vscode.TreeItem {
    return node;
  }

  async getChildren(node?: ControlNode): Promise<ControlNode[]> {
    if (node) {
      return node.children();
    }
    const controls = await this.registry.controls();
    await vscode.commands.executeCommand('setContext', 'avalonia.customControlCount', controls.length);
    const byProject = new Map<string, CustomControl[]>();
    for (const control of controls) {
      const list = byProject.get(control.project.name) ?? [];
      list.push(control);
      byProject.set(control.project.name, list);
    }
    const namespaceNodes = (list: CustomControl[]) => {
      const byNamespace = new Map<string, CustomControl[]>();
      for (const control of list) {
        const group = byNamespace.get(control.namespace) ?? [];
        group.push(control);
        byNamespace.set(control.namespace, group);
      }
      return [...byNamespace].map(([namespace, group]) => {
        const node = new ControlNode(namespace || '(global namespace)', vscode.TreeItemCollapsibleState.Expanded, () =>
          group.map((c) => this.controlNode(c)),
        );
        node.iconPath = new vscode.ThemeIcon('symbol-namespace');
        node.description = `${group.length}`;
        node.id = `ns:${list[0].project.uri.toString()}:${namespace}`;
        return node;
      });
    };
    if (byProject.size <= 1) {
      return namespaceNodes(controls);
    }
    return [...byProject].map(([name, list]) => {
      const node = new ControlNode(name, vscode.TreeItemCollapsibleState.Expanded, () => namespaceNodes(list));
      node.iconPath = new vscode.ThemeIcon('project');
      node.description = `${list.length} control${list.length === 1 ? '' : 's'}`;
      return node;
    });
  }

  private controlNode(control: CustomControl): ControlNode {
    const node = new ControlNode(control.name, vscode.TreeItemCollapsibleState.Collapsed, () => this.details(control), control);
    node.id = `control:${control.uri.toString()}:${control.fullName}`;
    node.resourceUri = control.uri;
    const issues: string[] = [];
    if (control.missingTheme) issues.push('no ControlTheme');
    if (control.needsArguments) issues.push('needs constructor arguments');
    node.description = `: ${control.baseType}${issues.length ? ` · ⚠ ${issues.join(', ')}` : ''}`;
    node.iconPath = new vscode.ThemeIcon(
      control.missingTheme ? 'warning' : KIND_ICONS[control.kind],
      control.missingTheme ? new vscode.ThemeColor('problemsWarningIcon.foreground') : undefined,
    );
    node.contextValue = `avaloniaControl.${control.kind}`;
    node.command = openAt(control.uri, control.offset, 'Go to Definition');
    node.tooltip = new vscode.MarkdownString(
      [
        `**${control.fullName}** : \`${control.baseType}\` (${control.avaloniaBase})`,
        displayPath(control.uri),
        control.properties.length ? `Properties: ${control.properties.map((p) => `\`${p.name}\``).join(', ')}` : '',
        control.hasRender ? 'Overrides `Render(DrawingContext)`' : '',
        control.missingTheme ? '⚠️ No ControlTheme/Style targets this TemplatedControl: instances render empty (0×0).' : '',
        control.needsArguments ? '⚠️ No public parameterless constructor: the previewer shows it as a wireframe.' : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    return node;
  }

  private details(control: CustomControl): ControlNode[] {
    const nodes: ControlNode[] = [];
    for (const property of control.properties) {
      const node = new ControlNode(property.name, vscode.TreeItemCollapsibleState.None);
      node.description = `${PROPERTY_LABELS[property.kind]}${property.type ? `<${property.type}>` : ''}`;
      node.iconPath = new vscode.ThemeIcon(property.kind === 'attached' ? 'symbol-field' : 'symbol-property');
      node.command = openAt(control.uri, property.offset);
      nodes.push(node);
    }
    if (control.hasRender) {
      const node = new ControlNode('Render(DrawingContext)', vscode.TreeItemCollapsibleState.None);
      node.description = 'custom drawing';
      node.iconPath = new vscode.ThemeIcon('paintcan');
      nodes.push(node);
    }
    if (control.markupUri) {
      const node = new ControlNode(path.posix.basename(control.markupUri.path), vscode.TreeItemCollapsibleState.None);
      node.description = 'markup';
      node.iconPath = new vscode.ThemeIcon('file-code');
      node.command = openAt(control.markupUri, 0);
      nodes.push(node);
    }
    for (const theme of control.themes) {
      const node = new ControlNode(`${theme.kind} in ${path.posix.basename(theme.uri.path)}`, vscode.TreeItemCollapsibleState.None);
      // Styles inside a view, or an `x:Class` Styles added from code, are applied by their owner.
      const warn = !theme.inAppScope && theme.injectable;
      node.description = theme.inAppScope ? 'merged in App.axaml' : theme.injectable ? 'not merged in App.axaml' : 'scoped to its file';
      node.iconPath = new vscode.ThemeIcon(
        warn ? 'warning' : 'symbol-color',
        warn ? new vscode.ThemeColor('problemsWarningIcon.foreground') : undefined,
      );
      node.tooltip = warn
        ? 'The previewer injects this theme automatically, but at runtime it only applies if App.axaml (or a parent) merges the file.'
        : undefined;
      node.command = openAt(theme.uri, theme.offset);
      nodes.push(node);
    }
    if (control.missingTheme) {
      const node = new ControlNode('No ControlTheme found', vscode.TreeItemCollapsibleState.None);
      node.description = 'renders empty (0×0)';
      node.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
      node.tooltip = 'Add a <ControlTheme TargetType="…"> (e.g. with "New TemplatedControl") and merge it into App.axaml.';
      nodes.push(node);
    }
    if (control.needsArguments) {
      const node = new ControlNode('Constructor requires arguments', vscode.TreeItemCollapsibleState.None);
      node.description = 'previewed as wireframe';
      node.iconPath = new vscode.ThemeIcon('info');
      nodes.push(node);
    }
    return nodes;
  }
}

/** Commands behind the tree's inline actions. */
export class CustomControlCommands {
  constructor(private readonly registry: CustomControlRegistry) {}

  /** Accepts a tree node, a control or a full type name. */
  async resolve(arg: unknown): Promise<CustomControl | undefined> {
    if (arg instanceof ControlNode) {
      return arg.control;
    }
    if (typeof arg === 'string') {
      return this.registry.find(arg);
    }
    if (arg && typeof arg === 'object' && 'fullName' in arg) {
      return arg as CustomControl;
    }
    const controls = await this.registry.controls();
    const picked = await vscode.window.showQuickPick(
      controls.map((c) => ({ label: c.name, description: c.namespace, detail: `: ${c.baseType} · ${displayPath(c.uri)}`, control: c })),
      { title: 'Select a custom control', matchOnDescription: true },
    );
    return picked?.control;
  }

  async reveal(uri: vscode.Uri, offset: number): Promise<void> {
    const document = await vscode.workspace.openTextDocument(uri);
    const position = document.positionAt(offset);
    await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position) });
  }

  async goToDefinition(arg: unknown): Promise<void> {
    const control = await this.resolve(arg);
    if (control) {
      await this.reveal(control.uri, control.offset);
    }
  }

  async goToTheme(arg: unknown): Promise<void> {
    const control = await this.resolve(arg);
    if (!control) {
      return;
    }
    const theme = control.themes[0];
    if (theme) {
      await this.reveal(theme.uri, theme.offset);
    } else if (control.markupUri) {
      await this.reveal(control.markupUri, 0);
    } else {
      void vscode.window.showInformationMessage(`No ControlTheme or Style targets ${control.name} yet.`);
    }
  }

  /** Inserts `<local:Control />` at the cursor of the active (or last visible) AXAML editor. */
  async insert(arg: unknown): Promise<void> {
    const control = await this.resolve(arg);
    if (!control) {
      return;
    }
    const editor = [vscode.window.activeTextEditor, ...vscode.window.visibleTextEditors].find(
      (e) => e && isMarkupPath(e.document.uri.path),
    );
    if (!editor) {
      void vscode.window.showInformationMessage('Open an .axaml file to insert the control into.');
      return;
    }
    const document = editor.document;
    const { edits } = insertControlEdits(document.getText(), document.offsetAt(editor.selection.active), control);
    await editor.edit((builder) => {
      for (const edit of edits) {
        builder.replace(new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.newText);
      }
    });
    await vscode.window.showTextDocument(document, editor.viewColumn);
  }
}
