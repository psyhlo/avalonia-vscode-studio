// Finds hard-coded, user-facing strings in AXAML. Pure module (no `vscode` import).

import { decodeXmlEntities } from '../xaml/xmlText';
import { getAttribute, localName, tokenizeXml, type XmlStartTag } from '../xaml/xmlTokenizer';
import { nonUiReason, normalizeXamlWhitespace } from './textHeuristics';
import type { Confidence } from './types';

export interface AxamlCandidate {
  readonly kind: 'attribute' | 'text';
  /** Range to replace: the attribute value inside the quotes, or the whole text node. */
  readonly start: number;
  readonly end: number;
  /** Decoded text as the user sees it. */
  readonly value: string;
  /** Local name of the element, e.g. `Button`. */
  readonly element: string;
  /** `x:Name` / `Name` of the element, if any. */
  readonly elementName?: string;
  /** Property being set, e.g. `Content`, `ToolTip.Tip`. */
  readonly property: string;
  readonly confidence: Confidence;
  readonly reason: string;
  /** For text content: offset of the start tag's `>` where the attribute is inserted. */
  readonly insertAttributeAt?: number;
}

export const DEFAULT_LOCALIZABLE_ATTRIBUTES = [
  'Text',
  'Content',
  'Header',
  'Title',
  'Watermark',
  'PlaceholderText',
  'ToolTip.Tip',
  'Description',
  'Label',
  'AutomationProperties.Name',
  'AutomationProperties.HelpText',
];

/** Content property of controls whose element text is user-facing (`<Button>Save</Button>`). */
const CONTENT_PROPERTIES: Record<string, string> = {
  TextBlock: 'Text',
  SelectableTextBlock: 'Text',
  TextBox: 'Text',
  Run: 'Text',
  Button: 'Content',
  RepeatButton: 'Content',
  ToggleButton: 'Content',
  CheckBox: 'Content',
  RadioButton: 'Content',
  HyperlinkButton: 'Content',
  SplitButton: 'Content',
  DropDownButton: 'Content',
  Label: 'Content',
  ContentControl: 'Content',
  Window: 'Content',
  UserControl: 'Content',
  TabItem: 'Content',
  Expander: 'Content',
  ListBoxItem: 'Content',
  ComboBoxItem: 'Content',
  ToolTip: 'Content',
};

interface OpenElement {
  readonly tag: XmlStartTag;
  readonly local: string;
  /** Inside `Design.*` (designer-only) content. */
  readonly designOnly: boolean;
  hasElementChildren: boolean;
  textStart?: number;
  textEnd?: number;
}

