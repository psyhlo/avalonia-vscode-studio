// XAML rewrites applied only to the text sent to the previewer (never to the file): device size,
// light/dark theme simulation and culture preview. Pure module (no `vscode` import).

import { decodeXmlEntities } from '../xaml/xmlText';
import { elementRanges, isPropertyElement, type ElementRange } from '../xaml/xmlElements';
import { applyEdits, escapeXmlAttribute, localName, tokenizeXml, type TextEdit, type XmlStartTag } from '../xaml/xmlTokenizer';

export type PreviewTheme = 'Default' | 'Light' | 'Dark';

export interface PreviewTransformOptions {
  /** Forces the design size (device presets). */
  readonly size?: { readonly width: number; readonly height: number };
  readonly theme?: PreviewTheme;
  /**
   * Culture preview: returns the text of a resource key in the previewed language, or `undefined` to
   * keep the reference. `className` is the strongly typed resource class (`Strings`).
   */
  readonly translate?: (key: string) => string | undefined;
  readonly className?: string;
  /**
   * Whether the root's content may be wrapped in a theme scope (default true). False for roots whose
   * content is not a single control slot (TabbedPage, panels); those keep the default theme variant.
   */
  readonly wrapContent?: boolean;
}

/** Range covering the content (non property-element children and text) of an element, if contiguous. */
function contentSpan(text: string, element: ElementRange, ranges: readonly ElementRange[]): { start: number; end: number } | undefined {
  const children = ranges.filter(
    (r) => r.depth === element.depth + 1 && r.tag.start >= element.contentStart && r.end <= element.contentEnd,
  );
  const content = children.filter((c) => !isPropertyElement(c.tag.name));
  if (content.length === 0) {
    const inner = text.slice(element.contentStart, element.contentEnd);
    const trimmedStart = element.contentStart + (inner.length - inner.trimStart().length);
    const trimmedEnd = element.contentEnd - (inner.length - inner.trimEnd().length);
    return trimmedEnd > trimmedStart && children.length === 0 ? { start: trimmedStart, end: trimmedEnd } : undefined;
  }
  const start = content[0].tag.start;
  const end = content[content.length - 1].end;
  // Property elements between content elements: wrapping would move them into the wrapper.
  if (children.some((c) => isPropertyElement(c.tag.name) && c.tag.start > start && c.end < end)) {
    return undefined;
  }
  return { start, end };
}

const scopeOpen = (theme: PreviewTheme) =>
  `<ThemeVariantScope RequestedThemeVariant="${theme}"><Panel Background="{DynamicResource SystemRegionBrush}">`;
const scopeClose = '</Panel></ThemeVariantScope>';

function wrapped(content: string, theme: PreviewTheme): string {
  return `${scopeOpen(theme)}${content}${scopeClose}`;
}

function wrapEdits(span: { start: number; end: number }, theme: PreviewTheme): TextEdit[] {
  return [
    { start: span.start, end: span.start, newText: scopeOpen(theme) },
    { start: span.end, end: span.end, newText: scopeClose },
  ];
}

const DESIGN_SIZE_ATTRIBUTE = /(^|:)(DesignWidth|DesignHeight)$|^Design\.(Width|Height)$/;

