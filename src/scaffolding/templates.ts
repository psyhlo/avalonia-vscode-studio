// Text templates for Avalonia items. Pure module (no `vscode` import).
// Templates follow the official Avalonia.Templates output for 11.x, with fallbacks for 0.10.

export type ItemKind = 'window' | 'userControl' | 'templatedControl' | 'resourceDictionary' | 'styles';

export interface ItemKindInfo {
  readonly kind: ItemKind;
  readonly label: string;
  readonly description: string;
  readonly defaultName: string;
  readonly supportsViewModel: boolean;
}

export const ITEM_KINDS: readonly ItemKindInfo[] = [
  { kind: 'window', label: 'Window', description: 'Window.axaml + Window.axaml.cs', defaultName: 'NewWindow', supportsViewModel: true },
  {
    kind: 'userControl',
    label: 'UserControl',
    description: 'UserControl.axaml + UserControl.axaml.cs',
    defaultName: 'NewView',
    supportsViewModel: true,
  },
  {
    kind: 'templatedControl',
    label: 'TemplatedControl',
    description: 'Control.axaml (ControlTheme) + Control.cs',
    defaultName: 'NewControl',
    supportsViewModel: false,
  },
  {
    kind: 'resourceDictionary',
    label: 'ResourceDictionary',
    description: 'Resource dictionary .axaml file',
    defaultName: 'Resources',
    supportsViewModel: false,
  },
  { kind: 'styles', label: 'Styles', description: 'Styles .axaml file', defaultName: 'Styles', supportsViewModel: false },
];

export function itemKindInfo(kind: ItemKind): ItemKindInfo {
  const info = ITEM_KINDS.find((candidate) => candidate.kind === kind);
  if (!info) {
    throw new Error(`Unknown item kind: ${kind}`);
  }
  return info;
}

export interface TypeRef {
  readonly name: string;
  readonly namespace?: string;
}

export interface ItemTemplateContext {
  readonly className: string;
  readonly namespace: string;
  /** Major Avalonia version of the target project (defaults to 11). */
  readonly avaloniaMajor?: number;
  readonly fileScopedNamespace: boolean;
  readonly viewModel?: TypeRef;
}

export interface GeneratedFile {
  readonly fileName: string;
  readonly content: string;
  readonly role: 'markup' | 'code';
}

/** How an item must be registered in `App.axaml` to take effect, if at all. */
export type AppRegistration = 'resourceInclude' | 'styleInclude';

const INDENT = '    ';
const XMLNS_AVALONIA = 'xmlns="https://github.com/avaloniaui"';
const XMLNS_X = 'xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"';
const XMLNS_D = 'xmlns:d="http://schemas.microsoft.com/expression/blend/2008"';
const XMLNS_MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';

/** Formats a root start tag with one attribute per line, aligned under the first attribute. */
function rootStartTag(tag: string, attributes: readonly string[]): string {
  const pad = ' '.repeat(tag.length + 2);
  return attributes.map((attr, index) => (index === 0 ? `<${tag} ${attr}` : `${pad}${attr}`)).join('\n') + '>';
}

function indent(text: string, levels = 1): string {
  const prefix = INDENT.repeat(levels);
  return text
    .split('\n')
    .map((line) => (line.length > 0 ? prefix + line : line))
    .join('\n');
}

function sortUsings(usings: readonly string[]): string[] {
  const unique = [...new Set(usings.filter((u) => u.length > 0))];
  const isSystem = (u: string) => u === 'System' || u.startsWith('System.');
  return unique.sort((a, b) => {
    if (isSystem(a) !== isSystem(b)) {
      return isSystem(a) ? -1 : 1;
    }
    return a.localeCompare(b);
  });
}

/** Assembles a C# file from usings, a namespace and a type body. */
export function csharpFile(usings: readonly string[], namespace: string, body: string, fileScoped: boolean): string {
  const usingLines = sortUsings(usings.filter((u) => u !== namespace)).map((u) => `using ${u};`);
  const header = usingLines.length > 0 ? usingLines.join('\n') + '\n\n' : '';
  if (!namespace) {
    return `${header}${body}\n`;
  }
  if (fileScoped) {
    return `${header}namespace ${namespace};\n\n${body}\n`;
  }
  return `${header}namespace ${namespace}\n{\n${indent(body)}\n}\n`;
}