function decodeAttributeValue(raw: string): { value: string; isMarkupExtension: boolean } {
  const decoded = decodeXmlEntities(raw);
  if (decoded.startsWith('{}')) {
    return { value: decoded.slice(2), isMarkupExtension: false };
  }
  return { value: decoded, isMarkupExtension: /^\s*\{/.test(decoded) };
}

function elementNameOf(tag: XmlStartTag): string | undefined {
  const attr = tag.attributes.find((a) => a.name === 'Name' || a.name.endsWith(':Name'));
  return attr ? decodeXmlEntities(attr.rawValue) : undefined;
}

/**
 * Scans AXAML text for literal UI strings in localizable attributes, setters and element content.
 * `extraAttributes` adds element-specific attributes, e.g. the `StyledProperty<string>` properties of a
 * custom control (`<local:Badge Text="New">`).
 */
export function scanAxaml(
  text: string,
  localizableAttributes: readonly string[] = DEFAULT_LOCALIZABLE_ATTRIBUTES,
  extraAttributes?: (elementName: string) => readonly string[] | undefined,
): AxamlCandidate[] {
  const attributes = new Set(localizableAttributes);
  const candidates: AxamlCandidate[] = [];
  const stack: OpenElement[] = [];

  const accept = (value: string): boolean => {
    const reason = nonUiReason(value);
    // In a UI attribute even single tokens such as "OK" are user-facing.
    return reason === undefined || reason === 'identifier';
  };

  for (const token of tokenizeXml(text)) {
    if (token.type === 'startTag') {
      const parent = stack[stack.length - 1];
      if (parent) {
        parent.hasElementChildren = true;
      }
      const local = localName(token.name);
      const designOnly = (parent?.designOnly ?? false) || local.startsWith('Design.') || token.name.startsWith('d:');
      const elementName = elementNameOf(token);

      if (!designOnly) {
        const extra = extraAttributes?.(token.name);
        for (const attr of token.attributes) {
          if ((!attributes.has(attr.name) && !extra?.includes(attr.name)) || attr.quote === '') {
            continue;
          }
          const { value, isMarkupExtension } = decodeAttributeValue(attr.rawValue);
          if (isMarkupExtension || !accept(value)) {
            continue;
          }
          candidates.push({
            kind: 'attribute',
            start: attr.valueStart,
            end: attr.valueEnd,
            value,
            element: local,
            elementName,
            property: attr.name,
            confidence: 'high',
            reason: `${local}.${attr.name}`,
          });
        }

        // <Setter Property="Content" Value="Save" />
        if (local === 'Setter') {
          const property = getAttribute(token, 'Property');
          const valueAttr = getAttribute(token, 'Value');
          const propertyName = property ? decodeXmlEntities(property.rawValue) : '';
          const shortName = propertyName.includes('.') && !attributes.has(propertyName) ? propertyName.split('.').pop()! : propertyName;
          if (valueAttr && valueAttr.quote !== '' && (attributes.has(propertyName) || attributes.has(shortName))) {
            const { value, isMarkupExtension } = decodeAttributeValue(valueAttr.rawValue);
            if (!isMarkupExtension && accept(value)) {
              candidates.push({
                kind: 'attribute',
                start: valueAttr.valueStart,
                end: valueAttr.valueEnd,
                value,
                element: 'Setter',
                property: propertyName,
                confidence: 'medium',
                reason: `Setter for ${propertyName}`,
              });
            }
          }
        }
      }

      if (!token.selfClosing) {
        stack.push({ tag: token, local, designOnly, hasElementChildren: false });
      }
      continue;
    }

    if (token.type === 'text') {
      const current = stack[stack.length - 1];
      if (current && token.raw.trim().length > 0) {
        current.textStart ??= token.start;
        current.textEnd = token.end;
      }
      continue;
    }

    if (token.type === 'comment' || token.type === 'cdata') {
      // Any comment or CDATA inside the element prevents safe full-body text replacement.
      const current = stack[stack.length - 1];
      if (current) {
        current.hasElementChildren = true;
      }
      continue;
    }

    if (token.type === 'endTag') {
      // Pop to the matching element (tolerates malformed markup).
      let index = stack.length - 1;
      while (index >= 0 && stack[index].tag.name !== token.name) {
        index--;
      }
      if (index < 0) {
        continue;
      }
      const element = stack[index];
      stack.length = index;

      const contentProperty = CONTENT_PROPERTIES[element.local];
      if (
        element.designOnly ||
        !contentProperty ||
        element.hasElementChildren ||
        element.textStart === undefined ||
        text[element.tag.end - 1] !== '>' ||
        getAttribute(element.tag, contentProperty)
      ) {
        continue;
      }
      // Replace everything between the start and end tags, including surrounding whitespace.
      const start = element.tag.end;
      const end = token.start;
      const value = normalizeXamlWhitespace(decodeXmlEntities(text.slice(start, end)));
      if (!accept(value)) {
        continue;
      }
      candidates.push({
        kind: 'text',
        start,
        end,
        value,
        element: element.local,
        elementName: elementNameOf(element.tag),
        property: contentProperty,
        confidence: 'high',
        reason: `${element.local} content`,
        insertAttributeAt: element.tag.end - 1,
      });
    }
  }

  return candidates.sort((a, b) => a.start - b.start);
}
