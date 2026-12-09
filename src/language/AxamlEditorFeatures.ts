import * as path from 'node:path';
import * as vscode from 'vscode';
import { Commands, isMarkupPath } from '../constants';
import type { ItemGenerator } from '../scaffolding/ItemGenerator';
import { config } from '../util/config';
import { validateTypeName } from '../util/naming';
import { displayPath } from '../util/workspace';
import { decodeXmlEntities, parseAxamlRoot } from '../xaml/xmlText';
import { tokenizeXml, type XmlStartTag } from '../xaml/xmlTokenizer';
import type { AxamlAnalyzer } from './AxamlAnalyzer';
import { formatColor, isNamedColor, parseColor } from './colors';
import {
  canWrapWith,
  elementsForRange,
  extractToUserControl,
  WRAP_CONTAINERS,
  wireViewModel,
  wrapWith,
  type ElementSelection,
} from './refactorings';
import { BRUSH_TYPES } from './schema';

/** Color swatches and the color picker for AXAML. */
export class AxamlColorProvider implements vscode.DocumentColorProvider {
  constructor(private readonly analyzer: AxamlAnalyzer) {}

  async provideDocumentColors(document: vscode.TextDocument): Promise<vscode.ColorInformation[]> {
    if (!config.section(document.uri).get<boolean>('colorDecorators.enabled', true)) {
      return [];
    }
    const text = document.getText();
    const result: vscode.ColorInformation[] = [];
    const tokens = tokenizeXml(text);
    const add = (start: number, end: number, value: string) => {
      const color = parseColor(value);
      if (color) {
        result.push(
          new vscode.ColorInformation(
            new vscode.Range(document.positionAt(start), document.positionAt(end)),
            new vscode.Color(color.r / 255, color.g / 255, color.b / 255, color.a),
          ),
        );
      }
    };
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type === 'startTag') {
        for (const attr of token.attributes) {
          const value = attr.rawValue.trim();
          if (!attr.quote || value.startsWith('{')) {
            continue;
          }
          // Hex colors are unambiguous; named colors only where the property is a brush or color.
          const leading = attr.rawValue.length - attr.rawValue.trimStart().length;
          if (value.startsWith('#')) {
            add(attr.valueStart + leading, attr.valueStart + leading + value.length, value);
          } else if (isNamedColor(value)) {
            const type = this.brushTypeOf(token, attr.name);
            if (type) {
              add(attr.valueStart + leading, attr.valueStart + leading + value.length, value);
            }
          }
        }
        // <Color x:Key="Accent">#FF0078D4</Color>, <SolidColorBrush>Red</SolidColorBrush>
        const next = tokens[i + 1];
        if (/^(Color|SolidColorBrush)$/.test(token.name) && !token.selfClosing && next?.type === 'text') {
          const value = decodeXmlEntities(next.raw).trim();
          const start = next.start + (next.raw.length - next.raw.trimStart().length);
          add(start, start + value.length, value);
        }
      }
    }
    return result;
  }

  private brushTypeOf(tag: XmlStartTag, attribute: string): string | undefined {
    const schema = this.analyzer.schema;
    const owner = attribute.includes('.') ? '' : tag.name.replace(/^\w+:/, '');
    const property =
      attribute === 'Value' && tag.name === 'Setter' ? tag.attributes.find((a) => a.name === 'Property')?.rawValue : attribute;
    if (!property) {
      return undefined;
    }
    const attr = property.includes('.')
      ? schema.attribute('', property)
      : schema.attributes(owner === 'Setter' ? 'Control' : owner).get(property);
    // Setters: assume a brush/color when the property name says so (target type is not tracked here).
    if (!attr && tag.name === 'Setter') {
      return /(Brush|Background|Foreground|Fill|Stroke|Color)$/.test(property) ? 'IBrush' : undefined;
    }
    return attr && BRUSH_TYPES.has(attr.type.replace(/\?$/, '')) ? attr.type : undefined;
  }

  provideColorPresentations(
    color: vscode.Color,
    context: { document: vscode.TextDocument; range: vscode.Range },
  ): vscode.ColorPresentation[] {
    const original = context.document.getText(context.range);
    const rgba = { r: color.red * 255, g: color.green * 255, b: color.blue * 255, a: color.alpha };
    const presentations = [formatColor(rgba, isNamedColor(original))];
    const hex = formatColor(rgba);
    if (!presentations.includes(hex)) {
      presentations.push(hex);
    }
    return presentations.map((label) => new vscode.ColorPresentation(label));
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Shows the default-language text next to localization keys in AXAML and C#. */
export class LocalizationInlayHints implements vscode.InlayHintsProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeInlayHints = this.changeEmitter.event;

  constructor(private readonly analyzer: AxamlAnalyzer) {}

  dispose(): void {
    this.changeEmitter.dispose();
  }

  refresh(): void {
    this.changeEmitter.fire();
  }

  async provideInlayHints(document: vscode.TextDocument, range: vscode.Range): Promise<vscode.InlayHint[]> {
    if (!config.section(document.uri).get<boolean>('inlayHints.localizedValues', true)) {
      return [];
    }
    const info = await this.analyzer.documentInfo(document);
    const localization = info.project ? await this.analyzer.translations(info.project) : undefined;
    if (!localization || localization.table.entries.size === 0) {
      return [];
    }
    const { set, table } = localization;
    const start = document.offsetAt(range.start);
    const text = document.getText(range);
    const cls = escapeRegExp(set.target.className);
    const localizer = escapeRegExp(set.target.localizerClass);
    const patterns =
      document.languageId === 'csharp'
        ? [
            new RegExp(`\\b${cls}\\.([\\p{L}\\p{N}_]+)\\b(?!\\s*\\()`, 'gu'),
            new RegExp(`\\b${localizer}\\.Get\\(\\s*"([\\p{L}\\p{N}_]+)"\\s*\\)`, 'gu'),
          ]
        : [
            new RegExp(`\\{x:Static\\s+\\w+:${cls}\\.([\\p{L}\\p{N}_]+)\\s*\\}`, 'gu'),
            /\{(?:DynamicResource|StaticResource)\s+([\p{L}\p{N}_.]+)\s*\}/gu,
          ];
    const hints: vscode.InlayHint[] = [];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const value = table.entries.get(match[1])?.values.get('');
        if (value === undefined) {
          continue;
        }
        const shown = value.replace(/\s+/g, ' ');
        const label = ` "${shown.length > 40 ? `${shown.slice(0, 40)}…` : shown}"`;
        const hint = new vscode.InlayHint(
          document.positionAt(start + match.index! + match[0].length),
          label,
          vscode.InlayHintKind.Parameter,
        );
        hint.paddingLeft = true;
        const missing = table.cultures.filter((c) => c !== '' && !table.entries.get(match[1])?.values.get(c)?.trim());
        hint.tooltip = new vscode.MarkdownString(
          `**${match[1]}** (${set.defaultCulture})\n\n${value}${missing.length > 0 ? `\n\n⚠️ Missing: ${missing.join(', ')}` : ''}`,
        );
        hints.push(hint);
      }
    }
    return hints;
  }
}

