// Extracts the declarations AXAML tooling needs from C# source: classes with their bindable properties,
// commands, methods and Avalonia property registrations. Built on the i18n C# lexer. Pure module.

import { tokenizeCSharp, type Token } from '../i18n/csharpLexer';

export interface MemberInfo {
  readonly name: string;
  readonly kind: 'property' | 'command' | 'method' | 'avaloniaProperty' | 'event' | 'field' | 'constructor';
  /** Declared type (as written), if known. */
  readonly type?: string;
  /** Offset of the name in the source. */
  readonly offset: number;
  /** For methods: parameter list as written, e.g. `object? sender, RoutedEventArgs e`. */
  readonly parameters?: string;
  readonly isPublic: boolean;
  readonly isStatic?: boolean;
  readonly isOverride?: boolean;
  /** For Avalonia properties: how it was registered. */
  readonly propertyKind?: 'styled' | 'direct' | 'attached';
}

export interface ClassInfo {
  readonly name: string;
  readonly namespace: string;
  readonly baseTypes: readonly string[];
  readonly offset: number;
  readonly members: MemberInfo[];
}

const MODIFIERS = new Set([
  'public',
  'private',
  'protected',
  'internal',
  'static',
  'readonly',
  'partial',
  'virtual',
  'override',
  'abstract',
  'sealed',
  'new',
  'required',
  'async',
  'extern',
  'unsafe',
  'volatile',
  'const',
  'event',
]);

/** `_userName` → `UserName` (CommunityToolkit [ObservableProperty] naming). */
function observablePropertyName(field: string): string {
  const stripped = field.replace(/^(m_|_)/, '');
  return stripped ? stripped[0].toUpperCase() + stripped.slice(1) : field;
}

/** `LoadAsync` → `LoadCommand` (CommunityToolkit [RelayCommand] naming). */
function relayCommandName(method: string): string {
  return `${method.replace(/^On(?=[A-Z])/, '').replace(/Async$/, '')}Command`;
}

function typeText(tokens: Token[], start: number, end: number): string {
  return tokens
    .slice(start, end)
    .map((t) => t.text)
    .join('')
    .replace(/,/g, ', ');
}