function viewMarkup(rootTag: 'Window' | 'UserControl', ctx: ItemTemplateContext): string {
  const vm = ctx.viewModel;
  const attributes = [
    XMLNS_AVALONIA,
    XMLNS_X,
    XMLNS_D,
    XMLNS_MC,
    ...(vm ? [`xmlns:vm="using:${vm.namespace ?? ctx.namespace}"`] : []),
    'mc:Ignorable="d" d:DesignWidth="800" d:DesignHeight="450"',
    `x:Class="${qualified(ctx.namespace, ctx.className)}"`,
    ...(vm ? [`x:DataType="vm:${vm.name}"`] : []),
    ...(rootTag === 'Window' ? [`Title="${ctx.className}"`] : []),
  ];
  const body: string[] = [];
  if (vm) {
    body.push(
      '<Design.DataContext>',
      `${INDENT}<!-- This only sets the DataContext for the previewer in an IDE. -->`,
      `${INDENT}<vm:${vm.name} />`,
      '</Design.DataContext>',
      '',
    );
  }
  body.push('Welcome to Avalonia!');
  return `${rootStartTag(rootTag, attributes)}\n${indent(body.join('\n'))}\n</${rootTag}>\n`;
}

function qualified(namespace: string, name: string): string {
  return namespace ? `${namespace}.${name}` : name;
}

function viewCodeBehind(baseType: 'Window' | 'UserControl', ctx: ItemTemplateContext): string {
  const legacy = (ctx.avaloniaMajor ?? 11) < 11;
  const usings = legacy ? ['Avalonia', 'Avalonia.Controls', 'Avalonia.Markup.Xaml'] : ['Avalonia.Controls'];
  const members = [`public ${ctx.className}()`, '{', `${INDENT}InitializeComponent();`, '}'];
  if (legacy) {
    // Avalonia 0.10 has no XAML name generator, so InitializeComponent must be written by hand.
    members.push('', 'private void InitializeComponent()', '{', `${INDENT}AvaloniaXamlLoader.Load(this);`, '}');
  }
  const body = `public partial class ${ctx.className} : ${baseType}\n{\n${indent(members.join('\n'))}\n}`;
  return csharpFile(usings, ctx.namespace, body, ctx.fileScopedNamespace);
}

function templatedControlMarkup(ctx: ItemTemplateContext): string {
  const legacy = (ctx.avaloniaMajor ?? 11) < 11;
  const xmlnsControls = `xmlns:controls="using:${ctx.namespace}"`;
  if (legacy) {
    return [
      rootStartTag('Styles', [XMLNS_AVALONIA, XMLNS_X, xmlnsControls]),
      `${INDENT}<Design.PreviewWith>`,
      `${INDENT}${INDENT}<controls:${ctx.className} />`,
      `${INDENT}</Design.PreviewWith>`,
      '',
      `${INDENT}<Style Selector="controls|${ctx.className}">`,
      `${INDENT}${INDENT}<!-- Set Defaults -->`,
      `${INDENT}${INDENT}<Setter Property="Template">`,
      `${INDENT}${INDENT}${INDENT}<ControlTemplate>`,
      `${INDENT}${INDENT}${INDENT}${INDENT}<TextBlock Text="Templated Control" />`,
      `${INDENT}${INDENT}${INDENT}</ControlTemplate>`,
      `${INDENT}${INDENT}</Setter>`,
      `${INDENT}</Style>`,
      '</Styles>',
      '',
    ].join('\n');
  }
  return [
    rootStartTag('ResourceDictionary', [XMLNS_AVALONIA, XMLNS_X, xmlnsControls]),
    '',
    `${INDENT}<!--`,
    `${INDENT}${INDENT}Additional resources`,
    `${INDENT}${INDENT}Using Control Themes: https://docs.avaloniaui.net/docs/basics/user-interface/styling/control-themes`,
    `${INDENT}${INDENT}Using Theme Variants: https://docs.avaloniaui.net/docs/guides/styles-and-resources/how-to-use-theme-variants`,
    `${INDENT}-->`,
    '',
    `${INDENT}<Design.PreviewWith>`,
    `${INDENT}${INDENT}<StackPanel Width="400" Spacing="10">`,
    `${INDENT}${INDENT}${INDENT}<StackPanel Background="{DynamicResource SystemRegionBrush}">`,
    `${INDENT}${INDENT}${INDENT}${INDENT}<controls:${ctx.className} />`,
    `${INDENT}${INDENT}${INDENT}</StackPanel>`,
    `${INDENT}${INDENT}</StackPanel>`,
    `${INDENT}</Design.PreviewWith>`,
    '',
    `${INDENT}<ControlTheme x:Key="{x:Type controls:${ctx.className}}" TargetType="controls:${ctx.className}">`,
    `${INDENT}${INDENT}<Setter Property="Template">`,
    `${INDENT}${INDENT}${INDENT}<ControlTemplate>`,
    `${INDENT}${INDENT}${INDENT}${INDENT}<TextBlock Text="Templated Control" />`,
    `${INDENT}${INDENT}${INDENT}</ControlTemplate>`,
    `${INDENT}${INDENT}</Setter>`,
    `${INDENT}</ControlTheme>`,
    '</ResourceDictionary>',
    '',
  ].join('\n');
}

