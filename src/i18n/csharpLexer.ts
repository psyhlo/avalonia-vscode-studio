// A small C# lexer: enough to find string literals and the tokens around them, skipping comments and
// preprocessor lines and correctly handling interpolated, verbatim and raw strings. Pure module.

export type TokenKind = 'identifier' | 'string' | 'char' | 'number' | 'punct';

export interface InterpolationHole {
  /** Range of the expression (excluding alignment and format). */
  readonly exprStart: number;
  readonly exprEnd: number;
  /** `,alignment` and/or `:format` text including the leading separator, e.g. `:N2`. */
  readonly suffix: string;
}

export interface StringInfo {
  readonly verbatim: boolean;
  readonly interpolated: boolean;
  readonly raw: boolean;
  /** UTF-8 `u8` suffix. */
  readonly utf8: boolean;
  /** Literal text segments (still escaped) between holes; `segments.length === holes.length + 1`. */
  readonly segments: readonly string[];
  readonly holes: readonly InterpolationHole[];
}

export interface Token {
  readonly kind: TokenKind;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly string?: StringInfo;
}

const MULTI_CHAR_PUNCT = [
  '??=',
  '>>=',
  '<<=',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '??',
  '?.',
  '&&',
  '||',
  '::',
  '++',
  '--',
  '->',
];
const IDENT_START = /[\p{L}\p{Nl}_]/u;
const IDENT_PART = /[\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}]/u;

export function tokenizeCSharp(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  let i = 0;
  let lineStart = true;

  while (i < length) {
    const ch = source[i];

    if (ch === '\n') {
      lineStart = true;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '#' && lineStart) {
      // Preprocessor directive: skip the rest of the line.
      while (i < length && source[i] !== '\n') {
        i++;
      }
      continue;
    }
    lineStart = false;

    if (ch === '/' && source[i + 1] === '/') {
      while (i < length && source[i] !== '\n') {
        i++;
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? length : end + 2;
      continue;
    }

    const stringToken = tryLexString(source, i);
    if (stringToken) {
      tokens.push(stringToken);
      i = stringToken.end;
      continue;
    }

    if (ch === "'") {
      let j = i + 1;
      while (j < length && source[j] !== "'" && source[j] !== '\n') {
        j += source[j] === '\\' ? 2 : 1;
      }
      const end = Math.min(j + 1, length);
      tokens.push({ kind: 'char', start: i, end, text: source.slice(i, end) });
      i = end;
      continue;
    }

    if (/\d/.test(ch) || (ch === '.' && /\d/.test(source[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < length && /[\w.]/.test(source[j])) {
        // Stop at member access on an integer literal such as `1.ToString()`.
        if (source[j] === '.' && !/\d/.test(source[j + 1] ?? '')) {
          break;
        }
        j++;
      }
      tokens.push({ kind: 'number', start: i, end: j, text: source.slice(i, j) });
      i = j;
      continue;
    }

    if (IDENT_START.test(ch) || (ch === '@' && IDENT_START.test(source[i + 1] ?? ''))) {
      let j = ch === '@' ? i + 2 : i + 1;
      while (j < length && IDENT_PART.test(source[j])) {
        j++;
      }
      const text = source.slice(i, j);
      tokens.push({ kind: 'identifier', start: i, end: j, text: text.startsWith('@') ? text.slice(1) : text });
      i = j;
      continue;
    }

    const multi = MULTI_CHAR_PUNCT.find((op) => source.startsWith(op, i));
    const text = multi ?? ch;
    tokens.push({ kind: 'punct', start: i, end: i + text.length, text });
    i += text.length;
  }
  return tokens;
}

/** Lexes a string literal starting at `start` (any of `"`, `@"`, `$"`, `$@"`, `@$"`, `"""`, `$"""`), or returns undefined. */
function tryLexString(source: string, start: number): Token | undefined {
  let i = start;
  let interpolated = false;
  let verbatim = false;
  let dollarCount = 0;
  while (source[i] === '$' || source[i] === '@') {
    if (source[i] === '$') {
      interpolated = true;
      dollarCount++;
    } else {
      verbatim = true;
    }
    i++;
    if (i - start > 12) {
      return undefined;
    }
  }
  if (source[i] !== '"') {
    return undefined;
  }

  // Raw string literal: three or more quotes.
  let quoteCount = 0;
  while (source[i + quoteCount] === '"') {
    quoteCount++;
  }
  if (quoteCount >= 3 && !verbatim) {
    const delimiter = '"'.repeat(quoteCount);
    const close = source.indexOf(delimiter, i + quoteCount);
    let end = close < 0 ? source.length : close + quoteCount;
    while (source[end] === '"') {
      end++;
    }
    return {
      kind: 'string',
      start,
      end,
      text: source.slice(start, end),
      string: { verbatim: false, interpolated, raw: true, utf8: false, segments: [], holes: [] },
    };
  }
  void dollarCount;

  i++; // opening quote
  const segments: string[] = [];
  const holes: InterpolationHole[] = [];
  let segmentStart = i;
  const length = source.length;

  while (i < length) {
    const ch = source[i];
    if (verbatim) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          i += 2;
          continue;
        }
        break;
      }
    } else {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"' || ch === '\n') {
        break;
      }
    }
    if (interpolated && ch === '{') {
      if (source[i + 1] === '{') {
        i += 2;
        continue;
      }
      segments.push(source.slice(segmentStart, i));
      const hole = lexHole(source, i + 1);
      holes.push(hole.hole);
      i = hole.end + 1; // after '}'
      segmentStart = i;
      continue;
    }
    if (interpolated && ch === '}' && source[i + 1] === '}') {
      i += 2;
      continue;
    }
    i++;
  }
  segments.push(source.slice(segmentStart, Math.min(i, length)));
  // Do not consume a terminating newline when an unclosed non-verbatim string reaches EOL.
  let end = i < length && source[i] === '"' ? i + 1 : Math.min(i, length);
  let utf8 = false;
  if (/^u8/i.test(source.slice(end, end + 2))) {
    utf8 = true;
    end += 2;
  }
  return {
    kind: 'string',
    start,
    end,
    text: source.slice(start, end),
    string: { verbatim, interpolated, raw: false, utf8, segments, holes },
  };
}

