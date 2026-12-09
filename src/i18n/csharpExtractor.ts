// Context-aware detection of user-facing strings in C#. Uses the token stream around each literal
// (calls, assignments, attributes, statements) to separate UI text from logging, exceptions, keys,
// paths, SQL and other noise. Pure module (no `vscode` import).

import { decodeCSharpSegment, tokenizeCSharp, type Token } from './csharpLexer';
import { looksLikeNaturalLanguage, nonUiReason } from './textHeuristics';
import type { Confidence } from './types';

export interface CSharpCandidate {
  /** Range of the whole literal including prefixes and quotes. */
  readonly start: number;
  readonly end: number;
  /** Resource text. For interpolated strings, a composite format string (`Hello {0}`). */
  readonly value: string;
  /** Source text of interpolation expressions, in placeholder order. */
  readonly args: readonly string[];
  readonly confidence: Confidence;
  readonly reason: string;
  readonly className?: string;
  /** Member being assigned or the method receiving the argument (used for key generation). */
  readonly member?: string;
  /** Object whose member is assigned, e.g. `submitButton` in `submitButton.Content = "…"`. */
  readonly target?: string;
  /**
   * Set for attribute arguments (`[Required(ErrorMessage = "…")]`). Attribute arguments must be
   * constants, so they are rewritten to the resource-type/resource-name pair instead of a reference.
   */
  readonly attribute?: AttributeArgument;
}

export interface AttributeArgument {
  /** Attribute name without the `Attribute` suffix, e.g. `Required`, `Display`. */
  readonly name: string;
  /** Named argument, e.g. `ErrorMessage`, `Name`. */
  readonly argument: string;
  /** Start of the named argument (`ErrorMessage = "…"` is replaced as a whole). */
  readonly argumentStart: number;
  /** Offset of the attribute's `(`; arguments of the same attribute share it. */
  readonly attributeOpen: number;
  /** Offset of the attribute's `)`. */
  readonly attributeClose: number;
}

export interface CSharpExclusion {
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly reason: string;
}

export interface CSharpScanResult {
  readonly candidates: CSharpCandidate[];
  readonly excluded: CSharpExclusion[];
}

export interface CSharpScanOptions {
  /** Glob-like callee patterns whose arguments are never extracted (`Console.*`, `*.Log*`). */
  readonly ignoredInvocations?: readonly string[];
  /** Treat string fields/properties as UI-bound (file lives in a ViewModels folder). */
  readonly isViewModelFile?: boolean;
  /** Extra property names that hold UI text, e.g. string properties of custom controls. */
  readonly uiProperties?: readonly string[];
  /** Types whose methods/constructors never receive UI text (user exclusion rules), e.g. `AuditLog`. */
  readonly ignoredTypes?: readonly string[];
  /** Attributes whose arguments are never extracted, even ErrorMessage/Display (user exclusion rules). */
  readonly ignoredAttributes?: readonly string[];
}

export const DEFAULT_IGNORED_INVOCATIONS = ['Console.*', 'Debug.*', 'Trace.*', '*.Log*', 'Log.*', 'Logger.*', '_logger.*', 'logger.*'];

const UI_PROPERTIES = new Set([
  'Content',
  'Text',
  'Title',
  'Header',
  'Watermark',
  'PlaceholderText',
  'Tip',
  'ToolTip',
  'Description',
  'Label',
  'Message',
  'Caption',
  'Subtitle',
  'ErrorMessage',
  'StatusText',
  'PrimaryButtonText',
  'SecondaryButtonText',
  'CloseButtonText',
  'Hint',
  'Prompt',
  'DisplayName',
  'Placeholder',
  'Summary',
  'Body',
  'Footer',
  'Greeting',
]);
const UI_PROPERTY_SUFFIX =
  /(Text|Title|Header|Message|Label|Caption|Description|Tooltip|ToolTip|Watermark|Placeholder|Prompt|Hint|Greeting)$/;

