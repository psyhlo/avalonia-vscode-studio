// Smoke tests that run inside a real VS Code instance against a copy of `test/fixtures/workspace`
// (an unmodified `dotnet new avalonia.mvvm` project). Launched by `runTest.mjs`.

import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { AvaloniaServices } from '../../src/extension';

type AnyFunction = (...args: never[]) => unknown;

/** Temporarily replaces a `vscode.window` function so interactive commands can run unattended. */
function stub<K extends keyof typeof vscode.window>(name: K, impl: AnyFunction): () => void {
  const target = vscode.window as unknown as Record<string, AnyFunction>;
  const original = target[name];
  target[name] = impl;
  return () => {
    target[name] = original;
  };
}

async function readFile(uri: vscode.Uri): Promise<string> {
  return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
}

const tests: [string, (api: AvaloniaServices, root: vscode.Uri) => Promise<void>][] = [
  [
    'discovers the Avalonia project and startup project',
    async (api) => {
      const projects = await api.projects.findAllProjects({ avaloniaOnly: true });
      assert.deepEqual(
        projects.map((p) => p.name),
        ['MvvmApp'],
      );
      assert.equal(projects[0].avaloniaVersion, '12.1.4');
      await api.startup.refresh();
      assert.equal(api.startup.startupProject?.name, 'MvvmApp');
      assert.equal(api.startup.targetFramework, 'net10.0');
    },
  ],
  [
    'registers the axaml language',
    async (_api, root) => {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, 'Views', 'MainWindow.axaml'));
      assert.equal(doc.languageId, 'axaml');
    },
  ],
  [
    'toggles between AXAML and code-behind',
    async (_api, root) => {
      const markup = vscode.Uri.joinPath(root, 'Views', 'MainWindow.axaml');
      await vscode.window.showTextDocument(markup);
      await vscode.commands.executeCommand('avalonia.navigation.toggleCodeBehind');
      assert.ok(vscode.window.activeTextEditor?.document.uri.path.endsWith('/Views/MainWindow.axaml.cs'));
      await vscode.commands.executeCommand('avalonia.navigation.toggleCodeBehind');
      assert.ok(vscode.window.activeTextEditor?.document.uri.path.endsWith('/Views/MainWindow.axaml'));
    },
  ],
  [
    'creates a UserControl with a CommunityToolkit ViewModel in ViewModels/',
    async (_api, root) => {
      const restore = [
        stub('showInputBox', async () => 'LoginView'),
        // With an existing ViewModels folder the first option is "With LoginViewModel".
        stub('showQuickPick', async (items: readonly unknown[]) => items[0]),
      ];
      try {
        await vscode.commands.executeCommand('avalonia.item.newUserControl', vscode.Uri.joinPath(root, 'Views'));
      } finally {
        restore.forEach((r) => r());
      }
      const markup = await readFile(vscode.Uri.joinPath(root, 'Views', 'LoginView.axaml'));
      const code = await readFile(vscode.Uri.joinPath(root, 'Views', 'LoginView.axaml.cs'));
      const vm = await readFile(vscode.Uri.joinPath(root, 'ViewModels', 'LoginViewModel.cs'));
      assert.match(markup, /x:Class="MvvmApp\.Views\.LoginView"/);
      assert.match(markup, /xmlns:vm="using:MvvmApp\.ViewModels"/);
      assert.match(markup, /x:DataType="vm:LoginViewModel"/);
      assert.match(code, /namespace MvvmApp\.Views;/);
      assert.match(vm, /namespace MvvmApp\.ViewModels;/);
      assert.match(vm, /public partial class LoginViewModel : ViewModelBase/);
      assert.match(vm, /\[ObservableProperty\]/);
      // The project file uses CRLF, so generated files do too.
      assert.ok(code.includes('\r\n'));
    },
  ],
  [
    'creates a Styles file and registers it in App.axaml',
    async (_api, root) => {
      await vscode.workspace.getConfiguration('avalonia').update('items.registerInApp', 'always', vscode.ConfigurationTarget.Workspace);
      const folder = vscode.Uri.joinPath(root, 'Styles');
      await vscode.workspace.fs.createDirectory(folder);
      const restore = stub('showInputBox', async () => 'AppStyles');
      try {
        await vscode.commands.executeCommand('avalonia.item.newStyles', folder);
      } finally {
        restore();
      }
      const app = await readFile(vscode.Uri.joinPath(root, 'App.axaml'));
      assert.match(app, /<StyleInclude Source="avares:\/\/MvvmApp\/Styles\/AppStyles\.axaml" \/>\r?\n {4}<\/Application\.Styles>/);
    },
  ],
  [
    'configures explorer file nesting',
    async () => {
      const patterns = vscode.workspace.getConfiguration('explorer').get<Record<string, string>>('fileNesting.patterns') ?? {};
      assert.equal(patterns['*.axaml'], '${capture}.axaml.cs, ${capture}.axaml.designer.cs');
    },
  ],
  [
    'shows the Avalonia sidebar and registers every command',
    async () => {
      await vscode.commands.executeCommand('workbench.view.extension.avalonia-explorer');
      const registered = new Set(await vscode.commands.getCommands(true));
      const manifest = vscode.extensions.getExtension('avalonia-studio.avalonia-studio')!.packageJSON as {
        contributes: { commands: { command: string }[] };
      };
      const missing = manifest.contributes.commands.map((c) => c.command).filter((c) => !registered.has(c));
      assert.deepEqual(missing, []);
    },
  ],
  [
    'offers the extract quick fix on a hard-coded AXAML string',
    async (_api, root) => {
      const uri = vscode.Uri.joinPath(root, 'Views', 'MainWindow.axaml');
      const document = await vscode.workspace.openTextDocument(uri);
      const offset = document.getText().indexOf('Title="MvvmApp"') + 'Title="'.length + 2;
      const position = document.positionAt(offset);
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        'vscode.executeCodeActionProvider',
        uri,
        new vscode.Range(position, position),
      );
      assert.ok(
        actions.some((action) => action.title === 'Extract "MvvmApp" to localization resource'),
        actions.map((a) => a.title).join(', '),
      );
    },
  ],
  [
    'opens the Translation Studio without errors',
    async () => {
      const errors: string[] = [];
      const restore = stub('showErrorMessage', async (text: string) => {
        errors.push(text);
        return undefined;
      });
      try {
        await vscode.commands.executeCommand('avalonia.i18n.openTranslationManager');
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } finally {
        restore();
      }
      assert.deepEqual(errors, []);
      assert.ok(vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.label === 'Translation Studio')));
    },
  ],
  [
    'extracts strings to resx and rewires AXAML and C#',
    async (api, root) => {
      const project = await api.projects.findProjectForUri(root);
      assert.ok(project);
      const set = await api.localization.resolve(project);
      assert.equal(set.initialized, false);
      const items = await api.extraction.scan(set);
      const byValue = new Map(items.map((item) => [item.value, item]));
      assert.ok(byValue.has('MvvmApp'), 'window title');
      assert.ok(byValue.has('Welcome to Avalonia!'), 'ViewModel greeting / template text');
      const keys = new Map(items.filter((item) => item.selected).map((item) => [item.id, item.key]));
      const result = await api.extraction.apply(set, items, keys);
      assert.equal(result.skippedFiles.length, 0);
      assert.equal(result.extracted, keys.size);

      const read = (...segments: string[]) => readFile(vscode.Uri.joinPath(root, ...segments));
      const resx = await read('Lang', 'Strings.resx');
      const designer = await read('Lang', 'Strings.Designer.cs');
      const window = await read('Views', 'MainWindow.axaml');
      const viewModel = await read('ViewModels', 'MainViewModel.cs');
      const csproj = await read('MvvmApp.csproj');
      assert.match(resx, /<data name="MainWindow_Window_Title" xml:space="preserve">\r?\n\s+<value>MvvmApp<\/value>/);
      assert.match(designer, /public static string MainWindow_Window_Title \{/);
      assert.match(window, /Title="\{x:Static lang:Strings\.MainWindow_Window_Title\}"/);
      assert.match(window, /xmlns:lang="using:MvvmApp\.Lang"/);
      assert.match(viewModel, /= Strings\.MainViewModel_Greeting;/);
      assert.match(viewModel, /using MvvmApp\.Lang;/);
      assert.match(csproj, /<EmbeddedResource Update="Lang\\Strings\.resx">/);

      // Usages are found for the new keys.
      const usages = await api.localization.findUsages(await api.localization.resolve(project));
      assert.ok((usages.get('MainWindow_Window_Title') ?? []).length === 1);

      if (process.env.AVALONIA_IT_BUILD) {
        const { spawnSync } = await import('node:child_process');
        spawnSync('dotnet', ['build-server', 'shutdown'], { encoding: 'utf8' });
        const build = spawnSync('dotnet', ['build', '-nologo', '-v', 'q', '--disable-build-servers'], {
          cwd: root.fsPath,
          encoding: 'utf8',
        });
        const errors = `${build.stdout}${build.stderr}`
          .split(/\r?\n/)
          .filter((line) => /error|warning/i.test(line))
          .map((line) => line.replace(/\s*\[[^\]]+\.csproj\]$/, ''));
        assert.equal(build.status, 0, [...new Set(errors)].join('\n'));
        console.log('    dotnet build succeeded');
      }
    },
  ],
  [
    'AXAML IntelliSense: elements, attributes, values, bindings, hover and definitions',
    async (_api, root) => {
      const uri = vscode.Uri.joinPath(root, 'Views', 'Probe.axaml');
      const source = [
        '<UserControl xmlns="https://github.com/avaloniaui" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"',
        '             xmlns:vm="using:MvvmApp.ViewModels" x:Class="MvvmApp.Views.Probe" x:DataType="vm:MainViewModel">',
        '    <StackPanel>',
        '        <Button HorizontalAlignment="" Background="#FF0000" Foreground="Red" Content="{Binding Greeting}" />',
        '        <PathIcon Data="M0,0 L10,0 L10,10 Z" />',
        '        <Bu',
        '    </StackPanel>',
        '</UserControl>',
      ].join('\n');
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(source));
      await vscode.workspace.fs.writeFile(
        vscode.Uri.joinPath(root, 'Views', 'Probe.axaml.cs'),
        new TextEncoder().encode(
          'using Avalonia.Controls;\n\nnamespace MvvmApp.Views;\n\npublic partial class Probe : UserControl\n{\n    public Probe()\n    {\n        InitializeComponent();\n    }\n}\n',
        ),
      );
      const document = await vscode.workspace.openTextDocument(uri);
      const at = (needle: string, delta = 0) => document.positionAt(source.indexOf(needle) + delta);
      const labels = async (position: vscode.Position) => {
        const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, position);
        return new Set(list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label)));
      };

      const elements = await labels(at('<Bu', 3));
      assert.ok(elements.has('Button') && elements.has('DataGrid') && elements.has('StackPanel.Children'), 'element names');
      const attributes = await labels(at('<Button ', 8));
      for (const expected of ['Padding', 'Click', 'Command', 'Grid.Row', 'ToolTip.Tip', 'x:Name']) {
        assert.ok(!attributes.has('Content'), 'attributes already set are not offered again');
        assert.ok(attributes.has(expected), `attribute ${expected}`);
      }
      const values = await labels(at('HorizontalAlignment="', 'HorizontalAlignment="'.length));
      assert.ok(values.has('Center') && values.has('Stretch'), 'enum values');
      const paths = await labels(at('{Binding Greeting', '{Binding '.length));
      assert.ok(paths.has('Greeting'), `binding path from x:DataType: ${[...paths].join(',')}`);

      const hover = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, at('<Button', 2));
      const hoverText = hover
        .flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : (c as vscode.MarkdownString).value)))
        .join('\n');
      assert.match(hoverText, /class Button : ContentControl/);
      const geometryHover = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, at('M0,0', 2));
      assert.match(
        geometryHover.flatMap((h) => h.contents.map((c) => (c as vscode.MarkdownString).value)).join(''),
        /data:image\/svg\+xml;base64/,
      );

      const definition = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
        'vscode.executeDefinitionProvider',
        uri,
        at('vm:MainViewModel', 5),
      );
      const target = definition[0] && ('uri' in definition[0] ? definition[0].uri : definition[0].targetUri);
      assert.ok(target?.path.endsWith('/ViewModels/MainViewModel.cs'), `definition ${target?.path}`);
      const bindingDefinition = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
        'vscode.executeDefinitionProvider',
        uri,
        at('Greeting}', 3),
      );
      assert.ok(bindingDefinition.length > 0, 'binding path definition');

      const colors = await vscode.commands.executeCommand<vscode.ColorInformation[]>('vscode.executeDocumentColorProvider', uri);
      assert.equal(colors.length, 2, 'hex color and named brush');
    },
  ],
  [
    'shows translated text as inlay hints next to localized keys',
    async (_api, root) => {
      const uri = vscode.Uri.joinPath(root, 'Views', 'MainWindow.axaml');
      const document = await vscode.workspace.openTextDocument(uri);
      const hints = await vscode.commands.executeCommand<vscode.InlayHint[]>(
        'vscode.executeInlayHintProvider',
        uri,
        new vscode.Range(0, 0, document.lineCount, 0),
      );
      const labels = hints.map((h) => (typeof h.label === 'string' ? h.label : h.label.map((p) => p.value).join('')));
      assert.ok(
        labels.some((l) => l.includes('"MvvmApp"')),
        labels.join(' | '),
      );
    },
  ],
  [
    'refactorings: wrap with, extract to UserControl, generate ViewModel',
    async (_api, root) => {
      const probe = vscode.Uri.joinPath(root, 'Views', 'Probe.axaml');
      let document = await vscode.workspace.openTextDocument(probe);
      // Remove the unfinished element used for completion.
      const edit = new vscode.WorkspaceEdit();
      const unfinished = document.getText().indexOf('        <Bu\n');
      edit.delete(probe, new vscode.Range(document.positionAt(unfinished), document.positionAt(unfinished + '        <Bu\n'.length)));
      await vscode.workspace.applyEdit(edit);

      const buttonOffset = document.getText().indexOf('<Button');
      const position = document.positionAt(buttonOffset + 2);
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        'vscode.executeCodeActionProvider',
        probe,
        new vscode.Range(position, position),
      );
      assert.ok(
        actions.some((a) => a.title === 'Wrap <Button> with Border'),
        actions.map((a) => a.title).join(', '),
      );
      await vscode.commands.executeCommand('avalonia.refactor.wrapWith', probe, buttonOffset + 2, buttonOffset + 2, 'Border');
      assert.match(document.getText(), /<Border Padding="8">\n {12}<Button /);

      // Extract the Border and the PathIcon into a new control.
      const start = document.getText().indexOf('<Border');
      const end = document.getText().indexOf('<PathIcon') + 10;
      await vscode.commands.executeCommand('avalonia.refactor.extractUserControl', probe, start, end, 'ProbePart');
      document = await vscode.workspace.openTextDocument(probe);
      assert.match(document.getText(), /<local:ProbePart \/>/);
      assert.match(document.getText(), /xmlns:local="using:MvvmApp.Views"/);
      const part = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, 'Views', 'ProbePart.axaml')));
      assert.match(part, /x:Class="MvvmApp.Views.ProbePart"/);
      assert.match(part, /x:DataType="vm:MainViewModel"/);
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(root, 'Views', 'ProbePart.axaml.cs'));

      // A view without a ViewModel gets one.
      const settings = vscode.Uri.joinPath(root, 'Views', 'SettingsView.axaml');
      await vscode.workspace.fs.writeFile(
        settings,
        new TextEncoder().encode(
          '<UserControl xmlns="https://github.com/avaloniaui"\n             xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"\n             x:Class="MvvmApp.Views.SettingsView">\n    <TextBlock Text="{Binding IsBusy}" />\n</UserControl>\n',
        ),
      );
      await vscode.workspace.fs.writeFile(
        vscode.Uri.joinPath(root, 'Views', 'SettingsView.axaml.cs'),
        new TextEncoder().encode(
          'using Avalonia.Controls;\n\nnamespace MvvmApp.Views;\n\npublic partial class SettingsView : UserControl\n{\n    public SettingsView()\n    {\n        InitializeComponent();\n    }\n}\n',
        ),
      );
      const restore = stub('showInformationMessage', async () => undefined);
      try {
        await vscode.commands.executeCommand('avalonia.mvvm.generateViewModel', settings);
      } finally {
        restore();
      }
      const view = (await vscode.workspace.openTextDocument(settings)).getText();
      assert.match(view, /x:DataType="vm:SettingsViewModel"/);
      assert.match(view, /<Design.DataContext>/);
      const vm = new TextDecoder().decode(
        await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, 'ViewModels', 'SettingsViewModel.cs')),
      );
      assert.match(vm, /public partial class SettingsViewModel : ViewModelBase/);
      await vscode.workspace.saveAll();
    },
  ],
  [
    'discovers custom controls with properties, themes and constructor requirements',
    async (api) => {
      const controls = await api.registry.controls();
      const byName = new Map(controls.map((c) => [c.name, c]));
      const badge = byName.get('Badge');
      assert.ok(badge, controls.map((c) => c.name).join(', '));
      assert.equal(badge.kind, 'templated');
      assert.deepEqual(
        badge.properties.map((p) => `${p.kind}:${p.name}:${p.type}`),
        ['styled:Text:string?'],
      );
      assert.equal(badge.themes.length, 1);
      assert.equal(badge.themes[0].inAppScope, false, 'BadgeTheme.axaml is not merged in App.axaml');
      assert.equal(badge.missingTheme, false);
      const gauge = byName.get('Gauge')!;
      assert.equal(gauge.kind, 'control');
      assert.ok(gauge.hasRender);
      assert.ok(byName.get('ServiceCard')?.needsArguments);
      assert.equal(byName.get('Dashboard')?.kind, 'user');
      assert.ok(byName.get('Dashboard')?.markupUri?.path.endsWith('/Views/Dashboard.axaml'));
      assert.equal(byName.get('MainWindow')?.kind, 'window');
    },
  ],
  [
    'inserts a custom control into the active AXAML editor with its xmlns',
    async (_api, root) => {
      const uri = vscode.Uri.joinPath(root, 'Views', 'InsertProbe.axaml');
      await vscode.workspace.fs.writeFile(
        uri,
        new TextEncoder().encode(
          '<UserControl xmlns="https://github.com/avaloniaui"\n             xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">\n    <StackPanel>\n        \n    </StackPanel>\n</UserControl>\n',
        ),
      );
      const editor = await vscode.window.showTextDocument(uri);
      const offset = editor.document.getText().indexOf('        \n') + 8;
      editor.selection = new vscode.Selection(editor.document.positionAt(offset), editor.document.positionAt(offset));
      await vscode.commands.executeCommand('avalonia.controls.insert', 'MvvmApp.Controls.Gauge');
      const text = editor.document.getText();
      assert.match(text, /<StackPanel>\n {8}<local:Gauge \/>\n/);
      assert.match(text, /xmlns:x="http:\/\/schemas\.microsoft\.com\/winfx\/2006\/xaml"\n {13}xmlns:local="using:MvvmApp\.Controls">/);
      await editor.document.save();
    },
  ],
  [
    'opens the visual settings UI',
    async () => {
      await vscode.commands.executeCommand('avalonia.settings.open', 'i18n');
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.ok(vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.label === 'Avalonia Settings')));
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    },
  ],
  [
    'live preview renders, reports XAML errors and recovers (AVALONIA_IT_BUILD)',
    async (api, root) => {
      if (!process.env.AVALONIA_IT_BUILD) {
        console.log('    skipped: set AVALONIA_IT_BUILD=1 to build and run the designer host');
        return;
      }
      type Change = Parameters<Parameters<typeof api.preview.onDidChangeState>[0]>[0];
      const waitFor = (predicate: (change: Change) => boolean, timeoutMs: number, what: string) =>
        new Promise<Change>((resolve, reject) => {
          const seen: string[] = [];
          const timer = setTimeout(() => {
            subscription.dispose();
            reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.slice(-8).join(' | ')}`));
          }, timeoutMs);
          const subscription = api.preview.onDidChangeState((change) => {
            seen.push(JSON.stringify(change).slice(0, 300));
            if (predicate(change)) {
              clearTimeout(timer);
              subscription.dispose();
              resolve(change);
            }
          });
        });

      const uri = vscode.Uri.joinPath(root, 'Views', 'MainWindow.axaml');
      const editor = await vscode.window.showTextDocument(uri);
      // The host first sends a small placeholder frame before layout; wait for the design-sized one.
      const firstFrame = waitFor((c) => c.kind === 'frame' && c.width >= 800, 240_000, 'the first frame');
      await vscode.commands.executeCommand('avalonia.preview.openToSide');
      const frame = (await firstFrame) as Extract<Change, { kind: 'frame' }>;
      assert.ok(frame.width >= 800 && frame.height >= 450, `frame ${frame.width}x${frame.height}`);
      console.log(`    first frame ${frame.width}x${frame.height}`);

      // A XAML error is reported with its line while the edit is unsaved.
      const offset = editor.document.getText().indexOf('<TextBox ') + '<TextBox '.length;
      const problem = waitFor((c) => c.kind === 'problem' && c.problem?.kind === 'xaml', 30_000, 'a XAML error');
      await editor.edit((b) => b.insert(editor.document.positionAt(offset), 'Bogus="1" '));
      const reported = (await problem) as Extract<Change, { kind: 'problem' }>;
      assert.match(reported.problem!.message, /Bogus/);
      assert.ok(reported.problem!.line && reported.problem!.line > 1);

      // Undoing clears it.
      const recovered = waitFor((c) => c.kind === 'problem' && c.problem === undefined, 30_000, 'recovery');
      await vscode.commands.executeCommand('undo');
      await recovered;

      // Device preset + dark theme re-render at the preset size.
      const phone = waitFor((c) => c.kind === 'frame' && c.width >= 390 && c.width < 800, 30_000, 'a mobile-sized frame');
      await api.preview.applySettings({ theme: 'Dark', culture: '', device: 'mobile' });
      const phoneFrame = (await phone) as Extract<Change, { kind: 'frame' }>;
      console.log(`    mobile frame ${phoneFrame.width}x${phoneFrame.height}`);

      // The designer runs from a shadow copy, so the user's own build is not blocked by locked DLLs.
      const { spawnSync } = await import('node:child_process');
      const build = spawnSync('dotnet', ['build', '-nologo', '-v', 'q', '--disable-build-servers'], { cwd: root.fsPath, encoding: 'utf8' });
      assert.equal(
        build.status,
        0,
        `build while previewing failed:\n${(build.stdout + build.stderr)
          .split(/\r?\n/)
          .filter((l) => /error/.test(l))
          .join('\n')}`,
      );
      console.log('    dotnet build succeeded while the preview was running');

      // --- Custom-control sandbox -------------------------------------------------------------
      // Dashboard uses a TemplatedControl whose theme App.axaml does not merge (injected), a control
      // with Render() and a control that needs constructor arguments (wireframe).
      const wireframed = waitFor(
        (c) => c.kind === 'wireframes' && c.items.some((i) => i.name === 'ServiceCard'),
        60_000,
        'a ServiceCard wireframe',
      );
      const dashboardFrame = waitFor((c) => c.kind === 'frame' && c.width > 100, 60_000, 'the dashboard frame');
      await api.preview.applySettings({ theme: 'Default', culture: '', device: 'design', inspector: true });
      const dashboard = await vscode.window.showTextDocument(vscode.Uri.joinPath(root, 'Views', 'Dashboard.axaml'));
      await vscode.commands.executeCommand('avalonia.preview.openToSide');
      // The XAML compiler rejects controls without a parameterless constructor, so this only happens in live
      // (unsaved) edits: the preview must survive it.
      const gridEnd = dashboard.document.getText().indexOf('    </Grid>');
      await dashboard.edit((b) =>
        b.insert(
          dashboard.document.positionAt(gridEnd),
          '        <local:ServiceCard Grid.Row="2" Width="220" Height="70" HorizontalAlignment="Left" />\n',
        ),
      );
      const wf = (await wireframed) as Extract<Change, { kind: 'wireframes' }>;
      assert.match(wf.items.find((i) => i.name === 'ServiceCard')!.reason, /constructor/);
      await dashboardFrame;
      console.log('    dashboard rendered with ServiceCard as wireframe and the inspector on');

      await vscode.commands.executeCommand('workbench.action.files.revert');

      // Isolated preview of a C# control without AXAML.
      const isolated = waitFor((c) => c.kind === 'frame', 60_000, 'the isolated Gauge frame');
      await vscode.commands.executeCommand('avalonia.controls.preview', 'MvvmApp.Controls.Gauge');
      await isolated;
      console.log('    isolated Gauge preview rendered');

      // Saving C# triggers a background build; a build error keeps the last good build and wireframes the control.
      const gaugeUri = vscode.Uri.joinPath(root, 'Controls', 'Gauge.cs');
      const gaugeDoc = await vscode.workspace.openTextDocument(gaugeUri);
      const original = gaugeDoc.getText();
      await vscode.window.showTextDocument(vscode.Uri.joinPath(root, 'Views', 'Dashboard.axaml'));
      await vscode.commands.executeCommand('avalonia.preview.openToSide');
      const fallback = waitFor(
        (c) => c.kind === 'problem' && c.problem?.kind === 'warning' && /Build failed/.test(c.problem.title),
        240_000,
        'the build-failure fallback',
      );
      const brokenGauge = waitFor(
        (c) => c.kind === 'wireframes' && c.items.some((i) => i.name === 'Gauge' && /build error/.test(i.reason)),
        240_000,
        'a Gauge wireframe',
      );
      let edit = new vscode.WorkspaceEdit();
      edit.replace(
        gaugeUri,
        new vscode.Range(gaugeDoc.positionAt(0), gaugeDoc.positionAt(original.length)),
        original.replace('public override void Render', 'int broken = ;\n    public override void Render'),
      );
      await vscode.workspace.applyEdit(edit);
      await gaugeDoc.save();
      await fallback;
      await brokenGauge;
      console.log('    build error: preview kept the last build and drew Gauge as a wireframe');

      const rebuilt = waitFor(
        (c) => c.kind === 'wireframes' && !c.items.some((i) => i.name === 'Gauge'),
        240_000,
        'recovery after fixing the build',
      );
      edit = new vscode.WorkspaceEdit();
      edit.replace(gaugeUri, new vscode.Range(gaugeDoc.positionAt(0), gaugeDoc.positionAt(gaugeDoc.getText().length)), original);
      await vscode.workspace.applyEdit(edit);
      await gaugeDoc.save();
      await rebuilt;
      console.log('    fixed build reloaded the preview automatically');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    },
  ],
];

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<AvaloniaServices>('avalonia-studio.avalonia-studio');
  assert.ok(extension, 'extension not found');
  const api = await extension.activate();
  const root = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, 'MvvmApp');

  // File nesting is applied in the background on activation; give it a moment.
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const failures: string[] = [];
  for (const [name, test] of tests) {
    try {
      await test(api, root);
      console.log(`  ✔ ${name}`);
    } catch (error) {
      console.log(`  ✖ ${name}\n    ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      failures.push(name);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} integration test(s) failed`);
  }
}
