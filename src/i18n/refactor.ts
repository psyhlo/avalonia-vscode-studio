// Computes the source rewrites that replace literals with resource references. Pure module.

import { parseAxamlRoot } from '../xaml/xmlText';
import { applyEdits, tokenizeXml, type TextEdit } from '../xaml/xmlTokenizer';
import type { AxamlCandidate } from './axamlExtractor';
import type { CSharpCandidate } from './csharpExtractor';
import type { LocalizationTarget } from './types';

/** Value of an AXAML attribute that references the resource. */
export function axamlReference(key: string, target: LocalizationTarget, prefix = target.xmlnsPrefix): string {
  return target.format === 'resx' ? `{x:Static ${prefix}:${target.className}.${key}}` : `{DynamicResource ${key}}`;
}

/**
 * C# expression for the resource. `Resources` collides with `StyledElement.Resources` inside controls,
 * so that class name is always fully qualified.
 */
export function csharpReference(key: string, args: readonly string[], target: LocalizationTarget): string {
  const base =
    target.format === 'resx'
      ? `${target.className === 'Resources' ? `global::${target.namespace}.` : ''}${target.className}.${key}`
      : `${target.localizerClass}.Get("${key}")`;
  return args.length > 0 ? `string.Format(${base}, ${args.join(', ')})` : base;
}

/**
 * Ensures the root element declares `xmlns:<prefix>="using:<namespace>"`. Returns the prefix that
 * points at the namespace (an existing one is reused) and the edit to apply, if any.
 */
export function ensureXmlns(text: string, preferredPrefix: string, namespace: string): { prefix: string; edit?: TextEdit } {
  const root = parseAxamlRoot(text);
  if (!root) {
    return { prefix: preferredPrefix };
  }
  for (const [prefix, uri] of root.namespaces) {
    if (prefix && (uri === `using:${namespace}` || new RegExp(`^clr-namespace:${namespace.replace(/\./g, '\\.')}(;|$)`).test(uri))) {
      return { prefix };
    }
  }
  let prefix = preferredPrefix;
  for (let n = 2; root.namespaces.has(prefix); n++) {
    prefix = `${preferredPrefix}${n}`;
  }

  const rootTag = tokenizeXml(text).find((token) => token.type === 'startTag');
  if (!rootTag || rootTag.type !== 'startTag') {
    return { prefix };
  }
  const declaration = `xmlns:${prefix}="using:${namespace}"`;
  // Put it on its own line after the last xmlns declaration, aligned with it, like the templates do.
  const xmlnsAttributes = rootTag.attributes.filter((attr) => attr.name === 'xmlns' || attr.name.startsWith('xmlns:'));
  const anchor = xmlnsAttributes[xmlnsAttributes.length - 1] ?? rootTag.attributes[rootTag.attributes.length - 1];
  if (!anchor) {
    const at = rootTag.start + 1 + rootTag.name.length;
    return { prefix, edit: { start: at, end: at, newText: ` ${declaration}` } };
  }
  const anchorEnd = anchor.valueEnd + (anchor.quote ? 1 : 0);
  const lineStart = text.lastIndexOf('\n', anchor.nameStart - 1) + 1;
  const beforeAnchor = text.slice(lineStart, anchor.nameStart);
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const newText =
    /^\s*$/.test(beforeAnchor) || beforeAnchor.trimStart().startsWith('<')
      ? `${eol}${' '.repeat(alignmentColumn(text, anchor.nameStart))}${declaration}`
      : ` ${declaration}`;
  return { prefix, edit: { start: anchorEnd, end: anchorEnd, newText } };
}

function alignmentColumn(text: string, offset: number): number {
  return offset - (text.lastIndexOf('\n', offset - 1) + 1);
}

