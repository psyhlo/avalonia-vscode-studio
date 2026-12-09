// Reading and formatting-preserving editing of .resx files, plus strongly typed class generation.
// Pure module (no `vscode` import).

import { isCSharpKeyword } from '../util/naming';
import { decodeXmlEntities, detectIndentUnit } from '../xaml/xmlText';
import { escapeXmlAttribute, escapeXmlText, getAttribute, localName, tokenizeXml } from '../xaml/xmlTokenizer';

export interface ResxEntry {
  readonly key: string;
  readonly value: string;
  readonly comment?: string;
  /** False for non-string resources (images, files…), which are preserved but not edited. */
  readonly isString: boolean;
  /** Range of the `<data>` element including trailing line break. */
  readonly start: number;
  readonly end: number;
  /** Inner range of `<value>` (where the text goes), if the element exists. */
  readonly valueStart?: number;
  readonly valueEnd?: number;
}

export interface ResxDocument {
  readonly entries: ResxEntry[];
  /** Offset of `</root>`, where new entries are inserted. */
  readonly rootCloseOffset?: number;
}

export function parseResx(text: string): ResxDocument {
  const tokens = tokenizeXml(text);
  const entries: ResxEntry[] = [];
  let rootCloseOffset: number | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'endTag' && localName(token.name) === 'root') {
      rootCloseOffset = token.start;
      continue;
    }
    if (token.type !== 'startTag' || localName(token.name) !== 'data') {
      continue;
    }
    const nameAttr = getAttribute(token, 'name');
    if (!nameAttr) {
      continue;
    }
    const isString = !getAttribute(token, 'type') && !getAttribute(token, 'mimetype');
    let value = '';
    let comment: string | undefined;
    let valueStart: number | undefined;
    let valueEnd: number | undefined;
    let end = token.end;

    if (!token.selfClosing) {
      let child: 'value' | 'comment' | undefined;
      let childStart = 0;
      for (i++; i < tokens.length; i++) {
        const inner = tokens[i];
        if (inner.type === 'endTag' && localName(inner.name) === 'data') {
          end = inner.end;
          break;
        }
        if (inner.type === 'startTag') {
          const name = localName(inner.name);
          if (name === 'value' || name === 'comment') {
            if (inner.selfClosing) {
              if (name === 'value') {
                valueStart = valueEnd = inner.end; // marker; rewritten on edit
              }
            } else {
              child = name;
              childStart = inner.end;
            }
          }
        } else if (inner.type === 'endTag' && child && localName(inner.name) === child) {
          const content = decodeXmlEntities(text.slice(childStart, inner.start).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
          if (child === 'value') {
            value = content;
            valueStart = childStart;
            valueEnd = inner.start;
          } else {
            comment = content;
          }
          child = undefined;
        }
      }
    }
    // Include the line break after the element so removal does not leave an empty line.
    const lineBreak = /^\r?\n/.exec(text.slice(end));
    entries.push({
      key: decodeXmlEntities(nameAttr.rawValue),
      value,
      comment,
      isString,
      start: lineStartOf(text, token.start),
      end: end + (lineBreak ? lineBreak[0].length : 0),
      valueStart,
      valueEnd,
    });
  }
  return { entries, rootCloseOffset };
}

function lineStartOf(text: string, offset: number): number {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*$/.test(text.slice(lineStart, offset)) ? lineStart : offset;
}

function eolOf(text: string): string {
  return /\r?\n/.exec(text)?.[0] ?? '\n';
}

function dataElement(key: string, value: string, comment: string | undefined, indent: string, eol: string): string {
  const lines = [
    `${indent}<data name="${escapeXmlAttribute(key)}" xml:space="preserve">`,
    `${indent}${indent}<value>${escapeXmlText(value)}</value>`,
  ];
  if (comment) {
    lines.push(`${indent}${indent}<comment>${escapeXmlText(comment)}</comment>`);
  }
  lines.push(`${indent}</data>`);
  return lines.join(eol) + eol;
}

/** Sets (adds or updates) a string resource. */
export function setResxValue(text: string, key: string, value: string, comment?: string): string {
  const doc = parseResx(text);
  const existing = doc.entries.find((entry) => entry.key === key);
  if (existing) {
    if (existing.valueStart !== undefined && existing.valueEnd !== undefined && existing.valueEnd > existing.valueStart) {
      return text.slice(0, existing.valueStart) + escapeXmlText(value) + text.slice(existing.valueEnd);
    }
    // `<value/>` or no value element: rewrite the entry.
    const indent = /^[ \t]*/.exec(text.slice(existing.start))?.[0] || detectIndentUnit(text);
    return (
      text.slice(0, existing.start) + dataElement(key, value, existing.comment ?? comment, indent, eolOf(text)) + text.slice(existing.end)
    );
  }
  if (doc.rootCloseOffset === undefined) {
    throw new Error('Invalid .resx file: missing </root>.');
  }
  const indent = detectIndentUnit(text);
  const insertAt = lineStartOf(text, doc.rootCloseOffset);
  const element = dataElement(key, value, comment, indent, eolOf(text));
  // `</root>` sharing a line with other content (e.g. `<root></root>`): start a new line first.
  const prefix = insertAt > 0 && text[insertAt - 1] !== '\n' ? eolOf(text) : '';
  return text.slice(0, insertAt) + prefix + element + text.slice(insertAt);
}

export function removeResxEntry(text: string, key: string): string {
  const entry = parseResx(text).entries.find((e) => e.key === key);
  return entry ? text.slice(0, entry.start) + text.slice(entry.end) : text;
}

