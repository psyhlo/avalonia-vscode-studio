// Pure helpers for custom-control discovery: theme lookup in AXAML, classification, insertion edits.

import { ensureXmlns } from '../i18n/refactor';
import { clrNamespaceOf, decodeXmlEntities, parseAxamlRoot } from '../xaml/xmlText';
import { localName, tokenizeXml, type TextEdit } from '../xaml/xmlTokenizer';

export type ControlKind = 'window' | 'user' | 'templated' | 'panel' | 'items' | 'content' | 'control';

/** Most specific Avalonia base first; the first match decides the kind. */
const KIND_BY_BASE: readonly [string, ControlKind][] = [
  ['TopLevel', 'window'],
  ['UserControl', 'user'],
  ['Panel', 'panel'],
  ['ItemsControl', 'items'],
  ['ContentControl', 'content'],
  ['TemplatedControl', 'templated'],
  ['Control', 'control'],
];

/** Classifies a control from its Avalonia base chain (most derived first). */
export function classifyControl(chain: readonly string[]): ControlKind | undefined {
  for (const [base, kind] of KIND_BY_BASE) {
    if (chain.includes(base)) {
      return kind;
    }
  }
  return undefined;
}

/** Whether instances need a template/theme to render anything (TemplatedControl family, not UserControl/Window). */
export function needsTheme(kind: ControlKind): boolean {
  return kind === 'templated' || kind === 'content' || kind === 'items';
}

export interface ThemeDefinition {
  readonly kind: 'ControlTheme' | 'Style';
  /** CLR namespace of the target type (undefined when the prefix cannot be resolved). */
  readonly namespace?: string;
  readonly name: string;
  readonly offset: number;
  /** `ControlTheme` with `x:Key="{x:Type …}"` (implicit theme) or a keyed theme. */
  readonly implicit: boolean;
}

/**
 * Finds ControlTheme and Style definitions targeting project types in an AXAML file:
 * `<ControlTheme x:Key="{x:Type local:Badge}" TargetType="local:Badge">`, `<Style Selector="local|Badge">`.
 */
export function findThemeDefinitions(text: string): ThemeDefinition[] {
  const root = parseAxamlRoot(text);
  const namespaceOf = (prefix: string) => clrNamespaceOf(root?.namespaces.get(prefix));
  const result: ThemeDefinition[] = [];
  for (const token of tokenizeXml(text)) {
    if (token.type !== 'startTag') {
      continue;
    }
    const local = localName(token.name);
    if (local === 'ControlTheme') {
      const target = token.attributes.find((a) => a.name === 'TargetType');
      const value = target
        ? decodeXmlEntities(target.rawValue)
            .replace(/^\{x:Type\s+|\}$/g, '')
            .trim()
        : '';
      const match = /^(\w+):(\w+)$/.exec(value);
      if (match) {
        const key = token.attributes.find((a) => localName(a.name) === 'Key' && a.name.includes(':'));
        result.push({
          kind: 'ControlTheme',
          namespace: namespaceOf(match[1]),
          name: match[2],
          offset: token.start,
          implicit: !key || /^\{x:Type\s/.test(decodeXmlEntities(key.rawValue)),
        });
      }
    } else if (local === 'Style') {
      const selector = token.attributes.find((a) => a.name === 'Selector');
      for (const match of selector ? decodeXmlEntities(selector.rawValue).matchAll(/(?:^|[\s>,(])(\w+)\|(\w+)/g) : []) {
        result.push({ kind: 'Style', namespace: namespaceOf(match[1]), name: match[2], offset: token.start, implicit: true });
      }
    }
  }
  return result;
}

/** True when App.axaml merges `relativePath` (via ResourceInclude/StyleInclude/MergeResourceInclude). */
export function isIncludedBy(appText: string, relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const stripped = appText.replace(/<!--[\s\S]*?-->/g, '');
  for (const match of stripped.matchAll(/\bSource\s*=\s*(["'])([^"']+)\1/g)) {
    const source = decodeXmlEntities(match[2])
      .replace(/^avares:\/\/[^/]+\//, '')
      .replace(/^\/+/, '');
    if (source === normalized || normalized.endsWith(`/${source}`) || source.endsWith(`/${normalized}`)) {
      return true;
    }
  }
  return false;
}

/** Edits that insert `<prefix:Name />` at `offset`, declaring the xmlns on the root when needed. */
export function insertControlEdits(
  text: string,
  offset: number,
  control: { name: string; namespace: string },
  preferredPrefix = 'local',
): { edits: TextEdit[]; prefix: string } {
  const xmlns = ensureXmlns(text, preferredPrefix, control.namespace);
  const edits: TextEdit[] = [{ start: offset, end: offset, newText: `<${xmlns.prefix}:${control.name} />` }];
  if (xmlns.edit) {
    edits.push(xmlns.edit);
  }
  return { edits, prefix: xmlns.prefix };
}
