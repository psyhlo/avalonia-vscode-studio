import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanAxaml } from '../src/i18n/axamlExtractor';
import {
  createStringDictionary,
  parseStringDictionary,
  removeDictionaryEntry,
  renameDictionaryEntry,
  setDictionaryValue,
} from '../src/i18n/axamlStrings';
import { scanCSharp } from '../src/i18n/csharpExtractor';
import { parseCsv, toCsv } from '../src/i18n/csv';
import { cultureFromFileName, isValidCultureName } from '../src/i18n/cultures';
import { allocateKey, generateKey, textToKeyPart } from '../src/i18n/keys';
import { csharpReference, ensureUsing, ensureXmlns, findUsages, isExtractable, rewriteAxaml, rewriteCSharp } from '../src/i18n/refactor';
import { keepsPlaceholders, parseChatResponse } from '../src/i18n/translationPrompt';
import { ensureResxDesignerItems } from '../src/project/csprojEdit';
import { createResx, generateDesigner, parseDesigner, parseResx, removeResxEntry, renameResxEntry, setResxValue } from '../src/i18n/resx';
import type { LocalizationTarget } from '../src/i18n/types';
import { fixture } from './helpers';

const RESX: LocalizationTarget = {
  format: 'resx',
  namespace: 'MvvmApp.Lang',
  className: 'Strings',
  xmlnsPrefix: 'lang',
  localizerClass: 'Localizer',
};
const AXAML: LocalizationTarget = { ...RESX, format: 'axaml' };

describe('keys', () => {
  it('generates semantic keys from context', () => {
    assert.equal(
      generateKey({ view: 'MainWindow', element: 'SubmitButton', property: 'Content', text: 'Submit' }),
      'MainWindow_SubmitButton_Content',
    );
    assert.equal(
      generateKey({ view: 'LoginView', element: 'TextBox', property: 'Watermark', text: 'User name' }),
      'LoginView_TextBox_Watermark',
    );
    assert.equal(generateKey({ view: 'MainWindow', property: 'ToolTip.Tip', text: 'Hi' }), 'MainWindow_ToolTipTip');
    assert.equal(generateKey({ view: 'MainViewModel', text: 'Welcome to Avalonia!' }), 'MainViewModel_WelcomeToAvalonia');
    assert.equal(generateKey({ view: 'Main', text: 'Hello {0}' }, '{View}_{Text}'), 'Main_Hello');
    assert.equal(generateKey({ view: 'Über-View', element: 'naïve', property: 'Text', text: 'x' }), 'UberView_Naive_Text');
    assert.equal(textToKeyPart('Please enter your full name now'), 'PleaseEnterYourFull');
  });

  it('reuses keys with the same text and suffixes conflicting ones', () => {
    const taken = new Map([['Main_Title', 'Hello']]);
    assert.deepEqual(allocateKey('Main_Title', 'Hello', taken), { key: 'Main_Title', reused: true });
    assert.deepEqual(allocateKey('Main_Title', 'Other', taken), { key: 'Main_Title_2', reused: false });
    assert.deepEqual(allocateKey('Main_Title', 'Other', taken), { key: 'Main_Title_2', reused: true });
  });
});

