import * as vscode from 'vscode';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { buildChatRequest, chunk, keepsPlaceholders, parseChatResponse } from './translationPrompt';

const SECRET_KEY = 'avalonia.translation.apiKey';
const BATCH_SIZE = 40;

export interface TranslationOutcome {
  readonly translations: Map<string, string>;
  readonly rejected: readonly string[];
}

/** Translates strings through a user-configured, OpenAI-compatible chat completions endpoint. */
export class AutoTranslator {
  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly logger: Logger,
  ) {}

  isConfigured(): boolean {
    return config.translationEndpoint().length > 0 && config.translationModel().length > 0;
  }

  /** Walks the user through endpoint, model and API key. Returns true when configured. */
  async configure(): Promise<boolean> {
    const section = config.section();
    const endpoint = await vscode.window.showInputBox({
      title: 'Auto-Translate (1/3): endpoint',
      prompt: 'OpenAI-compatible chat completions URL',
      value: config.translationEndpoint() || 'https://api.openai.com/v1/chat/completions',
      validateInput: (value) => (/^https?:\/\/\S+$/.test(value.trim()) ? undefined : 'Enter an http(s) URL.'),
      ignoreFocusOut: true,
    });
    if (!endpoint) {
      return false;
    }
    const model = await vscode.window.showInputBox({
      title: 'Auto-Translate (2/3): model',
      prompt: 'Model name sent with each request',
      value: config.translationModel(),
      validateInput: (value) => (value.trim() ? undefined : 'Enter a model name.'),
      ignoreFocusOut: true,
    });
    if (!model) {
      return false;
    }
    const key = await vscode.window.showInputBox({
      title: 'Auto-Translate (3/3): API key',
      prompt: 'Stored in VS Code secret storage. Leave empty for endpoints without authentication.',
      password: true,
      ignoreFocusOut: true,
    });
    if (key === undefined) {
      return false;
    }
    await section.update('i18n.translation.endpoint', endpoint.trim(), vscode.ConfigurationTarget.Global);
    await section.update('i18n.translation.model', model.trim(), vscode.ConfigurationTarget.Global);
    if (key.trim()) {
      await this.secrets.store(SECRET_KEY, key.trim());
    } else {
      await this.secrets.delete(SECRET_KEY);
    }
    return true;
  }

  async setApiKey(): Promise<void> {
    const key = await vscode.window.showInputBox({ title: 'Auto-Translate API key', password: true, ignoreFocusOut: true });
    if (key !== undefined) {
      await (key.trim() ? this.secrets.store(SECRET_KEY, key.trim()) : this.secrets.delete(SECRET_KEY));
      void vscode.window.showInformationMessage(key.trim() ? 'Avalonia: API key saved.' : 'Avalonia: API key removed.');
    }
  }

  async translate(
    strings: ReadonlyMap<string, string>,
    sourceCulture: string,
    targetCulture: string,
    progress: vscode.Progress<{ message?: string; increment?: number }>,
    token: vscode.CancellationToken,
  ): Promise<TranslationOutcome> {
    const endpoint = config.translationEndpoint();
    const model = config.translationModel();
    const apiKey = await this.secrets.get(SECRET_KEY);
    const translations = new Map<string, string>();
    const rejected: string[] = [];
    const batches = chunk([...strings], BATCH_SIZE);

    for (const [index, batch] of batches.entries()) {
      if (token.isCancellationRequested) {
        break;
      }
      progress.report({ message: `batch ${index + 1} of ${batches.length}`, increment: 100 / batches.length });
      const controller = new AbortController();
      const cancel = token.onCancellationRequested(() => controller.abort());
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify(buildChatRequest({ sourceCulture, targetCulture, strings: Object.fromEntries(batch) }, model)),
          signal: controller.signal,
        });
        if (!response.ok) {
          const detail = (await response.text()).slice(0, 300);
          throw new Error(`HTTP ${response.status} ${response.statusText}${detail ? `: ${detail}` : ''}`);
        }
        const result = parseChatResponse(await response.json());
        for (const [key, source] of batch) {
          const translated = result[key];
          if (translated === undefined || translated.trim() === '') {
            rejected.push(key);
          } else if (!keepsPlaceholders(source, translated)) {
            this.logger.warn(`Rejected translation for ${key}: placeholders differ ("${source}" → "${translated}")`);
            rejected.push(key);
          } else {
            translations.set(key, translated);
          }
        }
      } finally {
        cancel.dispose();
      }
    }
    return { translations, rejected };
  }
}
