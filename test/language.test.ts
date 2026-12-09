import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { axamlContextAt, markupContext, selectorContext, selectorTargetType } from '../src/language/axamlContext';
import { classifyControl, findThemeDefinitions, insertControlEdits, isIncludedBy } from '../src/controls/controlAnalysis';
import { formatColor, parseColor } from '../src/language/colors';
import { outlineCSharp } from '../src/language/csharpOutline';
import { geometryBounds, geometryToSvg } from '../src/language/geometry';
import {
  canWrapWith,
  elementsForRange,
  extractToUserControl,
  WRAP_CONTAINERS,
  wireViewModel,
  wrapWith,
} from '../src/language/refactorings';
import { applyEdits } from '../src/xaml/xmlTokenizer';
import { AvaloniaSchema, type SchemaData } from '../src/language/schema';
import { fixture } from './helpers';

const schema = new AvaloniaSchema(JSON.parse(readFileSync(join(process.cwd(), 'data', 'avalonia-schema.json'), 'utf8')) as SchemaData);

/** Splits `text` at the `|` marker and returns the context there. */
function ctx(withCursor: string) {
  const offset = withCursor.indexOf('|');
  return axamlContextAt(withCursor.replace('|', ''), offset);
}

describe('schema (generated from Avalonia 12.1.4)', () => {
  it('knows which roots take a single control as content', () => {
    for (const name of ['UserControl', 'ContentPage', 'Border', 'ScrollViewer']) {
      assert.ok(schema.contentTakesAnyControl(name), name);
    }
    for (const name of ['TabbedPage', 'NavigationPage', 'CarouselPage', 'Grid', 'StackPanel', 'ItemsControl', 'Unknown']) {
      assert.ok(!schema.contentTakesAnyControl(name), name);
    }
  });

  it('resolves inherited, shared and attached members', () => {
    const button = schema.attributes('Button');
    assert.equal(button.get('Content')?.declaringType, 'ContentControl');
    assert.equal(button.get('HorizontalAlignment')?.type, 'HorizontalAlignment');
    assert.equal(button.get('Click')?.kind, 'event');
    assert.equal(schema.attributes('TextBlock').get('FontSize')?.kind, 'shared');
    assert.equal(schema.attribute('Button', 'Grid.Row')?.type, 'Int32');
    assert.equal(schema.attribute('Button', 'ToolTip.Tip')?.kind, 'attached');
    assert.ok(schema.attachedOwners().some((o) => o.name === 'Design'));
  });

  it('knows enums, pseudo-classes and creatable element types', () => {
    assert.deepEqual(schema.valuesFor('HorizontalAlignment'), ['Stretch', 'Left', 'Center', 'Right']);
    assert.deepEqual(schema.valuesFor('Boolean'), ['True', 'False']);
    assert.ok(schema.valuesFor('IBrush').includes('CornflowerBlue'));
    assert.ok(schema.pseudoClasses('Button').includes(':pressed'));
    assert.ok(schema.pseudoClasses('Button').includes(':pointerover'));
    const elements = new Set(schema.elementTypes().map((t) => t.name));
    for (const name of ['Button', 'Grid', 'DataGrid', 'ColorPicker', 'Setter', 'Style', 'StyleInclude']) {
      assert.ok(elements.has(name), name);
    }
    // Base types from unmapped namespaces exist for inheritance only.
    assert.ok(!elements.has('Interactive') && schema.type('Interactive') !== undefined);
  });
});

