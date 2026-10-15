// Request building and response validation for LLM-based auto-translation. Pure module.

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
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('The translation endpoint did not return a JSON object.');
  }
  const parsed = JSON.parse(content.slice(start, end + 1)) as Record<string, unknown>;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string') {
      result[key] = value;
    }
  }
  return result;
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\d+(?:,[^}:]*)?(?::[^}]*)?\}/g)].map((m) => m[0]).sort();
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