const UI_METHODS = new Set([
  'Show',
  'ShowAsync',
  'ShowDialog',
  'ShowDialogAsync',
  'ShowWindowDialogAsync',
  'ShowMessage',
  'ShowMessageAsync',
  'ShowError',
  'ShowErrorAsync',
  'ShowWarning',
  'ShowWarningAsync',
  'ShowInfo',
  'ShowInfoAsync',
  'ShowNotification',
  'Notify',
  'Alert',
  'Confirm',
  'ConfirmAsync',
  'GetMessageBoxStandard',
  'GetMessageBoxCustom',
  'SetTip',
  'AddError',
  'ShowToast',
  'Toast',
]);
const UI_TYPES = new Set([
  'Notification',
  'ValidationResult',
  'DataValidationException',
  'ValidationException',
  'MessageBoxStandardParams',
  'FormattedText',
]);
const UI_EXCEPTIONS = new Set(['DataValidationException', 'ValidationException']);

const NON_UI_METHODS = new Set([
  'ContainsKey',
  'TryGetValue',
  'TryAdd',
  'GetValueOrDefault',
  'GetSection',
  'GetConnectionString',
  'GetEnvironmentVariable',
  'SetEnvironmentVariable',
  'Combine',
  'GetFullPath',
  'ReadAllText',
  'ReadAllTextAsync',
  'WriteAllText',
  'WriteAllTextAsync',
  'ReadAllLines',
  'AppendAllText',
  'Exists',
  'Open',
  'OpenRead',
  'OpenWrite',
  'Delete',
  'Move',
  'Copy',
  'CreateDirectory',
  'GetFiles',
  'GetDirectories',
  'EnumerateFiles',
  'GetType',
  'GetProperty',
  'GetMethod',
  'GetField',
  'GetEvent',
  'Parse',
  'ParseExact',
  'TryParse',
  'TryParseExact',
  'IsMatch',
  'Match',
  'Matches',
  'Split',
  'Equals',
  'StartsWith',
  'EndsWith',
  'Contains',
  'IndexOf',
  'LastIndexOf',
  'Replace',
  'Trim',
  'TrimStart',
  'TrimEnd',
  'ToString',
  'FindControl',
  'Find',
  'FindResource',
  'TryFindResource',
  'TryGetResource',
  'FindNameScope',
  'GetTemplateChild',
  'Register',
  'RegisterAttached',
  'RegisterDirect',
  'AddOwner',
  'OnPropertyChanged',
  'RaisePropertyChanged',
  'NotifyPropertyChanged',
  'SetProperty',
  'RaiseAndSetIfChanged',
  'GetAsync',
  'PostAsync',
  'PutAsync',
  'DeleteAsync',
  'GetStringAsync',
  'GetFromJsonAsync',
  'PostAsJsonAsync',
  'SendAsync',
  'ExecuteSqlRaw',
  'ExecuteSqlRawAsync',
  'FromSqlRaw',
  'Query',
  'QueryAsync',
  'Execute',
  'ExecuteAsync',
  'ExecuteScalar',
  'ExecuteNonQuery',
  'GetString',
  'GetInt32',
  'GetOrdinal',
  'SetValue',
  'GetValue',
  'Navigate',
  'NavigateTo',
  'Start',
  'Load',
  'LoadFrom',
  'GetManifestResourceStream',
  'Serialize',
  'Deserialize',
  'Subscribe',
  'Publish',
  'Send',
  'Invoke',
  'InvokeAsync',
  'Throw',
  'ThrowIfNull',
  'ThrowIfNullOrEmpty',
  'Assert',
  'Fail',
  'Equal',
  'Add',
  'Remove',
  'Set',
  'Toggle',
  'Push',
]);
/** `Add`/`Remove`/`Set` are only noise for these receivers (`Classes.Add("selected")`), not for `Items.Add("Text")`. */
const RECEIVER_SENSITIVE_METHODS = new Set(['Add', 'Remove', 'Set', 'Toggle', 'Push']);
const NON_UI_RECEIVER =
  /^(Classes|PseudoClasses|Styles|Headers|DefaultRequestHeaders|Parameters|Query|Args|Arguments|Environment|Properties|Metadata|Tags|Keys|Cache|Settings|Config|Configuration)$/;