/** Lexes an interpolation hole starting after `{`; returns the hole and the offset of its closing `}`. */
function lexHole(source: string, start: number): { hole: InterpolationHole; end: number } {
  let depth = 0;
  let i = start;
  let exprEnd = -1;
  const length = source.length;
  while (i < length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      while (i < length && source[i] !== '\n') {
        i++;
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const commentEnd = source.indexOf('*/', i + 2);
      i = commentEnd < 0 ? length : commentEnd + 2;
      continue;
    }
    const nested = tryLexString(source, i);
    if (nested) {
      i = nested.end;
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < length && source[i] !== "'" && source[i] !== '\n') {
        i += source[i] === '\\' ? 2 : 1;
      }
      if (i < length && source[i] === "'") {
        i++;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ')' || ch === ']') {
      depth--;
    } else if (ch === '}') {
      if (depth === 0) {
        break;
      }
      depth--;
    } else if ((ch === ':' || ch === ',') && depth === 0 && exprEnd < 0) {
      // `::` (alias qualifier) is not a format separator.
      if (!(ch === ':' && (source[i + 1] === ':' || source[i - 1] === ':'))) {
        exprEnd = i;
      }
    }
    i++;
  }
  const end = Math.min(i, length);
  const expressionEnd = exprEnd < 0 ? end : exprEnd;
  return {
    hole: { exprStart: start, exprEnd: expressionEnd, suffix: source.slice(expressionEnd, end) },
    end,
  };
}

/** Decodes an escaped (non-raw) string segment. */
export function decodeCSharpSegment(segment: string, verbatim: boolean, interpolated: boolean): string {
  let text = segment;
  if (interpolated) {
    text = text.replace(/\{\{/g, '{').replace(/\}\}/g, '}');
  }
  if (verbatim) {
    return text.replace(/""/g, '"');
  }
  return text.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|x[0-9a-fA-F]{1,4}|.)/g, (_m, esc: string) => {
    switch (esc[0]) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case '0':
        return '\0';
      case 'a':
        return '\x07';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case 'v':
        return '\v';
      case 'e':
        return '\x1b';
      case 'u':
      case 'U':
      case 'x': {
        const cp = parseInt(esc.slice(1), 16);
        return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : esc;
      }
      default:
        return esc;
    }
  });
}