/** Wrap with container, extract to UserControl and generate ViewModel. */
export class AxamlCodeActions implements vscode.CodeActionProvider {
  static readonly metadata: vscode.CodeActionProviderMetadata = {
    providedCodeActionKinds: [vscode.CodeActionKind.RefactorRewrite, vscode.CodeActionKind.RefactorExtract, vscode.CodeActionKind.Refactor],
  };

  provideCodeActions(document: vscode.TextDocument, range: vscode.Range | vscode.Selection): vscode.CodeAction[] {
    const text = document.getText();
    const start = document.offsetAt(range.start);
    const end = document.offsetAt(range.end);
    const actions: vscode.CodeAction[] = [];
    const selection = elementsForRange(text, start, end);

    if (selection) {
      const label = selection.elements.length === 1 ? `<${selection.elements[0].tag.name}>` : `${selection.elements.length} elements`;
      for (const container of WRAP_CONTAINERS.slice(0, 4)) {
        if (!canWrapWith(selection, container)) {
          continue;
        }
        const action = new vscode.CodeAction(`Wrap ${label} with ${container.name}`, vscode.CodeActionKind.RefactorRewrite);
        const edit = wrapWith(text, selection, container);
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.newText);
        actions.push(action);
      }
      const more = new vscode.CodeAction('Wrap with…', vscode.CodeActionKind.RefactorRewrite);
      more.command = { command: Commands.wrapWith, title: 'Wrap with…', arguments: [document.uri, start, end] };
      actions.push(more);

      if (!range.isEmpty) {
        const extract = new vscode.CodeAction(`Extract ${label} to UserControl…`, vscode.CodeActionKind.RefactorExtract);
        extract.command = { command: Commands.extractUserControl, title: 'Extract to UserControl', arguments: [document.uri, start, end] };
        actions.push(extract);
      }
    }

    const root = parseAxamlRoot(text);
    if (root && !root.xDataType && /^(Window|UserControl)$/.test(root.localName) && root.xClass) {
      const generate = new vscode.CodeAction('Generate ViewModel and set x:DataType', vscode.CodeActionKind.Refactor);
      generate.command = { command: Commands.generateViewModel, title: 'Generate ViewModel', arguments: [document.uri] };
      actions.push(generate);
    }
    return actions;
  }
}

async function replaceDocument(document: vscode.TextDocument, newText: string): Promise<boolean> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), newText);
  return vscode.workspace.applyEdit(edit);
}

/** Command implementations behind the code actions (also usable from the palette and context menu). */
export class AxamlRefactoringCommands {
  constructor(
    private readonly analyzer: AxamlAnalyzer,
    private readonly items: ItemGenerator,
  ) {}