export function renameResxEntry(text: string, oldKey: string, newKey: string): string {
  const entry = parseResx(text).entries.find((e) => e.key === oldKey);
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
    .replace(/(\bname\s*=\s*)(["'])[^"']*\2/, (_match, prefix: string, quote: string) => `${prefix}${quote}${escapedKey}${quote}`);
  return text.slice(0, entry.start) + startTag + element.slice(tagEnd + 1) + text.slice(entry.end);
}

export function createResx(eol = '\n'): string {
  const reader =
    'System.Resources.ResXResourceReader, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089';
  const writer =
    'System.Resources.ResXResourceWriter, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089';
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<root>',
    '  <resheader name="resmimetype">',
    '    <value>text/microsoft-resx</value>',
    '  </resheader>',
    '  <resheader name="version">',
    '    <value>2.0</value>',
    '  </resheader>',
    '  <resheader name="reader">',
    `    <value>${reader}</value>`,
    '  </resheader>',
    '  <resheader name="writer">',
    `    <value>${writer}</value>`,
    '  </resheader>',
    '</root>',
    '',
  ].join(eol);
}

export interface DesignerOptions {
  readonly namespace: string;
  readonly className: string;
  /** Manifest resource name, e.g. `MyApp.Lang.Strings`. */
  readonly resourceName: string;
  readonly entries: readonly { key: string; value: string }[];
  readonly accessModifier?: 'public' | 'internal';
}

function xmlDocText(value: string): string {
  // Any C# line terminator would end the `///` comment (`&#xD;` in XAML yields a bare CR).
  const firstLine = value.split(/\r\n?|[\n\u0085\u2028\u2029]/)[0];
  const shortened = firstLine.length > 80 ? `${firstLine.slice(0, 80)}[rest of string was truncated]` : firstLine;
  return escapeXmlText(shortened);
}

/** Generates the strongly typed resource class, equivalent to `PublicResXFileCodeGenerator`. */
export function generateDesigner(options: DesignerOptions): string {
  const access = options.accessModifier ?? 'public';
  const cls = options.className;
  const properties = options.entries
    .filter(
      (entry) =>
        /^[\p{L}_][\p{L}\p{N}_]*$/u.test(entry.key) &&
        !isCSharpKeyword(entry.key) &&
        entry.key !== cls &&
        entry.key !== 'ResourceManager' &&
        entry.key !== 'Culture',
    )
    .map((entry) =>
      [
        '',
        '        /// <summary>',
        `        ///   Looks up a localized string similar to ${xmlDocText(entry.value)}.`,
        '        /// </summary>',
        `        ${access} static string ${entry.key} {`,
        '            get {',
        `                return ResourceManager.GetString("${entry.key}", resourceCulture);`,
        '            }',
        '        }',
      ].join('\n'),
    )
    .join('\n');

  return `//------------------------------------------------------------------------------
// <auto-generated>
//     This code was generated by Avalonia Studio for VS Code from ${cls}.resx.
//
//     Changes to this file may cause incorrect behavior and will be lost if
//     the code is regenerated.
// </auto-generated>
//------------------------------------------------------------------------------

namespace ${options.namespace} {
    using System;


    /// <summary>
    ///   A strongly-typed resource class, for looking up localized strings, etc.
    /// </summary>
    [global::System.CodeDom.Compiler.GeneratedCodeAttribute("System.Resources.Tools.StronglyTypedResourceBuilder", "17.0.0.0")]
    [global::System.Diagnostics.DebuggerNonUserCodeAttribute()]
    [global::System.Runtime.CompilerServices.CompilerGeneratedAttribute()]
    ${access} class ${cls} {

        private static global::System.Resources.ResourceManager resourceMan;

        private static global::System.Globalization.CultureInfo resourceCulture;

        [global::System.Diagnostics.CodeAnalysis.SuppressMessageAttribute("Microsoft.Performance", "CA1811:AvoidUncalledPrivateCode")]
        internal ${cls}() {
        }

        /// <summary>
        ///   Returns the cached ResourceManager instance used by this class.
        /// </summary>
        [global::System.ComponentModel.EditorBrowsableAttribute(global::System.ComponentModel.EditorBrowsableState.Advanced)]
        ${access} static global::System.Resources.ResourceManager ResourceManager {
            get {
                if (object.ReferenceEquals(resourceMan, null)) {
                    global::System.Resources.ResourceManager temp = new global::System.Resources.ResourceManager("${options.resourceName}", typeof(${cls}).Assembly);
                    resourceMan = temp;
                }
                return resourceMan;
            }
        }

        /// <summary>
        ///   Overrides the current thread's CurrentUICulture property for all
        ///   resource lookups using this strongly typed resource class.
        /// </summary>
        [global::System.ComponentModel.EditorBrowsableAttribute(global::System.ComponentModel.EditorBrowsableState.Advanced)]
        ${access} static global::System.Globalization.CultureInfo Culture {
            get {
                return resourceCulture;
            }
            set {
                resourceCulture = value;
            }
        }
${properties}
    }
}
`;
}

/** Reads namespace, class name and access modifier from an existing Designer.cs. */
export function parseDesigner(text: string): { namespace?: string; className?: string; access?: 'public' | 'internal' } {
  const namespace = /^\s*namespace\s+([\w.]+)/m.exec(text)?.[1];
  const cls = /\b(public|internal)\s+(?:partial\s+)?class\s+(\w+)/.exec(text);
  return { namespace, className: cls?.[2], access: cls?.[1] as 'public' | 'internal' | undefined };
}