describe('resx', () => {
  it('creates, adds, updates, renames and removes entries without touching the rest', () => {
    let text = createResx('\r\n');
    text = setResxValue(text, 'Greeting', 'Hello & <welcome>');
    text = setResxValue(text, 'Farewell', 'Bye');
    assert.match(
      text,
      / {2}<data name="Greeting" xml:space="preserve">\r\n {4}<value>Hello &amp; &lt;welcome&gt;<\/value>\r\n {2}<\/data>\r\n {2}<data name="Farewell"/,
    );
    assert.ok(!/(?<!\r)\n/.test(text), 'keeps CRLF');

    text = setResxValue(text, 'Greeting', 'Hi');
    let doc = parseResx(text);
    assert.deepEqual(
      doc.entries.map((e) => [e.key, e.value]),
      [
        ['Greeting', 'Hi'],
        ['Farewell', 'Bye'],
      ],
    );

    text = renameResxEntry(text, 'Farewell', 'Goodbye');
    text = removeResxEntry(text, 'Greeting');
    doc = parseResx(text);
    assert.deepEqual(
      doc.entries.map((e) => [e.key, e.value]),
      [['Goodbye', 'Bye']],
    );
    assert.ok(text.endsWith('  </data>\r\n</root>\r\n'));
  });

  it('reads comments and preserves non-string resources', () => {
    const text = `<root>
  <data name="Title" xml:space="preserve"><value>Main</value><comment>Window title</comment></data>
  <data name="Logo" type="System.Resources.ResXFileRef, System.Windows.Forms"><value>logo.png;System.Byte[]</value></data>
</root>`;
    const entries = parseResx(text).entries;
    assert.deepEqual(
      entries.map((e) => [e.key, e.comment, e.isString]),
      [
        ['Title', 'Window title', true],
        ['Logo', undefined, false],
      ],
    );
  });

  it('generates a strongly typed designer class and reads it back', () => {
    const designer = generateDesigner({
      namespace: 'MvvmApp.Lang',
      className: 'Strings',
      resourceName: 'MvvmApp.Lang.Strings',
      entries: [
        { key: 'Greeting', value: 'Hello <world>' },
        { key: 'bad key', value: 'x' },
        // `&#xD;&#xD;` in XAML: a bare CR must not end the doc comment.
        { key: 'Multiline', value: 'First.\r\rLorem\u2028ipsum' },
      ],
    });
    assert.match(designer, /similar to First\.\.\r?\n\s+\/\/\/ <\/summary>/);
    assert.ok(designer.split(/\r\n|\n/).every((line) => !/[\r\u2028]/.test(line)));
    assert.match(designer, /public class Strings \{/);
    assert.match(designer, /new global::System\.Resources\.ResourceManager\("MvvmApp\.Lang\.Strings", typeof\(Strings\)\.Assembly\)/);
    assert.match(designer, /public static string Greeting \{/);
    assert.match(designer, /similar to Hello &lt;world&gt;\./);
    assert.ok(!designer.includes('bad key'));
    assert.deepEqual(parseDesigner(designer), { namespace: 'MvvmApp.Lang', className: 'Strings', access: 'public' });
  });
});

describe('AXAML string dictionaries', () => {
  it('adds, updates, renames and removes x:String entries', () => {
    let text = createStringDictionary();
    text = setDictionaryValue(text, 'Greeting', 'Hello & welcome');
    text = setDictionaryValue(text, 'Spaced', '  padded  ');
    assert.ok(text.includes('    <x:String x:Key="Greeting">Hello &amp; welcome</x:String>\n'));
    assert.ok(text.includes('<x:String x:Key="Spaced" xml:space="preserve">  padded  </x:String>'));
    text = setDictionaryValue(text, 'Greeting', 'Hi');
    text = renameDictionaryEntry(text, 'Spaced', 'Padded');
    assert.deepEqual(
      parseStringDictionary(text).entries.map((e) => [e.key, e.value]),
      [
        ['Greeting', 'Hi'],
        ['Padded', '  padded  '],
      ],
    );
    text = removeDictionaryEntry(text, 'Greeting');
    assert.equal(
      text,
      '<ResourceDictionary xmlns="https://github.com/avaloniaui"\n                    xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">\n    <x:String x:Key="Padded" xml:space="preserve">  padded  </x:String>\n</ResourceDictionary>\n',
    );
  });

  it('reads sys:String entries written by hand', () => {
    const text =
      '<ResourceDictionary xmlns:sys="using:System" xmlns:x="x"><sys:String x:Key="A">One</sys:String><sys:String x:Key="Empty"/></ResourceDictionary>';
    assert.deepEqual(
      parseStringDictionary(text).entries.map((e) => [e.key, e.value]),
      [
        ['A', 'One'],
        ['Empty', ''],
      ],
    );
  });
});

describe('refactoring', () => {
  it('rewrites the real MainWindow for the resx format and declares the xmlns', () => {
    const text = fixture('mvvm', 'MainWindow.axaml');
    const items = scanAxaml(text).map((candidate) => ({ candidate, key: 'MainWindow_Title' }));
    const result = rewriteAxaml(text, items, RESX);
    assert.match(result, /Title="\{x:Static lang:Strings\.MainWindow_Title\}"/);
    assert.match(
      result,
      /xmlns:mc="http:\/\/schemas\.openxmlformats\.org\/markup-compatibility\/2006"\r?\n {8}xmlns:lang="using:MvvmApp\.Lang"/,
    );
  });

  it('moves element text into the content attribute', () => {
    const text = '<UserControl xmlns="https://github.com/avaloniaui">\n  <Button Name="Ok">\n    Sign in\n  </Button>\n</UserControl>';
    const [candidate] = scanAxaml(text);
    assert.equal(
      rewriteAxaml(text, [{ candidate, key: 'K' }], AXAML),
      '<UserControl xmlns="https://github.com/avaloniaui">\n  <Button Name="Ok" Content="{DynamicResource K}"></Button>\n</UserControl>',
    );
  });

  it('reuses an existing xmlns for the namespace and avoids prefix clashes', () => {
    const existing = '<Window xmlns:l="using:MvvmApp.Lang" Title="Hi"/>';
    assert.equal(ensureXmlns(existing, 'lang', 'MvvmApp.Lang').prefix, 'l');
    const clash = '<Window xmlns:lang="using:Other" Title="Hi"/>';
    const { prefix, edit } = ensureXmlns(clash, 'lang', 'MvvmApp.Lang');
    assert.equal(prefix, 'lang2');
    assert.equal(edit?.newText.trim(), 'xmlns:lang2="using:MvvmApp.Lang"');
  });

  it('rewrites C# with string.Format and adds the using', () => {
    const text =
      'using System;\n\nnamespace MvvmApp.Views;\n\npublic class V { void M() { StatusText = $"Hello {name}"; Title = "Main"; } }\n';
    const items = scanCSharp(text).candidates.map((candidate, i) => ({ candidate, key: `K${i}` }));
    assert.equal(
      rewriteCSharp(text, items, RESX),
      'using System;\nusing MvvmApp.Lang;\n\nnamespace MvvmApp.Views;\n\npublic class V { void M() { StatusText = string.Format(Strings.K0, name); Title = Strings.K1; } }\n',
    );
    assert.match(rewriteCSharp(text, items, AXAML), /Title = Localizer\.Get\("K1"\);/);
  });

  it('qualifies a class named Resources so it does not bind to Control.Resources', () => {
    assert.equal(csharpReference('Title', [], { ...RESX, className: 'Resources' }), 'global::MvvmApp.Lang.Resources.Title');
  });

  it('handles using placement edge cases', () => {
    assert.equal(ensureUsing('namespace MvvmApp.Lang.Sub;\nclass A {}', 'MvvmApp.Lang'), undefined);
    assert.equal(ensureUsing('using MvvmApp.Lang;\nclass A {}', 'MvvmApp.Lang'), undefined);
    assert.deepEqual(ensureUsing('namespace X;\nclass A {}', 'MvvmApp.Lang'), { start: 0, end: 0, newText: 'using MvvmApp.Lang;\n\n' });
  });

  it('finds usages in AXAML and C#', () => {
    const axaml = '<TextBlock Text="{x:Static lang:Strings.Greeting}" Tag="{DynamicResource Farewell}"/>';
    assert.deepEqual(
      findUsages(axaml, 'axaml', RESX).map((u) => [u.key, axaml.slice(u.start, u.end)]),
      [
        ['Greeting', 'Greeting'],
        ['Farewell', 'Farewell'],
      ],
    );
    const cs = 'var a = Strings.Greeting; var b = Localizer.Get("Farewell"); var c = Strings.ResourceManager.GetString("Other");';
    assert.deepEqual(
      findUsages(cs, 'csharp', RESX).map((u) => u.key),
      ['Greeting', 'ResourceManager', 'Farewell', 'Other'],
    );
  });
});

describe('csv and cultures', () => {
  it('round-trips quoted fields', () => {
    const rows = [
      ['key', 'en', 'bg-BG'],
      ['A', 'Hello, "world"', 'Здравей\nсвят'],
      ['B', ' padded', ''],
    ];
    assert.deepEqual(parseCsv(toCsv(rows)), rows);
  });

  it('validates culture names and parses them from file names', () => {
    for (const name of ['bg', 'bg-BG', 'sr-Latn-RS', 'zh-Hans', 'es-419']) {
      assert.ok(isValidCultureName(name), name);
    }
    for (const name of ['BG', 'bg_BG', 'english', 'Designer']) {
      assert.ok(!isValidCultureName(name), name);
    }
    assert.equal(cultureFromFileName('Strings.resx', 'Strings', 'resx'), '');
    assert.equal(cultureFromFileName('Strings.bg-BG.resx', 'Strings', 'resx'), 'bg-BG');
    assert.equal(cultureFromFileName('Strings.Designer.cs', 'Strings', 'resx'), undefined);
    assert.equal(cultureFromFileName('Other.resx', 'Strings', 'resx'), undefined);
  });
});

describe('auto-translate validation', () => {
  it('accepts translations only when placeholders survive', () => {
    assert.ok(keepsPlaceholders('Hello {0}, {1:N2} left', 'Здравей {0}, остават {1:N2}'));
    assert.ok(!keepsPlaceholders('Hello {0}', 'Здравей'));
    assert.ok(!keepsPlaceholders('{0:N2}', '{0}'));
  });

  it('parses JSON wrapped in prose or code fences', () => {
    const body = { choices: [{ message: { content: 'Here you go:\n```json\n{"A": "Б", "B": 3}\n```' } }] };
    assert.deepEqual(parseChatResponse(body), { A: 'Б' });
    assert.throws(() => parseChatResponse({ choices: [] }));
  });
});

describe('csproj resx registration', () => {
  it('adds generator items once', () => {
    const csproj =
      '<Project Sdk="Microsoft.NET.Sdk">\r\n  <PropertyGroup>\r\n    <TargetFramework>net10.0</TargetFramework>\r\n  </PropertyGroup>\r\n</Project>\r\n';
    const updated = ensureResxDesignerItems(csproj, 'Lang/Strings.resx')!;
    assert.match(updated, /<EmbeddedResource Update="Lang\\Strings\.resx">\r\n {6}<Generator>PublicResXFileCodeGenerator<\/Generator>/);
    assert.match(updated, /<Compile Update="Lang\\Strings\.Designer\.cs">/);
    assert.match(updated, /<DependentUpon>Strings\.resx<\/DependentUpon>/);
    assert.equal(ensureResxDesignerItems(updated, 'Lang/Strings.resx'), updated);
    assert.ok(updated.endsWith('  </ItemGroup>\r\n</Project>\r\n'));
  });
});

describe('attribute arguments', () => {
  const source = [
    'public class Person',
    '{',
    '    [Required(ErrorMessage = "Name is required")]',
    '    [Display(Name = "Full name", Prompt = "Enter your name")]',
    '    public string Name { get; set; }',
    '}',
  ].join('\n');

  it('uses resource type/name pairs for resx', () => {
    const items = scanCSharp(source).candidates.map((candidate, i) => ({ candidate, key: `K${i}` }));
    const result = rewriteCSharp(source, items, RESX);
    assert.match(result, /\[Required\(ErrorMessageResourceType = typeof\(Strings\), ErrorMessageResourceName = nameof\(Strings\.K0\)\)\]/);
    assert.match(result, /\[Display\(Name = nameof\(Strings\.K1\), Prompt = nameof\(Strings\.K2\), ResourceType = typeof\(Strings\)\)\]/);
  });

  it('cannot be localized with AXAML dictionaries', () => {
    const items = scanCSharp(source).candidates.map((candidate) => ({ candidate, key: 'K' }));
    assert.ok(items.every(({ candidate }) => !isExtractable(candidate, 'axaml')));
    assert.equal(rewriteCSharp(source, items, AXAML), source);
  });
});
