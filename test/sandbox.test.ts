import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanAxaml } from '../src/i18n/axamlExtractor';
import { scanCSharp } from '../src/i18n/csharpExtractor';
import {
  applySandbox,
  controlsMentioned,
  elementFullName,
  isolatedControlXaml,
  usedTypes,
  wireframeXaml,
} from '../src/preview/DesignTimeSandbox';
import { tokenizeXml, type XmlStartTag } from '../src/xaml/xmlTokenizer';

const view = [
  '<UserControl xmlns="https://github.com/avaloniaui"',
  '             xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"',
  '             xmlns:local="using:App.Controls"',
  '             x:Class="App.Views.Dashboard">',
  '    <Grid RowDefinitions="Auto,*">',
  '        <local:Badge Text="New" HorizontalAlignment="Left" />',
  '        <local:ServiceCard Grid.Row="1" Width="220" Height="70" Margin="8" Value="{Binding Speed}">',
  '            <TextBlock Text="nested" />',
  '        </local:ServiceCard>',
  '    </Grid>',
  '</UserControl>',
].join('\n');

describe('design-time sandbox', () => {
  it('resolves project types used in a document', () => {
    assert.deepEqual([...usedTypes(view)].sort(), ['App.Controls.Badge', 'App.Controls.ServiceCard']);
    assert.equal(elementFullName('local:Badge', new Map([['local', 'clr-namespace:App.Controls;assembly=App']])), 'App.Controls.Badge');
    assert.equal(elementFullName('Grid.RowDefinitions', new Map()), undefined);
  });

  it('replaces broken controls with a wireframe that keeps their layout', () => {
    const result = applySandbox(view, { wireframes: new Map([['App.Controls.ServiceCard', 'needs constructor arguments']]) });
    assert.ok(!result.includes('<local:ServiceCard'), 'the element and its children are replaced');
    assert.ok(!result.includes('nested'));
    assert.match(result, /<Panel Grid\.Row="1" Width="220" Height="70" Margin="8" ToolTip\.Tip="[^"]*">/);
    assert.match(result, /StrokeDashArray="4,2"/);
    assert.match(result, /Text="&lt;local:ServiceCard \/&gt;"/);
    assert.match(result, /Text="220 × 70 · Margin 8"/);
    assert.match(result, /Text="Value=\{Binding Speed\}"/);
    assert.match(result, /Text="⚠ needs constructor arguments"/);
    assert.ok(result.includes('<local:Badge Text="New"'), 'healthy controls are untouched');
  });

  it('gives wireframes a minimum size when the control has none', () => {
    const tag = tokenizeXml('<local:Gauge Grid.Column="2" />')[0] as XmlStartTag;
    assert.match(wireframeXaml(tag, 'x'), /^<Panel Grid\.Column="2" MinWidth="60" MinHeight="28"/);
  });

  it("merges theme files and the Simple theme into the root's Styles", () => {
    const result = applySandbox(view, {
      includes: [
        { source: 'avares://App/Themes/Badge.axaml', kind: 'resources' },
        { source: 'avares://App/Themes/Extra.axaml', kind: 'styles' },
      ],
      simpleTheme: true,
    });
    assert.match(
      result,
      /x:Class="App\.Views\.Dashboard"><UserControl\.Styles><Styles><Styles\.Resources><ResourceDictionary><ResourceDictionary\.MergedDictionaries><ResourceInclude Source="avares:\/\/App\/Themes\/Badge\.axaml" \/><\/ResourceDictionary\.MergedDictionaries><\/ResourceDictionary><\/Styles\.Resources><SimpleTheme \/><StyleInclude Source="avares:\/\/App\/Themes\/Extra\.axaml" \/><\/Styles><\/UserControl\.Styles>\n {4}<Grid/,
    );
    assert.match(result, /<\/Grid>\n<\/UserControl>/);
  });

  it('applies the high-contrast palette through a local FluentTheme, for both variants', () => {
    const result = applySandbox(view, { highContrast: true });
    // A palette only works inside a FluentTheme: its brushes resolve colors within the theme.
    assert.match(
      result,
      /<UserControl\.Styles><Styles><FluentTheme><FluentTheme\.Palettes><ColorPaletteResources x:Key="Light" Accent="#FFFFFF00"[^>]*\/><ColorPaletteResources x:Key="Dark" Accent="#FFFFFF00"[^>]*\/><\/FluentTheme\.Palettes><\/FluentTheme><\/Styles><\/UserControl\.Styles>/,
    );
    assert.ok(!result.includes('Styles.Resources'));
    // xmlns may only be declared on the root: a document without the XAML namespace gets it there.
    const bare = applySandbox('<UserControl xmlns="https://github.com/avaloniaui" xmlns:x="urn:other"><Grid /></UserControl>', {
      highContrast: true,
    });
    assert.match(
      bare,
      /^<UserControl xmlns="https:\/\/github\.com\/avaloniaui" xmlns:x="urn:other" xmlns:x_="http:\/\/schemas\.microsoft\.com\/winfx\/2006\/xaml"><UserControl\.Styles>/,
    );
    assert.match(bare, /<ColorPaletteResources x_:Key="Light"/);
    assert.equal(bare.match(/xmlns/g)?.length, 3);
  });

  it('never wraps page containers and reuses an existing Styles element', () => {
    const tabbed =
      '<TabbedPage xmlns="https://github.com/avaloniaui" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">\n' +
      '  <TabbedPage.Styles>\n    <Style Selector="TextBlock" />\n  </TabbedPage.Styles>\n' +
      '  <ContentPage Header="A" />\n  <ContentPage Header="B" />\n</TabbedPage>';
    const result = applySandbox(tabbed, { simpleTheme: true });
    assert.match(result, /<TabbedPage\.Styles><Styles><SimpleTheme \/><\/Styles>\n {4}<Style Selector="TextBlock" \/>/);
    assert.match(result, /<\/TabbedPage\.Styles>\n {2}<ContentPage Header="A" \/>\n {2}<ContentPage Header="B" \/>\n<\/TabbedPage>$/);
    assert.ok(!result.includes('ThemeVariantScope'));
  });

  it('keeps the inspector wrapper after injected styles at the same offset', () => {
    const tight =
      '<UserControl xmlns="https://github.com/avaloniaui" xmlns:local="using:App.Controls"><local:Badge Text="x" /></UserControl>';
    const result = applySandbox(tight, { simpleTheme: true, inspect: new Set(['App.Controls.Badge']) });
    assert.match(result, /<UserControl[^>]*><UserControl\.Styles><Styles><SimpleTheme \/><\/Styles><\/UserControl\.Styles><Panel /);
  });

  it('outlines custom controls with the inspector, moving layout attributes to the wrapper', () => {
    const result = applySandbox(view, { inspect: new Set(['App.Controls.Badge']) });
    assert.match(
      result,
      /<Panel HorizontalAlignment="Left" ToolTip\.Tip="&lt;local:Badge&gt;&#10;Text=New&#10;HorizontalAlignment=Left"><local:Badge Text="New" \/><Rectangle IsHitTestVisible="False"/,
    );
    assert.match(result, /<TextBlock Text="Badge" FontSize="9" Foreground="White" \/><\/Border><\/Panel>/);
  });

  it('generates an isolated host for a C# control', () => {
    assert.equal(
      isolatedControlXaml({ name: 'Badge', namespace: 'App.Controls', kind: 'templated', stringProperties: ['Text'] }),
      '<Border xmlns="https://github.com/avaloniaui" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" xmlns:local="using:App.Controls" Padding="24"><local:Badge Text="Text" /></Border>',
    );
    assert.match(isolatedControlXaml({ name: 'Card', namespace: 'A', kind: 'content' }), /<local:Card>Content<\/local:Card>/);
  });

  it('finds the custom controls named in a designer error', () => {
    const error =
      'System.AggregateException: (Unable to find public constructor for type MvvmApp:MvvmApp.Controls.ServiceCard() Line 8, position 10.)';
    assert.deepEqual(controlsMentioned(error, ['MvvmApp.Controls.ServiceCard', 'MvvmApp.Controls.Badge']), [
      'MvvmApp.Controls.ServiceCard',
    ]);
    assert.deepEqual(controlsMentioned('Unable to resolve type BadgeExtra', ['App.Badge']), []);
  });
});

