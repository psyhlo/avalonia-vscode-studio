// Avalonia ResourceDictionary string files (`<x:String x:Key="…">…</x:String>`): read, edit, create,
// plus the generated `Localizer` helper for dynamic language switching. Pure module (no `vscode` import).

import { decodeXmlEntities, detectIndentUnit } from '../xaml/xmlText';
import { escapeXmlAttribute, escapeXmlText, localName, tokenizeXml } from '../xaml/xmlTokenizer';

export interface DictionaryEntry {
  readonly key: string;
  readonly value: string;
  /** Range of the element including indentation and trailing line break. */
  readonly start: number;
  readonly end: number;
  /** Inner content range; equal for self-closing elements. */
  readonly valueStart: number;
  readonly valueEnd: number;
  readonly selfClosing: boolean;
  /** Qualified element name, e.g. `x:String` or `sys:String`. */
  readonly elementName: string;
}

export interface StringDictionary {
  readonly entries: DictionaryEntry[];
  readonly rootCloseOffset?: number;
}

export function parseStringDictionary(text: string): StringDictionary {
  const tokens = tokenizeXml(text);
  const entries: DictionaryEntry[] = [];
  let rootCloseOffset: number | undefined;
  let depth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'endTag') {
      depth--;
      if (depth === 0) {
        rootCloseOffset = token.start;
      }
      continue;
    }
    if (token.type !== 'startTag') {
      continue;
    }
    if (depth === 1 && localName(token.name) === 'String') {
      const keyAttr = token.attributes.find((attr) => localName(attr.name) === 'Key' && attr.name.includes(':'));
      if (keyAttr) {
        const valueStart = token.end;
        let valueEnd = token.end;
        let end = token.end;
        if (!token.selfClosing) {
          // Content runs until the matching end tag (text, entities or CDATA).
          let j = i + 1;
          while (j < tokens.length && !(tokens[j].type === 'endTag' && (tokens[j] as { name: string }).name === token.name)) {
            j++;
          }
          if (j < tokens.length) {
            valueEnd = tokens[j].start;
            end = tokens[j].end;
            i = j;
          }
        }
        const raw = text.slice(valueStart, valueEnd).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
        const lineStart = text.lastIndexOf('\n', token.start - 1) + 1;
        const start = /^[ \t]*$/.test(text.slice(lineStart, token.start)) ? lineStart : token.start;
        const lineBreak = /^\r?\n/.exec(text.slice(end));
        entries.push({
          key: decodeXmlEntities(keyAttr.rawValue),
          value: decodeXmlEntities(raw),
          start,
          end: end + (lineBreak ? lineBreak[0].length : 0),
          valueStart,
          valueEnd,
          selfClosing: token.selfClosing,
          elementName: token.name,
        });
        continue;
      }
    }
    if (!token.selfClosing) {
      depth++;
    }
  }
  return { entries, rootCloseOffset };
}

function eolOf(text: string): string {
  return /\r?\n/.exec(text)?.[0] ?? '\n';
}

/** XML for a string entry. Values with significant whitespace keep it with `xml:space="preserve"`. */
function stringElement(key: string, value: string, elementName = 'x:String'): string {
  const preserve = /^\s|\s$|\s{2,}|\n/.test(value) ? ' xml:space="preserve"' : '';
  return `<${elementName} x:Key="${escapeXmlAttribute(key)}"${preserve}>${escapeXmlText(value)}</${elementName}>`;
}

export function setDictionaryValue(text: string, key: string, value: string): string {
  const doc = parseStringDictionary(text);
  const existing = doc.entries.find((entry) => entry.key === key);
  if (existing) {
    const indentation = /^[ \t]*/.exec(text.slice(existing.start))?.[0] ?? '';
    const lineBreak = /\r?\n$/.exec(text.slice(existing.start, existing.end))?.[0] ?? '';
    return (
      text.slice(0, existing.start) + indentation + stringElement(key, value, existing.elementName) + lineBreak + text.slice(existing.end)
    );
  }
  if (doc.rootCloseOffset === undefined) {
    throw new Error('Invalid resource dictionary: missing closing root element.');
  }
  const eol = eolOf(text);
  const unit = detectIndentUnit(text);
  const lineStart = text.lastIndexOf('\n', doc.rootCloseOffset - 1) + 1;
  const ownLine = /^[ \t]*$/.test(text.slice(lineStart, doc.rootCloseOffset));
  const element = `${unit}${stringElement(key, value)}${eol}`;
  return ownLine
    ? text.slice(0, lineStart) + element + text.slice(lineStart)
    : text.slice(0, doc.rootCloseOffset) + eol + element + text.slice(doc.rootCloseOffset);
}

