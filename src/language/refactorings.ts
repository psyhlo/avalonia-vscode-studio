// AXAML refactorings: wrap with container, extract to UserControl, wire a ViewModel. Pure module.

import { ensureXmlns } from '../i18n/refactor';
import { elementRanges, isPropertyElement, type ElementRange } from '../xaml/xmlElements';
import { detectIndentUnit, parseAxamlRoot } from '../xaml/xmlText';
import { applyEdits, tokenizeXml, type TextEdit, type XmlStartTag } from '../xaml/xmlTokenizer';

export interface Container {
  readonly name: string;
  readonly attributes?: string;
  readonly description: string;
}

export const WRAP_CONTAINERS: readonly Container[] = [
  { name: 'Border', attributes: ' Padding="8"', description: 'Background, border and padding around one child' },
  { name: 'Grid', description: 'Rows and columns' },
  { name: 'StackPanel', attributes: ' Spacing="8"', description: 'Vertical or horizontal stack' },
  { name: 'ScrollViewer', description: 'Scrolls content that does not fit' },
  { name: 'Panel', description: 'Overlays children' },
  { name: 'DockPanel', description: 'Docks children to the edges' },
  { name: 'Viewbox', description: 'Scales one child to fit' },
];

/** Containers whose content is a single child (wrapping several siblings needs a panel). */
const SINGLE_CHILD = new Set(['Border', 'ScrollViewer', 'Viewbox']);

export interface ElementSelection {
  readonly start: number;
  readonly end: number;
  readonly elements: readonly ElementRange[];
}

/**
 * The element(s) a refactoring applies to: the innermost element at the cursor, or the sibling elements a
 * selection covers. The root element and property elements (`Grid.RowDefinitions`) are excluded.
 */
export function elementsForRange(text: string, start: number, end: number): ElementSelection | undefined {
  const ranges = elementRanges(text);
  const usable = (r: ElementRange) => r.depth > 0 && !isPropertyElement(r.tag.name);
  if (start === end || text.slice(start, end).trim() === '') {
    const candidates = ranges.filter((r) => r.tag.start <= start && start <= r.end && usable(r));
    const innermost = candidates.sort((a, b) => b.depth - a.depth)[0];
    return innermost ? { start: innermost.tag.start, end: innermost.end, elements: [innermost] } : undefined;
  }
  // Smallest element containing the whole selection, then its children intersecting the selection.
  const containers = ranges.filter((r) => r.tag.start <= start && end <= r.end);
  const parent = containers.sort((a, b) => b.depth - a.depth)[0];
  const parentIndex = parent ? ranges.indexOf(parent) : -1;
  const children = ranges.filter((r) => r.parent === parentIndex && r.end > start && r.tag.start < end);
  if (children.length === 0) {
    return parent && usable(parent) ? { start: parent.tag.start, end: parent.end, elements: [parent] } : undefined;
  }
  if (children.some((c) => !usable(c))) {
    return undefined;
  }
  return { start: children[0].tag.start, end: children[children.length - 1].end, elements: children };
}

function lineIndent(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
}

const eolOf = (text: string) => /\r?\n/.exec(text)?.[0] ?? '\n';

/** Re-indents a fragment whose first line starts at `fromIndent` so it starts at `toIndent`. */
export function reindent(fragment: string, fromIndent: string, toIndent: string, eol: string): string {
  return fragment
    .split(/\r?\n/)
    .map((line, index) => {
      if (index === 0) {
        return toIndent + line;
      }
      if (line.trim() === '') {
        return '';
      }
      return line.startsWith(fromIndent) ? toIndent + line.slice(fromIndent.length) : toIndent + line.trimStart();
    })
    .join(eol);
}

export function canWrapWith(selection: ElementSelection, container: Container): boolean {
  return selection.elements.length === 1 || !SINGLE_CHILD.has(container.name);
}

/** Wraps the selected element(s) in `container`, keeping indentation. */
export function wrapWith(text: string, selection: ElementSelection, container: Container): TextEdit {
  const eol = eolOf(text);
  const unit = detectIndentUnit(text);
  const indent = lineIndent(text, selection.start);
  const fragment = text.slice(selection.start, selection.end);
  const inner = reindent(fragment, indent, indent + unit, eol);
  const newText = `<${container.name}${container.attributes ?? ''}>${eol}${inner}${eol}${indent}</${container.name}>`;
  return { start: selection.start, end: selection.end, newText };
}

export interface ExtractUserControlOptions {
  readonly className: string;
  /** CLR namespace of the new control. */
  readonly namespace: string;
  /** Preferred xmlns prefix for the new control in the source file. */
  readonly prefix: string;
}

export interface ExtractUserControlResult {
  /** The source document after replacing the selection with the new control. */
  readonly sourceText: string;
  /** The new `UserControl` AXAML. */
  readonly controlXaml: string;
  /** Whether the new control declares `x:DataType` (so its bindings stay compiled against the same type). */
  readonly dataType?: string;
}

/**
 * Moves the selected elements into a new UserControl. The new file gets the source root's xmlns
 * declarations (so prefixes used by the fragment resolve) and its `x:DataType`.
 */
