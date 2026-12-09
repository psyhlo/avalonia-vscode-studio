// C# identifier and namespace helpers. Pure module (no `vscode` import).

const CSHARP_KEYWORDS = new Set([
  'abstract',
  'as',
  'base',
  'bool',
  'break',
  'byte',
  'case',
  'catch',
  'char',
  'checked',
  'class',
  'const',
  'continue',
  'decimal',
  'default',
  'delegate',
  'do',
  'double',
  'else',
  'enum',
  'event',
  'explicit',
  'extern',
  'false',
  'finally',
  'fixed',
  'float',
  'for',
  'foreach',
  'goto',
  'if',
  'implicit',
  'in',
  'int',
  'interface',
  'internal',
  'is',
  'lock',
  'long',
  'namespace',
  'new',
  'null',
  'object',
  'operator',
  'out',
  'override',
  'params',
  'private',
  'protected',
  'public',
  'readonly',
  'ref',
  'return',
  'sbyte',
  'sealed',
  'short',
  'sizeof',
  'stackalloc',
  'static',
  'string',
  'struct',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'uint',
  'ulong',
  'unchecked',
  'unsafe',
  'ushort',
  'using',
  'virtual',
  'void',
  'volatile',
  'while',
]);

const RESERVED_WINDOWS_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;
const IDENTIFIER_START = /^[\p{L}\p{Nl}_]/u;
const IDENTIFIER = /^[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}]*$/u;
const INVALID_IDENTIFIER_CHAR = /[^\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}]/gu;

export function isCSharpKeyword(text: string): boolean {
  return CSHARP_KEYWORDS.has(text);
}

export function isValidIdentifier(text: string): boolean {
  return IDENTIFIER.test(text) && !CSHARP_KEYWORDS.has(text);
}

/** Turns an arbitrary string (folder name, project name) into a valid C# identifier. */
export function sanitizeIdentifier(raw: string): string {
  let result = raw.normalize('NFC').replace(INVALID_IDENTIFIER_CHAR, '_');
  if (result.length === 0) {
    return '_';
  }
  if (!IDENTIFIER_START.test(result)) {
    result = '_' + result;
  }
  if (CSHARP_KEYWORDS.has(result)) {
    result = '_' + result;
  }
  return result;
}

/** Sanitizes every segment of a dotted namespace, dropping empty segments. */
export function sanitizeNamespace(raw: string): string {
  return raw
    .split('.')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .map(sanitizeIdentifier)
    .join('.');
}

/** Appends folder segments to a root namespace, the same way Visual Studio does for new items. */
export function combineNamespace(rootNamespace: string, folderSegments: readonly string[]): string {
  const parts = [rootNamespace, ...folderSegments].flatMap((segment) => segment.split('.')).filter((segment) => segment.length > 0);
  return sanitizeNamespace(parts.join('.'));
}

export function isValidNamespace(text: string): boolean {
  return text.length > 0 && text.split('.').every(isValidIdentifier);
}

/** Validation message for a type name typed by the user, or `undefined` when it is valid. */
export function validateTypeName(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return 'Enter a name.';
  }
  if (CSHARP_KEYWORDS.has(trimmed)) {
    return `'${trimmed}' is a C# keyword.`;
  }
  if (!IDENTIFIER.test(trimmed)) {
    return `'${trimmed}' is not a valid C# identifier.`;
  }
  return undefined;
}

/** Validation message for a project name passed to `dotnet new -n`. */
export function validateProjectName(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return 'Enter a project name.';
  }
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(trimmed)) {
    return 'The name contains characters that are not allowed in file names.';
  }
  if (trimmed.startsWith('-')) {
    return 'The name cannot start with a hyphen.';
  }
  if (trimmed.startsWith('.') || trimmed.endsWith('.')) {
    return 'The name cannot start or end with a dot.';
  }
  if (RESERVED_WINDOWS_NAMES.test(trimmed)) {
    return `'${trimmed}' is a reserved file name on Windows.`;
  }
  const namespace = sanitizeNamespace(trimmed);
  if (!isValidNamespace(namespace)) {
    return 'The name cannot be turned into a valid C# namespace.';
  }
  return undefined;
}

/** `LoginView` → `LoginViewModel`, `MainWindow` → `MainWindowViewModel`. */
export function viewModelNameFor(viewName: string): string {
  return viewName.endsWith('View') ? `${viewName}Model` : `${viewName}ViewModel`;
}

/** Splits `My.App.Views.MainWindow` into namespace and type name. */
export function splitQualifiedName(qualified: string): { namespace: string; name: string } {
  const index = qualified.lastIndexOf('.');
  return index < 0 ? { namespace: '', name: qualified } : { namespace: qualified.slice(0, index), name: qualified.slice(index + 1) };
}
