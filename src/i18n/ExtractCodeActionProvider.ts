import * as vscode from 'vscode';
import { Commands } from '../constants';
import { config } from '../util/config';
import { scanAxaml } from './axamlExtractor';
import { DEFAULT_IGNORED_INVOCATIONS, scanCSharp } from './csharpExtractor';
import { DEFAULT_LOCALIZABLE_ATTRIBUTES } from './axamlExtractor';

/** Literal under the cursor that the extractor considers user-facing, if any. */
export function candidateAt(document: vscode.TextDocument, offset: number): { start: number; end: number; value: string } | undefined {
  const text = document.getText();
  if (document.languageId === 'axaml' || document.uri.path.toLowerCase().endsWith('.axaml')) {
    const attributes = config.i18nLocalizableAttributes(document.uri);
    return scanAxaml(text, attributes.length > 0 ? attributes : DEFAULT_LOCALIZABLE_ATTRIBUTES).find(
      (c) => offset >= c.start && offset <= c.end,
    );
  }
  if (document.languageId === 'csharp') {
    const ignored = config.i18nIgnoredInvocations(document.uri);
    return scanCSharp(text, {
      ignoredInvocations: ignored.length > 0 ? ignored : DEFAULT_IGNORED_INVOCATIONS,
      isViewModelFile: /\/ViewModels?\//i.test(document.uri.path),
      ignoredTypes: config.i18nIgnoredTypes(document.uri),
      ignoredAttributes: config.i18nIgnoredAttributes(document.uri),
    }).candidates.find((c) => offset >= c.start && offset <= c.end);
  }
  return undefined;
}

/** `Ctrl+.` on a hard-coded UI string offers to move it into the localization resources. */
export class ExtractStringCodeActionProvider implements vscode.CodeActionProvider {
  static readonly kind = vscode.CodeActionKind.RefactorExtract.append('localization');
  static readonly metadata: vscode.CodeActionProviderMetadata = { providedCodeActionKinds: [ExtractStringCodeActionProvider.kind] };

  provideCodeActions(document: vscode.TextDocument, range: vscode.Range | vscode.Selection): vscode.CodeAction[] {
    if (document.uri.scheme !== 'file' || /\.(Designer|g)\.cs$/i.test(document.uri.path)) {
      return [];
    }
    const offset = document.offsetAt(range.start);
    const candidate = candidateAt(document, offset);
    if (!candidate) {
      return [];
    }
    const preview = candidate.value.length > 30 ? `${candidate.value.slice(0, 30)}…` : candidate.value;
    const single = new vscode.CodeAction(`Extract "${preview}" to localization resource`, ExtractStringCodeActionProvider.kind);
    single.command = { command: Commands.i18nExtractStringAtCursor, title: single.title, arguments: [document.uri, offset] };
    single.isPreferred = true;

    const all = new vscode.CodeAction('Review all hard-coded strings in this file…', ExtractStringCodeActionProvider.kind);
    all.command = { command: Commands.i18nExtractStrings, title: all.title, arguments: [document.uri] };
    return [single, all];
  }
}