export function outlineCSharp(source: string): ClassInfo[] {
  const tokens = tokenizeCSharp(source);
  const classes: ClassInfo[] = [];
  let fileNamespace = '';
  const namespaceStack: { name: string; depth: number }[] = [];
  const classStack: { info: ClassInfo; depth: number }[] = [];
  let depth = 0;
  let pendingAttributes: string[] = [];

  const currentNamespace = () => [fileNamespace, ...namespaceStack.map((n) => n.name)].filter(Boolean).join('.');

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];

    if (t.text === '{') {
      depth++;
      continue;
    }
    if (t.text === '}') {
      depth--;
      while (classStack.length > 0 && classStack[classStack.length - 1].depth > depth) {
        classStack.pop();
      }
      while (namespaceStack.length > 0 && namespaceStack[namespaceStack.length - 1].depth > depth) {
        namespaceStack.pop();
      }
      pendingAttributes = [];
      continue;
    }

    // namespace A.B; | namespace A.B { … }
    if (t.kind === 'identifier' && t.text === 'namespace') {
      let j = i + 1;
      let name = '';
      while (j < tokens.length && (tokens[j].kind === 'identifier' || tokens[j].text === '.')) {
        name += tokens[j].text;
        j++;
      }
      if (tokens[j]?.text === ';') {
        fileNamespace = name;
      } else if (tokens[j]?.text === '{') {
        namespaceStack.push({ name, depth: depth + 1 });
      }
      i = j - 1;
      continue;
    }

    // Attributes: [ObservableProperty], [RelayCommand]
    if (
      t.text === '[' &&
      (tokens[i - 1]?.text === ';' || tokens[i - 1]?.text === '{' || tokens[i - 1]?.text === '}' || tokens[i - 1]?.text === ']' || i === 0)
    ) {
      let j = i + 1;
      let level = 1;
      while (j < tokens.length && level > 0) {
        if (tokens[j].text === '[') {
          level++;
        } else if (tokens[j].text === ']') {
          level--;
        } else if (level === 1 && tokens[j].kind === 'identifier' && (tokens[j - 1].text === '[' || tokens[j - 1].text === ',')) {
          pendingAttributes.push(tokens[j].text.replace(/Attribute$/, ''));
        }
        j++;
      }
      i = j - 1;
      continue;
    }

    // class/record/struct/interface declarations
    if (
      t.kind === 'identifier' &&
      (t.text === 'class' || t.text === 'record' || t.text === 'struct' || t.text === 'interface') &&
      tokens[i + 1]?.kind === 'identifier'
    ) {
      const nameIndex = tokens[i + 1].text === 'class' || tokens[i + 1].text === 'struct' ? i + 2 : i + 1;
      const nameToken = tokens[nameIndex];
      if (!nameToken || nameToken.kind !== 'identifier') {
        continue;
      }
      let j = nameIndex + 1;
      const baseTypes: string[] = [];
      // Skip generic parameters and primary constructor.
      let angle = 0;
      let paren = 0;
      let inBases = false;
      let inWhere = false;
      let current = '';
      for (; j < tokens.length; j++) {
        const x = tokens[j].text;
        if (x === '{' || x === ';') {
          break;
        }
        if (inWhere) {
          continue;
        }
        if (x === '<') angle++;
        else if (x === '>') angle--;
        else if (x === '(') paren++;
        else if (x === ')') paren--;
        if (angle > 0 || paren > 0) {
          if (inBases) current += x;
          continue;
        }
        if (x === ':' && !inBases) {
          inBases = true;
          continue;
        }
        if (x === 'where') {
          inWhere = true;
          continue;
        }
        if (inBases) {
          if (x === ',') {
            baseTypes.push(current);
            current = '';
          } else if (x !== '>' && x !== ')') {
            current += x;
          }
        }
      }
      if (current) {
        baseTypes.push(current);
      }
      const info: ClassInfo = {
        name: nameToken.text,
        namespace: currentNamespace(),
        baseTypes: baseTypes.map((b) =>
          b
            .replace(/^global::/, '')
            .replace(/<.*$/, '')
            .split('.')
            .pop()!,
        ),
        offset: nameToken.start,
        members: [],
      };
      classes.push(info);
      // Only push onto classStack when the declaration actually has a `{ ... }` body (not `record Foo(int X);`).
      if (tokens[j]?.text === '{') {
        classStack.push({ info, depth: depth + 1 });
      }
      i = j - 1;
      pendingAttributes = [];
      continue;
    }

    const owner = classStack[classStack.length - 1];
    if (!owner || depth !== owner.depth) {
      continue;
    }

    // Avalonia property registrations: AvaloniaProperty.Register<Owner, T>(nameof(Foo)) / ("Foo"),
    // RegisterDirect<Owner, T>(…), RegisterAttached<Owner, Host, T>(…). The value type is the last type argument.
    if (t.kind === 'identifier' && /^Register(Attached|Direct)?$/.test(t.text) && tokens[i - 1]?.text === '.') {
      let j = i + 1;
      const typeArgs: string[] = [];
      if (tokens[j]?.text === '<') {
        let level = 0;
        let current = '';
        for (; j < tokens.length; j++) {
          const x = tokens[j].text;
          if (x === '<') {
            level++;
            if (level === 1) continue;
          } else if (x === '>') {
            level--;
            if (level === 0) {
              typeArgs.push(current);
              j++;
              break;
            }
          } else if (x === ',' && level === 1) {
            typeArgs.push(current);
            current = '';
            continue;
          }
          current += x;
        }
      }
      while (j < tokens.length && tokens[j].text !== '(') j++;
      const arg = tokens[j + 1];
      let name: string | undefined;
      if (arg?.text === 'nameof') {
        name = tokens[j + 3]?.text;
      } else if (arg?.kind === 'string') {
        name = arg.text.replace(/^@?"|"$/g, '');
      }
      if (name) {
        owner.info.members.push({
          name,
          kind: 'avaloniaProperty',
          type: typeArgs.length > 0 ? typeArgs[typeArgs.length - 1] : undefined,
          offset: arg.start,
          isPublic: true,
          propertyKind: t.text === 'RegisterDirect' ? 'direct' : t.text === 'RegisterAttached' ? 'attached' : 'styled',
        });
      }
      continue;
    }

    // Member declarations at class-body level start after `;`, `{`, `}` or `]`.
    const prev = tokens[i - 1]?.text;
    if (!(prev === ';' || prev === '{' || prev === '}' || prev === ']') || t.kind !== 'identifier') {
      continue;
    }
    let j = i;
    let isPublic = false;
    let isEvent = false;
    let isStatic = false;
    let isOverride = false;
    while (j < tokens.length && tokens[j].kind === 'identifier' && MODIFIERS.has(tokens[j].text)) {
      if (tokens[j].text === 'public' || tokens[j].text === 'internal') isPublic = true;
      if (tokens[j].text === 'event') isEvent = true;
      if (tokens[j].text === 'static') isStatic = true;
      if (tokens[j].text === 'override') isOverride = true;
      j++;
    }
    // The member name is the identifier right before the first `;`, `=`, `{`, `(`, `=>` or `,` at
    // nesting level 0; everything between the modifiers and the name is the type.
    const typeStart = j;
    let level = 0;
    while (j < tokens.length) {
      const x = tokens[j].text;
      if (x === '<' || x === '[') level++;
      else if (x === '>' || x === ']') level--;
      else if (level === 0 && (x === ';' || x === '=' || x === '{' || x === '(' || x === '=>' || x === ',')) break;
      j++;
    }
    j--; // the name
    const nameToken = tokens[j];
    // Constructors have no type: `public Badge(…)`.
    if (nameToken && j === typeStart && nameToken.text === owner.info.name && tokens[j + 1]?.text === '(') {
      let k = j + 2;
      let parens = 1;
      while (k < tokens.length && parens > 0) {
        if (tokens[k].text === '(') parens++;
        else if (tokens[k].text === ')') parens--;
        k++;
      }
      const parameters = source.slice(tokens[j + 1].end, tokens[k - 1].start).trim();
      owner.info.members.push({ name: nameToken.text, kind: 'constructor', offset: nameToken.start, parameters, isPublic, isStatic });
      pendingAttributes = [];
      continue;
    }
    if (!nameToken || nameToken.kind !== 'identifier' || j <= typeStart) {
      pendingAttributes = [];
      continue;
    }
    const type = typeText(tokens, typeStart, j);
    const after = tokens[j + 1]?.text;
    const attrs = pendingAttributes;
    pendingAttributes = [];

    if (isEvent) {
      owner.info.members.push({ name: nameToken.text, kind: 'event', type, offset: nameToken.start, isPublic });
    } else if (after === '{' || after === '=>') {
      owner.info.members.push({
        name: nameToken.text,
        kind: 'property',
        type,
        offset: nameToken.start,
        isPublic: isPublic || attrs.includes('ObservableProperty'),
      });
    } else if (after === '(') {
      // Method: capture the parameter list.
      let k = j + 2;
      let level = 1;
      const start = tokens[j + 1].end;
      while (k < tokens.length && level > 0) {
        if (tokens[k].text === '(') level++;
        else if (tokens[k].text === ')') level--;
        k++;
      }
      const parameters = source.slice(start, tokens[k - 1].start).trim();
      owner.info.members.push({
        name: nameToken.text,
        kind: 'method',
        type,
        offset: nameToken.start,
        parameters,
        isPublic,
        isStatic,
        isOverride,
      });
      if (attrs.includes('RelayCommand')) {
        owner.info.members.push({
          name: relayCommandName(nameToken.text),
          kind: 'command',
          type: 'IRelayCommand',
          offset: nameToken.start,
          isPublic: true,
        });
      }
    } else if (after === ';' || after === '=' || after === ',') {
      if (attrs.includes('ObservableProperty')) {
        owner.info.members.push({
          name: observablePropertyName(nameToken.text),
          kind: 'property',
          type,
          offset: nameToken.start,
          isPublic: true,
        });
      } else {
        owner.info.members.push({ name: nameToken.text, kind: 'field', type, offset: nameToken.start, isPublic, isStatic });
      }
    }
  }
  return classes;
}
