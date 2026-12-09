// Exploratory run against a real, large Avalonia app: AvaloniaUI's ControlCatalog (12.1.4 samples,
// ~190 `.xaml` views) rebuilt against NuGet packages. Launched by `runTest.mjs` with
// AVALONIA_IT_SUITE=catalog and AVALONIA_IT_WORKSPACE pointing at the solution folder.
// Asserts the basics and prints measurements and samples for review.

import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import * as vscode from 'vscode';
import type { AvaloniaServices } from '../../src/extension';
import type { FrameData } from '../../src/preview/designerProtocol';
import { differingPixels, frameStats, savePng } from './frames';

// Console output of the extension host can get lost once webviews open; AVALONIA_IT_LOG mirrors it to a file.
const print = (line: string) => {
  console.log(line);
  if (process.env.AVALONIA_IT_LOG) {
    appendFileSync(process.env.AVALONIA_IT_LOG, `${line}\n`);
  }
};
const log = (message: string) => print(`    ${message}`);

async function timed<T>(what: string, action: () => Thenable<T> | Promise<T>): Promise<T> {
  const started = Date.now();
  const result = await action();
  log(`${what}: ${Date.now() - started} ms`);
  return result;
}

async function waitForLanguage(document: vscode.TextDocument, languageId: string): Promise<vscode.TextDocument> {
  for (let i = 0; i < 50 && document.languageId !== languageId; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === document.uri.toString()) ?? document;
  }
  return document;
}