const NON_UI_TYPES = new Set([
  'Uri',
  'Regex',
  'SqlCommand',
  'SqlConnection',
  'SqliteCommand',
  'SqliteConnection',
  'NpgsqlCommand',
  'FileInfo',
  'DirectoryInfo',
  'FileStream',
  'StreamReader',
  'StreamWriter',
  'CultureInfo',
  'Guid',
  'Version',
  'HttpRequestMessage',
  'ProcessStartInfo',
  'EventId',
  'ActivitySource',
  'Meter',
  'Bitmap',
  'WindowIcon',
  'FontFamily',
  'KeyGesture',
  'PropertyPath',
  'StringContent',
  'MediaTypeHeaderValue',
  'EventWaitHandle',
  'Mutex',
  'Semaphore',
  'XName',
  'XElement',
  'XAttribute',
  'JsonSerializerOptions',
  'Claim',
]);

const LOG_METHODS = new Set([
  'Log',
  'LogTrace',
  'LogDebug',
  'LogInformation',
  'LogWarning',
  'LogError',
  'LogCritical',
  'Verbose',
  'Debug',
  'Information',
  'Warning',
  'Error',
  'Fatal',
  'Info',
  'Warn',
  'Trace',
  'Write',
  'WriteLine',
  'BeginScope',
]);

const UI_ATTRIBUTE_NAMED_ARGS = new Set(['ErrorMessage']);
/** Attributes whose named arguments become resource names when `ResourceType` is set. */
const DISPLAY_ATTRIBUTES = new Set(['Display']);
const DISPLAY_NAMED_ARGS = new Set(['Name', 'ShortName', 'Description', 'Prompt', 'GroupName']);

const STATEMENT_KEYWORDS = new Set(['if', 'while', 'for', 'foreach', 'switch', 'using', 'lock', 'catch', 'return', 'when', 'fixed']);