function templatedControlCode(ctx: ItemTemplateContext): string {
  const body = `public class ${ctx.className} : TemplatedControl\n{\n}`;
  return csharpFile(['Avalonia.Controls.Primitives'], ctx.namespace, body, ctx.fileScopedNamespace);
}

function resourceDictionaryMarkup(): string {
  return [
    rootStartTag('ResourceDictionary', [XMLNS_AVALONIA, XMLNS_X]),
    `${INDENT}<!-- Add Resources Here -->`,
    '</ResourceDictionary>',
    '',
  ].join('\n');
}

function stylesMarkup(): string {
  return [
    rootStartTag('Styles', [XMLNS_AVALONIA, XMLNS_X]),
    `${INDENT}<Design.PreviewWith>`,
    `${INDENT}${INDENT}<Border Padding="20">`,
    `${INDENT}${INDENT}${INDENT}<!-- Add Controls for Previewer Here -->`,
    `${INDENT}${INDENT}</Border>`,
    `${INDENT}</Design.PreviewWith>`,
    '',
    `${INDENT}<!-- Add Styles Here -->`,
    '</Styles>',
    '',
  ].join('\n');
}

/** Generates the files for a new item. The first file is the one to open in the editor. */
export function generateItem(kind: ItemKind, ctx: ItemTemplateContext): GeneratedFile[] {
  const name = ctx.className;
  switch (kind) {
    case 'window':
      return [
        { fileName: `${name}.axaml`, content: viewMarkup('Window', ctx), role: 'markup' },
        { fileName: `${name}.axaml.cs`, content: viewCodeBehind('Window', ctx), role: 'code' },
      ];
    case 'userControl':
      return [
        { fileName: `${name}.axaml`, content: viewMarkup('UserControl', ctx), role: 'markup' },
        { fileName: `${name}.axaml.cs`, content: viewCodeBehind('UserControl', ctx), role: 'code' },
      ];
    case 'templatedControl':
      return [
        { fileName: `${name}.cs`, content: templatedControlCode(ctx), role: 'code' },
        { fileName: `${name}.axaml`, content: templatedControlMarkup(ctx), role: 'markup' },
      ];
    case 'resourceDictionary':
      return [{ fileName: `${name}.axaml`, content: resourceDictionaryMarkup(), role: 'markup' }];
    case 'styles':
      return [{ fileName: `${name}.axaml`, content: stylesMarkup(), role: 'markup' }];
  }
}

