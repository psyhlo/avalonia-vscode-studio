// Tolerant XML tokenizer that keeps source offsets, so callers can edit files in place without
// reformatting them. Pure module (no `vscode` import).

export interface XmlAttribute {
  readonly name: string;
  readonly nameStart: number;
  /** Offset of the first character inside the quotes (or of the value if unquoted). */
  readonly valueStart: number;
  /** Offset just after the last character inside the quotes. */
  readonly valueEnd: number;
  readonly quote: '"' | "'" | '';
  /** Raw (undecoded) attribute value. */
  readonly rawValue: string;
}

export interface XmlStartTag {
  readonly type: 'startTag';
  readonly name: string;
  readonly start: number;
  /** Offset just after the closing `>`. */
  readonly end: number;
  readonly selfClosing: boolean;
  readonly attributes: readonly XmlAttribute[];
}

export interface XmlEndTag {
  readonly type: 'endTag';
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

export interface XmlText {
  readonly type: 'text';
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

export interface XmlOther {
  readonly type: 'comment' | 'cdata' | 'processingInstruction' | 'doctype';
  readonly start: number;
  readonly end: number;
}

export type XmlToken = XmlStartTag | XmlEndTag | XmlText | XmlOther;

const NAME_CHAR = /[^\s=/>"'<]/;

export function tokenizeXml(text: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  let i = 0;
  const length = text.length;

  const skipTo = (terminator: string, from: number): number => {
    const index = text.indexOf(terminator, from);
    return index < 0 ? length : index + terminator.length;
  };

  while (i < length) {
    if (text[i] !== '<') {
      const next = text.indexOf('<', i);
      const end = next < 0 ? length : next;
      tokens.push({ type: 'text', start: i, end, raw: text.slice(i, end) });
      i = end;
      continue;
    }
    if (text.startsWith('<!--', i)) {
      const end = skipTo('-->', i + 4);
      tokens.push({ type: 'comment', start: i, end });
      i = end;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = skipTo(']]>', i + 9);
      tokens.push({ type: 'cdata', start: i, end });
      i = end;
      continue;
    }
    if (text.startsWith('<?', i)) {
      const end = skipTo('?>', i + 2);
      tokens.push({ type: 'processingInstruction', start: i, end });
      i = end;
      continue;
    }
    if (text.startsWith('<!', i)) {
      const end = skipTo('>', i + 2);
      tokens.push({ type: 'doctype', start: i, end });
      i = end;
      continue;
    }
    if (text.startsWith('</', i)) {
      let j = i + 2;
      while (j < length && NAME_CHAR.test(text[j])) {
        j++;
      }
      const name = text.slice(i + 2, j);
      const end = skipTo('>', j);
      tokens.push({ type: 'endTag', name, start: i, end });
      i = end;
      continue;
    }

    // Start tag.
    const start = i;
    let j = i + 1;
    while (j < length && NAME_CHAR.test(text[j])) {
      j++;
    }
    const name = text.slice(i + 1, j);
    if (name.length === 0) {
      // A stray '<' in text.
      tokens.push({ type: 'text', start: i, end: i + 1, raw: '<' });
      i++;
      continue;
    }
    const attributes: XmlAttribute[] = [];
    let selfClosing = false;
    let end = length;
    while (j < length) {
      const ch = text[j];
      if (/\s/.test(ch)) {
        j++;
        continue;
      }
      if (ch === '>') {
        end = j + 1;
        break;
      }
      if (ch === '/' && text[j + 1] === '>') {
        selfClosing = true;
        end = j + 2;
        break;
      }
      if (ch === '<') {
        // Unterminated tag; let the next iteration handle the new tag.
        end = j;
        break;
      }
      const nameStart = j;
      while (j < length && NAME_CHAR.test(text[j])) {
        j++;
      }
      if (j === nameStart) {
        j++; // skip an unexpected character such as a stray quote
        continue;
      }
      const attrName = text.slice(nameStart, j);
      let k = j;
      while (k < length && /\s/.test(text[k])) {
        k++;
      }
      if (text[k] !== '=') {
        attributes.push({ name: attrName, nameStart, valueStart: j, valueEnd: j, quote: '', rawValue: '' });
        continue;
      }
      k++;
      while (k < length && /\s/.test(text[k])) {
        k++;
      }
      const quote = text[k];
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, k + 1);
        const valueEnd = close < 0 ? length : close;
        attributes.push({ name: attrName, nameStart, valueStart: k + 1, valueEnd, quote, rawValue: text.slice(k + 1, valueEnd) });
        j = close < 0 ? length : close + 1;
      } else {
        let m = k;
        while (m < length && !/[\s><]/.test(text[m]) && !(text[m] === '/' && text[m + 1] === '>')) {
          m++;
        }
        attributes.push({ name: attrName, nameStart, valueStart: k, valueEnd: m, quote: '', rawValue: text.slice(k, m) });
        j = m;
      }
    }
    tokens.push({ type: 'startTag', name, start, end, selfClosing, attributes });
    i = end;
  }
  return tokens;
}

export function localName(qualifiedName: string): string {
  const colon = qualifiedName.indexOf(':');
  return colon < 0 ? qualifiedName : qualifiedName.slice(colon + 1);
}

export function getAttribute(tag: XmlStartTag, name: string): XmlAttribute | undefined {
  return tag.attributes.find((attr) => attr.name === name);
}

/** Strips characters illegal in XML 1.0 (control chars other than TAB, LF, CR). */
export function stripIllegalXmlChars(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

export function escapeXmlText(text: string): string {
  return stripIllegalXmlChars(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeXmlAttribute(text: string): string {
  return escapeXmlText(text).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** 1-based line and column of an offset. */
export function lineColumnAt(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly newText: string;
}

/** Applies non-overlapping edits to a string. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let result = text;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const edit of sorted) {
    if (edit.end > lastStart) {
      throw new Error('Overlapping edits');
    }
    result = result.slice(0, edit.start) + edit.newText + result.slice(edit.end);
    lastStart = edit.start;
  }
  return result;
}
