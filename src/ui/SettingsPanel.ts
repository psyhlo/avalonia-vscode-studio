import * as vscode from 'vscode';
import type { Logger } from '../util/logger';
import type { HostToSettings, SettingField, SettingsTab, SettingsTabId, SettingsToHost } from './settingsProtocol';
import { webviewHtml, webviewRoots } from './webviewHtml';

interface ManifestProperty {
  type?: string | string[];
  enum?: string[];
  enumDescriptions?: string[];
  description?: string;
  markdownDescription?: string;
  default?: unknown;
}

/** Layout of the Settings UI; field metadata (types, enums, docs) comes from package.json. */
const LAYOUT: readonly { id: SettingsTabId; title: string; icon: string; sections: readonly { title: string; keys: readonly string[] }[] }[] = [
  {
    id: 'preview',
    title: 'Previewer',
    icon: 'open-preview',
    sections: [
      { title: 'Building', keys: ['preview.autoBuildOnSave', 'preview.buildBeforePreview', 'preview.wireframeFallback'] },
      { title: 'Appearance', keys: ['preview.themeFamily', 'preview.defaultTheme', 'preview.defaultCulture', 'preview.defaultDevice', 'preview.globalResources'] },
      { title: 'Host', keys: ['preview.autoOpen', 'preview.transportPort', 'preview.designerHostPath', 'dotnet.path', 'build.stopCompilerServerOnExit'] },
    ],
  },
  {
    id: 'i18n',
    title: 'Localization (i18n)',
    icon: 'globe',
    sections: [
      { title: 'Architecture', keys: ['i18n.format', 'i18n.resourceDirectory', 'i18n.resourceBaseName', 'i18n.defaultCulture', 'i18n.xmlnsPrefix'] },
      { title: 'Extraction', keys: ['i18n.keyPattern', 'i18n.localizableAttributes'] },
      { title: 'Exclusion rules (C#)', keys: ['i18n.ignoredInvocations', 'i18n.ignoredTypes', 'i18n.ignoredAttributes'] },
      { title: 'Translation', keys: ['i18n.translation.endpoint', 'i18n.translation.model', 'inlayHints.localizedValues'] },
    ],
  },
  {
    id: 'codegen',
    title: 'Code Generation & MVVM',
    icon: 'symbol-class',
    sections: [
      { title: 'MVVM', keys: ['mvvm.framework', 'project.mvvmToolkit', 'items.createViewModel'] },
      { title: 'Files and namespaces', keys: ['items.namespaceStrategy', 'items.fileScopedNamespaces', 'items.registerInApp', 'items.openAfterCreate', 'fileNesting.mode'] },
      { title: 'Editor', keys: ['colorDecorators.enabled', 'project.defaultFramework'] },
    ],
  },
];

const humanize = (key: string) =>
  key
    .split('.')
    .pop()!
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());

/** Visual, tabbed editor for the `avalonia.*` settings, kept in sync with VS Code's configuration. */
export class SettingsPanel implements vscode.Disposable {
  private static current: SettingsPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private scope: 'user' | 'workspace' = vscode.workspace.workspaceFolders?.length ? 'workspace' : 'user';
  private ready = false;
  private pendingTab: SettingsTabId | undefined;

