// Request building and response validation for LLM-based auto-translation. Pure module.

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Validates that an endpoint URL uses HTTPS, or HTTP strictly on a local loopback host,
 * preventing cleartext credential transmission and accidental SSRF.
 */
export function validateTranslationEndpoint(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Enter an HTTPS URL (or http://localhost for a local model server).';
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return 'Enter a valid URL.';
  }
  if (url.protocol === 'https:') {
    return undefined;
  }
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return undefined;
  }
  return 'Use https:// for remote endpoints (http:// is allowed only for localhost / 127.0.0.1 / ::1).';
}

export interface TranslationBatch {
  readonly sourceCulture: string;
  readonly targetCulture: string;
  /** Key → source text. */
  readonly strings: Readonly<Record<string, string>>;
}

export const SYSTEM_PROMPT = [
  'You translate user interface strings of a desktop application.',
  'Reply with a single JSON object that maps every input key to its translation, and nothing else.',
  'Keep placeholders such as {0}, {1:N2} and doubled braces {{ }} exactly as they are.',
  'Keep leading/trailing whitespace, punctuation style and keyboard accelerators (e.g. a leading underscore).',
  'Use the concise, natural wording a native UI would use. Do not translate product names.',
].join(' ');

export function buildChatRequest(batch: TranslationBatch, model: string): unknown {
  return {
    model,
    temperature: 0,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: JSON.stringify({ sourceCulture: batch.sourceCulture, targetCulture: batch.targetCulture, strings: batch.strings }),
      },
    ],
  };
}

/** Extracts the JSON object from a chat completion (tolerates code fences and surrounding prose). */
export function parseChatResponse(body: unknown): Record<string, string> {
  const content = (body as { choices?: { message?: { content?: string } }[] })?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new Error('The translation endpoint returned no message content.');
  }
  // Prefer the contents of a fenced block if present so surrounding prose with `{...}` does not break parsing.
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(content);
  const candidate = fenced ? fenced[1] : content;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('The translation endpoint did not return a JSON object.');
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('The translation endpoint did not return a JSON object.');
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'string') {
      Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return result;
}

function placeholders(text: string): string[] {
  // Strip escaped literal braces (`{{` / `}}`) before matching composite format placeholders.
  const unescaped = text.replace(/\{\{|\}\}/g, '');
  return [...unescaped.matchAll(/\{\d+(?:,[^}:]*)?(?::[^}]*)?\}/g)].map((m) => m[0]).sort();
}

/** A translation is only accepted when it keeps exactly the same composite-format placeholders. */
export function keepsPlaceholders(source: string, translation: string): boolean {
  const a = placeholders(source);
  const b = placeholders(translation);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    result.push(items.slice(i, i + size));
  }
  return result;
}
