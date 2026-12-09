// Semantic resource key generation. Pure module (no `vscode` import).

import { isCSharpKeyword } from '../util/naming';

export interface KeyContext {
  /** View or class name, e.g. `MainWindow`, `LoginViewModel`. */
  readonly view?: string;
  /** `x:Name`, element type or member, e.g. `SubmitButton`. */
  readonly element?: string;
  /** Property, e.g. `Content`, `Watermark`. */
  readonly property?: string;
  /** The text itself, used for `{Text}` and as a fallback. */
  readonly text: string;
}

export const DEFAULT_KEY_PATTERN = '{View}_{Element}_{Property}';

/** `submit-button` → `SubmitButton`, `ToolTip.Tip` → `ToolTipTip`. Keeps only identifier characters. */
export function pascalCase(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((part) => part.length > 0)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');
}

/** First few meaningful words of a text in PascalCase: `"Please enter your name"` → `PleaseEnterYourName`. */
export function textToKeyPart(text: string, maxWords = 4): string {
  const words = text
    .replace(/\{\d+[^}]*\}/g, ' ')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .slice(0, maxWords);
  return words.map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join('');
}

/** Builds a key from a pattern such as `{View}_{Element}_{Property}`; empty tokens are dropped. */
export function generateKey(context: KeyContext, pattern = DEFAULT_KEY_PATTERN): string {
  const textPart = textToKeyPart(context.text) || 'Text';
  const values: Record<string, string> = {
    View: pascalCase(context.view ?? ''),
    Element: pascalCase(context.element ?? ''),
    Property: pascalCase(context.property ?? ''),
    Text: textPart,
  };
  let key = pattern.replace(/\{(View|Element|Property|Text)\}/g, (_m, token: string) => values[token]);
  key = key.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  // Without an element and a property the key would not say what the text is: append the text.
  if (!pattern.includes('{Text}') && !values.Element && !values.Property) {
    key = key ? `${key}_${textPart}` : textPart;
  }
  return sanitizeKey(key || textPart);
}

/** Makes a key usable as a C# property name and an XAML resource key. */
export function sanitizeKey(key: string): string {
  let result = key.replace(/[^\p{L}\p{N}_]/gu, '_').replace(/_+/g, '_');
  if (!/^[\p{L}_]/u.test(result)) {
    result = `_${result}`;
  }
  if (isCSharpKeyword(result)) {
    result = `_${result}`;
  }
  return result;
}

export function isValidKey(key: string): boolean {
  return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(key) && !isCSharpKeyword(key);
}

/**
 * Picks a key for `value`: reuses an existing key that already holds the same text, otherwise
 * appends `_2`, `_3`… until the key is free. `taken` is updated with the result.
 */
export function allocateKey(baseKey: string, value: string, taken: Map<string, string>): { key: string; reused: boolean } {
  for (const [key, existing] of taken) {
    if (existing === value && (key === baseKey || key.startsWith(`${baseKey}_`))) {
      return { key, reused: true };
    }
  }
  let key = baseKey;
  for (let n = 2; taken.has(key); n++) {
    key = `${baseKey}_${n}`;
  }
  taken.set(key, value);
  return { key, reused: false };
}
