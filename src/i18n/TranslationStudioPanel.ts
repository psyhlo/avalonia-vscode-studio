import * as vscode from 'vscode';
import type { AvaloniaProject } from '../project/ProjectService';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { webviewHtml, webviewRoots } from '../ui/webviewHtml';
import { displayPath, readText, writeText } from '../util/workspace';
import type { AutoTranslator } from './AutoTranslator';
import { COMMON_CULTURES, isValidCultureName } from './cultures';
import { parseCsv, toCsv } from './csv';
import type { ExtractionItem, ExtractionService } from './ExtractionService';
import { isValidKey } from './keys';
import type { LocalizationService, LocalizationSet, UsageLocation } from './LocalizationService';
import type { HostToStudio, StudioFilter, StudioState, StudioTab, StudioToHost } from './protocol';
import type { LocalizationFormat } from './types';

export interface StudioOpenOptions {
  readonly project?: vscode.Uri;
  readonly tab?: StudioTab;
  readonly filter?: StudioFilter;
  readonly culture?: string;
  /** Folder or file to scan when opening the Extract tab. */
  readonly scanScope?: vscode.Uri;
}

/** The Translation Studio webview: multi-language grid, extraction review and import/export. */
export class TranslationStudioPanel implements vscode.Disposable {
  private static current: TranslationStudioPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private sets: LocalizationSet[] = [];
  private set: LocalizationSet | undefined;
  private usages: Map<string, UsageLocation[]> | undefined;
  private extraction: ExtractionItem[] = [];
  private ready = false;
  private pendingShow: HostToStudio | undefined;
  private pendingScan: vscode.Uri | 'project' | undefined;
  private disposed = false;