export function extractToUserControl(text: string, selection: ElementSelection, options: ExtractUserControlOptions): ExtractUserControlResult {
  const eol = eolOf(text);
  const unit = detectIndentUnit(text);
  const indent = lineIndent(text, selection.start);
  const fragment = text.slice(selection.start, selection.end);

  const tokens = tokenizeXml(text);
  const root = tokens.find((t): t is XmlStartTag => t.type === 'startTag');
  const rootInfo = parseAxamlRoot(text);

  // Source: replace the fragment, then make sure the prefix for the new control exists.
  const withReference = applyEdits(text, [{ start: selection.start, end: selection.end, newText: `<${options.prefix}:${options.className} />` }]);
  const xmlns = ensureXmlns(withReference, options.prefix, options.namespace);
  let sourceText = withReference;
  if (xmlns.prefix !== options.prefix) {
    sourceText = sourceText.replace(`<${options.prefix}:${options.className} />`, `<${xmlns.prefix}:${options.className} />`);
  }
  const xmlnsEdit = xmlns.edit && xmlns.prefix === options.prefix ? xmlns.edit : xmlns.edit ? ensureXmlns(sourceText, xmlns.prefix, options.namespace).edit : undefined;
  if (xmlnsEdit) {
    sourceText = applyEdits(sourceText, [xmlnsEdit]);
  }

  // New control: copy namespace declarations and design-time settings from the source root.
  const pad = ' '.repeat('<UserControl '.length);
  const attributes: string[] = [];
  for (const attr of root?.attributes ?? []) {
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:') || attr.name === 'mc:Ignorable') {
      attributes.push(`${attr.name}="${attr.rawValue}"`);
    }
  }
  if (!attributes.some((a) => a.startsWith('xmlns="'))) {
    attributes.unshift('xmlns="https://github.com/avaloniaui"');
  }
  if (!attributes.some((a) => a.startsWith('xmlns:x='))) {
    attributes.push('xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"');
  }
  attributes.push(`x:Class="${options.namespace}.${options.className}"`);
  if (rootInfo?.xDataType) {
    attributes.push(`x:DataType="${rootInfo.xDataType}"`);
  }
  const header = attributes.map((a, i) => (i === 0 ? `<UserControl ${a}` : `${pad}${a}`)).join(eol) + '>';
  let content: string;
  if (selection.elements.length === 1) {
    content = reindent(fragment, indent, unit, eol);
  } else {
    // UserControl.Content holds one child: keep several siblings in a panel like the one they came from.
    const ranges = elementRanges(tokens);
    const parentIndex = selection.elements[0].parent;
    const parent = parentIndex >= 0 ? ranges[parentIndex]?.tag : undefined;
    const fromStack = parent?.name === 'StackPanel';
    const kept = fromStack ? parent!.attributes.filter((a) => a.name === 'Orientation' || a.name === 'Spacing').map((a) => ` ${a.name}="${a.rawValue}"`).join('') : '';
    const panel = fromStack ? 'StackPanel' : 'Panel';
    content = `${unit}<${panel}${kept}>${eol}${reindent(fragment, indent, unit + unit, eol)}${eol}${unit}</${panel}>`;
  }
  const controlXaml = `${header}${eol}${content}${eol}</UserControl>${eol}`;
  return { sourceText, controlXaml, dataType: rootInfo?.xDataType };
}

/** Adds `xmlns:vm`, `x:DataType` and a design-time DataContext for `viewModel` to a view. */
export function wireViewModel(text: string, viewModel: { name: string; namespace: string }, preferredPrefix = 'vm'): string {
  const xmlns = ensureXmlns(text, preferredPrefix, viewModel.namespace);
  let result = xmlns.edit ? applyEdits(text, [xmlns.edit]) : text;
  const prefix = xmlns.prefix;
  const info = parseAxamlRoot(result);
  const root = tokenizeXml(result).find((t): t is XmlStartTag => t.type === 'startTag');
  if (!root || !info) {
    return result;
  }
  const xPrefix = [...info.namespaces].find(([, uri]) => uri === 'http://schemas.microsoft.com/winfx/2006/xaml')?.[0] ?? 'x';
  const eol = eolOf(result);
  const unit = detectIndentUnit(result);
  const edits: TextEdit[] = [];
  if (!info.xDataType) {
    const at = root.end - (root.selfClosing ? 2 : 1);
    edits.push({ start: at, end: at, newText: ` ${xPrefix}:DataType="${prefix}:${viewModel.name}"` });
  }
  if (!/<Design\.DataContext\b/.test(result) && !root.selfClosing) {
    const rootIndent = lineIndent(result, root.start);
    const childIndent = rootIndent + unit;
    edits.push({
      start: root.end,
      end: root.end,
      newText: `${eol}${childIndent}<Design.DataContext>${eol}${childIndent}${unit}<${prefix}:${viewModel.name} />${eol}${childIndent}</Design.DataContext>${eol}`,
    });
  }
  result = applyEdits(result, edits);
  return result;
}
