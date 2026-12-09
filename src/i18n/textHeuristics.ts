// Heuristics deciding whether a literal looks like user-facing text. Pure module (no `vscode` import).

export type NonUiReason =
  | 'empty'
  | 'no letters'
  | 'url'
  | 'file path'
  | 'sql'
  | 'regex'
  | 'format string'
  | 'identifier'
  | 'color'
  | 'mime type'
  | 'markup'
  | 'geometry'
  | 'resource uri';

const SQL =
  /^\s*(select\s+.+\s+from\b|insert\s+into\b|update\s+\w+\s+set\b|delete\s+from\b|create\s+(table|index|view)\b|alter\s+table\b|drop\s+(table|index)\b|with\s+\w+\s+as\s*\()/is;
const URL = /^[a-z][\w+.-]*:\/\/|^(mailto|tel|data|file|avares|resm):/i;
const WINDOWS_PATH = /^[a-zA-Z]:[\\/]|\\\\|^\.{1,2}[\\/]/;
const UNIX_PATH = /^(\/|~\/)[\w.-]+(\/[\w.-]*)*$/;
const FILE_NAME =
  /^[\w.-]+\.(json|xml|axaml|xaml|png|jpe?g|svg|ico|gif|txt|csv|db|sqlite|dll|exe|log|config|ini|ttf|otf|wav|mp3|mp4|zip|md|html?|css|js|resx)$/i;
const REGEX_HINTS = /(\\[dwsbDWSB]|\[\^?[\w-]+\]|\(\?[:=!<]|[*+?]\)|\^\(|\)\$|\{\d+,\d*\}|^\^|\$$)/;
const FORMAT_ONLY = /^(\{\d+(:[^}]*)?\}|[\s\-/:.,])+$/;
const DATE_FORMAT = /^[yMdHhmsftzK\s\-/:.,'T]+$/;
const COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const MIME = /^(application|text|image|audio|video|multipart|font)\/[\w.+-]+$/i;
const MARKUP = /^\s*<[\w!?/][^>]*>/;
/** Path mini-language (`M20 11H7.83l5.59-5.59…`, `F1 M0,0 L10,10 Z`), used for icons. */
const GEOMETRY = /^(F[01]\s*)?[Mm][\s\d.,eE+\-MmLlHhVvCcSsQqTtAaZz]*$/;
/** `MainWindow`, `user_name`, `app.settings.json`, `btnSave`, `SOME_CONSTANT`, `kebab-case-id`. */
const IDENTIFIER_LIKE = /^[A-Za-z_][\w]*([.:\-/][\w]+)+$|^[a-z]+[A-Z]\w*$|^[A-Z][a-z0-9]+([A-Z][a-z0-9]*)+$|^\w*_\w*$|^[A-Z0-9_]{2,}$/;

/** Returns why a string is clearly not UI text, or `undefined` if it may be UI text. */
export function nonUiReason(value: string): NonUiReason | undefined {
  const text = value.trim();
  if (text.length === 0) {
    return 'empty';
  }
  if (!/\p{L}/u.test(text)) {
    return 'no letters';
  }
  if (URL.test(text)) {
    return /^(avares|resm):/i.test(text) ? 'resource uri' : 'url';
  }
  if (WINDOWS_PATH.test(text) || UNIX_PATH.test(text) || FILE_NAME.test(text)) {
    return 'file path';
  }
  if (SQL.test(text)) {
    return 'sql';
  }
  if (COLOR.test(text)) {
    return 'color';
  }
  if (MIME.test(text)) {
    return 'mime type';
  }
  if (MARKUP.test(text)) {
    return 'markup';
  }
  if (GEOMETRY.test(text) && /^(F[01]\s*)?[Mm]\s*[-+.\d]/.test(text)) {
    return 'geometry';
  }
  if (FORMAT_ONLY.test(text) || (!/\s/.test(text) && DATE_FORMAT.test(text) && /(yy|MM|dd|HH|mm|ss)/.test(text))) {
    return 'format string';
  }
  if (!/\s/.test(text) && REGEX_HINTS.test(text)) {
    return 'regex';
  }
  if (!/\s/.test(text) && IDENTIFIER_LIKE.test(text)) {
    return 'identifier';
  }
  return undefined;
}

/**
 * True when the text reads like a sentence or phrase rather than a single token. With `strict`, a single
 * word only counts when it ends like a sentence ("Done!"), so a bare "Save" passed to an unknown API is not
 * suggested; without it, capitalized words ("Save", "Name:") are accepted too.
 */
export function looksLikeNaturalLanguage(value: string, strict = false): boolean {
  const text = value.trim();
  const words = text.split(/\s+/).filter((word) => /\p{L}/u.test(word));
  if (words.length >= 2) {
    return true;
  }
  return /[.!?…]$/.test(text) || (!strict && /^\p{Lu}[\p{Ll}\p{M}]+:?$/u.test(text));
}

/** Collapses XML whitespace the way XAML does for element text content. */
export function normalizeXamlWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