describe('AXAML cursor context', () => {
  it('detects element names with prefixes and parents', () => {
    const c = ctx('<Window><StackPanel><But|');
    assert.equal(c.kind, 'elementName');
    if (c.kind === 'elementName') {
      assert.equal(c.partial, 'But');
      assert.equal(c.parent?.local, 'StackPanel');
    }
    const p = ctx('<Window><local:Ca|');
    assert.ok(p.kind === 'elementName' && p.prefix === 'local' && p.partial === 'Ca');
  });

  it('detects attribute names, including on unfinished tags', () => {
    const c = ctx('<Window><Button Content="OK" Hor| ');
    assert.ok(c.kind === 'attributeName');
    if (c.kind === 'attributeName') {
      assert.equal(c.element.local, 'Button');
      assert.equal(c.partial, 'Hor');
      assert.deepEqual(c.existing, ['Content']);
    }
    const attached = ctx('<Grid><Button Grid.R|/></Grid>');
    assert.ok(attached.kind === 'attributeName' && attached.partial === 'Grid.R');
  });

  it('detects attribute values and markup extensions', () => {
    const plain = ctx('<Button HorizontalAlignment="Ce|"/>');
    assert.ok(
      plain.kind === 'attributeValue' && plain.attribute.name === 'HorizontalAlignment' && plain.valueBefore === 'Ce' && !plain.markup,
    );
    const binding = ctx('<TextBox Text="{Binding Gree|}"/>');
    assert.ok(binding.kind === 'attributeValue');
    assert.deepEqual(binding.kind === 'attributeValue' && binding.markup, { kind: 'bindingPath', extension: 'Binding', path: 'Gree' });
  });

  it('parses markup extension contexts', () => {
    assert.deepEqual(markupContext('{Bin'), { kind: 'extensionName', partial: 'Bin' });
    assert.deepEqual(markupContext('{StaticResource Acc'), { kind: 'resourceKey', extension: 'StaticResource', partial: 'Acc' });
    assert.deepEqual(markupContext('{CompiledBinding Path=User.Na'), {
      kind: 'bindingPath',
      extension: 'CompiledBinding',
      path: 'User.Na',
    });
    assert.deepEqual(markupContext('{Binding Name, Mode=Two'), {
      kind: 'namedArgument',
      extension: 'Binding',
      argument: 'Mode',
      partial: 'Two',
    });
    assert.deepEqual(markupContext('{x:Static lang:Strings.Ma'), { kind: 'staticMember', partial: 'lang:Strings.Ma' });
    assert.deepEqual(markupContext('{Binding Name, Converter={StaticResource Co'), {
      kind: 'resourceKey',
      extension: 'StaticResource',
      partial: 'Co',
    });
    assert.equal(markupContext('{}{literal'), undefined);
    assert.equal(markupContext('{Binding A}'), undefined);
  });

  it('parses style selectors', () => {
    assert.deepEqual(selectorContext('Button:poi'), { kind: 'pseudo', partial: 'poi', typeName: 'Button' });
    assert.deepEqual(selectorContext('Button.primary:'), { kind: 'pseudo', partial: '', typeName: 'Button' });
    assert.deepEqual(selectorContext('StackPanel > Bu'), { kind: 'type', partial: 'Bu' });
    assert.deepEqual(selectorContext('Button.'), { kind: 'class', partial: '' });
    assert.equal(selectorTargetType('Button.primary:pointerover /template/ ContentPresenter'), 'Button');
    assert.equal(selectorTargetType('StackPanel > TextBlock.title'), 'TextBlock');
  });

  it('ignores comments', () => {
    assert.equal(ctx('<Window><!-- <But| --></Window>').kind, 'none');
  });
});

