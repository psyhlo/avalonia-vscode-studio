import * as path from 'node:path';
import * as vscode from 'vscode';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { displayPath, readText, relativeUriPath } from '../util/workspace';
import { lineColumnAt } from '../xaml/xmlTokenizer';
import { parseAxamlRoot } from '../xaml/xmlText';
import type { CustomControlRegistry } from '../controls/CustomControlRegistry';
import { elementFullName } from '../preview/DesignTimeSandbox';
import { DEFAULT_LOCALIZABLE_ATTRIBUTES, scanAxaml, type AxamlCandidate } from './axamlExtractor';
import { DEFAULT_IGNORED_INVOCATIONS, scanCSharp, type CSharpCandidate } from './csharpExtractor';
import { allocateKey, generateKey, isValidKey } from './keys';
import { LOCALIZER_CLASS, type LocalizationService, type LocalizationSet } from './LocalizationService';
import type { ExtractionRow } from './protocol';
import { isExtractable, rewriteAxaml, rewriteCSharp } from './refactor';
import { isMarkupPath, MARKUP_AND_CSHARP_GLOB } from '../constants';

const EXCLUDE = '**/{bin,obj,node_modules,.git,.vs}/**';

type Candidate =
  { readonly language: 'axaml'; readonly candidate: AxamlCandidate } | { readonly language: 'csharp'; readonly candidate: CSharpCandidate };

export interface ExtractionItem extends ExtractionRow {
  readonly fileUri: vscode.Uri;
  /** Exact source text of the literal at scan time; used to detect stale scans. */
  readonly raw: string;
  readonly source: Candidate;
}

export interface ExtractionResult {
  readonly extracted: number;
  readonly files: number;
  readonly skippedFiles: readonly string[];
  readonly set: LocalizationSet;
}

/** Finds localizable strings in a project and replaces them with resource references. */
export class ExtractionService {
  constructor(
    private readonly localization: LocalizationService,
    private readonly logger: Logger,
    private readonly registry?: CustomControlRegistry,
  ) {}

  /** Files that belong to the localization plumbing itself and must never be scanned. */
  private isOwnFile(set: LocalizationSet, uri: vscode.Uri): boolean {
    const name = path.posix.basename(uri.path);
    return (
      set.files.some((f) => f.uri.toString() === uri.toString()) ||
      /\.(Designer|g|g\.i)\.cs$/i.test(name) ||
      (name === `${LOCALIZER_CLASS}.cs` && relativeUriPath(set.dirUri, uri) !== undefined)
    );
  }

  async scan(set: LocalizationSet, scope?: vscode.Uri, token?: vscode.CancellationToken): Promise<ExtractionItem[]> {
    let files: vscode.Uri[];
    if (scope && (isMarkupPath(scope.path) || /\.cs$/i.test(scope.path))) {
      files = [scope];
    } else {
      const base = scope && !scope.path.toLowerCase().endsWith('.csproj') ? scope : set.project.dirUri;
      files = await vscode.workspace.findFiles(new vscode.RelativePattern(base, MARKUP_AND_CSHARP_GLOB), EXCLUDE, 5000, token);
    }
    files = files.filter((file) => !this.isOwnFile(set, file)).sort((a, b) => a.path.localeCompare(b.path));

    const table = await this.localization.load(set);
    const taken = new Map<string, string>();
    for (const [key, entry] of table.entries) {
      taken.set(key, entry.values.get('') ?? '');
    }
    const attributes = config.i18nLocalizableAttributes(set.project.uri);
    const ignored = config.i18nIgnoredInvocations(set.project.uri);
    const ignoredTypes = config.i18nIgnoredTypes(set.project.uri);
    const ignoredAttributes = config.i18nIgnoredAttributes(set.project.uri);
    // String properties of custom controls hold UI text too (`<local:Badge Text="New">`, `badge.Caption = "…"`).
    const controls = this.registry ? await this.registry.controls() : [];
    const stringProps = new Map(
      controls.map((c) => [
        c.fullName,
        c.properties.filter((p) => p.kind !== 'attached' && /^string\??$/.test(p.type ?? '')).map((p) => p.name),
      ]),
    );
    const uiProperties = [...new Set([...stringProps.values()].flat())];
    const pattern = config.i18nKeyPattern(set.project.uri);
    const items: ExtractionItem[] = [];

    for (const file of files) {
      if (token?.isCancellationRequested) {
        break;
      }
      const text = await readText(file);
      const view = path.posix.basename(file.path).split('.')[0];
      const markup = isMarkupPath(file.path);
      const root = markup ? parseAxamlRoot(text) : undefined;
      const candidates: Candidate[] = markup
        ? scanAxaml(text, attributes.length > 0 ? attributes : DEFAULT_LOCALIZABLE_ATTRIBUTES, (element) => {
            const fullName = root ? elementFullName(element, root.namespaces) : undefined;
            return fullName ? stringProps.get(fullName) : undefined;
          }).map((candidate) => ({ language: 'axaml' as const, candidate }))
        : scanCSharp(text, {
            ignoredInvocations: ignored.length > 0 ? ignored : DEFAULT_IGNORED_INVOCATIONS,
            isViewModelFile: /\/ViewModels?\//i.test(file.path),
            uiProperties,
            ignoredTypes,
            ignoredAttributes,
          }).candidates.map((candidate) => ({ language: 'csharp' as const, candidate }));

      for (const source of candidates) {
        const c = source.candidate;
        const keyContext =
          source.language === 'axaml'
            ? {
                view,
                element: source.candidate.elementName ?? source.candidate.element,
                property: source.candidate.property,
                text: c.value,
              }
            : {
                view: source.candidate.className ?? view,
                element: source.candidate.target,
                property: source.candidate.member,
                text: c.value,
              };
        const { key, reused } = allocateKey(generateKey(keyContext, pattern), c.value, taken);
        const supported = source.language === 'axaml' || isExtractable(source.candidate, set.format);
        items.push({
          id: `${file.toString()}#${c.start}`,
          file: displayPath(file),
          uri: file.toString(),
          fileUri: file,
          line: lineColumnAt(text, c.start).line,
          language: source.language,
          value: c.value,
          confidence: c.confidence,
          reason: c.reason,
          key,
          selected: supported && c.confidence !== 'low',
          supported,
          note: !supported
            ? 'Attribute arguments must be constants; switch to the resx format to localize them.'
            : reused
              ? 'Reuses an existing resource with the same text.'
              : undefined,
          raw: text.slice(c.start, c.end),
          source,
        });
      }
    }
    return items;
  }