function globToRegExp(pattern: string): RegExp {
  const collapsed = pattern.replace(/\*+/g, '*');
  const escaped = collapsed
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

/** `_userName` → `UserName`, `m_title` → `Title`. */
export function memberToPascal(name: string): string {
  const stripped = name.replace(/^(m_|s_|_+)/, '');
  return stripped.length > 0 ? stripped[0].toUpperCase() + stripped.slice(1) : name;
}

interface Analysis {
  readonly tokens: Token[];
  /** Index of the innermost `(`, `[` or `{` enclosing each token, or -1. */
  readonly enclosing: Int32Array;
  /** For each opener `[`: whether it starts an attribute list. */
  readonly attributeOpeners: Set<number>;
  /** Enclosing class/record/struct name for each token. */
  readonly classNames: (string | undefined)[];
}

function analyze(tokens: Token[]): Analysis {
  const enclosing = new Int32Array(tokens.length).fill(-1);
  const attributeOpeners = new Set<number>();
  const classNames: (string | undefined)[] = new Array(tokens.length);
  const brackets: number[] = [];
  const classStack: { name: string; braceIndex: number }[] = [];
  let pendingClass: string | undefined;
  const closesAttribute = new Set<number>();

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    enclosing[i] = brackets.length > 0 ? brackets[brackets.length - 1] : -1;
    classNames[i] = classStack.length > 0 ? classStack[classStack.length - 1].name : undefined;

    if (
      token.kind === 'identifier' &&
      (token.text === 'class' || token.text === 'record' || token.text === 'struct' || token.text === 'interface')
    ) {
      const next = tokens[i + 1];
      if (next?.kind === 'identifier' && next.text !== 'class' && next.text !== 'struct') {
        pendingClass = next.text;
      } else if (next?.kind === 'identifier' && tokens[i + 2]?.kind === 'identifier') {
        pendingClass = tokens[i + 2].text; // `record class Foo`
      }
    }
    if (token.kind !== 'punct') {
      continue;
    }
    switch (token.text) {
      case '(':
        brackets.push(i);
        break;
      case '[': {
        const prev = tokens[i - 1];
        if (!prev || prev.text === ';' || prev.text === '{' || prev.text === '}' || (prev.text === ']' && closesAttribute.has(i - 1))) {
          attributeOpeners.add(i);
        }
        brackets.push(i);
        break;
      }
      case '{':
        if (pendingClass) {
          classStack.push({ name: pendingClass, braceIndex: i });
          pendingClass = undefined;
        }
        brackets.push(i);
        break;
      case ')':
      case ']':
      case '}': {
        const expected = token.text === ')' ? '(' : token.text === ']' ? '[' : '{';
        let matchPos = brackets.length - 1;
        while (matchPos >= 0 && tokens[brackets[matchPos]].text !== expected) {
          matchPos--;
        }
        if (matchPos < 0) {
          break;
        }
        const opener = brackets[matchPos];
        for (let k = brackets.length - 1; k >= matchPos; k--) {
          const popped = brackets.pop()!;
          if (classStack.length > 0 && classStack[classStack.length - 1].braceIndex === popped) {
            classStack.pop();
          }
        }
        if (token.text === ']' && attributeOpeners.has(opener)) {
          closesAttribute.add(i);
        }
        break;
      }
      case ';':
        pendingClass = undefined;
        break;
    }
  }
  return { tokens, enclosing, attributeOpeners, classNames };
}

interface Callee {
  readonly segments: string[];
  readonly isConstructor: boolean;
}

/** Reads the invoked expression before an opening parenthesis: `_logger.LogInformation`, `new Foo<T>`, `nameof`. */
function calleeBefore(tokens: Token[], openIndex: number): Callee {
  let j = openIndex - 1;
  if (tokens[j]?.text === '>') {
    let depth = 0;
    for (; j >= 0; j--) {
      if (tokens[j].text === '>') {
        depth++;
      } else if (tokens[j].text === '<') {
        depth--;
        if (depth === 0) {
          j--;
          break;
        }
      }
    }
  }
  const segments: string[] = [];
  while (j >= 0 && tokens[j].kind === 'identifier') {
    segments.unshift(tokens[j].text);
    j--;
    if (tokens[j]?.text === '.' || tokens[j]?.text === '?.') {
      j--;
      continue;
    }
    break;
  }
  if (segments[0] === 'this' || segments[0] === 'base') {
    segments.shift();
  }
  return { segments, isConstructor: tokens[j]?.text === 'new' && segments.length > 0 };
}

function statementStart(tokens: Token[], index: number): number {
  let depth = 0;
  for (let j = index - 1; j >= 0; j--) {
    const text = tokens[j].kind === 'punct' ? tokens[j].text : '';
    if (text === ')' || text === ']') {
      depth++;
    } else if ((text === '(' || text === '[') && depth > 0) {
      depth--;
    } else if ((text === ';' || text === '{' || text === '}') && depth === 0) {
      return j + 1;
    }
  }
  return 0;
}

function buildValue(token: Token): { value: string; args: string[]; literalText: string } | undefined {
  const info = token.string!;
  if (!info.interpolated) {
    const value = decodeCSharpSegment(info.segments[0] ?? '', info.verbatim, false);
    return { value, args: [], literalText: value };
  }
  // Composite format: literal braces stay doubled (`{{`), holes become `{index[,alignment][:format]}`.
  let value = '';
  let literalText = '';
  const args: string[] = [];
  info.segments.forEach((segment, index) => {
    const decoded = decodeCSharpSegment(segment, info.verbatim, false);
    value += decoded;
    literalText += decoded.replace(/\{\{/g, '{').replace(/\}\}/g, '}') + ' ';
    const hole = info.holes[index];
    if (hole) {
      value += `{${index}${hole.suffix}}`;
    }
  });
  return { value, args, literalText: literalText.trim() };
}

