import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findThemeDefinitions, isIncludedBy } from '../src/controls/controlAnalysis';
import { scanAxaml } from '../src/i18n/axamlExtractor';
import { renameDictionaryEntry } from '../src/i18n/axamlStrings';
import { scanCSharp } from '../src/i18n/csharpExtractor';
import { tokenizeCSharp } from '../src/i18n/csharpLexer';
import { parseCsv, toCsv } from '../src/i18n/csv';
import { isValidKey, sanitizeKey } from '../src/i18n/keys';
import { ensureUsing, findUsages } from '../src/i18n/refactor';
import { createResx, generateDesigner, renameResxEntry, setResxValue } from '../src/i18n/resx';
import { keepsPlaceholders, parseChatResponse, validateTranslationEndpoint } from '../src/i18n/translationPrompt';
import type { LocalizationTarget } from '../src/i18n/types';
import { selectorContext } from '../src/language/axamlContext';
import { formatColor, parseColor } from '../src/language/colors';
import { outlineCSharp } from '../src/language/csharpOutline';
import { geometryBounds } from '../src/language/geometry';
import { extractToUserControl, elementsForRange, wireViewModel } from '../src/language/refactorings';
import { decodeBson, encodeBson, type BsonDocument } from '../src/preview/bson';
import { applySandbox, controlsMentioned, isolatedControlXaml } from '../src/preview/DesignTimeSandbox';
import { MessageReader, readFrame } from '../src/preview/designerProtocol';
import { parseBuildErrors, xamlProjectPath } from '../src/preview/previewTargets';
import { transformForPreview } from '../src/preview/xamlTransforms';
import { ensureResxDesignerItems, makeDebugOnlyReference } from '../src/project/csprojEdit';
import { evaluateProject, expandProperties, parseMsBuildXml } from '../src/project/msbuild';
import { addResourceInclude } from '../src/scaffolding/appRegistration';
import { isValidIdentifier, validateProjectName } from '../src/util/naming';
import { missingPatterns } from '../src/workspace/nestingPatterns';
import { decodeXmlEntities, parseAxamlRoot } from '../src/xaml/xmlText';
import { escapeXmlAttribute, escapeXmlText, tokenizeXml } from '../src/xaml/xmlTokenizer';

const RESX_TARGET: LocalizationTarget = {
  format: 'resx',
  namespace: 'App.Lang',
  className: 'Strings',
  xmlnsPrefix: 'lang',
  localizerClass: 'Localizer',
};

describe('BSON hardening', () => {
  it('rejects truncated, oversized, and malformed payloads', () => {
    assert.throws(() => decodeBson(Buffer.alloc(2)), /truncated/i);
    assert.throws(() => decodeBson(Buffer.from([0x04, 0, 0, 0, 0])), /invalid.*length/i);
    assert.throws(() => decodeBson(Buffer.from([0x20, 0, 0, 0, 0])), /invalid.*length/i);
    // Missing trailing NUL terminator
    assert.throws(() => decodeBson(Buffer.from([0x05, 0, 0, 0, 0x01])), /terminator/i);
    // String with negative length
    const negString = Buffer.from([0x10, 0, 0, 0, 0x02, 0x61, 0x00, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0]);
    assert.throws(() => decodeBson(negString), /length/i);
    // String missing NUL terminator inside cstring key
    assert.throws(() => encodeBson({ 'a\0b': 1 }), /NUL/i);
  });

  it('prevents prototype pollution via __proto__ keys', () => {
    // Construct BSON document `{ "__proto__": { "polluted": true } }` manually
    const inner = encodeBson({ polluted: true });
    const key = Buffer.from('__proto__\0', 'utf8');
    const total = 4 + 1 + key.length + inner.length + 1;
    const buf = Buffer.alloc(total);
    buf.writeInt32LE(total, 0);
    buf[4] = 0x03; // embedded document
    key.copy(buf, 5);
    inner.copy(buf, 5 + key.length);
    buf[total - 1] = 0;

    const decoded = decodeBson(buf);
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);
    assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
    assert.equal(Object.prototype.hasOwnProperty.call(decoded, '__proto__'), true);
  });

  it('enforces maximum nesting depth', () => {
    let payload: BsonDocument = { leaf: 1 };
    for (let i = 0; i < 70; i++) {
      payload = { next: payload };
    }
    const encoded = encodeBson(payload);
    assert.throws(() => decodeBson(encoded), /nesting depth/i);
  });
});

