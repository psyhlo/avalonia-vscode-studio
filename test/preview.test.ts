import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeBson, encodeBson, Int32, Int64 } from '../src/preview/bson';
import { encodeMessage, guidToBytes, MessageReader, readFrame, readXamlResult, updateXaml } from '../src/preview/designerProtocol';
import {
  desktopFramework,
  parseBuildErrors,
  previewHosts,
  referencesProject,
  xamlProjectPath,
  type ProjectRef,
} from '../src/preview/previewTargets';
import { remap, shadowCopy, shadowDirectoryFor } from '../src/preview/shadowCopy';
import { transformForPreview } from '../src/preview/xamlTransforms';
import { fixture } from './helpers';

describe('BSON', () => {
  it('round-trips the value types used by the designer protocol', () => {
    const encoded = encodeBson({
      s: 'héllo',
      d: 1.5,
      i: new Int32(7),
      l: new Int64(1234567890123),
      b: true,
      n: null,
      a: [new Int32(1), new Int32(2)],
      o: { x: 'y' },
    });
    assert.deepEqual(decodeBson(encoded), { s: 'héllo', d: 1.5, i: 7, l: 1234567890123, b: true, n: null, a: [1, 2], o: { x: 'y' } });
  });

  it('reads Metsys "old binary" (subtype 2) payloads without the inner length prefix', () => {
    // { Data: <binary subtype 2: int32 inner length + bytes> }
    const payload = Buffer.from([1, 2, 3]);
    const inner = Buffer.concat([Buffer.from([3, 0, 0, 0]), payload]);
    const element = Buffer.concat([Buffer.from([0x05]), Buffer.from('Data\0'), Buffer.from([inner.length, 0, 0, 0, 0x02]), inner]);
    const length = Buffer.alloc(4);
    length.writeInt32LE(element.length + 5);
    const document = Buffer.concat([length, element, Buffer.from([0])]);
    assert.deepEqual([...(decodeBson(document).Data as Uint8Array)], [1, 2, 3]);
  });
});

describe('designer protocol', () => {
  it('uses the .NET Guid byte layout observed on the wire', () => {
    // StartDesignerSessionMessage as sent by Avalonia.Designer.HostApp 12.1.4.
    assert.equal(guidToBytes('854887CF-2694-4EB6-B499-7461B6FB96C7').toString('hex'), 'cf8748859426b64eb4997461b6fb96c7');
  });

  it('frames messages and reassembles them from arbitrary chunks', () => {
    const one = updateXaml('<Window/>', 'C:/app/App.dll', '/MainWindow.axaml');
    const two = encodeMessage('updateXamlResult', {
      Error: 'Boom',
      Exception: { ExceptionType: 'XamlX.XamlParseException', Message: 'Boom', LineNumber: new Int32(3), LinePosition: new Int32(9) },
    });
    const stream = Buffer.concat([one, two]);
    const reader = new MessageReader();
    const messages = [];
    for (let i = 0; i < stream.length; i += 7) {
      messages.push(...reader.push(stream.subarray(i, i + 7)));
    }
    assert.deepEqual(
      messages.map((m) => m.name),
      ['updateXaml', 'updateXamlResult'],
    );
    assert.equal(messages[0].body.Xaml, '<Window/>');
    assert.deepEqual(readXamlResult(messages[1].body), {
      error: 'Boom',
      exceptionType: 'XamlX.XamlParseException',
      message: 'Boom',
      line: 3,
      column: 9,
    });
  });

  it('reads frames', () => {
    const frame = readFrame({ SequenceId: 4, Format: 1, Width: 2, Height: 1, Stride: 8, DpiX: 192, Data: new Uint8Array(8) });
    assert.deepEqual(
      { ...frame, data: frame.data.length },
      { sequenceId: 4, format: 1, width: 2, height: 1, stride: 8, dpiX: 192, data: 8 },
    );
  });
});