/** Scans C# source and classifies every string literal as a UI candidate or excluded noise. */
export function scanCSharp(source: string, options: CSharpScanOptions = {}): CSharpScanResult {
  const tokens = tokenizeCSharp(source);
  const analysis = analyze(tokens);
  const ignored = (options.ignoredInvocations ?? DEFAULT_IGNORED_INVOCATIONS).map(globToRegExp);
  const candidates: CSharpCandidate[] = [];
  const excluded: CSharpExclusion[] = [];

  tokens.forEach((token, index) => {
    if (token.kind !== 'string' || !token.string) {
      return;
    }
    const built = token.string.raw || token.string.utf8 ? undefined : buildValue(token);
    if (!built) {
      excluded.push({ start: token.start, end: token.end, value: token.text, reason: 'raw or UTF-8 literal' });
      return;
    }
    if (token.string.interpolated) {
      built.args.push(...token.string.holes.map((hole) => source.slice(hole.exprStart, hole.exprEnd).trim()));
    }
    const result = classify(analysis, index, built.literalText, ignored, options);
    const className = analysis.classNames[index];
    if (result.kind === 'exclude') {
      excluded.push({ start: token.start, end: token.end, value: built.value, reason: result.reason });
      return;
    }
    candidates.push({
      start: token.start,
      end: token.end,
      value: built.value,
      args: built.args,
      confidence: result.confidence,
      reason: result.reason,
      className,
      member: result.member,
      target: result.target,
      attribute: result.attribute,
    });
  });

  return { candidates, excluded };
}

type Classification =
  | { kind: 'exclude'; reason: string }
  | { kind: 'include'; confidence: Confidence; reason: string; member?: string; target?: string; attribute?: AttributeArgument };

function matchingClose(tokens: Token[], openIndex: number): number {
  let depth = 0;
  for (let j = openIndex; j < tokens.length; j++) {
    if (tokens[j].text === '(') {
      depth++;
    } else if (tokens[j].text === ')') {
      depth--;
      if (depth === 0) {
        return j;
      }
    }
  }
  return -1;
}

