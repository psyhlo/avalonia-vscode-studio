// Design-time sandbox: XAML rewrites that make custom controls previewable. Applied only to the text sent to
// the designer, never to files. Pure module (no `vscode` import).
//
// - Theme injection: ControlTheme/Style files of custom controls that App.axaml does not merge (and any
//   configured global resources) are merged into the root's Styles collection (or, for Styles and
//   ResourceDictionary files, into a scope inside Design.PreviewWith).
// - Wireframe fallback: custom controls that cannot be instantiated (build errors, constructor arguments,
//   runtime exceptions) are replaced by a placeholder that keeps their layout.
// - Inspector overlay: dashed bounding boxes with the class name and property values (tooltip).
// - Isolated preview: a generated host for previewing a C# control on its own.

import { clrNamespaceOf, decodeXmlEntities, parseAxamlRoot } from '../xaml/xmlText';
import { elementRanges, isPropertyElement, type ElementRange } from '../xaml/xmlElements';
import {
  applyEdits,
  escapeXmlAttribute,
  localName,
  tokenizeXml,
  type TextEdit,
  type XmlAttribute,
  type XmlStartTag,
} from '../xaml/xmlTokenizer';

export interface ResourceIncludeRef {
  /** `avares://Assembly/Path/File.axaml` */
  readonly source: string;
  /** ResourceDictionary files are merged as resources; Styles files as styles. */
  readonly kind: 'resources' | 'styles';
}

export interface SandboxOptions {
  readonly includes?: readonly ResourceIncludeRef[];
  /** Adds `<SimpleTheme />` to the scope (the project must reference Avalonia.Themes.Simple). */
  readonly simpleTheme?: boolean;
  /** Overrides the Fluent color palette with high-contrast colors (Avalonia has no built-in high-contrast variant). */
  readonly highContrast?: boolean;
  /** Full names (`App.Controls.Gauge`) of controls to render as wireframes, with the reason shown. */
  readonly wireframes?: ReadonlyMap<string, string>;
  /** Full names of custom controls to outline with the inspector overlay. */
  readonly inspect?: ReadonlySet<string>;
}

const LAYOUT_ATTRIBUTE =
  /^(Width|Height|MinWidth|MinHeight|MaxWidth|MaxHeight|Margin|HorizontalAlignment|VerticalAlignment|IsVisible|ZIndex)$|^(Grid|DockPanel|Canvas|RelativePanel|SplitView|Panel)\./;
const WIREFRAME_COLOR = '#E8A33D';
const INSPECT_COLOR = '#3D8BFD';
const XAML_NAMESPACE = 'http://schemas.microsoft.com/winfx/2006/xaml';

/** Resolves an element's qualified name to the full CLR name of a project type, via the root's xmlns. */
export function elementFullName(name: string, namespaces: ReadonlyMap<string, string>): string | undefined {
  const colon = name.indexOf(':');
  if (colon < 0 || isPropertyElement(name)) {
    return undefined;
  }
  const namespace = clrNamespaceOf(namespaces.get(name.slice(0, colon)));
  return namespace ? `${namespace}.${name.slice(colon + 1)}` : undefined;
}

/** Full names of all project-type elements used in the document. */
export function usedTypes(xaml: string): Set<string> {
  const root = parseAxamlRoot(xaml);
  const result = new Set<string>();
  for (const token of tokenizeXml(xaml)) {
    if (token.type === 'startTag' && root) {
      const fullName = elementFullName(token.name, root.namespaces);
      if (fullName) {
        result.add(fullName);
      }
    }
  }
  return result;
}

function attributeText(attr: XmlAttribute): string {
  return `${attr.name}="${escapeXmlAttribute(decodeXmlEntities(attr.rawValue))}"`;
}