describe('designer protocol hardening', () => {
  it('sanitizes negative frame dimensions and copies pixel data', () => {
    const neg = readFrame({ SequenceId: 1, Width: -10, Height: 10, Stride: -40, Data: Buffer.alloc(0) });
    assert.equal(neg.width, 0);
    assert.equal(neg.stride, 0);
    const source = Buffer.alloc(16, 0xaa);
    const ok = readFrame({ SequenceId: 2, Width: 2, Height: 2, Stride: 8, Data: source });
    source.fill(0x00);
    assert.equal(ok.data.length, 16);
    assert.equal(ok.data[0], 0xaa);
  });

  it('rejects oversized message frames above 128 MB', () => {
    const reader = new MessageReader();
    const header = Buffer.alloc(20);
    header.writeInt32LE(200 * 1024 * 1024, 0);
    assert.throws(() => reader.push(header), /Invalid designer message length/i);
  });
});

describe('translation endpoint & prompt hardening', () => {
  it('accepts HTTPS and localhost HTTP, rejects cleartext remote HTTP and non-HTTP schemes', () => {
    assert.equal(validateTranslationEndpoint('https://api.openai.com/v1/chat/completions'), undefined);
    assert.equal(validateTranslationEndpoint('http://localhost:11434/v1/chat/completions'), undefined);
    assert.equal(validateTranslationEndpoint('http://127.0.0.1:8080/v1/chat/completions'), undefined);
    assert.equal(validateTranslationEndpoint('http://[::1]:8080/v1/chat/completions'), undefined);
    assert.ok(validateTranslationEndpoint('http://example.com/v1/chat/completions'));
    assert.ok(validateTranslationEndpoint('http://169.254.169.254/latest/meta-data/'));
    assert.ok(validateTranslationEndpoint('file:///etc/passwd'));
    assert.ok(validateTranslationEndpoint('not-a-url'));
  });

  it('parses fenced JSON even when surrounding prose contains braces and guards prototype keys', () => {
    const body = {
      choices: [
        {
          message: {
            content: 'Note: keep {0} intact.\n```json\n{"Greeting": "Здравей {0}", "__proto__": "bad"}\n```\nDone {ok}.',
          },
        },
      ],
    };
    const parsed = parseChatResponse(body);
    assert.equal(parsed.Greeting, 'Здравей {0}');
    assert.equal(Object.getPrototypeOf(parsed), Object.prototype);
  });

  it('ignores escaped doubled braces when checking placeholders', () => {
    assert.ok(keepsPlaceholders('Use {{0}} for literal and {0} for arg', 'Ползвай {{0}} и {0}'));
    assert.ok(!keepsPlaceholders('Use {{0}} only', 'Use {0} instead'));
  });
});