/** Ensures `using <namespace>;` in a C# file unless the file is already inside that namespace. */
export function ensureUsing(text: string, namespace: string): TextEdit | undefined {
  const escaped = namespace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^\\s*(global\\s+)?using\\s+${escaped}\\s*;`, 'm').test(text)) {
    return undefined;
  }
  const namespaceMatch = /^\s*namespace\s+([\w.]+)/m.exec(text);
  const fileNamespace = namespaceMatch?.[1];
  if (fileNamespace && (fileNamespace === namespace || fileNamespace.startsWith(`${namespace}.`))) {
    return undefined;
  }
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const usingLines = [
    ...text.matchAll(/^[ \t]*(?:global\s+)?using\s+(static\s+)?[\w.]+\s*(=\s*[\w.<>]+\s*)?;[ \t]*(?:\/\/[^\r\n]*)?\r?\n/gm),
  ];
  const lastUsing = usingLines.filter((m) => namespaceMatch === null || m.index! < namespaceMatch.index).pop();
  if (lastUsing) {
    const at = lastUsing.index! + lastUsing[0].length;
    return { start: at, end: at, newText: `using ${namespace};${eol}` };
  }
  // No usings: put it at the top, after a leading BOM, comments or `#nullable`.
  const header = /^(\uFEFF)?((\s*(\/\/[^\n]*|#[^\n]*)\r?\n)*)/.exec(text);
  const at = header ? header[0].length : 0;
  return { start: at, end: at, newText: `using ${namespace};${eol}${eol}` };
}

export interface PlannedAxamlItem {
  readonly candidate: AxamlCandidate;
  readonly key: string;
}

/** Rewrites AXAML so the selected literals reference resources. */
export function rewriteAxaml(text: string, items: readonly PlannedAxamlItem[], target: LocalizationTarget): string {
  if (items.length === 0) {
    return text;
  }
  const edits: TextEdit[] = [];
  let prefix = target.xmlnsPrefix;
  if (target.format === 'resx') {
    const xmlns = ensureXmlns(text, target.xmlnsPrefix, target.namespace);
    prefix = xmlns.prefix;
    if (xmlns.edit) {
      edits.push(xmlns.edit);
    }
  }
  for (const { candidate, key } of items) {
    const reference = axamlReference(key, target, prefix);
    if (candidate.kind === 'attribute') {
      edits.push({ start: candidate.start, end: candidate.end, newText: reference });
    } else if (candidate.insertAttributeAt !== undefined) {
      // `<Button>Save</Button>` → `<Button Content="{…}"></Button>`
      const at = candidate.insertAttributeAt;
      edits.push({ start: at, end: at, newText: ` ${candidate.property}="${reference}"` });
      edits.push({ start: candidate.start, end: candidate.end, newText: '' });
    }
  }
  return applyEdits(text, edits);
}

export interface PlannedCSharpItem {
  readonly candidate: CSharpCandidate;
  readonly key: string;
}

/**
 * Attribute arguments must be compile-time constants, so they can only be localized through the
 * resource-type/resource-name properties of a strongly typed (resx) class.
 */
export function isExtractable(candidate: CSharpCandidate, format: LocalizationTarget['format']): boolean {
  return candidate.attribute === undefined || format === 'resx';
}

/** Rewrites C# so the selected literals reference resources and adds the needed `using`. */
export function rewriteCSharp(text: string, items: readonly PlannedCSharpItem[], target: LocalizationTarget): string {
  const supported = items.filter(({ candidate }) => isExtractable(candidate, target.format));
  if (supported.length === 0) {
    return text;
  }
  const typeName = `${target.className === 'Resources' ? `global::${target.namespace}.` : ''}${target.className}`;
  const edits: TextEdit[] = [];
  const attributesWithResourceType = new Set<number>();
  for (const { candidate, key } of supported) {
    const attribute = candidate.attribute;
    if (!attribute) {
      edits.push({ start: candidate.start, end: candidate.end, newText: csharpReference(key, candidate.args, target) });
      continue;
    }
    if (attribute.argument === 'ErrorMessage') {
      // [Required(ErrorMessage = "…")] → [Required(ErrorMessageResourceType = typeof(Strings), ErrorMessageResourceName = nameof(Strings.Key))]
      edits.push({
        start: attribute.argumentStart,
        end: candidate.end,
        newText: `ErrorMessageResourceType = typeof(${typeName}), ErrorMessageResourceName = nameof(${typeName}.${key})`,
      });
      continue;
    }
    // [Display(Name = "…")] → [Display(Name = nameof(Strings.Key), ResourceType = typeof(Strings))]
    edits.push({ start: attribute.argumentStart, end: candidate.end, newText: `${attribute.argument} = nameof(${typeName}.${key})` });
    const existingArguments = text.slice(attribute.attributeOpen, attribute.attributeClose);
    if (!attributesWithResourceType.has(attribute.attributeOpen) && !/\bResourceType\s*=/.test(existingArguments)) {
      attributesWithResourceType.add(attribute.attributeOpen);
      edits.push({ start: attribute.attributeClose, end: attribute.attributeClose, newText: `, ResourceType = typeof(${typeName})` });
    }
  }
  const qualified = target.format === 'resx' && target.className === 'Resources';
  if (!qualified) {
    const using = ensureUsing(text, target.namespace);
    if (using) {
      edits.push(using);
    }
  }
  return applyEdits(text, edits);
}

export interface Usage {
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskXmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
}

function maskCSharpComments(text: string): string {
  const out: string[] = [];
  let i = 0;
  const len = text.length;
  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      while (i < len && text[i] !== '\n' && text[i] !== '\r') {
        out.push(' ');
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      while (i < len) {
        if (text[i] === '*' && text[i + 1] === '/') {
          out.push(' ', ' ');
          i += 2;
          break;
        }
        out.push(text[i] === '\n' || text[i] === '\r' ? text[i] : ' ');
        i++;
      }
      continue;
    }
    if (ch === '@' && next === '"') {
      const start = i;
      i += 2;
      while (i < len) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out.push(text.slice(start, i));
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i;
      const quote = ch;
      i++;
      while (i < len && text[i] !== '\n') {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out.push(text.slice(start, i));
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join('');
}

/** Finds references to resource keys in AXAML or C# text. */
export function findUsages(text: string, language: 'axaml' | 'csharp', target: LocalizationTarget): Usage[] {
  const usages: Usage[] = [];
  const searchable = language === 'axaml' ? maskXmlComments(text) : maskCSharpComments(text);
  const cls = escapeRegex(target.className);
  const localizer = escapeRegex(target.localizerClass);
  const patterns: RegExp[] =
    language === 'axaml'
      ? [
          new RegExp(`\\{x:Static\\s+[\\w]+:${cls}\\.([\\p{L}\\p{N}_]+)\\s*\\}`, 'gu'),
          /\{(?:DynamicResource|StaticResource)\s+(?:ResourceKey\s*=\s*)?([\p{L}\p{N}_.]+)\s*\}/gu,
        ]
      : [
          new RegExp(`(?<![\\p{L}\\p{N}_])${cls}\\.([\\p{L}\\p{N}_]+)(?![\\p{L}\\p{N}_]|\\s*\\()`, 'gu'),
          new RegExp(`(?<![\\p{L}\\p{N}_])${localizer}\\.Get\\(\\s*"([^"]+)"`, 'gu'),
          /\b(?:FindResource|TryFindResource|TryGetResource|GetString)\(\s*"([^"]+)"/g,
        ];
  for (const pattern of patterns) {
    for (const match of searchable.matchAll(pattern)) {
      const keyOffset = match.index! + match[0].lastIndexOf(match[1]);
      usages.push({ key: match[1], start: keyOffset, end: keyOffset + match[1].length });
    }
  }
  return usages;
}
