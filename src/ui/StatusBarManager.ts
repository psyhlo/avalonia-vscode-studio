import * as vscode from 'vscode';
import { Commands, ContextKeys } from '../constants';
import type { LocalizationService } from '../i18n/LocalizationService';
import type { PreviewManager } from '../preview/PreviewManager';

/**
 * Status bar pills next to the `$(flame) Avalonia: <project>` target selector (owned by StartupProjectManager):
 * the preview language (`$(globe) i18n: bg-BG`) and the settings shortcut (`$(gear)`).
 */
export class StatusBarManager implements vscode.Disposable {
  private readonly culture = vscode.window.createStatusBarItem('avalonia.previewCulture', vscode.StatusBarAlignment.Left, 48);
  private readonly settings = vscode.window.createStatusBarItem('avalonia.settings', vscode.StatusBarAlignment.Left, 47);
  private readonly disposables: vscode.Disposable[] = [this.culture, this.settings];
  private defaultCulture = 'default';
  private visible = false;

  constructor(
    private readonly preview: PreviewManager,
    private readonly localization: LocalizationService,
  ) {
    this.culture.name = 'Avalonia Preview Language';
    this.culture.command = Commands.previewSelectCulture;
    this.settings.name = 'Avalonia Settings';
    this.settings.text = '$(gear) Avalonia Settings';
    this.settings.tooltip = 'Open the Avalonia settings';
    this.settings.command = Commands.openSettings;
    this.disposables.push(
      preview.onDidChangeSettings(() => this.update()),
      preview.onDidChangeHostStatus(() => this.update()),
      localization.onDidChangeResources(() => void this.refreshDefaultCulture()),
    );
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }

  /** Shows the pills once the workspace has an Avalonia project. */
  async setVisible(visible: boolean): Promise<void> {
    this.visible = visible;
    await vscode.commands.executeCommand('setContext', ContextKeys.hasAvaloniaProject, visible);
    await this.refreshDefaultCulture();
  }

  private async refreshDefaultCulture(): Promise<void> {
    try {
      const set = (await this.localization.resolveAll()).find((s) => s.initialized);
      this.defaultCulture = set?.defaultCulture ?? 'default';
    } catch {
      // Best-effort refresh; keep the previous default culture on transient read errors.
    }
    this.update();
  }

  private update(): void {
    if (!this.visible) {
      this.culture.hide();
      this.settings.hide();
      return;
    }
    const culture = this.preview.currentSettings.culture || this.defaultCulture;
    const host = this.preview.status;
    const hostIcon = host.status === 'compiling' ? ' $(sync~spin)' : host.status === 'error' ? ' $(error)' : '';
    this.culture.text = `$(globe) i18n: ${culture}${hostIcon}`;
    this.culture.tooltip = new vscode.MarkdownString(
      `**Preview language:** ${culture}\n\nPreview host: ${host.status}${host.message ? ` — ${host.message}` : ''}\n\nClick to switch the language shown in the live preview.`,
    );
    this.culture.show();
    this.settings.show();
  }

  /** Quick pick of the cultures that have resource files. */
  async selectCulture(): Promise<void> {
    const sets = (await this.localization.resolveAll()).filter((s) => s.initialized);
    const cultures = new Map<string, string>([['', `${sets[0]?.defaultCulture ?? 'Default'} (default)`]]);
    for (const set of sets) {
      for (const file of set.files) {
        if (file.culture) {
          cultures.set(file.culture, file.culture);
        }
      }
    }
    if (cultures.size <= 1) {
      const add = 'Add Language';
      if (
        (await vscode.window.showInformationMessage('No translations yet. Add a language in the Translation Studio first.', add)) === add
      ) {
        await vscode.commands.executeCommand(Commands.i18nAddLanguage);
      }
      return;
    }
    const current = this.preview.currentSettings.culture;
    const picked = await vscode.window.showQuickPick(
      [...cultures].map(([value, label]) => ({ label, description: value === current ? 'current' : undefined, value })),
      { title: 'Preview language' },
    );
    if (picked) {
      await this.preview.applySettings({ ...this.preview.currentSettings, culture: picked.value });
    }
  }
}
