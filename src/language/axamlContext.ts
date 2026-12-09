// Determines what the cursor is on in an AXAML document. Pure module (no `vscode` import).

import { decodeXmlEntities } from '../xaml/xmlText';
import { localName, tokenizeXml, type XmlAttribute, type XmlStartTag } from '../xaml/xmlTokenizer';

export interface ElementInfo {
  /** Qualified name as written, e.g. `Button`, `local:Card`, `Grid.RowDefinitions`. */
  readonly name: string;
  readonly prefix?: string;
  readonly local: string;
  readonly tag: XmlStartTag;
}

export type MarkupContext =
  /** `{Bin|` → extension names. */
  | { readonly kind: 'extensionName'; readonly partial: string }
  /** `{StaticResource Ke|` / `{DynamicResource |` */
  | { readonly kind: 'resourceKey'; readonly extension: 'StaticResource' | 'DynamicResource'; readonly partial: string }
  /** `{Binding Pa|`, `{CompiledBinding Path=Foo.Ba|` */
  | { readonly kind: 'bindingPath'; readonly extension: string; readonly path: string }
  /** `{x:Static lang:Strings.Ke|` */
  | { readonly kind: 'staticMember'; readonly partial: string }
  /** `{x:Type |` */
  | { readonly kind: 'typeName'; readonly partial: string }
  /** `{Binding Mode=|` — named argument value */
  | { readonly kind: 'namedArgument'; readonly extension: string; readonly argument: string; readonly partial: string }
  /** `{Binding Path, |` — named argument name */
  | { readonly kind: 'argumentName'; readonly extension: string; readonly partial: string };

export type AxamlContext =
  | {
      readonly kind: 'elementName';
      readonly partial: string;
      readonly prefix?: string;
      readonly replaceStart: number;
      readonly parent?: ElementInfo;
      readonly ancestors: readonly ElementInfo[];
    }
  | { readonly kind: 'closingTag'; readonly expected?: string; readonly replaceStart: number }
  | {
      readonly kind: 'attributeName';
      readonly element: ElementInfo;
      readonly partial: string;
      readonly replaceStart: number;
      readonly replaceEnd: number;
      readonly existing: readonly string[];
      readonly ancestors: readonly ElementInfo[];
    }
  | {
      readonly kind: 'attributeValue';
      readonly element: ElementInfo;
      readonly attribute: XmlAttribute;
      /** Decoded value before the cursor. */
      readonly valueBefore: string;
      readonly value: string;
      /** Offset in the document where the current word (to replace) starts. */
      readonly replaceStart: number;
      readonly replaceEnd: number;
      readonly markup?: MarkupContext;
      readonly ancestors: readonly ElementInfo[];
    }
  | { readonly kind: 'text'; readonly element?: ElementInfo; readonly ancestors: readonly ElementInfo[] }
  | { readonly kind: 'none' };

function info(tag: XmlStartTag): ElementInfo {
  const colon = tag.name.indexOf(':');
  return { name: tag.name, prefix: colon >= 0 ? tag.name.slice(0, colon) : undefined, local: localName(tag.name), tag };
}

/** Parses the markup extension the cursor is in, given the attribute text before the cursor. */
export function markupContext(valueBefore: string): MarkupContext | undefined {
  // Innermost unclosed `{`.
  let open = -1;
  let level = 0;
  for (let i = valueBefore.length - 1; i >= 0; i--) {
    const ch = valueBefore[i];
    if (ch === '}') level++;
    else if (ch === '{') {
      if (level === 0) {
        open = i;
        break;
      }
      level--;
    }
  }
  if (open < 0 || valueBefore.startsWith('{}')) {
    return undefined;
  }
  const inner = valueBefore.slice(open + 1);
  const nameMatch = /^\s*([\w:.]*)/.exec(inner)!;
  const extension = nameMatch[1];
  const rest = inner.slice(nameMatch[0].length);
  if (rest.length === 0) {
    return { kind: 'extensionName', partial: extension };
  }
  const args = rest.replace(/^\s+/, '');
  // Current argument after the last top-level comma.
  const lastComma = args.lastIndexOf(',');
  const current = (lastComma >= 0 ? args.slice(lastComma + 1) : args).replace(/^\s+/, '');
  const named = /^([\w.]+)\s*=\s*(.*)$/.exec(current);
  const bare = extension.replace(/^\w+:/, '');

  if (extension === 'StaticResource' || extension === 'DynamicResource') {
    return { kind: 'resourceKey', extension, partial: named && named[1] === 'ResourceKey' ? named[2] : current };
  }
  if (extension === 'x:Static') {
    return { kind: 'staticMember', partial: current };
  }
  if (extension === 'x:Type') {
    return { kind: 'typeName', partial: current };
  }
  if (bare === 'Binding' || bare === 'CompiledBinding' || bare === 'ReflectionBinding') {
    if (named) {
      return named[1] === 'Path'
        ? { kind: 'bindingPath', extension: bare, path: named[2] }
        : { kind: 'namedArgument', extension: bare, argument: named[1], partial: named[2] };
    }
    // First positional argument is the path; later ones start a named argument.
    return lastComma < 0
      ? { kind: 'bindingPath', extension: bare, path: current }
      : { kind: 'argumentName', extension: bare, partial: current };
  }
  if (named) {
    return { kind: 'namedArgument', extension: bare, argument: named[1], partial: named[2] };
  }
  return { kind: 'argumentName', extension: bare, partial: current };
}