export function appRegistrationFor(kind: ItemKind, avaloniaMajor = 11): AppRegistration | undefined {
  switch (kind) {
    case 'styles':
      return 'styleInclude';
    case 'resourceDictionary':
      return 'resourceInclude';
    case 'templatedControl':
      return avaloniaMajor < 11 ? 'styleInclude' : 'resourceInclude';
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// ViewModels

export type ViewModelStyle = 'communityToolkit' | 'reactiveUI' | 'plain';

export interface ViewModelTemplateContext {
  readonly className: string;
  readonly namespace: string;
  readonly fileScopedNamespace: boolean;
  readonly style: ViewModelStyle;
  /** Project-specific base class (e.g. the template's `ViewModelBase`). */
  readonly baseClass?: TypeRef;
  readonly nullable: boolean;
}

const LOAD_ASYNC_BODY = [
  'IsBusy = true;',
  'try',
  '{',
  `${INDENT}// TODO: load data`,
  `${INDENT}await Task.CompletedTask;`,
  '}',
  'finally',
  '{',
  `${INDENT}IsBusy = false;`,
  '}',
].join('\n');

export function generateViewModel(ctx: ViewModelTemplateContext): string {
  const usings: string[] = [];
  if (ctx.baseClass?.namespace) {
    usings.push(ctx.baseClass.namespace);
  }
  let declaration: string;
  let members: string;

  switch (ctx.style) {
    case 'communityToolkit': {
      usings.push('System.Threading.Tasks', 'CommunityToolkit.Mvvm.ComponentModel', 'CommunityToolkit.Mvvm.Input');
      declaration = `public partial class ${ctx.className} : ${ctx.baseClass?.name ?? 'ObservableObject'}`;
      members = [
        '[ObservableProperty]',
        'private bool _isBusy;',
        '',
        '[RelayCommand]',
        'private async Task LoadAsync()',
        '{',
        indent(LOAD_ASYNC_BODY),
        '}',
      ].join('\n');
      break;
    }
    case 'reactiveUI': {
      usings.push('System.Reactive', 'System.Threading.Tasks', 'ReactiveUI');
      declaration = `public class ${ctx.className} : ${ctx.baseClass?.name ?? 'ReactiveObject'}`;
      members = [
        'private bool _isBusy;',
        '',
        `public ${ctx.className}()`,
        '{',
        `${INDENT}LoadCommand = ReactiveCommand.CreateFromTask(LoadAsync);`,
        '}',
        '',
        'public bool IsBusy',
        '{',
        `${INDENT}get => _isBusy;`,
        `${INDENT}set => this.RaiseAndSetIfChanged(ref _isBusy, value);`,
        '}',
        '',
        'public ReactiveCommand<Unit, Unit> LoadCommand { get; }',
        '',
        'private async Task LoadAsync()',
        '{',
        indent(LOAD_ASYNC_BODY),
        '}',
      ].join('\n');
      break;
    }
    case 'plain': {
      if (ctx.baseClass) {
        declaration = `public class ${ctx.className} : ${ctx.baseClass.name}`;
        members = '';
        break;
      }
      const q = ctx.nullable ? '?' : '';
      usings.push('System.Collections.Generic', 'System.ComponentModel', 'System.Runtime.CompilerServices');
      declaration = `public class ${ctx.className} : INotifyPropertyChanged`;
      members = [
        'private bool _isBusy;',
        '',
        `public event PropertyChangedEventHandler${q} PropertyChanged;`,
        '',
        'public bool IsBusy',
        '{',
        `${INDENT}get => _isBusy;`,
        `${INDENT}set => SetField(ref _isBusy, value);`,
        '}',
        '',
        `protected bool SetField<T>(ref T field, T value, [CallerMemberName] string${q} propertyName = null)`,
        '{',
        `${INDENT}if (EqualityComparer<T>.Default.Equals(field, value))`,
        `${INDENT}{`,
        `${INDENT}${INDENT}return false;`,
        `${INDENT}}`,
        '',
        `${INDENT}field = value;`,
        `${INDENT}PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));`,
        `${INDENT}return true;`,
        '}',
      ].join('\n');
      break;
    }
  }

  const body = members ? `${declaration}\n{\n${indent(members)}\n}` : `${declaration}\n{\n}`;
  return csharpFile(usings, ctx.namespace, body, ctx.fileScopedNamespace);
}

// ---------------------------------------------------------------------------------------------
// Code-behind for an existing AXAML file

export interface CodeBehindContext {
  readonly className: string;
  readonly namespace: string;
  readonly baseType: TypeRef;
  readonly fileScopedNamespace: boolean;
  readonly avaloniaMajor?: number;
}

/** CLR namespaces of common root elements mapped from the default Avalonia XML namespace. */
const KNOWN_ROOT_NAMESPACES: Record<string, string> = {
  Application: 'Avalonia',
  Styles: 'Avalonia.Styling',
  TemplatedControl: 'Avalonia.Controls.Primitives',
};

export function defaultNamespaceForRootElement(localName: string): string {
  return KNOWN_ROOT_NAMESPACES[localName] ?? 'Avalonia.Controls';
}

export function generateCodeBehind(ctx: CodeBehindContext): string {
  const baseNamespace = ctx.baseType.namespace ?? defaultNamespaceForRootElement(ctx.baseType.name);
  const usings = [baseNamespace];
  let members: string;

  if (ctx.baseType.name === 'Application' && baseNamespace === 'Avalonia') {
    usings.push('Avalonia.Markup.Xaml');
    members = ['public override void Initialize()', '{', `${INDENT}AvaloniaXamlLoader.Load(this);`, '}'].join('\n');
  } else if ((ctx.avaloniaMajor ?? 11) < 11) {
    usings.push('Avalonia.Markup.Xaml');
    members = [
      `public ${ctx.className}()`,
      '{',
      `${INDENT}InitializeComponent();`,
      '}',
      '',
      'private void InitializeComponent()',
      '{',
      `${INDENT}AvaloniaXamlLoader.Load(this);`,
      '}',
    ].join('\n');
  } else {
    members = [`public ${ctx.className}()`, '{', `${INDENT}InitializeComponent();`, '}'].join('\n');
  }

  const body = `public partial class ${ctx.className} : ${ctx.baseType.name}\n{\n${indent(members)}\n}`;
  return csharpFile(usings, ctx.namespace, body, ctx.fileScopedNamespace);
}

/** Converts `\n` line endings to the requested end-of-line sequence. */
export function withEol(text: string, eol: string): string {
  return eol === '\n' ? text : text.replace(/\n/g, eol);
}
