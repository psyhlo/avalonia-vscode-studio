import * as vscode from 'vscode';
import {
  axamlContextAt,
  selectorContext,
  selectorTargetType,
  type AxamlContext,
  type ElementInfo,
  type MarkupContext,
} from './axamlContext';
import type { AxamlAnalyzer, DocumentInfo } from './AxamlAnalyzer';
import type { AttributeInfo } from './schema';

const MARKUP_EXTENSIONS: readonly { name: string; snippet: string; doc: string }[] = [
  { name: 'Binding', snippet: 'Binding ${1}', doc: 'Binds to a property of the DataContext.' },
  { name: 'CompiledBinding', snippet: 'CompiledBinding ${1}', doc: 'Compile-time checked binding (requires x:DataType).' },
  { name: 'ReflectionBinding', snippet: 'ReflectionBinding ${1}', doc: 'Reflection-based binding (opt out of compiled bindings).' },
  { name: 'StaticResource', snippet: 'StaticResource ${1}', doc: 'Looks up a resource once.' },
  {
    name: 'DynamicResource',
    snippet: 'DynamicResource ${1}',
    doc: 'Looks up a resource and follows changes (themes, language switching).',
  },
  {
    name: 'TemplateBinding',
    snippet: 'TemplateBinding ${1}',
    doc: 'Binds to a property of the templated parent (inside ControlTemplate).',
  },
  { name: 'x:Static', snippet: 'x:Static ${1}', doc: 'References a static member, e.g. {x:Static lang:Strings.Title}.' },
  { name: 'x:Type', snippet: 'x:Type ${1}', doc: 'References a type.' },
  { name: 'x:Null', snippet: 'x:Null', doc: 'The null value.' },
  { name: 'OnPlatform', snippet: 'OnPlatform ${1:Default}, Windows=${2}', doc: 'Platform-specific value.' },
  { name: 'OnFormFactor', snippet: 'OnFormFactor ${1:Default}, Mobile=${2}', doc: 'Desktop/mobile specific value.' },
  { name: 'RelativeSource', snippet: 'RelativeSource ${1|Self,TemplatedParent,FindAncestor|}', doc: 'Relative binding source.' },
];

const BINDING_ARGUMENTS = [
  'Path',
  'Mode',
  'Converter',
  'ConverterParameter',
  'StringFormat',
  'ElementName',
  'RelativeSource',
  'Source',
  'FallbackValue',
  'TargetNullValue',
  'Priority',
  'UpdateSourceTrigger',
  'Delay',
];
const BINDING_MODES = ['Default', 'OneWay', 'TwoWay', 'OneTime', 'OneWayToSource'];
const X_DIRECTIVES = ['Name', 'Key', 'DataType', 'CompileBindings', 'Shared'];
const TYPE_ATTRIBUTES = new Set(['x:DataType', 'DataType', 'TargetType']);

function kindOf(attribute: AttributeInfo): vscode.CompletionItemKind {
  switch (attribute.kind) {
    case 'event':
      return vscode.CompletionItemKind.Event;
    case 'attached':
      return vscode.CompletionItemKind.Field;
    default:
      return vscode.CompletionItemKind.Property;
  }
}

function documentation(text: string | undefined, extra?: string): vscode.MarkdownString | undefined {
  const parts = [text, extra].filter(Boolean);
  return parts.length > 0 ? new vscode.MarkdownString(parts.join('\n\n')) : undefined;
}

export class AxamlCompletionProvider implements vscode.CompletionItemProvider {
  static readonly triggerCharacters = ['<', ' ', ':', '.', '{', '=', '"', ',', '/', '#'];

  constructor(private readonly analyzer: AxamlAnalyzer) {}

  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CompletionItem[] | vscode.CompletionList> {
    const text = document.getText();
    const offset = document.offsetAt(position);
    const context = axamlContextAt(text, offset);
    const info = await this.analyzer.documentInfo(document);
    const range = (start: number, end = offset) => new vscode.Range(document.positionAt(start), document.positionAt(Math.max(start, end)));

    switch (context.kind) {
      case 'elementName':
        return this.elementNames(context, info, range(context.replaceStart));
      case 'closingTag':
        return context.expected
          ? [
              Object.assign(new vscode.CompletionItem(`/${context.expected}>`, vscode.CompletionItemKind.Snippet), {
                insertText: `${context.expected}>`,
                range: range(context.replaceStart),
              }),
            ]
          : [];
      case 'attributeName':
        return this.attributeNames(context, info, document, range(context.replaceStart, context.replaceEnd));
      case 'attributeValue':
        return this.attributeValues(context, info, text, range(context.replaceStart, context.replaceEnd));
      default:
        return [];
    }
  }