describe('preview XAML transforms', () => {
  const window = fixture('mvvm', 'MainWindow.axaml');

  it('forces the device size, replacing the design size', () => {
    const result = transformForPreview(window, { size: { width: 390, height: 844 } });
    assert.ok(!/d:DesignWidth|d:DesignHeight/.test(result));
    assert.match(result, /Title="MvvmApp" Design\.Width="390" Design\.Height="844">/);
    assert.match(result, /mc:Ignorable="d"\r?\n/);
  });

  it('sets the theme on Window roots and wraps the content of other roots', () => {
    assert.match(transformForPreview(window, { theme: 'Dark' }), /Title="MvvmApp" RequestedThemeVariant="Dark">/);
    assert.match(
      transformForPreview('<Window RequestedThemeVariant="Light"/>', { theme: 'Dark' }),
      /^<Window RequestedThemeVariant="Dark"\/>$/,
    );

    const view =
      '<UserControl xmlns="https://github.com/avaloniaui">\n  <UserControl.Resources/>\n  <StackPanel><TextBlock Text="Hi"/></StackPanel>\n</UserControl>';
    assert.equal(
      transformForPreview(view, { theme: 'Dark' }),
      '<UserControl xmlns="https://github.com/avaloniaui">\n  <UserControl.Resources/>\n  <ThemeVariantScope RequestedThemeVariant="Dark"><Panel Background="{DynamicResource SystemRegionBrush}"><StackPanel><TextBlock Text="Hi"/></StackPanel></Panel></ThemeVariantScope>\n</UserControl>',
    );
    assert.equal(transformForPreview(view, { theme: 'Default' }), view);
  });

  it('moves attribute content into a themed ContentControl', () => {
    const view = '<UserControl xmlns="https://github.com/avaloniaui" Content="{x:Static lang:Strings.Hi}"></UserControl>';
    assert.equal(
      transformForPreview(view, { theme: 'Light' }),
      '<UserControl xmlns="https://github.com/avaloniaui"><ThemeVariantScope RequestedThemeVariant="Light"><Panel Background="{DynamicResource SystemRegionBrush}"><ContentControl Content="{x:Static lang:Strings.Hi}"/></Panel></ThemeVariantScope></UserControl>',
    );
  });

  it('applies the theme inside Design.PreviewWith of styles', () => {
    const styles =
      '<Styles xmlns="https://github.com/avaloniaui"><Design.PreviewWith><Border Padding="20"/></Design.PreviewWith><Style Selector="Button"/></Styles>';
    assert.match(
      transformForPreview(styles, { theme: 'Dark' }),
      /<Design\.PreviewWith><ThemeVariantScope RequestedThemeVariant="Dark"><Panel [^>]+><Border Padding="20"\/><\/Panel><\/ThemeVariantScope><\/Design\.PreviewWith>/,
    );
  });

  it('leaves roots whose content is not a single control unwrapped', () => {
    const tabbed = '<TabbedPage xmlns="https://github.com/avaloniaui"><ContentPage Header="A"/><ContentPage Header="B"/></TabbedPage>';
    assert.equal(transformForPreview(tabbed, { theme: 'Dark', wrapContent: false }), tabbed);
  });

  it('substitutes resource references with translations for the culture preview', () => {
    const xaml =
      '<StackPanel><TextBlock Text="{x:Static lang:Strings.Greeting}"/><TextBlock Text="{DynamicResource Farewell}"/><Border Background="{DynamicResource Accent}"/><TextBlock Text="{x:Static lang:Strings.Brace}"/></StackPanel>';
    const translations = new Map([
      ['Greeting', 'Здравей & добре дошъл'],
      ['Farewell', 'Довиждане'],
      ['Brace', '{curly}'],
    ]);
    const result = transformForPreview(xaml, { translate: (key) => translations.get(key), className: 'Strings' });
    assert.equal(
      result,
      '<StackPanel><TextBlock Text="Здравей &amp; добре дошъл"/><TextBlock Text="Довиждане"/><Border Background="{DynamicResource Accent}"/><TextBlock Text="{}{curly}"/></StackPanel>',
    );
  });

  it('combines translation with theme moves without overlapping edits', () => {
    const view = '<UserControl Content="{x:Static lang:Strings.Hi}"/>';
    const result = transformForPreview(view, {
      theme: 'Dark',
      size: { width: 300, height: 100 },
      translate: () => 'Здрасти',
      className: 'Strings',
    });
    assert.match(result, /<ContentControl Content="Здрасти"\/>/);
    assert.match(result, /Design\.Width="300"/);
  });
});

