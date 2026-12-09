import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { appRegistrationFor, csharpFile, generateCodeBehind, generateItem, generateViewModel, withEol } from '../src/scaffolding/templates';
import { fixture } from './helpers';

describe('item templates', () => {
  it('generates a Window with ViewModel that matches the official template structure', () => {
    const [markup, code] = generateItem('window', {
      className: 'MainWindow',
      namespace: 'MvvmApp.Views',
      fileScopedNamespace: true,
      viewModel: { name: 'MainViewModel', namespace: 'MvvmApp.ViewModels' },
    });
    assert.equal(markup.fileName, 'MainWindow.axaml');
    assert.equal(code.fileName, 'MainWindow.axaml.cs');

    const official = fixture('mvvm', 'MainWindow.axaml');
    for (const line of [
      'xmlns="https://github.com/avaloniaui"',
      'xmlns:vm="using:MvvmApp.ViewModels"',
      'mc:Ignorable="d" d:DesignWidth="800" d:DesignHeight="450"',
      'x:Class="MvvmApp.Views.MainWindow"',
      'x:DataType="vm:MainViewModel"',
      '<vm:MainViewModel />',
    ]) {
      assert.ok(official.includes(line), `fixture sanity: ${line}`);
      assert.ok(markup.content.includes(line), `generated markup should contain ${line}`);
    }
    // Attributes are aligned under the first attribute, like the official template.
    assert.match(markup.content, /^<Window xmlns="https:\/\/github\.com\/avaloniaui"\n {8}xmlns:x=/);

    assert.equal(
      code.content,
      [
        'using Avalonia.Controls;',
        '',
        'namespace MvvmApp.Views;',
        '',
        'public partial class MainWindow : Window',
        '{',
        '    public MainWindow()',
        '    {',
        '        InitializeComponent();',
        '    }',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('uses block namespaces and a manual loader for Avalonia 0.10', () => {
    const [, code] = generateItem('userControl', {
      className: 'Card',
      namespace: 'Legacy.Controls',
      fileScopedNamespace: false,
      avaloniaMajor: 0,
    });
    assert.match(code.content, /^namespace Legacy\.Controls\n\{\n {4}public partial class Card : UserControl/m);
    assert.match(code.content, /AvaloniaXamlLoader\.Load\(this\);/);
    assert.match(code.content, /using Avalonia\.Markup\.Xaml;/);
  });

  it('generates a TemplatedControl with a ControlTheme (11+) or Styles (0.10)', () => {
    const modern = generateItem('templatedControl', { className: 'Badge', namespace: 'App.Controls', fileScopedNamespace: true });
    assert.deepEqual(
      modern.map((f) => f.fileName),
      ['Badge.cs', 'Badge.axaml'],
    );
    assert.match(modern[1].content, /<ControlTheme x:Key="\{x:Type controls:Badge\}" TargetType="controls:Badge">/);
    assert.match(modern[1].content, /xmlns:controls="using:App\.Controls"/);
    assert.match(modern[0].content, /public class Badge : TemplatedControl/);
    assert.equal(appRegistrationFor('templatedControl', 12), 'resourceInclude');

    const legacy = generateItem('templatedControl', { className: 'Badge', namespace: 'App', fileScopedNamespace: true, avaloniaMajor: 0 });
    assert.match(legacy[1].content, /<Style Selector="controls\|Badge">/);
    assert.equal(appRegistrationFor('templatedControl', 0), 'styleInclude');
  });

  it('generates resource dictionaries and styles', () => {
    assert.match(
      generateItem('resourceDictionary', { className: 'Colors', namespace: 'A', fileScopedNamespace: true })[0].content,
      /<!-- Add Resources Here -->/,
    );
    assert.match(
      generateItem('styles', { className: 'Styles', namespace: 'A', fileScopedNamespace: true })[0].content,
      /<Design\.PreviewWith>/,
    );
    assert.equal(appRegistrationFor('styles'), 'styleInclude');
    assert.equal(appRegistrationFor('resourceDictionary'), 'resourceInclude');
    assert.equal(appRegistrationFor('window'), undefined);
  });

  it('generates CommunityToolkit, ReactiveUI and plain ViewModels', () => {
    const toolkit = generateViewModel({
      className: 'LoginViewModel',
      namespace: 'App.ViewModels',
      fileScopedNamespace: true,
      style: 'communityToolkit',
      baseClass: { name: 'ViewModelBase' },
      nullable: true,
    });
    assert.match(toolkit, /public partial class LoginViewModel : ViewModelBase/);
    assert.match(toolkit, /\[ObservableProperty\]\n {4}private bool _isBusy;/);
    assert.match(toolkit, /\[RelayCommand\]\n {4}private async Task LoadAsync\(\)/);
    assert.ok(toolkit.indexOf('using System.Threading.Tasks;') < toolkit.indexOf('using CommunityToolkit'));

    const reactive = generateViewModel({ className: 'X', namespace: 'N', fileScopedNamespace: true, style: 'reactiveUI', nullable: false });
    assert.match(reactive, /public class X : ReactiveObject/);
    assert.match(reactive, /this\.RaiseAndSetIfChanged\(ref _isBusy, value\)/);

    const plain = generateViewModel({ className: 'X', namespace: 'N', fileScopedNamespace: true, style: 'plain', nullable: false });
    assert.match(plain, /INotifyPropertyChanged/);
    assert.match(plain, /PropertyChangedEventHandler PropertyChanged;/);
    const plainNullable = generateViewModel({ className: 'X', namespace: 'N', fileScopedNamespace: true, style: 'plain', nullable: true });
    assert.match(plainNullable, /PropertyChangedEventHandler\? PropertyChanged;/);
  });

  it('adds a using for a base class from another namespace but not for the same namespace', () => {
    const file = csharpFile(['App.ViewModels', 'System'], 'App.ViewModels', 'class A {}', true);
    assert.equal(file, 'using System;\n\nnamespace App.ViewModels;\n\nclass A {}\n');
  });

  it('generates code-behind for existing AXAML roots', () => {
    const app = generateCodeBehind({ className: 'App', namespace: 'My', baseType: { name: 'Application' }, fileScopedNamespace: true });
    assert.match(app, /using Avalonia;\nusing Avalonia\.Markup\.Xaml;/);
    assert.match(app, /public override void Initialize\(\)/);

    const custom = generateCodeBehind({
      className: 'Page',
      namespace: 'My.Views',
      baseType: { name: 'PageBase', namespace: 'My.Controls' },
      fileScopedNamespace: true,
    });
    assert.match(custom, /using My\.Controls;/);
    assert.match(custom, /public partial class Page : PageBase/);
  });

  it('converts line endings', () => {
    assert.equal(withEol('a\nb\n', '\r\n'), 'a\r\nb\r\n');
    assert.equal(withEol('a\nb', '\n'), 'a\nb');
  });
});
