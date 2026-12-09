// Small, dependency-free helpers for working with XAML source text. Pure module (no `vscode` import).

/** Replaces comments with spaces (newlines kept) so offsets stay valid while ignoring commented-out markup. */
export function maskComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
}

/** Infers the indentation unit from the smallest indentation of an element line. */
export function detectIndentUnit(text: string): string {
  let smallest: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([ \t]+)</.exec(line);
    if (match && (smallest === undefined || match[1].length < smallest.length)) {
      smallest = match[1];
    }
  }
  if (!smallest) {
    return '    ';
  }
  return smallest.startsWith('\t') ? '\t' : ' '.repeat(Math.min(smallest.length, 8));
}

export interface AxamlRootInfo {
  /** Namespace prefix of the root element, or `undefined` for the default namespace. */
  readonly prefix?: string;
  readonly localName: string;
  readonly xClass?: string;
  readonly xDataType?: string;
  /** Declared XML namespaces: prefix → URI (`''` is the default namespace). */
  readonly namespaces: ReadonlyMap<string, string>;
  readonly attributes: ReadonlyMap<string, string>;
}

const ROOT_ELEMENT = /<(?![?!])([\w.-]+(?::[\w.-]+)?)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>/;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Extracts the root element, its `x:Class` and namespace declarations from AXAML text. */
export function parseAxamlRoot(text: string): AxamlRootInfo | undefined {
  const match = ROOT_ELEMENT.exec(maskComments(text));
  if (!match) {
    return undefined;
  }
  const [qualifiedName, attributeText] = [match[1], match[2] ?? ''];
  const colon = qualifiedName.indexOf(':');
  const prefix = colon >= 0 ? qualifiedName.slice(0, colon) : undefined;
  const localName = colon >= 0 ? qualifiedName.slice(colon + 1) : qualifiedName;

  const attributes = new Map<string, string>();
  const namespaces = new Map<string, string>();
  for (const attr of attributeText.matchAll(ATTRIBUTE)) {
    const value = decodeXmlEntities(attr[2] ?? attr[3] ?? '');
    attributes.set(attr[1], value);
    if (attr[1] === 'xmlns') {
      namespaces.set('', value);
    } else if (attr[1].startsWith('xmlns:')) {
      namespaces.set(attr[1].slice(6), value);
    }
  }

  const xPrefix = [...namespaces].find(([p, uri]) => p.length > 0 && uri === 'http://schemas.microsoft.com/winfx/2006/xaml')?.[0] ?? 'x';
  return {
    prefix,
    localName,
    xClass: attributes.get(`${xPrefix}:Class`),
    xDataType: attributes.get(`${xPrefix}:DataType`),
    namespaces,
    attributes,
  };
}

/** CLR namespace of a `using:` or `clr-namespace:` XML namespace URI. */
export function clrNamespaceOf(xmlnsUri: string | undefined): string | undefined {
  if (!xmlnsUri) {
    return undefined;
  }
  const using = /^using:\s*([\w.]+)/.exec(xmlnsUri);
  if (using) {
    return using[1];
  }
  const clr = /^clr-namespace:\s*([\w.]+)/.exec(xmlnsUri);
  return clr ? clr[1] : undefined;
}

export function decodeXmlEntities(text: string): string {
  return text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_entity, name: string) => {
    switch (name) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const codePoint = name.startsWith('#x') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : _entity;
      }
    }
  });
}

/** Paths that a markup file and its code-behind may toggle between, in order of preference. */
export function codeBehindCandidates(filePath: string): string[] {
  const codeBehind = /^(.*)\.(axaml|xaml|paml)\.cs$/i.exec(filePath);
  if (codeBehind) {
    return [`${codeBehind[1]}.${codeBehind[2]}`];
  }
  const markup = /^(.*)\.(axaml|xaml|paml)$/i.exec(filePath);
  if (markup) {
    // `View.axaml.cs` for views, `Control.cs` for templated controls.
    return [`${filePath}.cs`, `${markup[1]}.cs`];
  }
  const code = /^(.*)\.cs$/i.exec(filePath);
  if (code) {
    return [`${code[1]}.axaml`, `${code[1]}.xaml`, `${code[1]}.paml`];
  }
  return [];
}
