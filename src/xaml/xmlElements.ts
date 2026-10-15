// Element-level view over the XML tokens: paired start/end tags with nesting. Pure module.

import { localName, tokenizeXml, type XmlStartTag, type XmlToken } from './xmlTokenizer';

export interface ElementRange {
  readonly tag: XmlStartTag;
  /** Offset after the end tag (or after the self-closing start tag). */
  readonly end: number;
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly depth: number;
  /** Index of the parent in the returned array, or -1. */
  readonly parent: number;
}

/** Pairs start and end tags. Unclosed elements extend to the end of the text. Sorted by start offset. */
export function elementRanges(tokensOrText: readonly XmlToken[] | string): ElementRange[] {
  const tokens = typeof tokensOrText === 'string' ? tokenizeXml(tokensOrText) : tokensOrText;
  const textEnd = tokens.length > 0 ? tokens[tokens.length - 1].end : 0;
  const ordered: { tag: XmlStartTag; depth: number; parent: number; end?: number; contentEnd?: number }[] = [];
  const stack: number[] = [];
  for (const token of tokens) {
    if (token.type === 'startTag') {
      const parent = stack.length > 0 ? stack[stack.length - 1] : -1;
      ordered.push({ tag: token, depth: stack.length, parent });
      const index = ordered.length - 1;
      if (token.selfClosing) {
        ordered[index].end = token.end;
        ordered[index].contentEnd = token.end;
      } else {
        stack.push(index);
      }
    } else if (token.type === 'endTag') {
      let s = stack.length - 1;
      while (s >= 0 && ordered[stack[s]].tag.name !== token.name) {
        s--;
      }
      if (s < 0) {
        continue;
      }
      const index = stack[s];
      // Elements left open inside this one end where it ends.
      for (let k = stack.length - 1; k > s; k--) {
        ordered[stack[k]].end = token.start;
        ordered[stack[k]].contentEnd = token.start;
      }
      ordered[index].end = token.end;
      ordered[index].contentEnd = token.start;
      stack.length = s;
    }
  }
  return ordered.map((item) => ({
    tag: item.tag,
    end: item.end ?? textEnd,
    contentStart: item.tag.end,
    contentEnd: item.contentEnd ?? textEnd,
    depth: item.depth,
    parent: item.parent,
  }));
}

/** Innermost element whose extent contains `offset`. */
export function elementAt(ranges: readonly ElementRange[], offset: number): ElementRange | undefined {
  let best: ElementRange | undefined;
  for (const range of ranges) {
    if (range.tag.start <= offset && offset <= range.end && (!best || range.depth > best.depth)) {
      best = range;
    }
  }
  return best;
}

export function ancestors(ranges: readonly ElementRange[], element: ElementRange): ElementRange[] {
  const result: ElementRange[] = [];
  let parent = element.parent;
  while (parent >= 0) {
    result.push(ranges[parent]);
    parent = ranges[parent].parent;
  }
  return result;
}

export const isPropertyElement = (name: string): boolean => localName(name).includes('.');