describe('preview host selection', () => {
  const p = (name: string, extra: Partial<ProjectRef> = {}): ProjectRef => ({
    path: `C:/src/${name}/${name}.csproj`,
    name,
    isExecutable: false,
    isAvalonia: true,
    targetFrameworks: ['net10.0'],
    projectReferences: [],
    ...extra,
  });
  const shared = p('XApp');
  const desktop = p('XApp.Desktop', { isExecutable: true, projectReferences: ['..\\XApp\\XApp.csproj'] });
  const browser = p('XApp.Browser', {
    isExecutable: true,
    targetFrameworks: ['net10.0-browser'],
    projectReferences: ['../XApp/XApp.csproj'],
  });
  const android = p('XApp.Android', {
    isExecutable: true,
    targetFrameworks: ['net10.0-android'],
    projectReferences: ['../XApp/XApp.csproj'],
  });
  const lib = p('Lib');
  const all = [shared, desktop, browser, android, lib];

  it('previews a shared library through the desktop head only', () => {
    assert.deepEqual(
      previewHosts(shared, all).map((h) => h.name),
      ['XApp.Desktop'],
    );
    assert.deepEqual(previewHosts(lib, all), []);
  });

  it('prefers the project itself when it is a desktop app', () => {
    const app = p('Solo', { isExecutable: true });
    assert.deepEqual(
      previewHosts(app, [app]).map((h) => h.name),
      ['Solo'],
    );
  });

  it('follows transitive references and picks desktop frameworks', () => {
    const controls = p('Controls');
    const sharedWithControls = { ...shared, projectReferences: ['../Controls/Controls.csproj'] };
    assert.ok(referencesProject(desktop, controls.path, [controls, sharedWithControls, desktop]));
    assert.equal(desktopFramework(['net10.0-android', 'net10.0-ios', 'net10.0']), 'net10.0');
    assert.equal(desktopFramework(['net10.0-browser']), undefined);
  });

  it('computes the designer project path', () => {
    assert.equal(xamlProjectPath('C:\\src\\XApp', 'C:\\src\\XApp\\Views\\MainView.axaml').replace(/\\/g, '/'), '/Views/MainView.axaml');
  });
});

describe('build error parsing (real dotnet build output)', () => {
  it('reads C# and Avalonia XAML compiler errors once each', () => {
    const errors = parseBuildErrors(fixture('preview', 'build-errors.txt'));
    assert.deepEqual(
      errors.map((e) => [e.file?.split(/[\\/]/).pop(), e.line, e.column, e.code]),
      [
        ['StatusViewModel.cs', 10, 37, 'CS0103'],
        ['MainWindow.axaml', 19, 6, 'AVLN2000'],
      ],
    );
    assert.match(errors[1].message, /^Unable to resolve suitable regular or attached property Bogus/);
    assert.ok(!errors[0].message.includes('['));
  });

  it('keeps tool-level errors without a file', () => {
    const [error] = parseBuildErrors('MSBUILD : error MSB1009: Project file does not exist.');
    assert.deepEqual(error, {
      file: undefined,
      line: undefined,
      column: undefined,
      code: 'MSB1009',
      message: 'Project file does not exist.',
    });
  });
});

describe('shadow copy', () => {
  it('copies only changed files and maps paths', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, readFileSync, utimesSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const source = mkdtempSync(join(tmpdir(), 'avs-src-'));
    const dest = join(mkdtempSync(join(tmpdir(), 'avs-dst-')), 'out');
    mkdirSync(join(source, 'runtimes', 'win-x64'), { recursive: true });
    writeFileSync(join(source, 'App.dll'), 'v1');
    writeFileSync(join(source, 'runtimes', 'win-x64', 'native.dll'), 'n');
    assert.equal(await shadowCopy(source, dest), 2);
    assert.equal(await shadowCopy(source, dest), 0);
    writeFileSync(join(source, 'App.dll'), 'v2');
    utimesSync(join(source, 'App.dll'), new Date(), new Date(Date.now() + 5000));
    assert.equal(await shadowCopy(source, dest), 1);
    assert.equal(readFileSync(join(dest, 'App.dll'), 'utf8'), 'v2');
    assert.equal(remap(join(source, 'App.dll'), source, dest), join(dest, 'App.dll'));
    assert.notEqual(shadowDirectoryFor('C:/a/bin/Debug/net10.0'), shadowDirectoryFor('C:/b/bin/Debug/net10.0'));
  });
});