  // ----- Elements ----------------------------------------------------------------------------------

  private async elementNames(
    context: Extract<AxamlContext, { kind: 'elementName' }>,
    info: DocumentInfo,
    range: vscode.Range,
  ): Promise<vscode.CompletionItem[]> {
    const items: vscode.CompletionItem[] = [];
    const ns = this.analyzer.namespaceOf(info.root, context.prefix);

    if (context.prefix && ns && ns !== 'avalonia' && ns !== 'x' && info.project) {
      for (const cls of await this.analyzer.index.classes(info.project)) {
        if (cls.namespace === ns && (await this.analyzer.schemaBase(info.project, cls))) {
          const item = new vscode.CompletionItem(cls.name, vscode.CompletionItemKind.Class);
          item.detail = `${cls.namespace}.${cls.name} : ${cls.baseTypes[0] ?? ''}`;
          item.range = range;
          items.push(item);
        }
      }
      return items;
    }

    // Property elements of the parent: <Grid.RowDefinitions>, <Button.Flyout>…
    if (context.parent) {
      const parentType = await this.analyzer.resolveType(context.parent.name, info);
      if (parentType) {
        for (const attribute of (await this.analyzer.attributes(parentType, info)).values()) {
          if (attribute.kind === 'event') {
            continue;
          }
          const label = `${context.parent.local}.${attribute.name}`;
          const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Property);
          item.detail = `${attribute.type} (property element)`;
          item.documentation = documentation(attribute.doc);
          item.sortText = `1_${label}`;
          item.range = range;
          items.push(item);
        }
      }
    }

    for (const { name, type } of this.analyzer.schema.elementTypes()) {
      const item = new vscode.CompletionItem(name, type.control ? vscode.CompletionItemKind.Class : vscode.CompletionItemKind.Struct);
      item.detail = `${type.ns}.${name}${type.base ? ` : ${type.base}` : ''}`;
      item.documentation = documentation(type.doc);
      item.sortText = `${type.control ? '0' : '2'}_${name}`;
      item.range = range;
      items.push(item);
    }