  private async target(
    uri?: vscode.Uri,
    start?: number,
    end?: number,
  ): Promise<{ document: vscode.TextDocument; selection?: ElementSelection } | undefined> {
    const editor = vscode.window.activeTextEditor;
    const document = uri ? await vscode.workspace.openTextDocument(uri) : editor?.document;
    if (!document) {
      return undefined;
    }
    const from = start ?? (editor ? document.offsetAt(editor.selection.start) : 0);
    const to = end ?? (editor ? document.offsetAt(editor.selection.end) : from);
    return { document, selection: elementsForRange(document.getText(), from, to) };
  }

  async wrapWith(uri?: vscode.Uri, start?: number, end?: number, containerName?: string): Promise<void> {
    const target = await this.target(uri, start, end);
    if (!target?.selection) {
      void vscode.window.showInformationMessage('Place the cursor on an element (not the root) to wrap it.');
      return;
    }
    const selection = target.selection;
    const container =
      WRAP_CONTAINERS.find((c) => c.name === containerName) ??
      (
        await vscode.window.showQuickPick(
          WRAP_CONTAINERS.filter((c) => canWrapWith(selection, c)).map((c) => ({
            label: c.name,
            description: c.description,
            container: c,
          })),
          { title: 'Wrap with container' },
        )
      )?.container;
    if (!container) {
      return;
    }
    const edit = wrapWith(target.document.getText(), selection, container);
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(
      target.document.uri,
      new vscode.Range(target.document.positionAt(edit.start), target.document.positionAt(edit.end)),
      edit.newText,
    );
    await vscode.workspace.applyEdit(workspaceEdit);
  }

  async extractUserControl(uri?: vscode.Uri, start?: number, end?: number, nameArg?: string): Promise<void> {
    const target = await this.target(uri, start, end);
    if (!target?.selection) {
      void vscode.window.showInformationMessage('Select the element(s) to extract.');
      return;
    }
    const { document, selection } = target;
    const info = await this.analyzer.documentInfo(document);
    if (!info.project) {
      void vscode.window.showWarningMessage('This file does not belong to a .csproj project.');
      return;
    }
    const folder = vscode.Uri.joinPath(document.uri, '..');
    const name =
      nameArg ??
      (await vscode.window.showInputBox({
        title: 'Extract to UserControl',
        prompt: `New UserControl in ${displayPath(folder)}`,
        value: 'NewView',
        valueSelection: [0, 'NewView'.length],
        validateInput: validateTypeName,
      }));
    if (!name) {
      return;
    }
    const trimmedName = name.trim();
    const nameError = validateTypeName(trimmedName);
    if (nameError) {
      void vscode.window.showErrorMessage(`Invalid UserControl name: ${nameError}`);
      return;
    }
    // The new control lives next to the view, in the view's namespace.
    const controlNamespace = info.root?.xClass?.includes('.')
      ? info.root.xClass.slice(0, info.root.xClass.lastIndexOf('.'))
      : info.project.rootNamespace;
    const result = extractToUserControl(document.getText(), selection, {
      className: trimmedName,
      namespace: controlNamespace,
      prefix: 'local',
    });
    const created = await this.items.writeUserControl(info.project, folder, trimmedName, controlNamespace, result.controlXaml);
    const applied = await replaceDocument(document, result.sourceText);
    if (applied) {
      await document.save();
    }
    await vscode.window.showTextDocument(created, { preview: false });
  }

  async generateViewModel(uri?: vscode.Uri): Promise<void> {
    const document = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
    if (!document || !isMarkupPath(document.uri.path)) {
      void vscode.window.showInformationMessage('Open a view (.axaml) to generate its ViewModel.');
      return;
    }
    const info = await this.analyzer.documentInfo(document);
    if (!info.project || !info.root?.xClass) {
      void vscode.window.showWarningMessage('The view needs an x:Class and must belong to a .csproj project.');
      return;
    }
    const viewName = info.root.xClass.split('.').pop()!;
    const viewNameError = validateTypeName(viewName);
    if (viewNameError) {
      void vscode.window.showWarningMessage(`Cannot generate ViewModel from x:Class '${info.root.xClass}': ${viewNameError}`);
      return;
    }
    const vm = await this.items.ensureViewModel(info.project, document.uri, viewName);
    const updated = wireViewModel(document.getText(), { name: vm.className, namespace: vm.namespace });
    if (updated !== document.getText()) {
      await replaceDocument(document, updated);
    }
    // The ViewModel file is written to disk; save the view too so a build sees both.
    await document.save();
    void vscode.window
      .showInformationMessage(
        `${vm.created ? 'Created' : 'Using existing'} ${path.posix.basename(vm.uri.path)} and bound ${viewName} to it.`,
        'Open ViewModel',
      )
      .then((choice) => choice && vscode.window.showTextDocument(vm.uri));
  }
}