  /**
   * Applies the chosen items: creates the resources if needed, adds new keys to the neutral file,
   * rewrites the sources in one undoable workspace edit and saves them.
   */
  async apply(set: LocalizationSet, items: readonly ExtractionItem[], keys: ReadonlyMap<string, string>): Promise<ExtractionResult> {
    const chosen = items.filter((item) => keys.has(item.id) && item.supported).map((item) => ({ ...item, key: keys.get(item.id)!.trim() }));
    for (const item of chosen) {
      if (!isValidKey(item.key)) {
        throw new Error(`'${item.key}' is not a valid resource key (letters, digits and underscores; not starting with a digit).`);
      }
    }

    const ready = await this.localization.initialize(set);
    const table = await this.localization.load(ready);
    const newValues = new Map<string, string>();
    for (const item of chosen) {
      const existing = table.entries.get(item.key)?.values.get('') ?? newValues.get(item.key);
      if (existing !== undefined && existing !== item.value) {
        throw new Error(`Key '${item.key}' already exists with a different text ("${existing}"). Choose another key.`);
      }
      if (existing === undefined) {
        newValues.set(item.key, item.value);
      }
    }

    // Rewrite sources first; skip files that changed since the scan.
    const byFile = new Map<string, typeof chosen>();
    for (const item of chosen) {
      const list = byFile.get(item.uri) ?? [];
      list.push(item);
      byFile.set(item.uri, list);
    }
    const edit = new vscode.WorkspaceEdit();
    const skippedFiles: string[] = [];
    const touched: vscode.Uri[] = [];
    const appliedKeys = new Set<string>();
    let extracted = 0;
    for (const [, list] of byFile) {
      const uri = list[0].fileUri;
      const document = await vscode.workspace.openTextDocument(uri);
      const text = document.getText();
      const stale = list.some((item) => text.slice(item.source.candidate.start, item.source.candidate.end) !== item.raw);
      if (stale) {
        skippedFiles.push(displayPath(uri));
        continue;
      }
      const rewritten =
        list[0].language === 'axaml'
          ? rewriteAxaml(
              text,
              list
                .filter((i) => i.source.language === 'axaml')
                .map((i) => ({ candidate: i.source.candidate as AxamlCandidate, key: i.key })),
              ready.target,
            )
          : rewriteCSharp(
              text,
              list
                .filter((i) => i.source.language === 'csharp')
                .map((i) => ({ candidate: i.source.candidate as CSharpCandidate, key: i.key })),
              ready.target,
            );
      edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(text.length)), rewritten);
      touched.push(uri);
      list.forEach((item) => appliedKeys.add(item.key));
      extracted += list.length;
    }

    // Apply source edits first so a rejected edit does not leave orphaned keys in resources.
    if (touched.length > 0 && !(await vscode.workspace.applyEdit(edit))) {
      throw new Error('VS Code rejected the source edits.');
    }
    const changes = [...newValues].filter(([key]) => appliedKeys.has(key)).map(([key, value]) => ({ culture: '', key, value }));
    await this.localization.applyChanges(ready, changes);
    await Promise.all(touched.map(async (uri) => (await vscode.workspace.openTextDocument(uri)).save()));

    this.logger.info(`Extracted ${extracted} string(s) from ${touched.length} file(s) into ${ready.baseName}.${ready.format}.`);
    return { extracted, files: touched.length, skippedFiles, set: ready };
  }
}