    for (const [prefix, uri] of info.root?.namespaces ?? []) {
      if (prefix && !['x', 'd', 'mc'].includes(prefix)) {
        const item = new vscode.CompletionItem(`${prefix}:`, vscode.CompletionItemKind.Module);
        item.detail = uri;
        item.sortText = `0_${prefix}`;
        item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest' };
        item.range = range;
        items.push(item);
      }
    }
    return items;
  }

  // ----- Attribute names ---------------------------------------------------------------------------

  private async attributeNames(
    context: Extract<AxamlContext, { kind: 'attributeName' }>,
    info: DocumentInfo,
    document: vscode.TextDocument,
    range: vscode.Range,
  ): Promise<vscode.CompletionItem[]> {
    const items: vscode.CompletionItem[] = [];
    const existing = new Set(context.existing);
    const followedByEquals = /^\s*=/.test(document.getText().slice(document.offsetAt(range.end)));
    const add = (label: string, attribute: AttributeInfo | undefined, kind: vscode.CompletionItemKind, sort: string) => {
      if (existing.has(label)) {
        return;
      }
      const item = new vscode.CompletionItem(label, kind);
      item.range = range;
      item.sortText = `${sort}_${label}`;
      if (attribute) {
        item.detail = `${attribute.type}${attribute.declaringType ? ` — ${attribute.declaringType}` : ''}`;
        const values = this.analyzer.schema.valuesFor(attribute.type);
        item.documentation = documentation(
          attribute.doc,
          values.length > 0 && values.length <= 12 ? `Values: ${values.join(', ')}` : undefined,
        );
      }
      if (!followedByEquals) {
        item.insertText = new vscode.SnippetString(`${label}="$1"`);
        item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest values' };
      }
      items.push(item);
    };

    // `Grid.` → only that owner's attached properties.
    const ownerPrefix = /^([A-Z]\w*)\.$|^([A-Z]\w*)\.\w*$/.exec(context.partial);
    const owners = this.analyzer.schema.attachedOwners();
    if (ownerPrefix) {
      const owner = owners.find((o) => o.name === (ownerPrefix[1] ?? ownerPrefix[2]));
      for (const [name, prop] of owner?.properties ?? []) {
        add(
          `${owner!.name}.${name}`,
          { name, type: prop.type, kind: 'attached', doc: prop.doc, declaringType: owner!.name },
          vscode.CompletionItemKind.Field,
          '0',
        );
      }
      return items;
    }

    const type = await this.analyzer.resolveType(context.element.name, info);
    if (type) {
      for (const attribute of (await this.analyzer.attributes(type, info)).values()) {
        add(attribute.name, attribute, kindOf(attribute), attribute.kind === 'event' ? '2' : '0');
      }
    }
    for (const owner of owners) {
      for (const [name, prop] of owner.properties) {
        add(
          `${owner.name}.${name}`,
          { name, type: prop.type, kind: 'attached', doc: prop.doc, declaringType: owner.name },
          vscode.CompletionItemKind.Field,
          '3',
        );
      }
    }
    const xPrefix =
      [...(info.root?.namespaces ?? [])].find(([, uri]) => uri === 'http://schemas.microsoft.com/winfx/2006/xaml')?.[0] ?? 'x';
    for (const directive of X_DIRECTIVES) {
      add(`${xPrefix}:${directive}`, undefined, vscode.CompletionItemKind.Keyword, '1');
    }
    if (context.ancestors.length === 0) {
      add(`${xPrefix}:Class`, undefined, vscode.CompletionItemKind.Keyword, '1');
      const xmlns = new vscode.CompletionItem('xmlns:', vscode.CompletionItemKind.Module);
      xmlns.insertText = new vscode.SnippetString('xmlns:${1:local}="using:${2}"');
      xmlns.range = range;
      xmlns.sortText = '4_xmlns';
      items.push(xmlns);
    }
    return items;
  }

  // ----- Attribute values --------------------------------------------------------------------------

  private async attributeValues(
    context: Extract<AxamlContext, { kind: 'attributeValue' }>,
    info: DocumentInfo,
    text: string,
    range: vscode.Range,
  ): Promise<vscode.CompletionItem[]> {
    const attribute = context.attribute.name;
    const element = context.element;
    const items: vscode.CompletionItem[] = [];
    const value = (label: string, kind: vscode.CompletionItemKind, detail?: string, sort = '0') => {
      const item = new vscode.CompletionItem(label, kind);
      item.range = range;
      item.detail = detail;
      item.sortText = `${sort}_${label}`;
      items.push(item);
      return item;
    };

    if (context.markup) {
      return this.markupValues(context.markup, context, info, text, range);
    }

    // Style selectors.
    if (attribute === 'Selector' && element.local === 'Style') {
      return this.selectorValues(context.valueBefore, info, text, range);
    }

    // <Setter Property="…" Value="…"> inside a Style or ControlTheme.
    if (element.local === 'Setter') {
      const targetType = this.setterTargetType(context.ancestors);
      if (attribute === 'Property' && targetType) {
        const type = await this.analyzer.resolveType(targetType, info);
        if (type) {
          for (const attr of (await this.analyzer.attributes(type, info)).values()) {
            if (attr.kind !== 'event' && attr.kind !== 'collection') {
              value(attr.name, vscode.CompletionItemKind.Property, attr.type);
            }
          }
        }
        return items;
      }
      if (attribute === 'Value') {
        const property = element.tag.attributes.find((a) => a.name === 'Property')?.rawValue;
        const attr =
          property && targetType
            ? await this.analyzer.attributeInfo({ ...element, name: targetType, local: targetType }, property, info)
            : undefined;
        for (const v of attr ? this.analyzer.schema.valuesFor(attr.type) : []) {
          value(v, vscode.CompletionItemKind.EnumMember, attr?.type);
        }
        return items;
      }
    }

    if (TYPE_ATTRIBUTES.has(attribute)) {
      return this.typeValues(info, range, attribute === 'TargetType');
    }

    const attr = await this.analyzer.attributeInfo(element, attribute, info);

    // Event handlers: methods of the code-behind class.
    if (attr?.kind === 'event' && info.project && info.root?.xClass) {
      const cls = await this.analyzer.index.codeBehindClass(info.project, info.root.xClass);
      for (const member of cls?.members ?? []) {
        if (member.kind === 'method' && /,/.test(member.parameters ?? '')) {
          value(member.name, vscode.CompletionItemKind.Method, `(${member.parameters})`);
        }
      }
      return items;
    }

    if (context.valueBefore === '') {
      for (const extension of ['Binding', 'StaticResource', 'DynamicResource']) {
        const item = value(`{${extension}}`, vscode.CompletionItemKind.Snippet, undefined, '9');
        item.insertText = new vscode.SnippetString(`{${extension} $1}`);
        item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest' };
      }
    }
    for (const v of attr ? this.analyzer.schema.valuesFor(attr.type) : []) {
      value(v, vscode.CompletionItemKind.EnumMember, attr?.type);
    }
    return items;
  }

  private setterTargetType(ancestors: readonly ElementInfo[]): string | undefined {
    for (const ancestor of ancestors) {
      if (ancestor.local === 'Style') {
        const selector = ancestor.tag.attributes.find((a) => a.name === 'Selector')?.rawValue;
        return selector ? selectorTargetType(selector) : undefined;
      }
      if (ancestor.local === 'ControlTheme') {
        return ancestor.tag.attributes.find((a) => a.name === 'TargetType')?.rawValue.replace(/^\{x:Type\s+|\}$/g, '');
      }
    }
    return undefined;
  }

  private async typeValues(info: DocumentInfo, range: vscode.Range, includeFramework: boolean): Promise<vscode.CompletionItem[]> {
    const items: vscode.CompletionItem[] = [];
    if (info.project) {
      const prefixes = [...(info.root?.namespaces ?? [])].map(([prefix, uri]) => ({
        prefix,
        ns: this.analyzer.namespaceOf(info.root, prefix),
        uri,
      }));
      for (const cls of await this.analyzer.index.classes(info.project)) {
        const prefix = prefixes.find((p) => p.ns === cls.namespace && p.prefix);
        if (prefix) {
          const item = new vscode.CompletionItem(`${prefix.prefix}:${cls.name}`, vscode.CompletionItemKind.Class);
          item.detail = `${cls.namespace}.${cls.name}`;
          item.range = range;
          item.sortText = `0_${cls.name}`;
          items.push(item);
        }
      }
    }
    if (includeFramework) {
      for (const { name, type } of this.analyzer.schema.elementTypes()) {
        if (type.control) {
          const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Class);
          item.range = range;
          item.sortText = `1_${name}`;
          items.push(item);
        }
      }
    }
    return items;
  }

  private async selectorValues(
    valueBefore: string,
    info: DocumentInfo,
    text: string,
    range: vscode.Range,
  ): Promise<vscode.CompletionItem[]> {
    const context = selectorContext(valueBefore);
    const items: vscode.CompletionItem[] = [];
    const add = (label: string, kind: vscode.CompletionItemKind, detail?: string, insert = label) => {
      const item = new vscode.CompletionItem(label, kind);
      item.detail = detail;
      item.insertText = insert;
      item.range = range;
      items.push(item);
    };
    switch (context.kind) {
      case 'pseudo':
        for (const pseudo of this.analyzer.schema.pseudoClasses(context.typeName ?? 'Control')) {
          add(pseudo, vscode.CompletionItemKind.EnumMember, context.typeName, pseudo.slice(1));
        }
        break;
      case 'class': {
        const classes = new Set<string>();
        for (const match of text.matchAll(/\bClasses\s*=\s*"([^"]*)"/g)) {
          match[1]
            .split(/\s+/)
            .filter(Boolean)
            .forEach((c) => classes.add(c));
        }
        classes.forEach((c) => add(c, vscode.CompletionItemKind.Value, 'style class'));
        break;
      }
      case 'name':
        for (const match of text.matchAll(/\b(?:x:)?Name\s*=\s*"([\w]+)"/g)) {
          add(match[1], vscode.CompletionItemKind.Reference, 'named element');
        }
        break;
      case 'template':
        add('template/', vscode.CompletionItemKind.Keyword, 'Template part selector');
        break;
      default:
        for (const { name, type } of this.analyzer.schema.elementTypes()) {
          if (type.control) {
            add(name, vscode.CompletionItemKind.Class, type.ns);
          }
        }
        if (info.project) {
          for (const cls of await this.analyzer.index.classes(info.project)) {
            const prefix = [...(info.root?.namespaces ?? [])].find(
              ([p]) => p && this.analyzer.namespaceOf(info.root, p) === cls.namespace,
            )?.[0];
            if (prefix) {
              add(`${prefix}|${cls.name}`, vscode.CompletionItemKind.Class, cls.namespace);
            }
          }
        }
    }
    return items;
  }

  // ----- Markup extensions -------------------------------------------------------------------------

  private async markupValues(
    markup: MarkupContext,
    context: Extract<AxamlContext, { kind: 'attributeValue' }>,
    info: DocumentInfo,
    text: string,
    range: vscode.Range,
  ): Promise<vscode.CompletionItem[]> {
    const items: vscode.CompletionItem[] = [];
    const add = (label: string, kind: vscode.CompletionItemKind, detail?: string, doc?: string, sort = '0') => {
      const item = new vscode.CompletionItem(label, kind);
      item.detail = detail;
      item.documentation = doc ? new vscode.MarkdownString(doc) : undefined;
      item.range = range;
      item.sortText = `${sort}_${label}`;
      items.push(item);
      return item;
    };

    switch (markup.kind) {
      case 'extensionName':
        for (const extension of MARKUP_EXTENSIONS) {
          const item = add(extension.name, vscode.CompletionItemKind.Function, 'markup extension', extension.doc);
          item.insertText = new vscode.SnippetString(extension.snippet);
          item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest' };
        }
        break;

      case 'resourceKey': {
        if (info.project) {
          for (const resource of await this.analyzer.index.resources(info.project)) {
            add(resource.key, vscode.CompletionItemKind.Constant, resource.element, resource.value ? `\`${resource.value}\`` : undefined);
          }
          const localization = await this.analyzer.translations(info.project);
          if (localization?.set.format === 'axaml') {
            for (const [key, entry] of localization.table.entries) {
              add(key, vscode.CompletionItemKind.Text, 'localized string', entry.values.get(''), '1');
            }
          }
        }
        break;
      }

      case 'staticMember': {
        if (!info.project) {
          break;
        }
        const localization = await this.analyzer.translations(info.project);
        const match = /^(\w+):(\w*)(?:\.(\w*))?$/.exec(markup.partial);
        if (localization?.set.format === 'resx' && match && match[3] !== undefined && match[2] === localization.set.target.className) {
          for (const [key, entry] of localization.table.entries) {
            add(key, vscode.CompletionItemKind.Text, 'localized string', entry.values.get(''));
          }
        } else if (match && match[3] === undefined) {
          const ns = this.analyzer.namespaceOf(info.root, match[1]);
          for (const cls of await this.analyzer.index.classes(info.project)) {
            if (cls.namespace === ns) {
              add(cls.name, vscode.CompletionItemKind.Class, cls.namespace);
            }
          }
        }
        break;
      }

      case 'bindingPath': {
        if (!info.project) {
          break;
        }
        const chain = [context.element, ...context.ancestors];
        const start = await this.analyzer.dataContextClass(chain, info);
        if (!start) {
          break;
        }
        const segments = markup.path.split('.');
        const parent = segments.length > 1 ? await this.analyzer.resolvePath(start, segments.slice(0, -1), info.project) : { owner: start };
        const ownerClass =
          segments.length > 1
            ? await this.analyzer.index.findClass(
                info.project,
                undefined,
                parent?.member?.type?.replace(/\?$/, '').replace(/<.*$/, '') ?? '',
              )
            : start;
        for (const member of ownerClass ? await this.analyzer.index.membersWithBases(info.project, ownerClass) : []) {
          if ((member.kind === 'property' || member.kind === 'command') && member.isPublic) {
            add(
              member.name,
              member.kind === 'command' ? vscode.CompletionItemKind.Function : vscode.CompletionItemKind.Property,
              member.type,
              `Member of \`${ownerClass!.name}\``,
            );
          }
        }
        break;
      }

      case 'namedArgument':
        if (markup.argument === 'Mode') {
          BINDING_MODES.forEach((mode) => add(mode, vscode.CompletionItemKind.EnumMember, 'BindingMode'));
        } else if (markup.argument === 'RelativeSource') {
          for (const source of [
            '{RelativeSource Self}',
            '{RelativeSource TemplatedParent}',
            '{RelativeSource FindAncestor, AncestorType={x:Type Window}}',
          ]) {
            add(source, vscode.CompletionItemKind.Value);
          }
        } else if (markup.argument === 'ElementName') {
          for (const match of text.matchAll(/\b(?:x:)?Name\s*=\s*"([\w]+)"/g)) {
            add(match[1], vscode.CompletionItemKind.Reference, 'named element');
          }
        } else if (markup.argument === 'Converter') {
          const item = add('{StaticResource …}', vscode.CompletionItemKind.Snippet);
          item.insertText = new vscode.SnippetString('{StaticResource $1}');
          item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest' };
        }
        break;

      case 'argumentName':
        if (['Binding', 'CompiledBinding', 'ReflectionBinding'].includes(markup.extension)) {
          for (const argument of BINDING_ARGUMENTS) {
            const item = add(argument, vscode.CompletionItemKind.Property, 'binding argument');
            item.insertText = new vscode.SnippetString(`${argument}=$1`);
          }
        }
        break;

      case 'typeName':
        return this.typeValues(info, range, true);
    }
    return items;
  }
}