  static show(extensionUri: vscode.Uri, manifest: Record<string, unknown>, logger: Logger, tab?: SettingsTabId): void {
    if (SettingsPanel.current) {
      SettingsPanel.current.panel.reveal();
      if (tab) {
        void SettingsPanel.current.panel.webview.postMessage({ type: 'show', tab } satisfies HostToSettings);
      }
      return;
    }
    const panel = vscode.window.createWebviewPanel('avalonia.settings', 'Avalonia Settings', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: webviewRoots(extensionUri),
    });
    panel.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, 'media', 'avalonia-light.svg'),
      dark: vscode.Uri.joinPath(extensionUri, 'media', 'avalonia-dark.svg'),
    };
    SettingsPanel.current = new SettingsPanel(panel, extensionUri, manifest, logger, tab);
  }

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly manifest: Record<string, unknown>,
    private readonly logger: Logger,
    tab?: SettingsTabId,
  ) {
    this.panel = panel;
    this.pendingTab = tab;
    panel.webview.html = webviewHtml(panel.webview, extensionUri, 'settings', 'Avalonia Settings');
    this.disposables.push(
      panel.onDidDispose(() => this.dispose()),
      panel.webview.onDidReceiveMessage((message: SettingsToHost) => void this.handle(message)),
      // Two-way sync: edits in settings.json or the built-in Settings editor show up here immediately.
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('avalonia')) {
          this.push();
        }
      }),
    );
  }

  dispose(): void {
    SettingsPanel.current = undefined;
    vscode.Disposable.from(...this.disposables).dispose();
    this.panel.dispose();
  }

  private properties(): Record<string, ManifestProperty> {
    const contributes = (this.manifest.contributes ?? {}) as { configuration?: { properties?: Record<string, ManifestProperty> }[] };
    return Object.assign({}, ...(contributes.configuration ?? []).map((section) => section.properties ?? {}));
  }

  private field(key: string, meta: ManifestProperty | undefined): SettingField {
    const section = vscode.workspace.getConfiguration('avalonia');
    const inspect = section.inspect(key);
    const type = Array.isArray(meta?.type) ? meta?.type[0] : meta?.type;
    const description = (meta?.markdownDescription ?? meta?.description ?? '').replace(/`#?([^`#]+)#?`/g, '$1');
    return {
      key: `avalonia.${key}`,
      label: humanize(key),
      description,
      type: meta?.enum ? 'enum' : type === 'boolean' ? 'boolean' : type === 'number' || type === 'integer' ? 'number' : type === 'array' ? 'list' : 'string',
      options: meta?.enum?.map((value, i) => ({ value, label: value, description: meta.enumDescriptions?.[i] })),
      value: section.get(key),
      defaultValue: inspect?.defaultValue ?? meta?.default,
      workspaceOverride: inspect?.workspaceValue !== undefined,
    };
  }

  private tabs(): SettingsTab[] {
    const properties = this.properties();
    return LAYOUT.map((tab) => ({
      id: tab.id,
      title: tab.title,
      icon: tab.icon,
      sections: tab.sections.map((section) => ({
        title: section.title,
        fields: section.keys.filter((key) => properties[`avalonia.${key}`]).map((key) => this.field(key, properties[`avalonia.${key}`])),
      })),
    }));
  }

  private push(): void {
    if (!this.ready) {
      return;
    }
    void this.panel.webview.postMessage({
      type: 'state',
      tabs: this.tabs(),
      scope: this.scope,
      hasWorkspace: (vscode.workspace.workspaceFolders?.length ?? 0) > 0,
    } satisfies HostToSettings);
  }

  private target(): vscode.ConfigurationTarget {
    return this.scope === 'workspace' && vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  }

  private async handle(message: SettingsToHost): Promise<void> {
    try {
      switch (message.type) {
        case 'ready':
          this.ready = true;
          this.push();
          if (this.pendingTab) {
            void this.panel.webview.postMessage({ type: 'show', tab: this.pendingTab } satisfies HostToSettings);
          }
          return;
        case 'set':
          await vscode.workspace.getConfiguration().update(message.key, message.value, this.target());
          return;
        case 'reset':
          await vscode.workspace.getConfiguration().update(message.key, undefined, this.target());
          return;
        case 'scope':
          this.scope = message.scope;
          this.push();
          return;
        case 'openJson':
          await vscode.commands.executeCommand(this.scope === 'workspace' ? 'workbench.action.openWorkspaceSettingsFile' : 'workbench.action.openSettingsJson');
          return;
      }
    } catch (error) {
      this.logger.error('Settings update failed', error);
      void vscode.window.showErrorMessage(`Avalonia: could not update the setting (${error instanceof Error ? error.message : String(error)}).`);
    }
  }
}