/** Short `Name=value` list of the attributes worth showing on a wireframe or tooltip. */
function describeAttributes(tag: XmlStartTag, limit: number): string[] {
  return tag.attributes
    .filter((a) => !a.name.startsWith('xmlns') && !/^(x:Name|Name|x:Key)$/.test(a.name))
    .slice(0, limit)
    .map((a) => `${a.name}=${decodeXmlEntities(a.rawValue)}`);
}

/** Placeholder that keeps the control's layout attributes and shows its name, bounds and properties. */
export function wireframeXaml(tag: XmlStartTag, reason: string): string {
  const layout = tag.attributes.filter((a) => LAYOUT_ATTRIBUTE.test(a.name)).map(attributeText);
  const value = (name: string) => tag.attributes.find((a) => a.name === name)?.rawValue;
  // Bounds line: "220 × 70 · Margin 8 · Padding 4".
  const bounds = [
    value('Width') || value('Height') ? `${value('Width') ?? 'auto'} × ${value('Height') ?? 'auto'}` : '',
    value('Margin') ? `Margin ${value('Margin')}` : '',
    value('Padding') ? `Padding ${value('Padding')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  // Other properties (bindings first): what the control would have shown.
  const properties = tag.attributes
    .filter(
      (a) => !LAYOUT_ATTRIBUTE.test(a.name) && a.name !== 'Padding' && !a.name.startsWith('xmlns') && !/^(x:Name|Name|x:Key)$/.test(a.name),
    )
    .sort((a, b) => Number(/^\{/.test(b.rawValue)) - Number(/^\{/.test(a.rawValue)))
    .map((a) => `${a.name}=${decodeXmlEntities(a.rawValue)}`);
  const lines = [`<${tag.name} />`, ...(bounds ? [bounds] : []), ...properties.slice(0, 2), `⚠ ${reason}`];
  const details = describeAttributes(tag, 8);
  const tip = escapeXmlAttribute([`<${tag.name} />`, ...details, `⚠ ${reason}`].join('\n')).replace(/\n/g, '&#10;');
  const sizeDefaults = [
    tag.attributes.some((a) => a.name === 'Width' || a.name === 'MinWidth') ? '' : 'MinWidth="60"',
    tag.attributes.some((a) => a.name === 'Height' || a.name === 'MinHeight') ? '' : 'MinHeight="28"',
  ].filter(Boolean);
  return (
    `<Panel ${[...layout, ...sizeDefaults].join(' ')} ToolTip.Tip="${tip}">` +
    `<Rectangle Fill="#14E8A33D" Stroke="${WIREFRAME_COLOR}" StrokeThickness="1" StrokeDashArray="4,2" />` +
    `<StackPanel Margin="6,4" Spacing="1">` +
    lines
      .map(
        (line, i) =>
          `<TextBlock Text="${escapeXmlAttribute(line)}" FontSize="${i === 0 ? 12 : 10}" Foreground="${WIREFRAME_COLOR}" TextTrimming="CharacterEllipsis" FontWeight="${i === lines.length - 1 ? 'SemiBold' : 'Normal'}" />`,
      )
      .join('') +
    `</StackPanel></Panel>`
  );
}

/** Wraps an element with a dashed outline, a name label and a tooltip of its properties. */
function inspectorEdits(text: string, element: ElementRange): TextEdit[] {
  const tag = element.tag;
  const moved = tag.attributes.filter((a) =>
    /^(Margin|HorizontalAlignment|VerticalAlignment)$|^(Grid|DockPanel|Canvas|RelativePanel)\./.test(a.name),
  );
  const tip = escapeXmlAttribute([`<${tag.name}>`, ...describeAttributes(tag, 10)].join('\n')).replace(/\n/g, '&#10;');
  const edits: TextEdit[] = moved.map((attr) => {
    let start = attr.nameStart;
    while (start > 0 && /\s/.test(text[start - 1])) start--;
    return { start, end: attr.valueEnd + (attr.quote ? 1 : 0), newText: '' };
  });
  edits.push({ start: tag.start, end: tag.start, newText: `<Panel ${moved.map(attributeText).join(' ')} ToolTip.Tip="${tip}">` });
  edits.push({
    start: element.end,
    end: element.end,
    newText:
      `<Rectangle IsHitTestVisible="False" Stroke="${INSPECT_COLOR}" StrokeThickness="1" StrokeDashArray="3,2" />` +
      `<Border IsHitTestVisible="False" HorizontalAlignment="Left" VerticalAlignment="Top" Background="${INSPECT_COLOR}" Padding="3,0" CornerRadius="0,0,3,0">` +
      `<TextBlock Text="${escapeXmlAttribute(localName(tag.name))}" FontSize="9" Foreground="White" /></Border></Panel>`,
  });
  return edits;
}

/** `<Panel>`-free span of an element's content (non property-element children), if contiguous. */
function contentSpan(text: string, element: ElementRange, ranges: readonly ElementRange[]): { start: number; end: number } | undefined {
  const index = ranges.indexOf(element);
  const children = ranges.filter((r) => r.parent === index);
  const content = children.filter((c) => !isPropertyElement(c.tag.name));
  if (content.length === 0) {
    const inner = text.slice(element.contentStart, element.contentEnd);
    return inner.trim() && children.length === 0
      ? {
          start: element.contentStart + (inner.length - inner.trimStart().length),
          end: element.contentEnd - (inner.length - inner.trimEnd().length),
        }
      : undefined;
  }
  const start = content[0].tag.start;
  const end = content[content.length - 1].end;
  return children.some((c) => isPropertyElement(c.tag.name) && c.tag.start > start && c.end < end) ? undefined : { start, end };
}

function scopeOpen(options: SandboxOptions, xPrefix = 'x'): string {
  const resources = (options.includes ?? []).filter((i) => i.kind === 'resources');
  const styles = (options.includes ?? []).filter((i) => i.kind === 'styles');
  let xaml = options.highContrast ? '<ThemeVariantScope RequestedThemeVariant="Dark">' : '<ThemeVariantScope>';
  if (resources.length > 0) {
    xaml +=
      '<ThemeVariantScope.Resources><ResourceDictionary><ResourceDictionary.MergedDictionaries>' +
      resources.map((r) => `<ResourceInclude Source="${escapeXmlAttribute(r.source)}" />`).join('') +
      '</ResourceDictionary.MergedDictionaries></ResourceDictionary></ThemeVariantScope.Resources>';
  }
  if (styles.length > 0 || options.simpleTheme || options.highContrast) {
    xaml +=
      '<ThemeVariantScope.Styles>' +
      themeElements(options, xPrefix) +
      styles.map((s) => `<StyleInclude Source="${escapeXmlAttribute(s.source)}" />`).join('') +
      '</ThemeVariantScope.Styles>';
  }
  return xaml;
}

const scopeClose = '</ThemeVariantScope>';

function needsScope(options: SandboxOptions): boolean {
  return (options.includes?.length ?? 0) > 0 || options.simpleTheme === true || options.highContrast === true;
}

/**
 * Fluent palette resembling the Windows "High Contrast Black" theme. A palette only takes effect inside a
 * FluentTheme (its brushes resolve colors within the theme), so a local FluentTheme carries it, keyed for both
 * variants so it applies whatever variant the root ends up with.
 */
const highContrastPalette = (variant: 'Light' | 'Dark', xPrefix: string) =>
  `<ColorPaletteResources ${xPrefix}:Key="${variant}" Accent="#FFFFFF00" AltHigh="#FF000000" AltLow="#FF000000" AltMedium="#FF000000" AltMediumHigh="#FF000000" ` +
  'AltMediumLow="#FF000000" BaseHigh="#FFFFFFFF" BaseLow="#FF000000" BaseMedium="#FFFFFFFF" BaseMediumHigh="#FFFFFFFF" ' +
  'BaseMediumLow="#FF1AEBFF" ChromeAltLow="#FFFFFFFF" ChromeBlackHigh="#FF000000" ChromeBlackLow="#FFFFFFFF" ChromeBlackMedium="#FF000000" ' +
  'ChromeBlackMediumLow="#FF000000" ChromeDisabledHigh="#FF3FF23F" ChromeDisabledLow="#FF3FF23F" ChromeGray="#FFFFFFFF" ChromeHigh="#FFFFFFFF" ' +
  'ChromeLow="#FF000000" ChromeMedium="#FF000000" ChromeMediumLow="#FF000000" ChromeWhite="#FFFFFFFF" ListLow="#FF1AEBFF" ListMedium="#FF1AEBFF" ' +
  'RegionColor="#FF000000" ErrorText="#FFFF0000" />';

/** Local theme elements: the Simple theme, or a FluentTheme with the high-contrast palette. */
function themeElements(options: SandboxOptions, xPrefix: string): string {
  if (options.simpleTheme) {
    return '<SimpleTheme />';
  }
  if (options.highContrast) {
    // xmlns declarations are only allowed on the root, so the document's own prefix is used for x:Key.
    return `<FluentTheme><FluentTheme.Palettes>${highContrastPalette('Light', xPrefix)}${highContrastPalette('Dark', xPrefix)}</FluentTheme.Palettes></FluentTheme>`;
  }
  return '';
}

/** Applies wireframes, the inspector overlay and theme/resource injection to a document. */
export function applySandbox(xaml: string, options: SandboxOptions): string {
  const root = parseAxamlRoot(xaml);
  if (!root) {
    return xaml;
  }
  const tokens = tokenizeXml(xaml);
  const ranges = elementRanges(tokens);
  if (ranges.length === 0) {
    return xaml;
  }
  const edits: TextEdit[] = [];
  const replaced: ElementRange[] = [];

  // Wireframes replace whole elements (outermost first, nested ones disappear with their parent).
  for (const range of ranges) {
    const fullName = elementFullName(range.tag.name, root.namespaces);
    const reason = fullName ? options.wireframes?.get(fullName) : undefined;
    if (reason && range.depth > 0 && !replaced.some((r) => r.tag.start <= range.tag.start && range.end <= r.end)) {
      replaced.push(range);
      edits.push({ start: range.tag.start, end: range.end, newText: wireframeXaml(range.tag, reason) });
    }
  }
  if (options.inspect && options.inspect.size > 0) {
    for (const range of ranges) {
      const fullName = elementFullName(range.tag.name, root.namespaces);
      if (
        fullName &&
        options.inspect.has(fullName) &&
        range.depth > 0 &&
        !replaced.some((r) => r.tag.start <= range.tag.start && range.end <= r.end)
      ) {
        edits.push(...inspectorEdits(xaml, range));
      }
    }
  }

  if (needsScope(options)) {
    const rootRange = ranges[0];
    const rootLocal = localName(rootRange.tag.name);
    let xPrefix = [...root.namespaces].find(([prefix, uri]) => prefix && uri === XAML_NAMESPACE)?.[0];
    if (!xPrefix) {
      xPrefix = root.namespaces.has('x') ? 'x_' : 'x';
      if (options.highContrast) {
        const at = rootRange.tag.end - (rootRange.tag.selfClosing ? 2 : 1);
        edits.push({ start: at, end: at, newText: ` xmlns:${xPrefix}="${XAML_NAMESPACE}"` });
      }
    }
    if (rootLocal === 'Styles' || rootLocal === 'ResourceDictionary') {
      // Design.PreviewWith holds exactly one control: wrap it in a scope.
      const host = ranges.find((r) => r.parent === 0 && localName(r.tag.name) === 'Design.PreviewWith');
      const span = host ? contentSpan(xaml, host, ranges) : undefined;
      // Only wrap when no edit already touches the boundaries (wireframes inside are fine).
      if (span && !edits.some((e) => (e.start < span.start && e.end > span.start) || (e.start < span.end && e.end > span.end))) {
        // Push open last so it wraps any same-offset inspector open tag; unshift close first so it closes AFTER any same-offset inspector close tag.
        edits.push({ start: span.start, end: span.start, newText: scopeOpen(options, xPrefix) });
        edits.unshift({ start: span.end, end: span.end, newText: scopeClose });
      }
    } else if (!rootRange.tag.selfClosing) {
      // Any other root: add to its own Styles collection. Wrapping the content is not safe in general
      // (TabbedPage/NavigationPage only take pages, panels lay out several children).
      // Pushed last so that, at the same offset, it lands before an inspector wrapper.
      const property = `${rootRange.tag.name}.Styles`;
      const existing = ranges.find((r) => r.parent === 0 && r.tag.name === property);
      if (!existing) {
        edits.push({
          start: rootRange.tag.end,
          end: rootRange.tag.end,
          newText: `<${property}>${injectedStyles(options, xPrefix)}</${property}>`,
        });
      } else if (existing.tag.selfClosing) {
        edits.push({
          start: existing.tag.start,
          end: existing.tag.end,
          newText: `<${property}>${injectedStyles(options, xPrefix)}</${property}>`,
        });
      } else {
        edits.push({ start: existing.tag.end, end: existing.tag.end, newText: injectedStyles(options, xPrefix) });
      }
    }
  }
  return edits.length > 0 ? applyEdits(xaml, edits) : xaml;
}

/** A `<Styles>` carrying injected resources, the Simple theme and style files, for a root's Styles collection. */
function injectedStyles(options: SandboxOptions, xPrefix: string): string {
  const resources = (options.includes ?? []).filter((i) => i.kind === 'resources');
  const styles = (options.includes ?? []).filter((i) => i.kind === 'styles');
  let xaml = '<Styles>';
  if (resources.length > 0) {
    xaml +=
      '<Styles.Resources><ResourceDictionary><ResourceDictionary.MergedDictionaries>' +
      resources.map((r) => `<ResourceInclude Source="${escapeXmlAttribute(r.source)}" />`).join('') +
      '</ResourceDictionary.MergedDictionaries></ResourceDictionary></Styles.Resources>';
  }
  xaml += themeElements(options, xPrefix);
  xaml += styles.map((s) => `<StyleInclude Source="${escapeXmlAttribute(s.source)}" />`).join('');
  return `${xaml}</Styles>`;
}

export interface IsolatedControl {
  readonly name: string;
  readonly namespace: string;
  readonly kind: string;
  /** String-typed properties get a sample value so text-based controls are visible. */
  readonly stringProperties?: readonly string[];
}

/** Host document for previewing a C# control without an AXAML file. */
export function isolatedControlXaml(control: IsolatedControl, options: SandboxOptions = {}): string {
  const safeName = control.name.replace(/[^\w.]/g, '');
  const safeNamespace = control.namespace.replace(/[^\w.]/g, '');
  const samples = (control.stringProperties ?? [])
    .filter((p) => /^[\w.]+$/.test(p))
    .map((p) => ` ${p}="${escapeXmlAttribute(p)}"`)
    .join('');
  const content = control.kind === 'content' ? 'Content' : '';
  const element = content ? `<local:${safeName}${samples}>${content}</local:${safeName}>` : `<local:${safeName}${samples} />`;
  const body = needsScope(options) ? `${scopeOpen(options)}${element}${scopeClose}` : element;
  return (
    `<Border xmlns="https://github.com/avaloniaui" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" ` +
    `xmlns:local="using:${safeNamespace}" Padding="24">${body}</Border>`
  );
}

/** Custom controls named in a designer error message (used to retry with wireframes). */
export function controlsMentioned(error: string, candidates: Iterable<string>): string[] {
  const result: string[] = [];
  for (const fullName of candidates) {
    const short = fullName.split('.').pop()!;
    const escaped = short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (error.includes(fullName) || new RegExp(`(^|[^\\w])${escaped}([^\\w]|$)`).test(error)) {
      result.push(fullName);
    }
  }
  return result;
}