  static async show(
    extensionUri: vscode.Uri,
    services: { localization: LocalizationService; extraction: ExtractionService; translator: AutoTranslator; logger: Logger },
    options: StudioOpenOptions = {},
  ): Promise<TranslationStudioPanel> {
    if (!TranslationStudioPanel.current) {
      const panel = vscode.window.createWebviewPanel('avalonia.translationStudio', 'Translation Studio', vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: webviewRoots(extensionUri),
      });
      panel.iconPath = {
        light: vscode.Uri.joinPath(extensionUri, 'media', 'avalonia-light.svg'),
        dark: vscode.Uri.joinPath(extensionUri, 'media', 'avalonia-dark.svg'),
      };
      TranslationStudioPanel.current = new TranslationStudioPanel(panel, extensionUri, services);
    } else {
      TranslationStudioPanel.current.panel.reveal();
    }
    await TranslationStudioPanel.current.open(options);
    return TranslationStudioPanel.current;
  }

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly services: {
      localization: LocalizationService;
      extraction: ExtractionService;
      translator: AutoTranslator;
      logger: Logger;
    },
  ) {
    this.panel = panel;
    panel.webview.html = webviewHtml(panel.webview, extensionUri, 'studio', 'Translation Studio');
    this.disposables.push(
      panel.onDidDispose(() => this.dispose()),
      panel.webview.onDidReceiveMessage((message: StudioToHost) => void this.handle(message)),
      services.localization.onDidChangeResources(() => void this.reload()),
    );
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    TranslationStudioPanel.current = undefined;
    vscode.Disposable.from(...this.disposables).dispose();
    this.panel.dispose();
  }

  private post(message: HostToStudio): void {
    if (this.disposed) {
      return;
    }
    if (this.ready) {
      void this.panel.webview.postMessage(message);
    } else if (message.type === 'show') {
      this.pendingShow = message;
    }
  }

  private async open(options: StudioOpenOptions): Promise<void> {
    this.sets = await this.services.localization.resolveAll();
    if (options.project) {
      const wanted = options.project.toString();
      this.set = this.sets.find((s) => s.project.uri.toString() === wanted) ?? this.set;
    }
    this.set ??= this.sets.find((s) => s.initialized) ?? this.sets[0];
    this.usages = undefined;
    await this.pushState();
    this.post({ type: 'show', tab: options.tab ?? 'translations', filter: options.filter, culture: options.culture });
    if (options.tab === 'extract') {
      if (this.ready) {
        await this.scan(options.scanScope);
      } else {
        this.pendingScan = options.scanScope ?? 'project';
      }
    }
  }

  private async reload(): Promise<void> {
    if (!this.set) {
      return;
    }
    this.set = await this.services.localization.resolve(this.set.project);
    this.sets = this.sets.map((s) => (s.project.uri.toString() === this.set!.project.uri.toString() ? this.set! : s));
    await this.pushState();
  }

  private async pushState(): Promise<void> {
    const set = this.set;
    const table = set ? await this.services.localization.load(set) : undefined;
    const state: StudioState = {
      projects: this.sets.map((s) => ({
        id: s.project.uri.toString(),
        name: s.project.name,
        format: s.format,
        initialized: s.initialized,
        resourcePath: displayPath(vscode.Uri.joinPath(s.dirUri, `${s.baseName}.${s.format}`)),
      })),
      projectId: set?.project.uri.toString(),
      format: set?.format ?? 'resx',
      defaultCulture: set?.defaultCulture ?? 'en',
      cultures: table?.cultures ?? [],
      rows: table
        ? [...table.entries].map(([key, entry]) => ({
            key,
            values: Object.fromEntries(entry.values),
            comment: entry.comment,
            usages: (this.usages?.get(key) ?? []).map((u) => ({
              label: `${u.uri.path.split('/').pop()}:${u.line + 1}`,
              uri: u.uri.toString(),
              line: u.line,
            })),
          }))
        : [],
      translationConfigured: this.services.translator.isConfigured(),
      usagesScanned: this.usages !== undefined,
    };
    this.post({ type: 'state', state });
  }

  private async handle(message: StudioToHost): Promise<void> {
    try {
      switch (message.type) {
        case 'ready':
          this.ready = true;
          await this.pushState();
          if (this.pendingShow) {
            this.post(this.pendingShow);
            this.pendingShow = undefined;
          }
          if (this.pendingScan) {
            const scope = this.pendingScan;
            this.pendingScan = undefined;
            await this.scan(scope === 'project' ? undefined : scope);
          } else {
            await this.scanUsages();
          }
          return;
        case 'refresh':
          this.usages = undefined;
          await this.reload();
          await this.scanUsages();
          return;
        case 'selectProject':
          this.set = this.sets.find((s) => s.project.uri.toString() === message.projectId);
          this.usages = undefined;
          this.extraction = [];
          await this.pushState();
          this.post({ type: 'extraction', items: [], scope: '' });
          await this.scanUsages();
          return;
        case 'initialize':
          await this.initialize(message.format);
          return;
        case 'setValue':
          await this.requireSet(async (set) => {
            await this.services.localization.applyChanges(set, [{ culture: message.culture, key: message.key, value: message.value }]);
          });
          return;
        case 'addKey':
          await this.addKey(message.key, message.value);
          return;
        case 'deleteKey':
          await this.deleteKey(message.key);
          return;
        case 'renameKey':
          await this.renameKey(message.oldKey, message.newKey);
          return;
        case 'addLanguage':
          await this.addLanguage();
          return;
        case 'openLocation': {
          if (typeof message.uri !== 'string') {
            return;
          }
          const uri = vscode.Uri.parse(message.uri);
          if (uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(uri)) {
            this.services.logger.warn(`Translation Studio refused to open URI outside workspace: ${message.uri}`);
            return;
          }
          const document = await vscode.workspace.openTextDocument(uri);
          const line = Number.isFinite(message.line) ? Math.max(0, Math.trunc(message.line)) : 0;
          const position = new vscode.Position(line, 0);
          await vscode.window.showTextDocument(document, {
            selection: new vscode.Range(position, position),
            viewColumn: vscode.ViewColumn.Beside,
          });
          return;
        }
        case 'exportCsv':
          await this.exportCsv();
          return;
        case 'importCsv':
          await this.importCsv();
          return;
        case 'autoTranslate':
          await this.autoTranslate(message.culture);
          return;
        case 'configureTranslation':
          if (await this.services.translator.configure()) {
            await this.pushState();
          }
          return;
        case 'scanUsages':
          this.usages = undefined;
          await this.scanUsages();
          return;
        case 'scan':
          await this.scan();
          return;
        case 'applyExtraction':
          await this.applyExtraction(message.items);
          return;
      }
    } catch (error) {
      this.services.logger.error(`Translation Studio: ${message.type} failed`, error);
      this.post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      this.post({ type: 'busy' });
    }
  }

  private async requireSet(action: (set: LocalizationSet) => Promise<void>, refresh = true): Promise<void> {
    if (!this.set) {
      throw new Error('No Avalonia project is selected.');
    }
    await action(this.set);
    if (refresh) {
      await this.reload();
    }
  }

  private async initialize(format: LocalizationFormat): Promise<void> {
    await this.requireSet(async (set) => {
      this.set = await this.services.localization.initialize(set, format);
    });
  }

  async scanUsages(): Promise<void> {
    if (!this.set?.initialized || this.usages) {
      return;
    }
    this.usages = await this.services.localization.findUsages(this.set);
    await this.pushState();
  }

  private async addKey(key: string, value: string): Promise<void> {
    if (!isValidKey(key)) {
      throw new Error(`'${key}' is not a valid key.`);
    }
    await this.requireSet(async (set) => {
      const ready = set.initialized ? set : await this.services.localization.initialize(set);
      const table = await this.services.localization.load(ready);
      if (table.entries.has(key)) {
        throw new Error(`Key '${key}' already exists.`);
      }
      await this.services.localization.applyChanges(ready, [{ culture: '', key, value }]);
      this.set = ready;
    });
  }

  private async deleteKey(key: string): Promise<void> {
    const references = this.usages?.get(key)?.length ?? 0;
    const choice = await vscode.window.showWarningMessage(
      `Delete '${key}' from all languages?`,
      {
        modal: true,
        detail:
          references > 0 ? `It is still referenced ${references} time(s); those references will no longer compile or resolve.` : undefined,
      },
      'Delete',
    );
    if (choice === 'Delete') {
      await this.requireSet((set) => this.services.localization.deleteKey(set, key));
    }
  }

  private async renameKey(oldKey: string, newKey: string): Promise<void> {
    if (!isValidKey(newKey)) {
      throw new Error(`'${newKey}' is not a valid key.`);
    }
    await this.requireSet(async (set) => {
      const table = await this.services.localization.load(set);
      if (table.entries.has(newKey)) {
        throw new Error(`Key '${newKey}' already exists.`);
      }
      const updated = await this.services.localization.renameKey(set, oldKey, newKey);
      this.usages = undefined;
      void vscode.window.setStatusBarMessage(`Renamed ${oldKey} → ${newKey} (${updated} reference(s) updated)`, 4000);
    });
    await this.scanUsages();
  }

  async addLanguage(): Promise<void> {
    await this.requireSet(async (set) => {
      const existing = new Set(set.files.map((f) => f.culture));
      const picks: (vscode.QuickPickItem & { culture?: string })[] = COMMON_CULTURES.filter((c) => !existing.has(c.name)).map((c) => ({
        label: c.name,
        description: c.label,
        culture: c.name,
      }));
      picks.unshift({ label: '$(edit) Other culture…', description: 'Type any .NET culture name', alwaysShow: true });
      const pick = await vscode.window.showQuickPick(picks, {
        title: 'Add Language',
        placeHolder: 'Select a culture',
        matchOnDescription: true,
      });
      if (!pick) {
        return;
      }
      let culture = pick.culture;
      if (!culture) {
        culture = await vscode.window.showInputBox({
          title: 'Add Language',
          prompt: 'Culture name, e.g. bg-BG, pt-BR, sr-Latn-RS',
          validateInput: (value) =>
            !isValidCultureName(value.trim())
              ? 'Not a valid culture name.'
              : existing.has(value.trim())
                ? 'This language already exists.'
                : undefined,
        });
      }
      if (culture) {
        this.set = await this.services.localization.addLanguage(set, culture.trim());
      }
    });
  }

  private async exportCsv(): Promise<void> {
    await this.requireSet(async (set) => {
      const table = await this.services.localization.load(set);
      const header = ['key', ...table.cultures.map((c) => c || set.defaultCulture), 'comment'];
      const rows = [...table.entries].map(([key, entry]) => [
        key,
        ...table.cultures.map((c) => entry.values.get(c) ?? ''),
        entry.comment ?? '',
      ]);
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(set.dirUri, `${set.baseName}.csv`),
        filters: { CSV: ['csv'] },
      });
      if (target) {
        await writeText(target, '﻿' + toCsv([header, ...rows]));
        void vscode.window.showInformationMessage(`Exported ${rows.length} keys to ${displayPath(target)}.`);
      }
    }, false);
  }

  private async importCsv(): Promise<void> {
    await this.requireSet(async (set) => {
      const [source] =
        (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { CSV: ['csv'] }, defaultUri: set.dirUri })) ?? [];
      if (!source) {
        return;
      }
      const [header, ...rows] = parseCsv(await readText(source));
      if (!header || header[0]?.toLowerCase() !== 'key') {
        throw new Error('The first column of the CSV header must be "key".');
      }
      const columnCultures = header.map((name) => (name === set.defaultCulture ? '' : name));
      const known = new Set(set.files.map((f) => f.culture));
      const unknown = header.slice(1).filter((name, i) => name !== 'comment' && !known.has(columnCultures[i + 1]));
      const changes = [];
      for (const row of rows) {
        const key = row[0]?.trim();
        if (!key || !isValidKey(key)) {
          continue;
        }
        for (let i = 1; i < header.length; i++) {
          const culture = columnCultures[i];
          const value = row[i];
          if (header[i] !== 'comment' && known.has(culture) && value !== undefined && value !== '') {
            changes.push({ culture, key, value });
          }
        }
      }
      await this.services.localization.applyChanges(set, changes);
      void vscode.window.showInformationMessage(
        `Imported ${changes.length} value(s).${unknown.length ? ` Skipped unknown languages: ${unknown.join(', ')} (add them first).` : ''}`,
      );
    });
  }

  private async autoTranslate(culture: string): Promise<void> {
    const translator = this.services.translator;
    if (!translator.isConfigured() && !(await translator.configure())) {
      return;
    }
    await this.requireSet(async (set) => {
      const table = await this.services.localization.load(set);
      const missing = new Map<string, string>();
      for (const [key, entry] of table.entries) {
        const source = entry.values.get('');
        if (source && !entry.values.get(culture)) {
          missing.set(key, source);
        }
      }
      if (missing.size === 0) {
        void vscode.window.showInformationMessage(`Nothing to translate: '${culture}' has no missing values.`);
        return;
      }
      const host = (() => {
        try {
          return new URL(config.translationEndpoint()).host;
        } catch {
          return 'the configured endpoint';
        }
      })();
      const send = 'Send';
      const choice = await vscode.window.showWarningMessage(
        `Send ${missing.size} string(s) to ${host} for translation to ${culture}?`,
        { modal: true, detail: 'The source texts and keys are sent to the configured translation endpoint.' },
        send,
      );
      if (choice !== send) {
        return;
      }
      this.post({ type: 'busy', message: `Translating ${missing.size} string(s) to ${culture}…` });
      const outcome = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Translating to ${culture}`, cancellable: true },
        (progress, token) => translator.translate(missing, set.defaultCulture, culture, progress, token),
      );
      await this.services.localization.applyChanges(
        set,
        [...outcome.translations].map(([key, value]) => ({ culture, key, value })),
      );
      this.post({ type: 'busy' });
      void vscode.window.showInformationMessage(
        `Translated ${outcome.translations.size} string(s) to ${culture}.${outcome.rejected.length ? ` ${outcome.rejected.length} were rejected (missing or broken placeholders); see the Avalonia log.` : ''}`,
      );
    });
  }

  // -------------------------------------------------------------------------------------------
  // Extraction

  async scan(scope?: vscode.Uri): Promise<void> {
    if (!this.set) {
      return;
    }
    this.post({ type: 'show', tab: 'extract' });
    this.post({ type: 'busy', message: 'Scanning for hard-coded strings…' });
    this.extraction = await this.services.extraction.scan(this.set, scope);
    this.post({ type: 'busy' });
    this.post({
      type: 'extraction',
      items: this.extraction.map(({ fileUri: _f, raw: _r, source: _s, ...row }) => row),
      scope: scope ? displayPath(scope) : this.set.project.name,
    });
  }

  private async applyExtraction(selection: readonly { id: string; key: string }[]): Promise<void> {
    await this.requireSet(async (set) => {
      const keys = new Map(selection.map((s) => [s.id, s.key]));
      this.post({ type: 'busy', message: `Extracting ${keys.size} string(s)…` });
      const result = await this.services.extraction.apply(set, this.extraction, keys);
      this.set = result.set;
      this.extraction = this.extraction.filter((item) => !keys.has(item.id));
      this.usages = undefined;
      this.post({ type: 'busy' });
      this.post({
        type: 'extraction',
        items: this.extraction.map(({ fileUri: _f, raw: _r, source: _s, ...row }) => row),
        scope: '',
      });
      const skipped = result.skippedFiles.length
        ? ` Skipped ${result.skippedFiles.length} file(s) changed since the scan: ${result.skippedFiles.join(', ')}.`
        : '';
      void vscode.window.showInformationMessage(`Extracted ${result.extracted} string(s) from ${result.files} file(s).${skipped}`);
    });
    await this.scanUsages();
  }

  /** Project of the current set, for commands that act on "the studio's project". */
  get project(): AvaloniaProject | undefined {
    return this.set?.project;
  }

  static get instance(): TranslationStudioPanel | undefined {
    return TranslationStudioPanel.current;
  }
}