describe('MSBuild hardening and CPM fixes', () => {
  it('evaluates properties from Directory.Packages.props (CPM + version variables)', () => {
    const packagesProps = parseMsBuildXml(`
      <Project>
        <PropertyGroup>
          <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
          <AvaloniaVersion>11.3.0</AvaloniaVersion>
        </PropertyGroup>
        <ItemGroup>
          <PackageVersion Include="Avalonia" Version="$(AvaloniaVersion)" />
        </ItemGroup>
      </Project>
    `);
    const csproj = parseMsBuildXml(`
      <Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>
        <ItemGroup><PackageReference Include="Avalonia" /></ItemGroup>
      </Project>
    `);
    const model = evaluateProject('MyApp', csproj, { packagesProps });
    assert.equal(model.usesCentralPackageManagement, true);
    assert.equal(model.avaloniaVersion, '11.3.0');
  });

  it('resolves self-appending TargetFrameworks across buildProps and csproj', () => {
    const buildProps = parseMsBuildXml('<Project><PropertyGroup><TargetFrameworks>net9.0</TargetFrameworks></PropertyGroup></Project>');
    const csproj = parseMsBuildXml(
      '<Project><PropertyGroup><TargetFrameworks>$(TargetFrameworks);net9.0-browser</TargetFrameworks></PropertyGroup></Project>',
    );
    const model = evaluateProject('MyApp', csproj, { buildProps });
    assert.deepEqual(model.targetFrameworks, ['net9.0', 'net9.0-browser']);
  });

  it('preserves version when a PackageReference Update follows Include', () => {
    const csproj = parseMsBuildXml(`
      <Project Sdk="Microsoft.NET.Sdk">
        <ItemGroup>
          <PackageReference Include="Avalonia" Version="11.2.0" />
          <PackageReference Update="Avalonia" Condition="'$(Configuration)' == 'Debug'" />
        </ItemGroup>
      </Project>
    `);
    const model = evaluateProject('MyApp', csproj);
    assert.equal(model.packages.get('avalonia')?.version, '11.2.0');
  });

  it('bounds billion-laughs property expansion to prevent DoS', () => {
    const props = new Map<string, string>([
      ['a', 'xxxxxxxxxx'],
      ['b', '$(a)$(a)$(a)$(a)$(a)$(a)$(a)$(a)$(a)$(a)'],
      ['c', '$(b)$(b)$(b)$(b)$(b)$(b)$(b)$(b)$(b)$(b)'],
      ['d', '$(c)$(c)$(c)$(c)$(c)$(c)$(c)$(c)$(c)$(c)'],
      ['e', '$(d)$(d)$(d)$(d)$(d)$(d)$(d)$(d)$(d)$(d)'],
    ]);
    const expanded = expandProperties('$(e)', (name) => props.get(name));
    assert.ok(expanded.length <= 16_384);
  });
});

describe('XML, XAML, App registration, and sandbox fixes', () => {
  it('strips illegal XML 1.0 control characters and escapes single quotes in attributes', () => {
    assert.equal(escapeXmlText('a\u0000b\u0008c\td\ne'), 'abc\td\ne');
    assert.equal(escapeXmlAttribute('it\'s "quoted"'), 'it&apos;s &quot;quoted&quot;');
  });

  it('handles unquoted attributes stopped by < and invalid Unicode code points in entities', () => {
    const tokens = tokenizeXml('<Button Content=abc><TextBlock/>');
    assert.equal(tokens[0].type, 'startTag');
    assert.equal(decodeXmlEntities('&#x110000;&#x41;'), '&#x110000;A');
    assert.equal(parseAxamlRoot('<Window xmlns="https://github.com/avaloniaui" Class="Foo"/>')?.xClass, undefined);
  });

  it('expands self-closing MergedDictionaries and detects XML-escaped duplicates', () => {
    const app = [
      '<Application xmlns="https://github.com/avaloniaui">',
      '  <Application.Resources>',
      '    <ResourceDictionary>',
      '      <ResourceDictionary.MergedDictionaries />',
      '    </ResourceDictionary>',
      '  </Application.Resources>',
      '</Application>',
    ].join('\n');
    const updated = addResourceInclude(app, 'Controls/A&B.axaml');
    assert.ok(updated && updated.changed);
    assert.match(updated.text, /<ResourceDictionary\.MergedDictionaries>\n/);
    assert.match(updated.text, /Source="Controls\/A&amp;B\.axaml"/);
    const second = addResourceInclude(updated.text, 'Controls/A&B.axaml');
    assert.ok(second && !second.changed);
  });

  it('handles single-quoted attributes in csprojEdit and escapes special characters', () => {
    const csproj =
      "<Project Sdk='Microsoft.NET.Sdk'><ItemGroup><PackageReference Include='Avalonia.Diagnostics' Version='11.2.0' /></ItemGroup></Project>";
    const updated = makeDebugOnlyReference(csproj, 'Avalonia.Diagnostics');
    assert.ok(updated && updated.includes('Condition='));
    const withResx = ensureResxDesignerItems('<Project Sdk="Microsoft.NET.Sdk"></Project>', 'Lang/A&B.resx');
    assert.ok(withResx && withResx.includes('A&amp;B.resx'));
  });

  it('keeps balanced tags when inspector and scope apply together in Styles', () => {
    const styles = [
      '<Styles xmlns="https://github.com/avaloniaui" xmlns:local="using:MyApp">',
      '  <Design.PreviewWith>',
      '    <local:Badge />',
      '  </Design.PreviewWith>',
      '</Styles>',
    ].join('\n');
    const out = applySandbox(styles, {
      highContrast: true,
      inspect: new Set(['MyApp.Badge']),
      wireframes: new Map(),
      includes: [],
    });
    assert.match(
      out,
      /<ThemeVariantScope[^>]*><ThemeVariantScope\.Styles>[\s\S]*<\/ThemeVariantScope\.Styles><Panel[^>]*><local:Badge \/>[\s\S]*<\/Panel><\/ThemeVariantScope>/,
    );
  });

  it('handles special characters in isolatedControlXaml, controlsMentioned, and transformForPreview', () => {
    const xaml = isolatedControlXaml({ name: 'Badge"><Evil', namespace: 'MyApp.Controls"bad', kind: 'templated' });
    assert.ok(xaml.includes('xmlns:local="using:MyApp.Controlsbad"'));
    assert.ok(xaml.includes('<local:BadgeEvil />'));
    assert.deepEqual(controlsMentioned('Could not create A+B control', ['A+B']), ['A+B']);
    const translated = transformForPreview('<TextBlock Text="{x:Static l:Strings$1.Hello}" />', {
      className: 'Strings$1',
      translate: (key) => (key === 'Hello' ? 'Hi' : undefined),
    });
    assert.ok(translated.includes('Text="Hi"'));
  });

  it('computes cross-platform designer project paths and preserves column in build error dedup', () => {
    assert.equal(xamlProjectPath('C:\\src\\XApp', 'C:\\src\\XApp\\Views\\MainView.axaml'), '/Views/MainView.axaml');
    const errors = parseBuildErrors('Main.cs(10,5): error CS1002: ; expected\nMain.cs(10,20): error CS1002: ; expected\n');
    assert.equal(errors.length, 2);
  });
});

