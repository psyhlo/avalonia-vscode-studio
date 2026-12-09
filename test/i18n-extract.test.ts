import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanAxaml } from '../src/i18n/axamlExtractor';
import { tokenizeCSharp } from '../src/i18n/csharpLexer';
import { scanCSharp } from '../src/i18n/csharpExtractor';
import { nonUiReason } from '../src/i18n/textHeuristics';
import { fixture } from './helpers';

describe('AXAML extraction', () => {
  it('finds UI attributes and element text, and skips bindings, resources, names and design-time content', () => {
    const axaml = `<Window xmlns="https://github.com/avaloniaui" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        x:Class="App.MainWindow" Title="My App" Icon="/Assets/logo.ico">
  <Design.DataContext><TextBlock Text="Design only" /></Design.DataContext>
  <StackPanel>
    <TextBlock Text="{Binding Name}" />
    <TextBlock Text="{DynamicResource Greeting}" />
    <TextBlock Text="{}{literal braces}" />
    <TextBox x:Name="UserName" Watermark="Enter your name" ToolTip.Tip="Your login" />
    <Button Name="Submit">Sign in</Button>
    <Button Content="OK" />
    <TextBlock Text="   " />
    <Image Source="avares://App/Assets/a.png" />
    <Label>
      Multi
      line
    </Label>
    <Button><TextBlock Text="Nested" /></Button>
    <Style Selector="Button:pointerover"><Setter Property="Content" Value="Hovered" /></Style>
  </StackPanel>
</Window>`;
    const found = scanAxaml(axaml).map((c) => `${c.kind}:${c.element}.${c.property}=${c.value}${c.elementName ? `#${c.elementName}` : ''}`);
    assert.deepEqual(found, [
      'attribute:Window.Title=My App',
      'attribute:TextBlock.Text={literal braces}',
      'attribute:TextBox.Watermark=Enter your name#UserName',
      'attribute:TextBox.ToolTip.Tip=Your login#UserName',
      'text:Button.Content=Sign in#Submit',
      'attribute:Button.Content=OK',
      'text:Label.Content=Multi line',
      'attribute:TextBlock.Text=Nested',
      'attribute:Setter.Content=Hovered',
    ]);
  });

  it('finds the template text in the real MainWindow and ignores the binding', () => {
    const found = scanAxaml(fixture('mvvm', 'MainWindow.axaml'));
    assert.deepEqual(
      found.map((c) => c.value),
      ['MvvmApp'],
    );
  });
});

describe('C# lexer', () => {
  it('handles interpolation with nested strings, verbatim, raw strings, chars and comments', () => {
    const source = [
      '// "comment"',
      '#region "not a string"',
      'var a = $"Hi {(x ? "yes" : "no"),5:N2} {{literal}}";',
      'var b = @"C:\\path ""quoted""";',
      'var c = """raw "text" """;',
      "var d = '\"';",
      '/* "block" */ var e = "\\"escaped\\"";',
    ].join('\n');
    const strings = tokenizeCSharp(source).filter((t) => t.kind === 'string');
    assert.equal(strings.length, 4);
    assert.equal(strings[0].string?.interpolated, true);
    assert.equal(strings[0].string?.holes.length, 1);
    assert.equal(strings[0].string?.holes[0].suffix, ',5:N2');
    assert.equal(strings[1].string?.verbatim, true);
    assert.equal(strings[2].string?.raw, true);
  });
});

describe('C# extraction', () => {
  const scan = (body: string, options = {}) =>
    scanCSharp(`namespace App;\npublic partial class MainWindow : Window\n{\n${body}\n}`, options);
  const values = (body: string, options = {}) => scan(body, options).candidates.map((c) => `${c.confidence}:${c.value}`);

  it('ignores console, debug, trace and logging frameworks', () => {
    const result = scan(`
      void M() {
        Console.WriteLine("Starting the application now");
        Debug.WriteLine("Debug output text here");
        Trace.TraceInformation("Trace text here now");
        _logger.LogInformation("User {User} logged in", user);
        logger.LogError(ex, "Failed to save the file");
        Log.Information("Serilog message text");
        Log.Error("Serilog error text");
        _log.Warn("NLog warning message");
        this._logger.LogWarning("Disk almost full");
      }`);
    assert.deepEqual(result.candidates, []);
    assert.equal(result.excluded.length, 9);
  });

  it('ignores exceptions, nameof, keys, comparisons, constants, paths, URLs, SQL and attributes', () => {
    const result = scan(`
      private const string Title = "Constant title text";
      [JsonPropertyName("display_name")] public string DisplayName { get; set; }
      void M(Dictionary<string, string> map) {
        throw new InvalidOperationException("Something went wrong here");
        if (mode == "Edit mode") { }
        var v = map["Some key text"];
        var p = Path.Combine("data", "settings.json");
        var u = new Uri("https://example.com/api");
        var q = "SELECT name FROM users WHERE id = 1";
        var n = nameof(Title);
        var r = new Regex("^\\\\d+$");
        var c = this.FindControl<Button>("SubmitButton");
        Classes.Add("selected");
        switch (x) { case "First case": break; }
        var dict = map.ContainsKey("Some key text");
      }`);
    assert.deepEqual(
      result.candidates.map((c) => c.value),
      [],
    );
  });

  it('finds UI assignments, dialogs, notifications and validation messages', () => {
    const found = values(`
      [Required(ErrorMessage = "Name is required")]
      [Display(Name = "Full name")]
      public string Name { get; set; }
      void M() {
        submitButton.Content = "Submit";
        Title = "Main window";
        var tb = new TextBlock { Text = "Hello there" };
        await MessageBoxManager.GetMessageBoxStandard("Error", "Could not save the file.").ShowAsync();
        manager.Show(new Notification("Saved", "Your changes were saved."));
        ToolTip.SetTip(button, "Click to submit");
        throw new DataValidationException("Value must be positive");
      }`);
    assert.deepEqual(found, [
      'high:Name is required',
      'high:Full name',
      'high:Submit',
      'high:Main window',
      'high:Hello there',
      'high:Error',
      'high:Could not save the file.',
      'high:Saved',
      'high:Your changes were saved.',
      'high:Click to submit',
      'high:Value must be positive',
    ]);
  });

  it('converts interpolated strings into composite format strings with arguments', () => {
    const [candidate] = scan('void M() { StatusText = $"Hello {user.Name}, you have {count:N0} new {{messages}}"; }').candidates;
    assert.equal(candidate.value, 'Hello {0}, you have {1:N0} new {{messages}}');
    assert.deepEqual(candidate.args, ['user.Name', 'count']);
    assert.equal(candidate.member, 'StatusText');
  });

  it('treats ViewModel fields and properties as UI-bound', () => {
    const text = fixture('../fixtures/workspace/MvvmApp/ViewModels/MainViewModel.cs'.replace('../fixtures/', ''));
    const { candidates } = scanCSharp(text);
    assert.deepEqual(
      candidates.map((c) => `${c.confidence}:${c.member}:${c.value}`),
      ['medium:Greeting:Welcome to Avalonia!'],
    );

    const toolkit = scanCSharp(`public partial class LoginViewModel : ViewModelBase {
      [ObservableProperty] private string _userName = "Guest user";
      [ObservableProperty] private string _status = "ready";
      public string Header => "Sign in";
    }`).candidates;
    assert.deepEqual(
      toolkit.map((c) => `${c.confidence}:${c.member}:${c.value}`),
      ['medium:UserName:Guest user', 'medium:Status:ready', 'medium:Header:Sign in'],
    );
  });

  it('marks unknown contexts with natural-language text as low confidence and drops identifiers', () => {
    const found = values('void M() { var a = "Please wait while we load your data"; var b = "userSettings"; Foo("Bar"); }');
    assert.deepEqual(found, ['low:Please wait while we load your data']);
  });
});

describe('UI text heuristics', () => {
  it('recognizes icon geometry but not words starting with M', () => {
    assert.equal(nonUiReason('M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z'), 'geometry');
    assert.equal(nonUiReason('F1 M0,0 L10,10 Z'), 'geometry');
    assert.equal(nonUiReason('Mac 2'), undefined);
    assert.equal(nonUiReason('Merge'), undefined);
  });
});
