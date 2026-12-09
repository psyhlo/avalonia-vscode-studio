import * as vscode from 'vscode';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { buildChatRequest, chunk, keepsPlaceholders, parseChatResponse, validateTranslationEndpoint } from './translationPrompt';

export { validateTranslationEndpoint };

const SECRET_KEY = 'avalonia.translation.apiKey';
const BATCH_SIZE = 40;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_RETRY_DELAY_MS = 10_000;

function redactSecret(text: string, secret: string | undefined): string {
  if (!secret || secret.length < 4) {
    return text;
  }
  return text.split(secret).join('[REDACTED]');
}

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
      validateInput: (value) => validateTranslationEndpoint(value),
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
    const endpointError = validateTranslationEndpoint(endpoint);
    if (endpointError) {
      throw new Error(`Invalid auto-translate endpoint: ${endpointError}`);
    }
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
      const payload = JSON.stringify(buildChatRequest({ sourceCulture, targetCulture, strings: Object.fromEntries(batch) }, model));
      const response = await this.fetchWithRetry(endpoint, payload, apiKey, token);
      if (!response) {
        break;
      }
      if (!response.ok) {
        const rawDetail = (await response.text().catch(() => '')).slice(0, 300);
        const detail = redactSecret(rawDetail, apiKey);
        throw new Error(`HTTP ${response.status} ${response.statusText}${detail ? `: ${detail}` : ''}`);
      }
      const result = parseChatResponse(await response.json());
      for (const [key, source] of batch) {
        const translated = Object.prototype.hasOwnProperty.call(result, key) ? result[key] : undefined;
        if (typeof translated !== 'string' || translated.trim() === '') {
          rejected.push(key);
        } else if (!keepsPlaceholders(source, translated)) {
          this.logger.warn(`Rejected translation for ${key}: placeholders differ ("${source}" → "${translated}")`);
          rejected.push(key);
        } else {
          translations.set(key, translated);
        }
      }
    }
    return { translations, rejected };
  }

  private async fetchWithRetry(
    endpoint: string,
    body: string,
    apiKey: string | undefined,
    token: vscode.CancellationToken,
  ): Promise<Response | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (token.isCancellationRequested) {
        return undefined;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new Error('Translation request timed out.')), REQUEST_TIMEOUT_MS);
      const cancel = token.onCancellationRequested(() => controller.abort());
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
          body,
          redirect: 'error',
          signal: controller.signal,
        });
        if (response.status === 429 && attempt === 0) {
          const retryAfter = Number(response.headers.get('retry-after'));
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, MAX_RETRY_DELAY_MS) : 2000;
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, delayMs);
            const sub = token.onCancellationRequested(() => {
              clearTimeout(t);
              sub.dispose();
              resolve();
            });
          });
          continue;
        }
        return response;
      } catch (error) {
        if (token.isCancellationRequested) {
          return undefined;
        }
        if (error instanceof Error) {
          // eslint-disable-next-line preserve-caught-error -- omit raw cause so unredacted secrets cannot leak
          throw new Error(redactSecret(error.message, apiKey));
        }
        throw error;
      } finally {
        clearTimeout(timeout);
        cancel.dispose();
      }
    }
    return undefined;
  }
}