export function axamlContextAt(text: string, offset: number): AxamlContext {
  const tokens = tokenizeXml(text);
  const stack: ElementInfo[] = [];

  for (const token of tokens) {
    if (token.start >= offset) {
      break;
    }
    if (token.type === 'comment' || token.type === 'cdata' || token.type === 'processingInstruction') {
      if (offset < token.end) {
        return { kind: 'none' };
      }
      continue;
    }
    if (token.type === 'endTag') {
      if (offset < token.end || (offset === token.end && text[token.end - 1] !== '>')) {
        const expected = stack[stack.length - 1]?.name;
        return { kind: 'closingTag', expected, replaceStart: token.start + 2 };
      }
      let index = stack.length - 1;
      while (index >= 0 && stack[index].name !== token.name) index--;
      if (index >= 0) stack.length = index;
      continue;
    }
    if (token.type === 'text') {
      if (offset <= token.end) {
        return { kind: 'text', element: stack[stack.length - 1], ancestors: [...stack].reverse() };
      }
      continue;
    }
    if (token.type !== 'startTag') {
      continue;
    }
    // A tag that is still being typed has no `>` yet: treat its end as unbounded.
    const closed = text[token.end - 1] === '>';
    const inside = offset < token.end || (offset === token.end && !closed);
    if (!inside) {
      if (!token.selfClosing) {
        stack.push(info(token));
      }
      continue;
    }

    const element = info(token);
    const ancestors = [...stack].reverse();
    const nameEnd = token.start + 1 + token.name.length;
    if (offset <= nameEnd) {
      const typed = text.slice(token.start + 1, offset);
      const colon = typed.indexOf(':');
      return {
        kind: 'elementName',
        partial: colon >= 0 ? typed.slice(colon + 1) : typed,
        prefix: colon >= 0 ? typed.slice(0, colon) : undefined,
        replaceStart: token.start + 1 + (colon >= 0 ? colon + 1 : 0),
        parent: stack[stack.length - 1],
        ancestors,
      };
    }
    for (const attribute of token.attributes) {
      if (attribute.quote && offset >= attribute.valueStart && offset <= attribute.valueEnd) {
        const raw = text.slice(attribute.valueStart, offset);
        const valueBefore = decodeXmlEntities(raw);
        const value = decodeXmlEntities(attribute.rawValue);
        const markup = markupContext(valueBefore);
        // Word to replace: from the last separator to the cursor/end of the word.
        const wordStartInRaw = Math.max(...[' ', ',', '=', '{', ':', '.', '(', '/', '#', '>'].map((sep) => raw.lastIndexOf(sep))) + 1;
        const wordStart = markup || attribute.name === 'Selector' ? attribute.valueStart + wordStartInRaw : attribute.valueStart;
        let wordEnd = offset;
        while (wordEnd < attribute.valueEnd && /[\w-]/.test(text[wordEnd])) wordEnd++;
        return {
          kind: 'attributeValue',
          element,
          attribute,
          valueBefore,
          value,
          replaceStart: wordStart,
          replaceEnd: markup || attribute.name === 'Selector' ? wordEnd : attribute.valueEnd,
          markup,
          ancestors,
        };
      }
    }
    // Attribute name position: find the word around the cursor.
    let start = offset;
    while (start > nameEnd && /[\w:.-]/.test(text[start - 1])) start--;
    let end = offset;
    while (end < text.length && /[\w:.-]/.test(text[end])) end++;
    const partial = text.slice(start, offset);
    if (start > nameEnd && !/\s/.test(text[start - 1])) {
      return { kind: 'none' };
    }
    return {
      kind: 'attributeName',
      element,
      partial,
      replaceStart: start,
      replaceEnd: end,
      existing: token.attributes.filter((a) => a.nameStart !== start).map((a) => a.name),
      ancestors,
    };
  }
  return { kind: 'text', element: stack[stack.length - 1], ancestors: [...stack].reverse() };
}

/** Selector completion context: what kind of token is being typed in a `Style Selector`. */
export function selectorContext(valueBefore: string): {
  kind: 'type' | 'pseudo' | 'class' | 'name' | 'template';
  partial: string;
  typeName?: string;
} {
  const segment = valueBefore.split(/[\s>,]|\/template\//).pop() ?? '';
  const pseudo = /^([\w|]+)?(?:[.#][\w-]+)*:([\w-]*)$/.exec(segment);
  if (pseudo) {
    return { kind: 'pseudo', partial: pseudo[2], typeName: pseudo[1]?.split('|').pop() };
  }
  const cls = /\.([\w-]*)$/.exec(segment);
  if (cls) {
    return { kind: 'class', partial: cls[1] };
  }
  const name = /#([\w-]*)$/.exec(segment);
  if (name) {
    return { kind: 'name', partial: name[1] };
  }
  if (/\/$/.test(valueBefore)) {
    return { kind: 'template', partial: '' };
  }
  return { kind: 'type', partial: segment.replace(/^.*\|/, '') };
}

/** Resolves a `Style` target type from its selector (`Button.primary:pointerover /template/ …` → last type before /template/ or the leading type). */
export function selectorTargetType(selector: string): string | undefined {
  const main = selector.split(',')[0].split('/template/')[0].trim();
  const parts = main.split(/[\s>]+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  const match = /^(?:\w+\|)?([A-Za-z_]\w*)/.exec(last);
  return match?.[1];
}