describe('C# outline', () => {
  it('reads the real template ViewModel (partial [ObservableProperty] property)', () => {
    const [vm] = outlineCSharp(fixture('workspace', 'MvvmApp', 'ViewModels', 'MainViewModel.cs'));
    assert.equal(vm.name, 'MainViewModel');
    assert.equal(vm.namespace, 'MvvmApp.ViewModels');
    assert.deepEqual(vm.baseTypes, ['ViewModelBase']);
    assert.deepEqual(
      vm.members.map((m) => `${m.kind}:${m.name}:${m.type}`),
      ['property:Greeting:string'],
    );
  });

  it('reads fields, commands, methods, events and Avalonia properties', () => {
    const source = `
namespace App.Controls
{
    public partial class LoginViewModel : ObservableObject, IDisposable
    {
        [ObservableProperty] private string? _userName;
        [ObservableProperty]
        private ObservableCollection<Item> _items = new();
        public int Count { get; set; }
        public string Title => "x";
        private readonly ILogger _log;
        [RelayCommand] private async Task LoginAsync() { if (x) { var y = 1; } }
        public event EventHandler? Changed;
        public void Dispose() { }
        private void OnClick(object? sender, RoutedEventArgs e) { }
    }

    public class Badge : TemplatedControl
    {
        public static readonly StyledProperty<string> TextProperty = AvaloniaProperty.Register<Badge, string>(nameof(Text));
        public static readonly StyledProperty<int> CountProperty = AvaloniaProperty.Register<Badge, int>("Count");
    }
}`;
    const [vm, badge] = outlineCSharp(source);
    assert.equal(vm.namespace, 'App.Controls');
    assert.deepEqual(vm.baseTypes, ['ObservableObject', 'IDisposable']);
    assert.deepEqual(
      vm.members.filter((m) => m.kind !== 'field').map((m) => `${m.kind}:${m.name}`),
      [
        'property:UserName',
        'property:Items',
        'property:Count',
        'property:Title',
        'method:LoginAsync',
        'command:LoginCommand',
        'event:Changed',
        'method:Dispose',
        'method:OnClick',
      ],
    );
    assert.equal(vm.members.find((m) => m.name === 'Items')?.type, 'ObservableCollection<Item>');
    assert.equal(vm.members.find((m) => m.name === 'OnClick')?.parameters, 'object? sender, RoutedEventArgs e');
    assert.deepEqual(
      badge.members.filter((m) => m.kind === 'avaloniaProperty').map((m) => m.name),
      ['Text', 'Count'],
    );
  });
});

describe('colors', () => {
  it('parses Avalonia color formats (alpha first)', () => {
    assert.deepEqual(parseColor('#F00'), { a: 1, r: 255, g: 0, b: 0 });
    assert.deepEqual(parseColor('#80FF0000'), { a: 128 / 255, r: 255, g: 0, b: 0 });
    assert.deepEqual(parseColor('CornflowerBlue'), { a: 1, r: 100, g: 149, b: 237 });
    assert.equal(parseColor('Transparent')?.a, 0);
    assert.equal(parseColor('#12345'), undefined);
    assert.equal(parseColor('{DynamicResource Accent}'), undefined);
  });

  it('formats colors back', () => {
    assert.equal(formatColor({ r: 255, g: 0, b: 0, a: 1 }), '#FF0000');
    assert.equal(formatColor({ r: 255, g: 0, b: 0, a: 0.5 }), '#80FF0000');
    assert.equal(formatColor({ r: 100, g: 149, b: 237, a: 1 }, true), 'CornflowerBlue');
  });
});

