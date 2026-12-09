import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addResourceInclude, addStyleInclude } from '../src/scaffolding/appRegistration';
import { fixture } from './helpers';

const SOURCE = 'avares://MvvmApp/Controls/Badge.axaml';

/** The fixtures keep the line endings `dotnet new` produced; edits must not mix in others. */
function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function assertConsistentEol(text: string, eol: string): void {
  const other = eol === '\r\n' ? /(?<!\r)\n/ : /\r\n/;
  assert.ok(!other.test(text), 'mixed line endings');
}

describe('App.axaml registration', () => {
  it('adds a StyleInclude to the real template App.axaml', () => {
    const app = fixture('mvvm', 'App.axaml');
    const result = addStyleInclude(app, SOURCE);
    assert.ok(result?.changed);
    assert.ok(
      result.text.includes(
        [
          '    <Application.Styles>',
          '        <FluentTheme />',
          `        <StyleInclude Source="${SOURCE}" />`,
          '    </Application.Styles>',
        ].join(eolOf(app)),
      ),
      result.text,
    );
    assertConsistentEol(result.text, eolOf(app));
    // Idempotent.
    assert.equal(addStyleInclude(result.text, SOURCE)?.changed, false);
  });

  it('creates Application.Resources before Application.Styles in the real template', () => {
    const app = fixture('mvvm', 'App.axaml');
    const result = addResourceInclude(app, SOURCE);
    assert.ok(result?.changed);
    const expected = [
      '    <Application.Resources>',
      '        <ResourceDictionary>',
      '            <ResourceDictionary.MergedDictionaries>',
      `                <ResourceInclude Source="${SOURCE}" />`,
      '            </ResourceDictionary.MergedDictionaries>',
      '        </ResourceDictionary>',
      '    </Application.Resources>',
      '    <Application.Styles>',
    ].join(eolOf(app));
    assert.ok(result.text.includes(expected), result.text);
    assertConsistentEol(result.text, eolOf(app));
    // The comment and the rest of the file are untouched.
    assert.ok(result.text.includes('<!-- "Default" ThemeVariant follows system theme variant.'));
    assert.equal(addResourceInclude(result.text, SOURCE)?.changed, false);
  });

  it('appends to existing MergedDictionaries', () => {
    const app = [
      '<Application xmlns="https://github.com/avaloniaui">',
      '  <Application.Resources>',
      '    <ResourceDictionary>',
      '      <ResourceDictionary.MergedDictionaries>',
      '        <ResourceInclude Source="avares://A/One.axaml" />',
      '      </ResourceDictionary.MergedDictionaries>',
      '    </ResourceDictionary>',
      '  </Application.Resources>',
      '</Application>',
    ].join('\n');
    const result = addResourceInclude(app, 'avares://A/Two.axaml');
    assert.ok(
      result?.text.includes(
        '        <ResourceInclude Source="avares://A/One.axaml" />\n        <ResourceInclude Source="avares://A/Two.axaml" />\n      </ResourceDictionary.MergedDictionaries>',
      ),
    );
  });

  it('adds MergedDictionaries to an explicit ResourceDictionary', () => {
    const app = [
      '<Application xmlns="https://github.com/avaloniaui">',
      '    <Application.Resources>',
      '        <ResourceDictionary>',
      '            <SolidColorBrush x:Key="Accent">Red</SolidColorBrush>',
      '        </ResourceDictionary>',
      '    </Application.Resources>',
      '</Application>',
    ].join('\n');
    const result = addResourceInclude(app, 'avares://A/B.axaml');
    assert.equal(
      result?.text,
      [
        '<Application xmlns="https://github.com/avaloniaui">',
        '    <Application.Resources>',
        '        <ResourceDictionary>',
        '            <ResourceDictionary.MergedDictionaries>',
        '                <ResourceInclude Source="avares://A/B.axaml" />',
        '            </ResourceDictionary.MergedDictionaries>',
        '            <SolidColorBrush x:Key="Accent">Red</SolidColorBrush>',
        '        </ResourceDictionary>',
        '    </Application.Resources>',
        '</Application>',
      ].join('\n'),
    );
  });

  it('wraps implicit resource content in an explicit ResourceDictionary', () => {
    const app = [
      '<Application xmlns="https://github.com/avaloniaui">',
      '    <Application.Resources>',
      '        <SolidColorBrush x:Key="Accent">Red</SolidColorBrush>',
      '    </Application.Resources>',
      '</Application>',
    ].join('\n');
    const result = addResourceInclude(app, 'avares://A/B.axaml');
    assert.equal(
      result?.text,
      [
        '<Application xmlns="https://github.com/avaloniaui">',
        '    <Application.Resources>',
        '        <ResourceDictionary>',
        '            <ResourceDictionary.MergedDictionaries>',
        '                <ResourceInclude Source="avares://A/B.axaml" />',
        '            </ResourceDictionary.MergedDictionaries>',
        '            <SolidColorBrush x:Key="Accent">Red</SolidColorBrush>',
        '        </ResourceDictionary>',
        '    </Application.Resources>',
        '</Application>',
      ].join('\n'),
    );
  });

  it('preserves CRLF line endings and ignores commented-out markup', () => {
    const app = '<Application>\r\n    <!-- <Application.Styles></Application.Styles> -->\r\n</Application>';
    const result = addStyleInclude(app, 'avares://A/S.axaml');
    assert.equal(
      result?.text,
      '<Application>\r\n    <!-- <Application.Styles></Application.Styles> -->\r\n    <Application.Styles>\r\n        <StyleInclude Source="avares://A/S.axaml" />\r\n    </Application.Styles>\r\n</Application>',
    );
  });

  it('refuses files that are not an Application', () => {
    assert.equal(addStyleInclude('<UserControl></UserControl>', SOURCE), undefined);
    assert.equal(addResourceInclude('<Styles />', SOURCE), undefined);
  });
});