const tests: [string, (api: AvaloniaServices, root: vscode.Uri) => Promise<void>][] = [
  [
    'discovers the catalog projects and picks the desktop head',
    async (api) => {
      const projects = await timed('project discovery', () => api.projects.findAllProjects({ avaloniaOnly: true }));
      log(projects.map((p) => `${p.name} (${p.isExecutable ? 'exe' : 'lib'}, Avalonia ${p.avaloniaVersion ?? '?'})`).join(', '));
      assert.ok(projects.some((p) => p.name === 'ControlCatalog'));
      await api.startup.refresh();
      assert.equal(api.startup.startupProject?.name, 'ControlCatalog.Desktop');
    },
  ],
  [
    'opens Avalonia .xaml files as AXAML and toggles code-behind',
    async (_api, root) => {
      const uri = vscode.Uri.joinPath(root, 'ControlCatalog', 'Pages', 'ButtonsPage.xaml');
      const document = await waitForLanguage(await vscode.workspace.openTextDocument(uri), 'axaml');
      assert.equal(document.languageId, 'axaml');
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('avalonia.navigation.toggleCodeBehind');
      assert.ok(
        vscode.window.activeTextEditor?.document.uri.path.endsWith('/Pages/ButtonsPage.xaml.cs'),
        vscode.window.activeTextEditor?.document.uri.path,
      );
      await vscode.commands.executeCommand('avalonia.navigation.toggleCodeBehind');
      assert.ok(vscode.window.activeTextEditor?.document.uri.path.endsWith('/Pages/ButtonsPage.xaml'));
    },
  ],
  [
    'custom control registry over the whole catalog',
    async (api) => {
      const controls = await timed('registry scan', () => api.registry.controls());
      const byKind = new Map<string, string[]>();
      for (const control of controls) {
        byKind.set(control.kind, [...(byKind.get(control.kind) ?? []), control.name]);
      }
      for (const [kind, names] of byKind) {
        log(`${kind} (${names.length}): ${names.slice(0, 12).join(', ')}${names.length > 12 ? ', …' : ''}`);
      }
      const custom = controls.filter((c) => c.kind === 'templated' || c.kind === 'control');
      for (const control of custom) {
        log(
          `  ${control.fullName}: base ${control.baseType}, ${control.properties.length} props` +
            `${control.hasRender ? ', Render' : ''}${control.needsArguments ? ', needs ctor args' : ''}` +
            `${control.themes.length ? `, themes: ${control.themes.map((t) => t.source).join(' ')}` : ''}${control.missingTheme ? ', MISSING THEME' : ''}`,
        );
      }
      const pages = controls.filter((c) => c.kind === 'user');
      const withoutMarkup = pages.filter((c) => !c.markupUri).map((c) => c.name);
      log(`UserControls without resolved markup: ${withoutMarkup.length ? withoutMarkup.join(', ') : 'none'}`);
      assert.ok(pages.length > 50, `only ${pages.length} UserControls`);
      assert.ok(pages.find((c) => c.name === 'ButtonsPage')?.markupUri?.path.endsWith('/Pages/ButtonsPage.xaml'));
    },
  ],
  [
    'IntelliSense on a catalog page',
    async (_api, root) => {
      const uri = vscode.Uri.joinPath(root, 'ControlCatalog', 'Pages', 'ButtonsPage.xaml');
      const document = await waitForLanguage(await vscode.workspace.openTextDocument(uri), 'axaml');
      const text = document.getText();
      const buttonAt = document.positionAt(text.indexOf('<Button ') + 2);
      const hover = await timed('hover on <Button>', () =>
        vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, buttonAt),
      );
      const hoverText = hover.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : ''))).join(' ');
      assert.match(hoverText, /Button/);

      // Attribute completions right after `<Button `.
      const attributeAt = document.positionAt(text.indexOf('<Button ') + '<Button '.length);
      const attributes = await timed('attribute completions', () =>
        vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, attributeAt),
      );
      const labels = attributes.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
      log(`${labels.length} attribute items, e.g. ${labels.slice(0, 8).join(', ')}`);
      assert.ok(labels.includes('Content') && labels.includes('Command'), labels.slice(0, 30).join(', '));

      const xClass = document.positionAt(text.indexOf('x:Class="') + 'x:Class="'.length + 5);
      const definitions = await timed('x:Class definition', () =>
        vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', uri, xClass),
      );
      const target = definitions.map((d) => ('targetUri' in d ? d.targetUri : d.uri).path);
      assert.ok(
        target.some((p) => p.endsWith('/ButtonsPage.xaml.cs')),
        target.join(', '),
      );

      // A custom control from the catalog's own namespace.
      const main = vscode.Uri.joinPath(root, 'ControlCatalog', 'MainView.xaml');
      const mainDoc = await waitForLanguage(await vscode.workspace.openTextDocument(main), 'axaml');
      const pageTag = mainDoc.getText().search(/<pages:\w+/);
      if (pageTag >= 0) {
        const pageDefs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
          'vscode.executeDefinitionProvider',
          main,
          mainDoc.positionAt(pageTag + 8),
        );
        log(
          `definition of ${
            mainDoc
              .getText()
              .slice(pageTag, pageTag + 30)
              .split(/\s/)[0]
          }: ${pageDefs.map((d) => ('targetUri' in d ? d.targetUri : d.uri).path.split('/').pop()).join(', ') || 'none'}`,
        );
        assert.ok(pageDefs.length > 0);
      }
    },
  ],
  [
    'i18n scan of the catalog, then extract a slice and build',
    async (api, root) => {
      const project = (await api.projects.findAllProjects({ avaloniaOnly: true })).find((p) => p.name === 'ControlCatalog');
      assert.ok(project);
      const set = await api.localization.resolve(project);
      const items = await timed('extraction scan', () => api.extraction.scan(set));
      const files = new Map<string, number>();
      for (const item of items) {
        const name = item.fileUri.path.split('/').slice(-2).join('/');
        files.set(name, (files.get(name) ?? 0) + 1);
      }
      const selected = items.filter((i) => i.selected);
      log(`${items.length} candidates (${selected.length} preselected) in ${files.size} files`);
      log(
        `busiest: ${[...files]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([f, n]) => `${f} ${n}`)
          .join(', ')}`,
      );
      const byLanguage = (language: string, picked: boolean) => items.filter((i) => i.language === language && i.selected === picked);
      for (const [title, list] of [
        ['axaml preselected', byLanguage('axaml', true)],
        ['axaml not selected', byLanguage('axaml', false)],
        ['csharp preselected', byLanguage('csharp', true)],
        ['csharp not selected', byLanguage('csharp', false)],
      ] as const) {
        const step = Math.max(1, Math.floor(list.length / 25));
        log(`--- ${title} (${list.length}), every ${step}th:`);
        for (let i = 0; i < list.length; i += step) {
          const item = list[i];
          log(
            `  ${item.fileUri.path.split('/').pop()}:${item.line} [${item.confidence}: ${item.reason}] ${JSON.stringify(item.value).slice(0, 70)} -> ${item.key}${item.supported ? '' : ` (unsupported: ${item.note})`}`,
          );
        }
      }

      // Extract the preselected strings of a few pages and make sure the project still compiles.
      const slice = new Set([
        'ButtonsPage.xaml',
        'CalendarPage.xaml',
        'TextBoxPage.xaml',
        'ComboBoxPage.xaml',
        'DialogsPage.xaml',
        'DialogsPage.xaml.cs',
        'MainWindowViewModel.cs',
      ]);
      const chosen = selected.filter((i) => i.supported && slice.has(i.fileUri.path.split('/').pop()!));
      const keys = new Map(chosen.map((i) => [i.id, i.key]));
      const result = await timed(`apply ${keys.size} extractions`, () => api.extraction.apply(set, items, keys));
      log(`extracted ${result.extracted}, skipped files: ${result.skippedFiles.length ? result.skippedFiles.join(', ') : 'none'}`);
      assert.equal(result.skippedFiles.length, 0);

      // Asynchronously: these tests run in the extension host, which must stay responsive.
      const { execFile } = await import('node:child_process');
      const build = await new Promise<{ status: number; stdout: string; stderr: string }>((resolve) =>
        execFile(
          'dotnet',
          ['build', 'ControlCatalog.Desktop', '-nologo', '-v', 'q', '-clp:NoSummary'],
          { cwd: root.fsPath, maxBuffer: 64 * 1024 * 1024 },
          (error, stdout, stderr) => resolve({ status: error ? 1 : 0, stdout, stderr }),
        ),
      );
      const errors = [
        ...new Set(
          `${build.stdout}${build.stderr}`
            .split(/\r?\n/)
            .filter((l) => /error/i.test(l))
            .map((l) => l.replace(/\s*\[[^\]]+\.csproj\]$/, '').replace(/^.*[\\/]ws[\\/]/, '')),
        ),
      ];
      assert.equal(build.status, 0, errors.slice(0, 15).join('\n'));
      log('dotnet build after extraction succeeded');
    },
  ],
  [
    'theme variants and families change the rendered frame',
    async (api, root) => {
      type Change = Parameters<Parameters<typeof api.preview.onDidChangeState>[0]>[0];
      type Frame = Extract<Change, { kind: 'frame' }>;
      // Last frame or error once the preview has been quiet for a moment.
      const settle = (timeoutMs: number, quietMs = 2500) =>
        new Promise<Change | undefined>((resolve) => {
          let last: Change | undefined;
          let quiet: NodeJS.Timeout | undefined;
          let deadline: NodeJS.Timeout | undefined;
          const finish = () => {
            clearTimeout(overall);
            clearTimeout(quiet);
            clearTimeout(deadline);
            subscription.dispose();
            resolve(last);
          };
          const overall = setTimeout(finish, timeoutMs);
          const subscription = api.preview.onDidChangeState((change) => {
            if (process.env.AVALONIA_IT_TRACE && change.kind !== 'frame') log(`[event] ${JSON.stringify(change).slice(0, 400)}`);
            if (
              (change.kind === 'frame' && change.width > 100) ||
              (change.kind === 'problem' && change.problem && change.problem.kind !== 'warning')
            ) {
              last = change;
              clearTimeout(quiet);
              quiet = setTimeout(finish, quietMs);
              // Blinking carets and animations never go quiet: stop 8 s after the first result.
              deadline ??= setTimeout(finish, 8000);
            }
          });
        });
      const snapshots = process.env.AVALONIA_IT_SNAPSHOTS;
      const variants = [
        { theme: 'Default', themeFamily: 'Fluent' },
        { theme: 'Light', themeFamily: 'Fluent' },
        { theme: 'Dark', themeFamily: 'Fluent' },
        { theme: 'Light', themeFamily: 'Simple' },
        { theme: 'Dark', themeFamily: 'Simple' },
        { theme: 'Default', themeFamily: 'HighContrast' },
      ] as const;
      const problems: string[] = [];
      // AVALONIA_IT_PAGES: comma-separated workspace-relative files (default: ControlCatalog pages).
      const pages = process.env.AVALONIA_IT_PAGES?.split(',') ?? [
        'ControlCatalog/MainWindow.xaml',
        'ControlCatalog/Pages/ButtonsPage.xaml',
        'ControlCatalog/Pages/CompositionPage.axaml',
      ];
      for (const page of pages) {
        await api.preview.applySettings({ theme: 'Default', themeFamily: 'Fluent', culture: '', device: 'design', inspector: false });
        const opened = settle(300_000);
        await vscode.window.showTextDocument(vscode.Uri.joinPath(root, ...page.split('/')), { viewColumn: vscode.ViewColumn.One });
        await vscode.commands.executeCommand('avalonia.preview.openToSide');
        await opened;
        const stats: Record<string, { brightness: number; colorful: number }> = {};
        const frames: Record<string, FrameData> = {};
        for (const settings of variants) {
          const name = `${settings.themeFamily}-${settings.theme}`;
          // Animated pages never go quiet: take the last frame after 20 s at most.
          if (process.env.AVALONIA_IT_TRACE) log(`[step] ${name} at ${new Date().toISOString()}`);
          const settled = settle(20_000);
          await api.preview.applySettings({ culture: '', device: 'design', inspector: false, ...settings });
          const change = await settled;
          if (change?.kind !== 'frame') {
            problems.push(
              `${page} ${name}: ${change?.kind === 'problem' ? `${change.problem?.title} ${change.problem?.message ?? ''}`.slice(0, 200) : 'no frame'}`,
            );
            continue;
          }
          const frame = (change as Frame).frame;
          stats[name] = frameStats(frame);
          frames[name] = { ...frame, data: frame.data.slice() };
          if (snapshots) {
            savePng(frame, `${snapshots}/${page.split('/').pop()}-${name}.png`);
          }
        }
        log(
          `${page}: ${Object.entries(stats)
            .map(([k, v]) => `${k} ${v.brightness}`)
            .join(', ')}`,
        );
        const light = stats['Fluent-Light']?.brightness;
        const dark = stats['Fluent-Dark']?.brightness;
        if (light !== undefined && dark !== undefined && light - dark < 60) {
          problems.push(`${page}: Light (${light}) and Dark (${dark}) look alike`);
        }
        const simpleDark = stats['Simple-Dark']?.brightness;
        if (stats['Simple-Light'] && simpleDark !== undefined && stats['Simple-Light'].brightness - simpleDark < 60) {
          problems.push(`${page}: Simple Light and Simple Dark look alike`);
        }
        if (
          frames['HighContrast-Default'] &&
          frames['Fluent-Dark'] &&
          differingPixels(frames['HighContrast-Default'], frames['Fluent-Dark']) < 0.001
        ) {
          problems.push(`${page}: High contrast looks like plain Dark`);
        }
      }
      await api.preview.applySettings({ theme: 'Default', themeFamily: 'Fluent', culture: '', device: 'design', inspector: false });
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      assert.equal(problems.length, 0, problems.join('\n'));
    },
  ],
  [
    'live preview of many catalog pages, themes and families',
    async (api, root) => {
      type Change = Parameters<Parameters<typeof api.preview.onDidChangeState>[0]>[0];
      const isOutcome = (c: Change) =>
        (c.kind === 'frame' && c.width > 100) || (c.kind === 'problem' && !!c.problem && c.problem.kind !== 'warning');
      // The final state after a change: the last frame/problem once the preview has been quiet for a moment
      // (a document switch can still deliver the previous document's last frame or error first).
      const settle = (timeoutMs: number, quietMs = 2500) =>
        new Promise<Change | undefined>((resolve) => {
          let last: Change | undefined;
          let quiet: NodeJS.Timeout | undefined;
          let deadline: NodeJS.Timeout | undefined;
          const finish = () => {
            clearTimeout(overall);
            clearTimeout(quiet);
            clearTimeout(deadline);
            subscription.dispose();
            resolve(last);
          };
          const overall = setTimeout(finish, timeoutMs);
          const subscription = api.preview.onDidChangeState((change) => {
            if (isOutcome(change)) {
              last = change;
              clearTimeout(quiet);
              quiet = setTimeout(finish, quietMs);
              // Blinking carets and animations never go quiet: stop 8 s after the first result.
              deadline ??= setTimeout(finish, 8000);
            }
          });
        });
      const describe = (what: string, change: Change | undefined, ms: number) =>
        change === undefined
          ? `${what}: TIMEOUT after ${ms} ms`
          : change.kind === 'frame'
            ? `${what}: frame ${change.width}x${change.height} (${ms} ms)`
            : `${what}: ${change.kind === 'problem' ? `${change.problem?.kind} ${change.problem?.title} ${change.problem?.message ?? ''}`.replace(/\s+/g, ' ').slice(0, 260) : change.kind}`;

      const pages = [
        'MainView.xaml',
        'Pages/ButtonsPage.xaml',
        'Pages/CalendarPage.xaml',
        'Pages/ColorPickerPage.xaml',
        'Pages/TreeViewPage.xaml',
        'Pages/TextBoxPage.xaml',
        'Pages/CustomDrawing.xaml',
        'Pages/DialogsPage.xaml',
        'Pages/CompositionPage.axaml',
        'Pages/DataValidationPage.axaml',
        'Pages/ListBoxPage.xaml',
        'Pages/SliderPage.xaml',
        'Pages/ContextMenuPage.xaml',
        'Pages/PointersPage.xaml',
        'TransparentStyles.axaml',
      ];
      const results: string[] = [];
      let first = true;
      for (const page of pages) {
        const uri = vscode.Uri.joinPath(root, 'ControlCatalog', ...page.split('/'));
        const settled = settle(first ? 300_000 : 60_000);
        const started = Date.now();
        await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One });
        await vscode.commands.executeCommand('avalonia.preview.openToSide');
        const line = describe(page, await settled, Date.now() - started);
        results.push(line);
        log(line);
        first = false;
      }

      // Theme variants and families on a ContentPage root and on a TabbedPage root (never wrapped).
      for (const page of ['Pages/ButtonsPage.xaml', 'Pages/CompositionPage.axaml']) {
        await vscode.window.showTextDocument(vscode.Uri.joinPath(root, 'ControlCatalog', ...page.split('/')), {
          viewColumn: vscode.ViewColumn.One,
        });
        await vscode.commands.executeCommand('avalonia.preview.openToSide');
        await settle(60_000);
        for (const settings of [
          { theme: 'Dark', themeFamily: 'Fluent' },
          { theme: 'Light', themeFamily: 'Simple' },
          { theme: 'Default', themeFamily: 'HighContrast' },
          { theme: 'Default', themeFamily: 'Fluent', inspector: true },
        ] as const) {
          const settled = settle(60_000);
          const started = Date.now();
          await api.preview.applySettings({ culture: '', device: 'design', inspector: false, ...settings });
          const line = describe(`${page} ${JSON.stringify(settings)}`, await settled, Date.now() - started);
          results.push(line);
          log(line);
        }
      }
      await api.preview.applySettings({ theme: 'Default', themeFamily: 'Fluent', culture: '', device: 'design', inspector: false });

      const failed = results.filter((r) => !/: frame /.test(r));
      log(`${results.length - failed.length}/${results.length} previews rendered`);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      assert.equal(failed.length, 0, failed.join('\n'));
    },
  ],
];

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<AvaloniaServices>('avalonia-studio.avalonia-studio');
  assert.ok(extension, 'extension not found');
  const api = await extension.activate();
  const root = vscode.workspace.workspaceFolders![0].uri;
  const failures: string[] = [];
  // AVALONIA_IT_ONLY=theme runs only the tests whose name contains that text.
  const only = process.env.AVALONIA_IT_ONLY;
  for (const [name, test] of tests) {
    if (only && !name.includes(only)) {
      continue;
    }
    try {
      await test(api, root);
      print(`  ✔ ${name}`);
    } catch (error) {
      print(`  ✖ ${name}\n    ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      failures.push(name);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} catalog test(s) failed`);
  }
}