describe('geometry preview', () => {
  it('computes bounds for absolute, relative and implicit commands', () => {
    assert.deepEqual(geometryBounds('M0,0 L10,0 L10,10 Z'), { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    assert.deepEqual(geometryBounds('M 5 5 l 10 0 0 10 h -10 z'), { minX: 5, minY: 5, maxX: 15, maxY: 15 });
    assert.deepEqual(geometryBounds('F1 M2,2 C2,8 8,8 8,2'), { minX: 2, minY: 2, maxX: 8, maxY: 8 });
  });

  it('builds an SVG that keeps the aspect ratio', () => {
    const preview = geometryToSvg('M0,0 L20,0 L20,10 Z', 96)!;
    assert.equal(preview.width, 96);
    assert.equal(preview.height, 48);
    assert.match(preview.svg, /<path d="M0,0 L20,0 L20,10 Z" [^>]*fill-rule="evenodd"/);
    assert.equal(geometryToSvg('{StaticResource Icon}'), undefined);
  });
});

describe('refactorings', () => {
  const view = [
    '<UserControl xmlns="https://github.com/avaloniaui"',
    '             xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"',
    '             xmlns:vm="using:App.ViewModels"',
    '             x:Class="App.Views.Main"',
    '             x:DataType="vm:MainViewModel">',
    '    <StackPanel>',
    '        <TextBlock Text="{Binding Title}" />',
    '        <Button Content="OK">',
    '            <Button.Flyout><Flyout /></Button.Flyout>',
    '        </Button>',
    '    </StackPanel>',
    '</UserControl>',
  ].join('\n');

  it('selects the element at the cursor or the siblings covered by a selection', () => {
    const atCursor = elementsForRange(view, view.indexOf('Text="'), view.indexOf('Text="'))!;
    assert.equal(atCursor.elements[0].tag.name, 'TextBlock');
    const both = elementsForRange(view, view.indexOf('<TextBlock') + 3, view.indexOf('</Button>') - 2)!;
    assert.deepEqual(
      both.elements.map((e) => e.tag.name),
      ['TextBlock', 'Button'],
    );
    assert.equal(elementsForRange(view, 2, 2), undefined, 'root is not wrappable');
    assert.equal(
      elementsForRange(view, view.indexOf('Button.Flyout') + 2, view.indexOf('Button.Flyout') + 2)?.elements[0].tag.name,
      'Button',
    );
  });

  it('wraps with a container keeping indentation', () => {
    const selection = elementsForRange(view, view.indexOf('<TextBlock') + 3, view.indexOf('</Button>') - 2)!;
    const border = WRAP_CONTAINERS.find((c) => c.name === 'Border')!;
    const grid = WRAP_CONTAINERS.find((c) => c.name === 'Grid')!;
    assert.equal(canWrapWith(selection, border), false);
    const result = applyEdits(view, [wrapWith(view, selection, grid)]);
    assert.ok(
      result.includes(
        [
          '    <StackPanel>',
          '        <Grid>',
          '            <TextBlock Text="{Binding Title}" />',
          '            <Button Content="OK">',
          '                <Button.Flyout><Flyout /></Button.Flyout>',
          '            </Button>',
          '        </Grid>',
          '    </StackPanel>',
        ].join('\n'),
      ),
      result,
    );
  });

  it('extracts a UserControl that keeps xmlns and x:DataType', () => {
    const selection = elementsForRange(view, view.indexOf('<TextBlock') + 3, view.indexOf('</Button>') - 2)!;
    const result = extractToUserControl(view, selection, { className: 'Header', namespace: 'App.Views.Parts', prefix: 'parts' });
    assert.match(result.sourceText, /<StackPanel>\n {8}<parts:Header \/>\n {4}<\/StackPanel>/);
    assert.match(result.sourceText, /xmlns:vm="using:App.ViewModels"\n {13}xmlns:parts="using:App.Views.Parts"/);
    assert.equal(
      result.controlXaml,
      [
        '<UserControl xmlns="https://github.com/avaloniaui"',
        '             xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"',
        '             xmlns:vm="using:App.ViewModels"',
        '             x:Class="App.Views.Parts.Header"',
        '             x:DataType="vm:MainViewModel">',
        '    <StackPanel>',
        '        <TextBlock Text="{Binding Title}" />',
        '        <Button Content="OK">',
        '            <Button.Flyout><Flyout /></Button.Flyout>',
        '        </Button>',
        '    </StackPanel>',
        '</UserControl>',
        '',
      ].join('\n'),
    );
  });

  it('wires a ViewModel into a view without one', () => {
    const plain =
      '<UserControl xmlns="https://github.com/avaloniaui"\n             xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"\n             x:Class="App.Views.Login">\n    <TextBlock />\n</UserControl>';
    const result = wireViewModel(plain, { name: 'LoginViewModel', namespace: 'App.ViewModels' });
    assert.match(result, /xmlns:vm="using:App.ViewModels"/);
    assert.match(
      result,
      /x:Class="App.Views.Login" x:DataType="vm:LoginViewModel">\n {4}<Design.DataContext>\n {8}<vm:LoginViewModel \/>\n {4}<\/Design.DataContext>\n\n {4}<TextBlock \/>/,
    );
    assert.equal(wireViewModel(result, { name: 'LoginViewModel', namespace: 'App.ViewModels' }), result, 'idempotent');
  });
});

describe('custom control analysis', () => {
  it('reads property kinds, value types, constructors and overrides', () => {
    const [badge] = outlineCSharp(`
namespace App.Controls;
public class Badge : TemplatedControl
{
    public static readonly StyledProperty<string?> TextProperty = AvaloniaProperty.Register<Badge, string?>(nameof(Text));
    public static readonly DirectProperty<Badge, int> CountProperty = AvaloniaProperty.RegisterDirect<Badge, int>(nameof(Count), o => o.Count);
    public static readonly AttachedProperty<bool> IsHotProperty = AvaloniaProperty.RegisterAttached<Badge, Control, bool>("IsHot");
    static Badge() { }
    public Badge(IService service) { }
    public override void Render(DrawingContext context) { }
    protected override void OnApplyTemplate(TemplateAppliedEventArgs e) { }
}`);
    const props = badge.members.filter((m) => m.kind === 'avaloniaProperty').map((m) => `${m.propertyKind}:${m.name}:${m.type}`);
    assert.deepEqual(props, ['styled:Text:string?', 'direct:Count:int', 'attached:IsHot:bool']);
    const ctors = badge.members
      .filter((m) => m.kind === 'constructor')
      .map((m) => `${m.isStatic ? 'static' : 'instance'}(${m.parameters})`);
    assert.deepEqual(ctors, ['static()', 'instance(IService service)']);
    assert.ok(badge.members.find((m) => m.name === 'Render')?.isOverride);
  });

  it('classifies controls by their Avalonia base chain', () => {
    const chain = (name: string) => schema.chain(name).map((c) => c.name);
    assert.equal(classifyControl(chain('UserControl')), 'user');
    assert.equal(classifyControl(chain('Window')), 'window');
    assert.equal(classifyControl(chain('TemplatedControl')), 'templated');
    assert.equal(classifyControl(chain('StackPanel')), 'panel');
    assert.equal(classifyControl(chain('ListBox')), 'items');
    assert.equal(classifyControl(chain('Control')), 'control');
    assert.equal(classifyControl(chain('SolidColorBrush')), undefined);
  });

  it('finds ControlThemes and Styles targeting project types', () => {
    const themes =
      findThemeDefinitions(`<ResourceDictionary xmlns="https://github.com/avaloniaui" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" xmlns:controls="using:App.Controls">
  <ControlTheme x:Key="{x:Type controls:Badge}" TargetType="controls:Badge" />
  <ControlTheme x:Key="Pill" TargetType="{x:Type controls:Badge}" />
  <Styles><Style Selector="controls|Gauge /template/ Border"/></Styles>
  <ControlTheme x:Key="{x:Type Button}" TargetType="Button" />
</ResourceDictionary>`);
    assert.deepEqual(
      themes.map((t) => `${t.kind}:${t.namespace}.${t.name}:${t.implicit}`),
      ['ControlTheme:App.Controls.Badge:true', 'ControlTheme:App.Controls.Badge:false', 'Style:App.Controls.Gauge:true'],
    );
  });

  it('detects App.axaml includes and inserts controls with an xmlns', () => {
    const app = fixture('mvvm', 'App.axaml').replace(
      '<FluentTheme />',
      '<FluentTheme />\n<StyleInclude Source="avares://MvvmApp/Themes/Generic.axaml" />',
    );
    assert.ok(isIncludedBy(app, 'Themes/Generic.axaml'));
    assert.ok(!isIncludedBy(app, 'Themes/Other.axaml'));
    const view = '<UserControl xmlns="https://github.com/avaloniaui"\n             x:Class="App.Views.Main">\n    \n</UserControl>';
    const { edits, prefix } = insertControlEdits(view, view.indexOf('    \n') + 4, { name: 'Badge', namespace: 'App.Controls' });
    assert.equal(prefix, 'local');
    assert.equal(
      applyEdits(view, edits),
      '<UserControl xmlns="https://github.com/avaloniaui"\n             xmlns:local="using:App.Controls"\n             x:Class="App.Views.Main">\n    <local:Badge />\n</UserControl>',
    );
  });
});