function classify(
  analysis: Analysis,
  index: number,
  literalText: string,
  ignored: readonly RegExp[],
  options: CSharpScanOptions,
): Classification {
  const { tokens, enclosing, attributeOpeners } = analysis;
  const prev = tokens[index - 1];
  const prev2 = tokens[index - 2];
  const next = tokens[index + 1];
  const exclude = (reason: string): Classification => ({ kind: 'exclude', reason });
  const className = analysis.classNames[index];
  const isViewModel = options.isViewModelFile === true || (className?.endsWith('ViewModel') ?? false);

  /** Applies text heuristics; strong contexts accept single tokens such as "OK". */
  const include = (confidence: Confidence, reason: string, member?: string, target?: string): Classification => {
    const nonUi = nonUiReason(literalText);
    if (nonUi && !(nonUi === 'identifier' && confidence === 'high')) {
      return exclude(nonUi);
    }
    if (confidence === 'low' && !looksLikeNaturalLanguage(literalText, true)) {
      return exclude('not natural language');
    }
    // A single character ("D" as a search seed, "X" as a glyph) is offered but not preselected.
    if ([...literalText.trim()].length === 1) {
      confidence = 'low';
    }
    return { kind: 'include', confidence, reason, member, target };
  };

  if (prev?.text === 'case' || prev?.text === 'is' || (prev?.text === 'not' && prev2?.text === 'is')) {
    return exclude('pattern / switch label');
  }
  if (prev?.text === '==' || prev?.text === '!=' || next?.text === '==' || next?.text === '!=') {
    return exclude('comparison');
  }

  const start = statementStart(tokens, index);
  const statement = tokens.slice(start, index);
  if (statement.some((t) => t.text === 'const')) {
    return exclude('constant');
  }

  // Innermost enclosing bracket.
  const opener = enclosing[index];
  const openerToken = opener >= 0 ? tokens[opener] : undefined;

  if (openerToken?.text === '[' && !attributeOpeners.has(opener)) {
    return exclude('indexer / dictionary key');
  }
  if (openerToken?.text === '[' && attributeOpeners.has(opener)) {
    return exclude('attribute argument');
  }

  if (openerToken?.text === '(') {
    const outer = enclosing[opener];
    // Attribute arguments: [Required(ErrorMessage = "…")], [Display(Name = "…")]. Only arguments with a
    // resource-based counterpart (ErrorMessageResourceName, Display.ResourceType) can be localized.
    if (outer >= 0 && attributeOpeners.has(outer) && tokens[outer].text === '[') {
      const attributeName =
        calleeBefore(tokens, opener)
          .segments.pop()
          ?.replace(/Attribute$/, '') ?? '';
      if (options.ignoredAttributes?.some((a) => a.replace(/Attribute$/, '') === attributeName)) {
        return exclude(`ignored attribute [${attributeName}]`);
      }
      const named = prev?.text === '=' && prev2?.kind === 'identifier' ? prev2.text : undefined;
      const localizable =
        named !== undefined &&
        (UI_ATTRIBUTE_NAMED_ARGS.has(named) || (DISPLAY_ATTRIBUTES.has(attributeName) && DISPLAY_NAMED_ARGS.has(named)));
      if (!localizable) {
        return exclude('attribute argument');
      }
      const result = include('high', `[${attributeName}(${named} = …)]`, named, attributeName);
      if (result.kind === 'include') {
        const close = matchingClose(tokens, opener);
        result.attribute = {
          name: attributeName,
          argument: named,
          argumentStart: prev2!.start,
          attributeOpen: tokens[opener].start,
          attributeClose: close >= 0 ? tokens[close].start : tokens[index].end,
        };
      }
      return result;
    }

    const callee = calleeBefore(tokens, opener);
    const chain = callee.segments.join('.');
    const last = callee.segments[callee.segments.length - 1] ?? '';
    const receiver = callee.segments[callee.segments.length - 2] ?? '';
    const isDirectArgument = prev?.text === '(' || prev?.text === ',' || prev?.text === ':';

    if (last === 'nameof') {
      return exclude('nameof');
    }
    if (callee.isConstructor && last.endsWith('Exception') && !UI_EXCEPTIONS.has(last)) {
      return exclude('exception message');
    }
    if (chain && ignored.some((pattern) => pattern.test(chain))) {
      return exclude(`ignored invocation ${chain}`);
    }
    if (options.ignoredTypes?.length && callee.segments.some((segment) => options.ignoredTypes!.includes(segment))) {
      return exclude(`ignored type (${chain})`);
    }
    if (LOG_METHODS.has(last) && callee.segments.slice(0, -1).some((segment) => /log/i.test(segment))) {
      return exclude(`logging (${chain})`);
    }
    if (callee.isConstructor && NON_UI_TYPES.has(last)) {
      return exclude(`new ${last}(…)`);
    }
    if (!callee.isConstructor && NON_UI_METHODS.has(last) && isDirectArgument) {
      if (!RECEIVER_SENSITIVE_METHODS.has(last) || NON_UI_RECEIVER.test(receiver)) {
        return exclude(`argument of ${chain || last}`);
      }
    }
    if (isDirectArgument && (UI_METHODS.has(last) || (callee.isConstructor && UI_TYPES.has(last)))) {
      return include('high', `argument of ${callee.isConstructor ? 'new ' : ''}${chain || last}`, last, receiver || undefined);
    }
  }

  if (statement[0]?.text === 'throw') {
    let thrown: string | undefined;
    if (statement[1]?.text === 'new') {
      let k = 2;
      while (k < statement.length && statement[k].kind === 'identifier') {
        thrown = statement[k].text;
        if (statement[k + 1]?.text === '.' || statement[k + 1]?.text === '::') {
          k += 2;
          continue;
        }
        break;
      }
    }
    if (!thrown || !UI_EXCEPTIONS.has(thrown)) {
      return exclude('exception message');
    }
  }

  // Assignments and initializers: `x.Content = "…"`, `{ Title = "…" }`, `string _title = "…"`.
  if ((prev?.text === '=' || prev?.text === '??=') && prev2) {
    if (prev2.kind === 'identifier') {
      const member = prev2.text;
      const beforeMember = tokens[index - 3];
      const target = beforeMember?.text === '.' || beforeMember?.text === '?.' ? tokens[index - 4]?.text : undefined;
      if (UI_PROPERTIES.has(member) || UI_PROPERTY_SUFFIX.test(member) || options.uiProperties?.includes(member)) {
        return include('high', `assignment to ${member}`, member, target === 'this' ? undefined : target);
      }
      const declaredString =
        beforeMember?.text === 'string' ||
        beforeMember?.text === 'String' ||
        (beforeMember?.text === '?' && tokens[index - 4]?.text === 'string');
      if (declaredString) {
        const observable = hasAttributeBefore(tokens, start, 'ObservableProperty');
        if (observable || isViewModel) {
          return include('medium', observable ? '[ObservableProperty] field' : 'ViewModel field', memberToPascal(member));
        }
      }
      return include('low', `assignment to ${member}`, memberToPascal(member), target);
    }
    if (prev2.text === '}') {
      // Auto-property initializer: `public string Greeting { get; } = "…";`
      const property = propertyNameBeforeAccessors(tokens, index - 2);
      if (property) {
        if (UI_PROPERTIES.has(property) || UI_PROPERTY_SUFFIX.test(property) || isViewModel) {
          return include('medium', `property initializer ${property}`, property);
        }
        return include('low', `property initializer ${property}`, property);
      }
    }
  }

  if (prev?.text === '=>' && prev2?.kind === 'identifier' && /^\p{Lu}/u.test(prev2.text)) {
    const member = prev2.text;
    const confidence: Confidence = isViewModel || UI_PROPERTIES.has(member) || UI_PROPERTY_SUFFIX.test(member) ? 'medium' : 'low';
    return include(confidence, `expression-bodied ${member}`, member);
  }

  if (openerToken?.text === '(' && STATEMENT_KEYWORDS.has(tokens[opener - 1]?.text ?? '')) {
    return include('low', 'expression');
  }
  return include('low', 'string literal');
}

function hasAttributeBefore(tokens: Token[], statementStartIndex: number, attribute: string): boolean {
  // Statement start lands after the previous `;`/`{`/`}`; attributes are part of the statement tokens.
  for (let j = statementStartIndex; j < tokens.length && tokens[j].text !== '='; j++) {
    if (tokens[j].kind === 'identifier' && (tokens[j].text === attribute || tokens[j].text === `${attribute}Attribute`)) {
      return true;
    }
  }
  return false;
}

/** For `Name { get; set; } = "…"`, returns `Name` given the index of the closing `}`. */
function propertyNameBeforeAccessors(tokens: Token[], closeIndex: number): string | undefined {
  let depth = 0;
  for (let j = closeIndex; j >= 0; j--) {
    if (tokens[j].text === '}') {
      depth++;
    } else if (tokens[j].text === '{') {
      depth--;
      if (depth === 0) {
        const name = tokens[j - 1];
        return name?.kind === 'identifier' ? name.text : undefined;
      }
    }
  }
  return undefined;
}