describe('i18n with custom controls and exclusion rules', () => {
  it('extracts string properties of custom controls in AXAML', () => {
    const found = scanAxaml(view, undefined, (element) => (element === 'local:Badge' ? ['Text'] : undefined)).map(
      (c) => `${c.element}.${c.property}=${c.value}`,
    );
    assert.deepEqual(found, ['Badge.Text=New', 'TextBlock.Text=nested']);
  });

  it('treats FormattedText and custom UI properties as UI text', () => {
    const source = `public class Gauge : Control {
      public override void Render(DrawingContext context) {
        var text = new FormattedText("Speed", CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, Typeface.Default, 12, Brushes.Black);
        badge.Caption = "Offline";
      }
    }`;
    const found = scanCSharp(source, { uiProperties: ['Caption'] }).candidates.map((c) => `${c.confidence}:${c.value}`);
    assert.deepEqual(found, ['high:Speed', 'high:Offline']);
  });

  it('honors user-defined ignored types and attributes', () => {
    const source = `public class Vm {
      [Required(ErrorMessage = "Name is required")]
      public string Name { get; set; }
      void M() { Telemetry.Track("User changed their name"); new AuditEntry("Profile updated by user"); Title = "Profile"; }
    }`;
    const without = scanCSharp(source).candidates.map((c) => c.value);
    assert.ok(without.includes('Name is required') && without.includes('User changed their name'));
    const found = scanCSharp(source, { ignoredTypes: ['Telemetry', 'AuditEntry'], ignoredAttributes: ['Required'] }).candidates.map(
      (c) => c.value,
    );
    assert.deepEqual(found, ['Profile']);
  });
});
