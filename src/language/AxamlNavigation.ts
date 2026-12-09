import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseStringDictionary } from '../i18n/axamlStrings';
import { parseResx } from '../i18n/resx';
import { readText } from '../util/workspace';
import { decodeXmlEntities } from '../xaml/xmlText';
import { tokenizeXml, type XmlAttribute, type XmlStartTag } from '../xaml/xmlTokenizer';
import type { ElementInfo } from './axamlContext';
import type { AxamlAnalyzer, DocumentInfo } from './AxamlAnalyzer';
import { geometryToSvg } from './geometry';
import type { IndexedClass } from './ProjectIndex';

type Target =
  | { kind: 'tagName'; tag: XmlStartTag; ancestors: ElementInfo[] }
  | { kind: 'attributeName'; tag: XmlStartTag; attribute: XmlAttribute; ancestors: ElementInfo[] }
  | { kind: 'attributeValue'; tag: XmlStartTag; attribute: XmlAttribute; word: string; wordStart: number; ancestors: ElementInfo[] }
  | { kind: 'text'; tag: XmlStartTag; text: string; start: number };

const elementInfo = (tag: XmlStartTag): ElementInfo => {
  const colon = tag.name.indexOf(':');
  return {
    name: tag.name,
    prefix: colon >= 0 ? tag.name.slice(0, colon) : undefined,
    local: colon >= 0 ? tag.name.slice(colon + 1) : tag.name,
    tag,
  };
};

/** What is under `offset`: a tag name, an attribute name, a word inside a value, or element text. */
export function targetAt(text: string, offset: number): Target | undefined {
  const stack: ElementInfo[] = [];
  for (const token of tokenizeXml(text)) {
    if (token.start > offset) {
      break;
    }
    if (token.type === 'endTag') {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].name !== token.name) i--;
      if (i >= 0) stack.length = i;
      continue;
    }
    if (token.type === 'text' && offset < token.end && stack.length > 0) {
      return { kind: 'text', tag: stack[stack.length - 1].tag, text: token.raw, start: token.start };
    }
    if (token.type !== 'startTag') {
      continue;
    }
    if (offset >= token.end) {
      if (!token.selfClosing) stack.push(elementInfo(token));
      continue;
    }
    const ancestors = [elementInfo(token), ...[...stack].reverse()];
    if (offset <= token.start + 1 + token.name.length) {
      return { kind: 'tagName', tag: token, ancestors };
    }
    for (const attribute of token.attributes) {
      if (offset >= attribute.nameStart && offset <= attribute.nameStart + attribute.name.length) {
        return { kind: 'attributeName', tag: token, attribute, ancestors };
      }
      if (attribute.quote && offset >= attribute.valueStart && offset <= attribute.valueEnd) {
        let start = offset;
        while (start > attribute.valueStart && /[\w.:-]/.test(text[start - 1])) start--;
        let end = offset;
        while (end < attribute.valueEnd && /[\w.:-]/.test(text[end])) end++;
        return { kind: 'attributeValue', tag: token, attribute, word: text.slice(start, end), wordStart: start, ancestors };
      }
    }
    return undefined;
  }
  return undefined;
}

/** Resource key referenced by a markup extension in an attribute value (`{x:Static lang:Strings.Key}`, `{DynamicResource Key}`). */
function referencedKey(value: string, word: string): { key: string; kind: 'static' | 'resource' } | undefined {
  const stat = /\{x:Static\s+\w+:(\w+)\.(\w+)\s*\}/.exec(value);
  if (stat && word.endsWith(stat[2])) {
    return { key: stat[2], kind: 'static' };
  }
  const resource = /\{(?:DynamicResource|StaticResource)\s+(?:ResourceKey\s*=\s*)?([\w.]+)\s*\}/.exec(value);
  if (resource && word === resource[1]) {
    return { key: resource[1], kind: 'resource' };
  }
  return undefined;
}