describe('i18n, C# outline, language, and naming hardening', () => {
  it('avoids $-pattern injection in resx and AXAML dictionary renames', () => {
    let resx = setResxValue(createResx(), 'Old', 'Value');
    resx = renameResxEntry(resx, 'Old', 'Price$&1');
    assert.ok(resx.includes('name="Price$&amp;1"'));

    let dict =
      '<ResourceDictionary xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">\n  <x:String x:Key="Old">Value</x:String>\n</ResourceDictionary>\n';
    dict = renameDictionaryEntry(dict, 'Old', "Key$'1");
    assert.ok(dict.includes('x:Key="Key$&apos;1"'));
  });

  it('rejects C# keywords as resource keys and filters them from Designer.cs', () => {
    assert.equal(isValidKey('class'), false);
    assert.equal(isValidKey('default'), false);
    assert.equal(sanitizeKey('class'), '_class');
    const designer = generateDesigner({
      namespace: 'App',
      className: 'Strings',
      resourceName: 'App.Strings',
      entries: [
        { key: 'class', value: 'Keyword' },
        { key: 'Title', value: 'Hello' },
      ],
    });
    assert.ok(!designer.includes('static string class'));
    assert.ok(designer.includes('static string Title'));
  });

  it('neutralizes CSV spreadsheet formula injection on export', () => {
    const csv = toCsv([
      ['key', 'en'],
      ['Formula', '=CMD()'],
      ['Plus', '+1+1'],
      ['Normal', 'Hello'],
    ]);
    const rows = parseCsv(csv);
    assert.equal(rows[1][1], "'=CMD()");
    assert.equal(rows[2][1], "'+1+1");
    assert.equal(rows[3][1], 'Hello');
  });

  it('skips AXAML element text containing a leading comment and ignores commented usages', () => {
    const axaml = '<UserControl xmlns="https://github.com/avaloniaui"><Button><!-- keep -->Save</Button></UserControl>';
    assert.equal(scanAxaml(axaml).length, 0);

    const commentedCs = '// Strings.Hidden\n/* Strings.AlsoHidden */\nvar x = Strings.Visible; var url = "http://x";';
    assert.deepEqual(
      findUsages(commentedCs, 'csharp', RESX_TARGET).map((u) => u.key),
      ['Visible'],
    );
    const commentedAxaml = '<!-- {x:Static lang:Strings.Hidden} --><TextBlock Text="{x:Static lang:Strings.Visible}" />';
    assert.deepEqual(
      findUsages(commentedAxaml, 'axaml', RESX_TARGET).map((u) => u.key),
      ['Visible'],
    );
  });

  it('handles global using and comments inside C# interpolation holes and qualified throw exceptions', () => {
    const usingEdit = ensureUsing('global using System;\n\nnamespace App;\nclass C {}', 'App.Lang');
    assert.ok(usingEdit);
    assert.equal(usingEdit.start, 'global using System;\n'.length);

    const tokens = tokenizeCSharp('var s = $"Hi { /* } */ name }";');
    assert.equal(tokens.find((t) => t.kind === 'string')?.string?.holes.length, 1);

    const cs = 'void M() { throw new System.ComponentModel.DataAnnotations.ValidationException("Bad input"); }';
    assert.equal(scanCSharp(cs).candidates.length, 1);
  });

  it('outlines positional records without corrupting subsequent classes and strips generic args from base types', () => {
    const src = `
      namespace MyApp;
      public record Person(string Name);
      public class ViewModel : BaseViewModel<MyApp.Models.Item>
      {
        public string Title { get; set; } = "";
      }
    `;
    const classes = outlineCSharp(src);
    assert.equal(classes.length, 2);
    assert.equal(classes[0].name, 'Person');
    assert.equal(classes[0].members.length, 0);
    assert.equal(classes[1].name, 'ViewModel');
    assert.deepEqual(classes[1].baseTypes, ['BaseViewModel']);
    assert.equal(classes[1].members.length, 1);
    assert.equal(classes[1].members[0].name, 'Title');
  });

  it('handles truncated geometry paths, color prototype keys, and selector edge cases', () => {
    assert.equal(geometryBounds('M 10'), undefined);
    assert.ok(geometryBounds('M 0 0 A -10 -10 0 0 1 20 20'));
    assert.equal(parseColor('toString'), undefined);
    assert.equal(formatColor({ r: 255.2, g: 0.1, b: 0, a: 1 }, true), 'Red');
    assert.equal(selectorContext('Button.primary:pointer').kind, 'pseudo');
    assert.equal(findThemeDefinitions('<Styles xmlns:local="using:App"><Style Selector=":is(local|Badge)" /></Styles>').length, 1);
    assert.equal(
      isIncludedBy('<Application><!-- <ResourceInclude Source="Themes/Badge.axaml" /> --></Application>', 'Themes/Badge.axaml'),
      false,
    );
    assert.equal(isIncludedBy("<Application><ResourceInclude Source='Themes/Badge.axaml' /></Application>", 'Themes/Badge.axaml'), true);
  });

  it('handles wireViewModel with commented Design.DataContext and extractToUserControl with prefix collision', () => {
    const view =
      '<UserControl xmlns="https://github.com/avaloniaui" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" xmlns:c="using:Other">\n  <!-- <Design.DataContext /> -->\n  <Button Content="Hi" />\n</UserControl>';
    const wired = wireViewModel(view, { name: 'MainViewModel', namespace: 'MyApp.ViewModels' });
    assert.match(wired, /<Design\.DataContext>/);

    const sel = elementsForRange(view, view.indexOf('<Button'), view.indexOf('/>') + 2)!;
    const extracted = extractToUserControl(view, sel, { className: 'MyBtn', namespace: 'MyApp.Controls', prefix: 'c' });
    assert.ok(extracted.sourceText.includes('<c2:MyBtn />'));
    assert.ok(extracted.sourceText.includes('xmlns:c2="using:MyApp.Controls"'));
  });

  it('rejects leading hyphens, Windows reserved project names, and handles prototype keys in nestingPatterns', () => {
    assert.ok(validateProjectName('-bad'));
    assert.ok(validateProjectName('CON'));
    assert.ok(validateProjectName('nul.txt'));
    assert.equal(isValidIdentifier('ValidName'), true);
    assert.equal(Object.keys(missingPatterns({} as Record<string, string>, { toString: 'x' })).length, 1);
  });
});