export function transformForPreview(source: string, options: PreviewTransformOptions): string {
  // Culture first: it rewrites attribute values that the theme step may move.
  const xaml = options.translate ? substituteTranslations(source, options.translate, options.className ?? 'Strings') : source;
  const tokens = tokenizeXml(xaml);
  const root = tokens.find((t): t is XmlStartTag => t.type === 'startTag');
  if (!root) {
    return xaml;
  }
  const edits: TextEdit[] = [];
  const rootInsert = root.end - (root.selfClosing ? 2 : 1);
  const rootLocal = localName(root.name);

  if (options.size) {
    for (const attr of root.attributes) {
      if (DESIGN_SIZE_ATTRIBUTE.test(attr.name)) {
        // Remove the attribute including the whitespace before it.
        let start = attr.nameStart;
        while (start > 0 && /\s/.test(xaml[start - 1])) {
          start--;
        }
        edits.push({ start, end: attr.valueEnd + (attr.quote ? 1 : 0), newText: '' });
      }
    }
    edits.push({
      start: rootInsert,
      end: rootInsert,
      newText: ` Design.Width="${Math.round(options.size.width)}" Design.Height="${Math.round(options.size.height)}"`,
    });
  }

  if (options.theme && options.theme !== 'Default') {
    const ranges = elementRanges(tokens);
    if (rootLocal === 'Window' || rootLocal.endsWith('Window')) {
      const existing = root.attributes.find((a) => a.name === 'RequestedThemeVariant');
      if (existing) {
        edits.push({ start: existing.valueStart, end: existing.valueEnd, newText: options.theme });
      } else {
        edits.push({ start: rootInsert, end: rootInsert, newText: ` RequestedThemeVariant="${options.theme}"` });
      }
    } else if (rootLocal === 'Styles' || rootLocal === 'ResourceDictionary') {
      const previewWith = ranges.find((r) => r.depth === 1 && localName(r.tag.name) === 'Design.PreviewWith');
      const span = previewWith ? contentSpan(xaml, previewWith, ranges) : undefined;
      if (span) {
        edits.push(...wrapEdits(span, options.theme));
      }
    } else if (options.wrapContent !== false) {
      const rootRange = ranges.find((r) => r.tag === root);
      const span = rootRange && !root.selfClosing ? contentSpan(xaml, rootRange, ranges) : undefined;
      const contentAttribute = root.attributes.find((a) => a.name === 'Content' && a.quote);
      if (span) {
        edits.push(...wrapEdits(span, options.theme));
      } else if (rootRange && contentAttribute) {
        // `<UserControl Content="{x:Static …}">`: move the content into a themed ContentControl.
        let start = contentAttribute.nameStart;
        while (start > 0 && /\s/.test(xaml[start - 1])) {
          start--;
        }
        edits.push({ start, end: contentAttribute.valueEnd + 1, newText: '' });
        const inner = `<ContentControl Content="${escapeXmlAttribute(decodeXmlEntities(contentAttribute.rawValue))}"/>`;
        if (root.selfClosing) {
          edits.push({ start: root.end - 2, end: root.end, newText: `>${wrapped(inner, options.theme)}</${root.name}>` });
        } else {
          edits.push({ start: rootRange.contentEnd, end: rootRange.contentEnd, newText: wrapped(inner, options.theme) });
        }
      }
    }
  }

  return edits.length > 0 ? applyEdits(xaml, edits) : xaml;
}

/** Replaces resource references (`{x:Static lang:Strings.Key}`, `{DynamicResource Key}`) with translated text. */
function substituteTranslations(xaml: string, translate: (key: string) => string | undefined, cls: string): string {
  const edits: TextEdit[] = [];
  const tokens = tokenizeXml(xaml);
  const escapedCls = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const staticPattern = new RegExp(`^\\{x:Static\\s+\\w+:${escapedCls}\\.([\\p{L}\\p{N}_]+)\\s*\\}$`, 'u');
  const resourcePattern = /^\{(?:DynamicResource|StaticResource)\s+(?:ResourceKey\s*=\s*)?([\p{L}\p{N}_.]+)\s*\}$/u;
  for (const token of tokens) {
    if (token.type !== 'startTag') {
      continue;
    }
    for (const attr of token.attributes) {
      const value = decodeXmlEntities(attr.rawValue).trim();
      const match = staticPattern.exec(value) ?? resourcePattern.exec(value);
      const translated = match ? translate(match[1]) : undefined;
      if (translated !== undefined && attr.quote) {
        const literal = /^\s*\{/.test(translated) ? `{}${translated}` : translated;
        edits.push({ start: attr.valueStart, end: attr.valueEnd, newText: escapeXmlAttribute(literal).replace(/\n/g, '&#10;') });
      }
    }
  }
  return edits.length > 0 ? applyEdits(xaml, edits) : xaml;
}