/** Binding path segments up to the one under the cursor (`cursorInValue` is relative to the attribute value). */
function bindingPathAt(value: string, cursorInValue: number): string[] | undefined {
  const binding = /\{(?:Compiled|Reflection)?Binding\s+(?:Path\s*=\s*)?([\w.[\]]+)/.exec(value);
  if (!binding || binding.index === undefined) {
    return undefined;
  }
  const pathStart = binding.index + binding[0].length - binding[1].length;
  if (cursorInValue < pathStart || cursorInValue > pathStart + binding[1].length) {
    return undefined;
  }
  const consumed = value.slice(pathStart, cursorInValue).split('.').length;
  return binding[1].split('.').slice(0, consumed);
}

function svgImage(svg: string, width: number, height: number): string {
  return `![preview](data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}|width=${width},height=${height})`;
}

async function locationOf(uri: vscode.Uri, offset: number): Promise<vscode.Location> {
  const document = await vscode.workspace.openTextDocument(uri);
  return new vscode.Location(uri, document.positionAt(offset));
}

/** Hover and go-to-definition for AXAML, plus C# resource-key definitions. */
export class AxamlNavigation implements vscode.HoverProvider, vscode.DefinitionProvider {
  constructor(private readonly analyzer: AxamlAnalyzer) {}

  // ----- Hover -------------------------------------------------------------------------------------

  async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
    const text = document.getText();
    const offset = document.offsetAt(position);
    const target = targetAt(text, offset);
    if (!target) {
      return undefined;
    }
    const info = await this.analyzer.documentInfo(document);
    const md = new vscode.MarkdownString();
    md.supportHtml = false;

    if (target.kind === 'tagName') {
      const type = await this.analyzer.resolveType(target.tag.name, info);
      if (!type) {
        return undefined;
      }
      const schemaType = type.schemaName ? this.analyzer.schema.type(type.schemaName) : undefined;
      if (type.projectClass) {
        md.appendCodeblock(`class ${type.projectClass.name} : ${type.projectClass.baseTypes.join(', ')}`, 'csharp');
        md.appendMarkdown(`\n${type.projectClass.namespace} · ${path.posix.basename(type.projectClass.uri.path)}`);
      } else if (schemaType) {
        md.appendCodeblock(`class ${type.name}${schemaType.base ? ` : ${schemaType.base}` : ''}`, 'csharp');
        md.appendMarkdown(`\n${schemaType.ns}`);
        if (schemaType.doc) md.appendMarkdown(`\n\n${schemaType.doc}`);
        if (schemaType.content) md.appendMarkdown(`\n\nContent property: \`${schemaType.content}\``);
        const pseudo = this.analyzer.schema.pseudoClasses(type.name);
        if (pseudo.length > 0) md.appendMarkdown(`\n\nPseudo-classes: ${pseudo.map((p) => `\`${p}\``).join(' ')}`);
      }
      return new vscode.Hover(md, this.range(document, target.tag.start + 1, target.tag.start + 1 + target.tag.name.length));
    }

    if (target.kind === 'attributeName') {
      const attribute = await this.analyzer.attributeInfo(target.ancestors[0], target.attribute.name, info);
      if (!attribute) {
        return undefined;
      }
      md.appendCodeblock(`${attribute.kind === 'event' ? 'event' : attribute.type} ${attribute.declaringType}.${attribute.name}`, 'csharp');
      if (attribute.doc) md.appendMarkdown(attribute.doc);
      const values = this.analyzer.schema.valuesFor(attribute.type);
      if (values.length > 0 && values.length <= 16) md.appendMarkdown(`\n\nValues: ${values.map((v) => `\`${v}\``).join(', ')}`);
      return new vscode.Hover(
        md,
        this.range(document, target.attribute.nameStart, target.attribute.nameStart + target.attribute.name.length),
      );
    }

    if (target.kind === 'text') {
      if (target.tag.name.endsWith('Geometry')) {
        const preview = geometryToSvg(decodeXmlEntities(target.text));
        if (preview) {
          md.appendMarkdown(svgImage(preview.svg, preview.width, preview.height));
          return new vscode.Hover(md);
        }
      }
      return undefined;
    }

    // Attribute values.
    const value = decodeXmlEntities(target.attribute.rawValue);
    const range = this.range(document, target.wordStart, target.wordStart + target.word.length);

    const key = referencedKey(value, target.word);
    if (key && info.project) {
      const localization = await this.analyzer.translations(info.project);
      const entry = localization?.table.entries.get(key.key);
      if (localization && entry) {
        md.appendMarkdown(`**${key.key}** · ${localization.set.baseName}.${localization.set.format}\n\n| Language | Text |\n|---|---|\n`);
        for (const culture of localization.table.cultures) {
          const text = entry.values.get(culture);
          md.appendMarkdown(
            `| ${culture || localization.set.defaultCulture} | ${text ? text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ') : '⚠️ *missing*'} |\n`,
          );
        }
        return new vscode.Hover(md, range);
      }
      const resource = (await this.analyzer.index.resources(info.project)).find((r) => r.key === key.key);
      if (resource) {
        md.appendMarkdown(`**${resource.key}** · \`${resource.element}\` in ${path.posix.basename(resource.uri.path)}`);
        const preview = resource.value ? geometryToSvg(resource.value) : undefined;
        if (preview) {
          md.appendMarkdown(`\n\n${svgImage(preview.svg, preview.width, preview.height)}`);
        } else if (resource.value) {
          md.appendMarkdown(`\n\n\`${resource.value}\``);
        }
        return new vscode.Hover(md, range);
      }
    }

    if (target.attribute.name === 'Data' || target.attribute.name === 'Figures') {
      const preview = geometryToSvg(value);
      if (preview) {
        md.appendMarkdown(svgImage(preview.svg, preview.width, preview.height));
        return new vscode.Hover(md, this.range(document, target.attribute.valueStart, target.attribute.valueEnd));
      }
    }

    const pathSegments = bindingPathAt(value, offset - target.attribute.valueStart);
    if (pathSegments && info.project) {
      const start = await this.analyzer.dataContextClass(target.ancestors, info);
      const resolved = start ? await this.analyzer.resolvePath(start, pathSegments, info.project) : undefined;
      if (resolved?.member) {
        md.appendCodeblock(`${resolved.member.type ?? ''} ${resolved.owner.name}.${resolved.member.name}`.trim(), 'csharp');
        md.appendMarkdown(
          `${resolved.member.kind === 'command' ? 'Generated by `[RelayCommand]`' : resolved.member.kind} in ${path.posix.basename(resolved.owner.uri.path)}`,
        );
        return new vscode.Hover(md, range);
      }
    }
    return undefined;
  }

  // ----- Definitions -------------------------------------------------------------------------------

  async provideDefinition(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Definition | undefined> {
    if (document.languageId === 'csharp') {
      return this.csharpDefinition(document, position);
    }
    const text = document.getText();
    const target = targetAt(text, document.offsetAt(position));
    if (!target || target.kind === 'text') {
      return undefined;
    }
    const info = await this.analyzer.documentInfo(document);
    if (!info.project) {
      return undefined;
    }

    if (target.kind === 'tagName') {
      const type = await this.analyzer.resolveType(target.tag.name, info);
      return type?.projectClass ? locationOf(type.projectClass.uri, type.projectClass.offset) : undefined;
    }
    if (target.kind === 'attributeName') {
      // Project-declared properties (e.g. a StyledProperty of a custom control).
      const type = await this.analyzer.resolveType(target.tag.name, info);
      if (type?.projectClass) {
        const member = (await this.analyzer.index.membersWithBases(info.project, type.projectClass)).find(
          (m) => m.name === target.attribute.name,
        );
        const owner = await this.ownerOf(info, type.projectClass, target.attribute.name);
        return member && owner ? locationOf(owner.uri, member.offset) : undefined;
      }
      return undefined;
    }

    const attribute = target.attribute.name;
    const value = decodeXmlEntities(target.attribute.rawValue).trim();

    if (/(^|:)Class$/.test(attribute) && info.root?.xClass) {
      const cls = await this.analyzer.index.codeBehindClass(info.project, info.root.xClass);
      return cls ? locationOf(cls.uri, cls.offset) : undefined;
    }
    if (/(^|:)DataType$/.test(attribute) || attribute === 'TargetType') {
      const type = await this.analyzer.resolveType(value.replace(/^\{x:Type\s+|\}$/g, ''), info);
      return type?.projectClass ? locationOf(type.projectClass.uri, type.projectClass.offset) : undefined;
    }
    if (/(^|:)Name$/.test(attribute) && info.root?.xClass) {
      const cls = await this.analyzer.index.codeBehindClass(info.project, info.root.xClass);
      if (cls && value.length > 0) {
        const source = await readText(cls.uri);
        const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const usage = new RegExp(`\\b${escaped}\\b`).exec(source);
        return locationOf(cls.uri, usage?.index ?? cls.offset);
      }
      return undefined;
    }

    const key = referencedKey(value, target.word);
    if (key) {
      return this.resourceDefinition(info, key.key);
    }

    const pathSegments = bindingPathAt(value, document.offsetAt(position) - target.attribute.valueStart);
    if (pathSegments) {
      const start = await this.analyzer.dataContextClass(target.ancestors, info);
      const resolved = start ? await this.analyzer.resolvePath(start, pathSegments, info.project) : undefined;
      if (resolved?.member) {
        const owner = await this.ownerOf(info, resolved.owner, resolved.member.name);
        return locationOf((owner ?? resolved.owner).uri, resolved.member.offset);
      }
      return undefined;
    }

    // Event handler → method in code-behind.
    const attributeInfo = await this.analyzer.attributeInfo(target.ancestors[0], attribute, info);
    if (attributeInfo?.kind === 'event' && info.root?.xClass) {
      const cls = await this.analyzer.index.codeBehindClass(info.project, info.root.xClass);
      const method = cls?.members.find((m) => m.kind === 'method' && m.name === value);
      return cls && method ? locationOf(cls.uri, method.offset) : undefined;
    }
    return undefined;
  }

  /** The class (in the project) that declares `member`, walking base classes and partial declarations. */
  private async ownerOf(info: DocumentInfo, cls: IndexedClass, member: string): Promise<IndexedClass | undefined> {
    const classes = await this.analyzer.index.classes(info.project!);
    const queue: IndexedClass[] = classes.filter((c) => c.name === cls.name && c.namespace === cls.namespace);
    if (queue.length === 0) {
      queue.push(cls);
    }
    const seen = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      const key = `${current.uri.toString()}|${current.namespace}.${current.name}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (current.members.some((m) => m.name === member)) {
        return current;
      }
      for (const baseName of current.baseTypes) {
        for (const base of classes) {
          if (base.name === baseName) {
            queue.push(base);
          }
        }
      }
    }
    return undefined;
  }

  /** Localized string entry (resx/axaml dictionary) or `x:Key` definition. */
  private async resourceDefinition(info: DocumentInfo, key: string): Promise<vscode.Location | undefined> {
    const localization = await this.analyzer.translations(info.project!);
    if (localization?.table.entries.has(key)) {
      const neutral = localization.set.files.find((f) => f.culture === '');
      if (neutral) {
        const text = await readText(neutral.uri);
        const entry =
          localization.set.format === 'resx'
            ? parseResx(text).entries.find((e) => e.key === key)
            : parseStringDictionary(text).entries.find((e) => e.key === key);
        if (entry) {
          return locationOf(neutral.uri, entry.start + (text.slice(entry.start).length - text.slice(entry.start).trimStart().length));
        }
      }
    }
    const resource = (await this.analyzer.index.resources(info.project!)).find((r) => r.key === key);
    return resource ? locationOf(resource.uri, resource.offset) : undefined;
  }

  private async csharpDefinition(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Location | undefined> {
    const line = document.lineAt(position.line).text;
    const project = await this.analyzer.documentInfo(document);
    if (!project.project) {
      return undefined;
    }
    const localization = await this.analyzer.translations(project.project);
    if (!localization) {
      return undefined;
    }
    const cls = localization.set.target.className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const localizer = localization.set.target.localizerClass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(`\\b${cls}\\.([\\p{L}\\p{N}_]+)\\b`, 'gu'),
      new RegExp(`\\b${localizer}\\.Get\\(\\s*"([\\p{L}\\p{N}_]+)"`, 'gu'),
    ];
    for (const pattern of patterns) {
      for (const match of line.matchAll(pattern)) {
        const keyStart = match.index! + match[0].lastIndexOf(match[1]);
        if (
          position.character >= keyStart &&
          position.character <= keyStart + match[1].length &&
          localization.table.entries.has(match[1])
        ) {
          return this.resourceDefinition(project, match[1]);
        }
      }
    }
    return undefined;
  }

  private range(document: vscode.TextDocument, start: number, end: number): vscode.Range {
    return new vscode.Range(document.positionAt(start), document.positionAt(end));
  }
}