export function removeDictionaryEntry(text: string, key: string): string {
  const entry = parseStringDictionary(text).entries.find((e) => e.key === key);
  return entry ? text.slice(0, entry.start) + text.slice(entry.end) : text;
}

export function renameDictionaryEntry(text: string, oldKey: string, newKey: string): string {
  const entry = parseStringDictionary(text).entries.find((e) => e.key === oldKey);
  if (!entry) {
    return text;
  }
  const element = text.slice(entry.start, entry.end);
  const tagEnd = element.indexOf('>');
  if (tagEnd < 0) {
    return text;
  }
  const escapedKey = escapeXmlAttribute(newKey);
  const startTag = element
    .slice(0, tagEnd + 1)
    .replace(/(\b[\w]+:Key\s*=\s*)(["'])[^"']*\2/, (_match, prefix: string, quote: string) => `${prefix}${quote}${escapedKey}${quote}`);
  return text.slice(0, entry.start) + startTag + element.slice(tagEnd + 1) + text.slice(entry.end);
}

export function createStringDictionary(eol = '\n'): string {
  return [
    '<ResourceDictionary xmlns="https://github.com/avaloniaui"',
    '                    xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">',
    '</ResourceDictionary>',
    '',
  ].join(eol);
}

export interface LocalizerOptions {
  readonly namespace: string;
  readonly className: string;
  readonly assemblyName: string;
  /** Project-relative folder of the dictionaries, with forward slashes (e.g. `Lang`). */
  readonly folder: string;
  readonly baseName: string;
  readonly defaultCulture: string;
  readonly fileScopedNamespace: boolean;
}

/**
 * Generates the helper used with the `axaml` format: C# lookups (`Localizer.Get("Key")`) and runtime
 * language switching by swapping the merged culture dictionary (bindings use `{DynamicResource}`).
 */
export function generateLocalizer(options: LocalizerOptions): string {
  const folder = options.folder ? `${options.folder.replace(/^\/+|\/+$/g, '')}/` : '';
  const body = `/// <summary>
/// Looks up localized strings from the ${options.baseName}*.axaml resource dictionaries and switches the
/// UI language at runtime. Generated by Avalonia Studio; safe to edit.
/// </summary>
public static class ${options.className}
{
    private const string BaseUri = "avares://${options.assemblyName}/${folder}${options.baseName}";
    private static ResourceInclude? _current;

    /// <summary>Culture of the neutral dictionary (${options.baseName}.axaml).</summary>
    public const string DefaultCulture = "${options.defaultCulture}";

    /// <summary>The currently applied culture.</summary>
    public static CultureInfo CurrentCulture { get; private set; } = new(DefaultCulture);

    /// <summary>Returns the localized string for <paramref name="key"/>, or the key itself if it is missing.</summary>
    public static string Get(string key)
    {
        if (Application.Current is { } app && app.TryFindResource(key, out var value) && value is string text)
        {
            return text;
        }
        return key;
    }

    /// <summary>
    /// Switches the UI language. Every <c>{DynamicResource}</c> reference updates immediately.
    /// Pass <see cref="DefaultCulture"/> (or null) to go back to the neutral strings.
    /// </summary>
    public static void SetLanguage(string? culture)
    {
        var app = Application.Current ?? throw new InvalidOperationException("The Avalonia application is not initialized.");
        var dictionaries = app.Resources.MergedDictionaries;
        if (_current is not null)
        {
            dictionaries.Remove(_current);
            _current = null;
        }

        CurrentCulture = new CultureInfo(string.IsNullOrEmpty(culture) ? DefaultCulture : culture);
        CultureInfo.CurrentUICulture = CurrentCulture;
        if (string.IsNullOrEmpty(culture) || culture == DefaultCulture)
        {
            return;
        }

        var uri = new Uri($"{BaseUri}.{culture}.axaml");
        // Added last so it overrides the neutral dictionary; missing keys fall back to it.
        _current = new ResourceInclude(uri) { Source = uri };
        dictionaries.Add(_current);
    }
}`;
  const usings = ['System', 'System.Globalization', 'Avalonia', 'Avalonia.Controls', 'Avalonia.Markup.Xaml.Styling'];
  const header = '#nullable enable\n\n' + usings.map((u) => `using ${u};`).join('\n') + '\n\n';
  if (options.fileScopedNamespace) {
    return `${header}namespace ${options.namespace};\n\n${body}\n`;
  }
  const indented = body
    .split('\n')
    .map((line) => (line.length > 0 ? `    ${line}` : line))
    .join('\n');
  return `${header}namespace ${options.namespace}\n{\n${indented}\n}\n`;
}
