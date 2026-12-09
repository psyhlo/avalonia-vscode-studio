// Inserts <StyleInclude>/<ResourceInclude> entries into App.axaml while preserving the existing
// formatting and comments. Pure module (no `vscode` import).

import { decodeXmlEntities, detectIndentUnit, maskComments } from '../xaml/xmlText';

export interface XmlEditResult {
  readonly text: string;
  readonly changed: boolean;
}

function detectEol(text: string): string {
  const match = /\r?\n/.exec(text);
  return match ? match[0] : '\n';
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

function indentOf(text: string, offset: number): string {
  return /^[ \t]*/.exec(text.slice(lineStart(text, offset), offset))?.[0] ?? '';
}

function onlyWhitespaceBefore(text: string, offset: number): boolean {
  return /^[ \t]*$/.test(text.slice(lineStart(text, offset), offset));
}

/** Inserts `lines` (relative to the child indentation) as the last children of the element closed at `closeIndex`. */
function insertBeforeClosingTag(text: string, closeIndex: number, lines: readonly string[], eol: string, unit: string): string {
  const closeIndent = indentOf(text, closeIndex);
  const block = lines.map((line) => closeIndent + unit + line).join(eol);
  if (onlyWhitespaceBefore(text, closeIndex)) {
    const start = lineStart(text, closeIndex);
    return text.slice(0, start) + block + eol + text.slice(start);
  }
  return text.slice(0, closeIndex) + eol + block + eol + closeIndent + text.slice(closeIndex);
}

/** Inserts `lines` as siblings directly before the element that starts at `openIndex`. */
function insertBeforeElement(text: string, openIndex: number, lines: readonly string[], eol: string): string {
  const indentation = indentOf(text, openIndex);
  const block = lines.map((line) => indentation + line).join(eol);
  if (onlyWhitespaceBefore(text, openIndex)) {
    const start = lineStart(text, openIndex);
    return text.slice(0, start) + block + eol + text.slice(start);
  }
  return text.slice(0, openIndex) + block + eol + indentation + text.slice(openIndex);
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function hasSourceAttribute(maskedXaml: string, source: string): boolean {
  for (const match of maskedXaml.matchAll(/\bSource\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const raw = match[1] ?? match[2] ?? '';
    if (decodeXmlEntities(raw) === source) {
      return true;
    }
  }
  return false;
}

/** Adds `<StyleInclude Source="..."/>` to `<Application.Styles>`. Returns `undefined` if the text is not an Application. */
export function addStyleInclude(appXaml: string, source: string): XmlEditResult | undefined {
  const masked = maskComments(appXaml);
  if (!/<\/Application\s*>/.test(masked)) {
    return undefined;
  }
  if (hasSourceAttribute(masked, source)) {
    return { text: appXaml, changed: false };
  }
  const eol = detectEol(appXaml);
  const unit = detectIndentUnit(appXaml);
  const include = `<StyleInclude Source="${escapeAttribute(source)}" />`;

  const close = /<\/Application\.Styles\s*>/.exec(masked);
  if (close) {
    return { text: insertBeforeClosingTag(appXaml, close.index, [include], eol, unit), changed: true };
  }

  const selfClosing = /<Application\.Styles\s*\/>/.exec(masked);
  if (selfClosing) {
    const indentation = indentOf(appXaml, selfClosing.index);
    const replacement = ['<Application.Styles>', `${indentation}${unit}${include}`, `${indentation}</Application.Styles>`].join(eol);
    return {
      text: appXaml.slice(0, selfClosing.index) + replacement + appXaml.slice(selfClosing.index + selfClosing[0].length),
      changed: true,
    };
  }

  const appClose = /<\/Application\s*>/.exec(masked)!;
  return {
    text: insertBeforeClosingTag(appXaml, appClose.index, ['<Application.Styles>', unit + include, '</Application.Styles>'], eol, unit),
    changed: true,
  };
}

/**
 * Adds `<ResourceInclude Source="..."/>` to the merged dictionaries of `<Application.Resources>`,
 * creating the `ResourceDictionary` / `MergedDictionaries` wrappers when needed.
 */
export function addResourceInclude(appXaml: string, source: string): XmlEditResult | undefined {
  const masked = maskComments(appXaml);
  if (!/<\/Application\s*>/.test(masked)) {
    return undefined;
  }
  if (hasSourceAttribute(masked, source)) {
    return { text: appXaml, changed: false };
  }
  const eol = detectEol(appXaml);
  const unit = detectIndentUnit(appXaml);
  const include = `<ResourceInclude Source="${escapeAttribute(source)}" />`;
  const mergedBlock = ['<ResourceDictionary.MergedDictionaries>', unit + include, '</ResourceDictionary.MergedDictionaries>'];

  // 1. Existing merged dictionaries inside Application.Resources.
  const resourcesOpen = /<Application\.Resources\s*>/.exec(masked);
  const resourcesClose = /<\/Application\.Resources\s*>/.exec(masked);
  if (resourcesOpen && resourcesClose && resourcesClose.index > resourcesOpen.index) {
    const innerStart = resourcesOpen.index + resourcesOpen[0].length;
    const inner = masked.slice(innerStart, resourcesClose.index);

    const mergedClose = /<\/ResourceDictionary\.MergedDictionaries\s*>/.exec(inner);
    if (mergedClose) {
      return { text: insertBeforeClosingTag(appXaml, innerStart + mergedClose.index, [include], eol, unit), changed: true };
    }

    const mergedSelfClosing = /<ResourceDictionary\.MergedDictionaries\s*\/>/.exec(inner);
    if (mergedSelfClosing) {
      const start = innerStart + mergedSelfClosing.index;
      const indentation = indentOf(appXaml, start);
      const replacement = [
        '<ResourceDictionary.MergedDictionaries>',
        `${indentation}${unit}${include}`,
        `${indentation}</ResourceDictionary.MergedDictionaries>`,
      ].join(eol);
      return {
        text: appXaml.slice(0, start) + replacement + appXaml.slice(start + mergedSelfClosing[0].length),
        changed: true,
      };
    }

    // 2. An explicit <ResourceDictionary> root: add MergedDictionaries as its first child.
    const leading = /^\s*/.exec(inner)![0].length;
    const dictionary = /^<ResourceDictionary(?=[\s/>])[^>]*?(\/?)>/.exec(inner.slice(leading));
    if (dictionary) {
      const tagStart = innerStart + leading;
      const tagEnd = tagStart + dictionary[0].length;
      const dictIndent = indentOf(appXaml, tagStart);
      const childLines = mergedBlock.map((line) => dictIndent + unit + line).join(eol);
      if (dictionary[1] === '/') {
        const openTag = appXaml.slice(tagStart, tagEnd).replace(/\s*\/>$/, '>');
        const replacement = `${openTag}${eol}${childLines}${eol}${dictIndent}</ResourceDictionary>`;
        return { text: appXaml.slice(0, tagStart) + replacement + appXaml.slice(tagEnd), changed: true };
      }
      return { text: appXaml.slice(0, tagEnd) + eol + childLines + appXaml.slice(tagEnd), changed: true };
    }

    // 3. Implicit dictionary content: wrap it in an explicit ResourceDictionary.
    const resourcesIndent = indentOf(appXaml, resourcesOpen.index);
    const existing = appXaml
      .slice(innerStart, resourcesClose.index)
      .replace(/^\s*\r?\n/, '')
      .replace(/\s+$/, '');
    const reindented = existing
      .split(/\r?\n/)
      .map((line) => (line.trim().length > 0 ? unit + line : ''))
      .join(eol);
    const childIndent = resourcesIndent + unit;
    const block = [
      `${childIndent}<ResourceDictionary>`,
      ...mergedBlock.map((line) => childIndent + unit + line),
      ...(reindented.length > 0 ? [reindented] : []),
      `${childIndent}</ResourceDictionary>`,
    ].join(eol);
    // Keep the closing tag's own line (and indentation) when it has one.
    const closeOnOwnLine = onlyWhitespaceBefore(appXaml, resourcesClose.index);
    const tail = closeOnOwnLine
      ? appXaml.slice(lineStart(appXaml, resourcesClose.index))
      : resourcesIndent + appXaml.slice(resourcesClose.index);
    return { text: appXaml.slice(0, innerStart) + eol + block + eol + tail, changed: true };
  }

  const fullBlock = [
    '<Application.Resources>',
    unit + '<ResourceDictionary>',
    ...mergedBlock.map((line) => unit + unit + line),
    unit + '</ResourceDictionary>',
    '</Application.Resources>',
  ];

  // 4. Self-closing <Application.Resources/>.
  const selfClosing = /<Application\.Resources\s*\/>/.exec(masked);
  if (selfClosing) {
    const indentation = indentOf(appXaml, selfClosing.index);
    const replacement = fullBlock.map((line, index) => (index === 0 ? line : indentation + line)).join(eol);
    return {
      text: appXaml.slice(0, selfClosing.index) + replacement + appXaml.slice(selfClosing.index + selfClosing[0].length),
      changed: true,
    };
  }

  // 5. No resources yet: insert before Application.Styles (conventional order) or at the end.
  const stylesOpen = /<Application\.Styles[\s/>]/.exec(masked);
  if (stylesOpen) {
    return { text: insertBeforeElement(appXaml, stylesOpen.index, fullBlock, eol), changed: true };
  }
  const appClose = /<\/Application\s*>/.exec(masked)!;
  return { text: insertBeforeClosingTag(appXaml, appClose.index, fullBlock, eol, unit), changed: true };
}
