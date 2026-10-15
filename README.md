# Avalonia Studio for VS Code

Tooling for [Avalonia UI](https://avaloniaui.net) development in VS Code: scaffolding, AXAML language support, build/run integration, and (in upcoming phases) a live previewer, IntelliSense and an end-to-end localization suite.

## Status

| Phase | Scope | State |
| --- | --- | --- |
| 1 | Manifest, build tooling, AXAML grammar, language configuration, snippets | Done |
| 2 | Activation, project model, item and project scaffolding, code-behind toggle, startup project / TFM status bar, build & run tasks, DevTools helper, file nesting | Done |
| 3 | Localization: string extractor (AXAML + C#), `.resx` / AXAML dictionary manager, Translation Studio, quick fix, auto-translate; Activity Bar sidebar | Done |
| 4 | Live previewer: designer host process, avalonia-remote protocol client, canvas webview with zoom/theme/culture/device controls | Done |
| 5 | AXAML IntelliSense, hovers, go-to-definition, color picker, inlay hints, Wrap/Extract/Generate ViewModel refactorings | Done |

Commands for later phases are already declared in the manifest. Until their phase lands, running one shows a message that names the planned phase.

## Features (Phases 1–2)

- **AXAML language**: `.axaml`/`.paml` association, a TextMate grammar that highlights markup extensions (`{Binding …}`, `{x:Static …}`), attached properties, and `x:`/`d:` directives, plus snippets.
- **Create New Project…**: a wizard that wraps `dotnet new avalonia.mvvm|xplat|app`. It installs `Avalonia.Templates` if they are missing, and it reads the `--framework` and `--mvvm` choices from the installed template version.
- **New Avalonia Item** (Explorer context menu or palette): Window, UserControl, TemplatedControl, ResourceDictionary, Styles.
  - The namespace comes from the project's `RootNamespace` (including `Directory.Build.props`) plus the folder path.
  - Optional ViewModel: a `Views/X` item gets its ViewModel in `ViewModels/X`. The generator reuses the project's `ViewModelBase` and detects CommunityToolkit.Mvvm, ReactiveUI, or neither.
  - Styles, ResourceDictionary and TemplatedControl items are registered in `App.axaml` (`StyleInclude` / `ResourceInclude`). Formatting and comments are preserved.
  - Generated files follow the project's line endings and C# version (file-scoped namespaces only when C# 10 or later is available). Avalonia 0.10 projects get legacy templates.
- **Toggle AXAML ↔ code-behind** (`Alt+O`). It also covers `Control.axaml` ↔ `Control.cs`, and it can create a missing code-behind from `x:Class`.
- **Status bar target selector**: switch the startup project (Desktop/Browser/Android/iOS heads) and the target framework. **Build** and **Run** execute as VS Code tasks with the `$msCompile` problem matcher. Mobile heads run via `-t:Run`.
- **DevTools helper**: checks for DevTools and offers to add them.
  - Avalonia 12+ gets `AvaloniaUI.DiagnosticsSupport`; Avalonia 11 gets `Avalonia.Diagnostics` pinned to the Avalonia version.
  - Referenced projects count too, because cross-platform solutions keep DevTools in the shared project.
  - The package is added with `dotnet add package`, which handles central package management, and the reference is limited to Debug builds.
  - The helper also checks that `WithDeveloperTools()` / `AttachDevTools()` is called somewhere.
- **File nesting**: `.axaml.cs` nests under `.axaml` and `.Designer.cs` under `.resx`. This is configured once, can be undone, and is controlled by `avalonia.fileNesting.mode`.

Building, running and adding packages require a trusted workspace.

## Avalonia Control Center (Activity Bar)

The **Avalonia Control Center** icon (`avalonia-explorer`) opens four panels:

- **Quick Actions & Project**:
  - a preview-host status badge (Idle / Compiling / Ready / Error; click it in the error state for the log)
  - dropdowns for the startup project, preview theme (Fluent / Simple / High contrast) and preview language
  - Run / Build
  - action cards: Live Preview, Extract Strings, Translations, New Window / UserControl / TemplatedControl, Clean & Rebuild Preview Host, Code-behind, ViewModel
  - a localization summary
- **Discovered Custom Controls**: every C# class deriving (directly or through your own base classes) from Control, TemplatedControl, UserControl, Panel, ContentControl or ItemsControl, grouped by namespace.
  - Expanding a control shows its `StyledProperty` / `DirectProperty` / `AttachedProperty`, a `Render()` override, and its ControlTheme/Style.
  - Warnings flag a TemplatedControl with no theme (it renders 0×0), a theme not merged in App.axaml, and constructors that need DI.
  - Inline actions: **Preview in isolation** (eye), **Insert into the active AXAML editor** (plus; adds `xmlns:local`) and **Go to definition**.
- **Localization (i18n) Overview**: progress per language (`bg-BG: 92% [4 missing]`), scan the active file, open the Translation Studio.
- **Projects**: projects, target frameworks and packages, with Run / Build / Set as startup.

**Settings UI** (`Avalonia: Open Extension Settings UI`, the gear in the sidebar or the status bar): tabs for the Previewer, Localization (including visual tag lists for C# exclusion rules) and Code Generation & MVVM.
- It edits User or Workspace settings and stays in sync with `settings.json`.
- Field metadata comes from the extension manifest, so the UI always matches the real settings.

**Status bar:** `$(flame) Avalonia: <project>` (switch target), `$(globe) i18n: <culture>` (switch the preview language; also shows when the host is compiling or failed), and `$(gear) Avalonia Settings`.

**Editor title bar:** live preview (for `.axaml`, and for `.cs` files declaring a custom control), the code-behind toggle, and "extract strings from this file".

## Custom-control-aware previewer

- **Theme auto-resolution:** ControlTheme/Style files that target your controls but are not merged by App.axaml are injected into the preview. A TemplatedControl therefore renders instead of being invisible; the tree warns that it will be invisible at runtime until merged.
- **Wireframe fallback** (`avalonia.preview.wireframeFallback`):
  - **What becomes a wireframe:** controls that cannot be created are drawn as dashed placeholders showing their name, bounds (Width × Height, Margin, Padding), bound properties and the reason. They keep their Grid/Dock/Canvas placement. This covers:
    - controls without a public parameterless constructor (DI)
    - controls named in a designer exception (the preview retries automatically)
    - controls in files with C# build errors
  - **On a build failure,** the preview keeps rendering the last successful build. A badge lists each wireframe and jumps to its `.cs` line.
- **Background builds** (`avalonia.preview.autoBuildOnSave`): saving C# rebuilds incrementally while the current preview stays up, because the designer runs from a shadow copy. A fixed build reloads automatically.
- **Isolated preview:** preview a `.cs` control without any AXAML. The previewer generates a host with the control, sample text for its string properties, and its theme.
- **Inspector overlay** (toolbar): outlines and names every custom control, with its property values in a tooltip.
- **Theme families:**
  - **Fluent:** the app's own theme.
  - **Simple:** Avalonia's Simple theme, when the project references `Avalonia.Themes.Simple`.
  - **High contrast:** a high-contrast Fluent palette, since Avalonia 12 has no built-in high-contrast variant.
- **More settings:** global preview resources (`avalonia.preview.globalResources`) and the transport port (`avalonia.preview.transportPort`).

## Language intelligence (Phase 5)

The AXAML features are driven by a schema generated from the real Avalonia assemblies (`data/avalonia-schema.json`: 366 types, 154 enums and XML docs from Avalonia 12.1.4, DataGrid and ColorPicker). It is produced by `tools/schema-gen`. Your own C# is indexed on the fly.

- **IntelliSense:**
  - **Elements:** element names, property elements (`Grid.RowDefinitions`), and your controls via `xmlns:local`.
  - **Attributes:** properties, events, attached properties (`Grid.Row`, `ToolTip.Tip`, `Design.Width`) and `x:` directives.
  - **Values:** enum and boolean values, named colors, and event handlers from the code-behind.
  - **Styles:** style selectors (types, `:pseudo-classes`, `.classes`, `#names`, `/template/`) and `Setter Property/Value` for the style's target type.
  - **Markup extensions:** extension names, `StaticResource`/`DynamicResource` keys, `x:Static lang:Strings.Key`, binding arguments and modes.
  - **Bindings:** compiled-binding paths resolved from `x:DataType`, including `[ObservableProperty]` and `[RelayCommand]` members.
- **Hover:** shows docs for types and properties, enum values, every translation of a localized key, `x:Key` resources, and an SVG preview of `PathIcon`/`Path` `Data`, `StreamGeometry` and geometry resources.
- **Go to Definition (F12):**
  - `x:Class` and `x:DataType` go to the class; event handlers go to the method.
  - Binding paths go to the ViewModel property.
  - Resource keys go to the `.resx`/dictionary entry or the `x:Key`.
  - Custom controls go to their class; `x:Name` goes to its code-behind usage.
  - In C#, `Strings.Key` and `Localizer.Get("Key")` go to the resource entry.
- **Color picker:** inline swatches for `#RGB/#ARGB/#RRGGBB/#AARRGGBB` and named colors on brush/color properties, written back in Avalonia's alpha-first format.
- **Inlay hints:** the default-language text appears next to localized keys in AXAML and C# (`avalonia.inlayHints.localizedValues`).
- **Refactorings (`Ctrl+.`):**
  - **Wrap with** Border/Grid/StackPanel/ScrollViewer/….
  - **Extract to UserControl**: the new control keeps the xmlns declarations and `x:DataType`, and multiple elements keep their panel.
  - **Generate ViewModel**: uses the project's MVVM conventions and wires `xmlns:vm`, `x:DataType` and `Design.DataContext`.
- **Verification:** the integration test runs every refactoring on the template project and then builds it.

## Live previewer (Phase 4)

`Avalonia: Open Preview to the Side` (`Ctrl+K V`, or the preview button in the editor title) opens a panel that follows the active `.axaml` editor and re-renders **as you type**; nothing needs to be saved or rebuilt for XAML changes.

- **How it works:** the extension evaluates the project with MSBuild (`TargetPath`, deps/runtimeconfig, `AvaloniaPreviewerNetCoreToolPath`) and launches `Avalonia.Designer.HostApp` with `dotnet exec`. It then speaks the *avalonia-remote* protocol over a local TCP socket (framed BSON messages) and draws the RGBA frames on a canvas.
  - Files in a shared library are previewed through the desktop head that references the library (for example `XApp.Desktop`).
  - The designer runs from a shadow copy of `bin/`, so your own `dotnet build`/Run is never blocked by locked DLLs.
- **Toolbar:**
  - zoom in/out/100%/fit (also Ctrl + wheel and Ctrl +/−/0)
  - Light/Dark theme simulation
  - **language switcher** that previews any translated culture from the Translation Studio
  - device presets (1080p desktop, laptop, tablet, mobile, custom)
  - rebuild/restart
- **Interaction:** the preview is interactive (pointer, wheel and text input are forwarded), so hover, pressed and scroll states work.
- **Errors:** XAML errors appear in a banner with a clickable line and keep the last good frame visible. Build errors (C# and Avalonia `AVLN` diagnostics) are listed with links.
- **Rebuilds:**
  - The project is built automatically when its output is missing or older than its sources (`avalonia.preview.buildBeforePreview`).
  - Saving C# code marks the preview *out of date* and offers a one-click rebuild.
- **Verification:** the protocol was verified against Avalonia 12.1.4. The integration test renders the template window, checks error reporting and recovery, switches to a mobile preset in dark mode, and builds the project while the preview is running.

## Localization (Phase 3)

- **Extract Localizable Strings** (palette, Explorer folder/file, Projects view, `Ctrl+.` on a string) opens the Translation Studio's *Extract* tab with every candidate, its confidence, context and an editable key.
  - **AXAML:** `Text`, `Content`, `Header`, `Title`, `Watermark`, `PlaceholderText`, `ToolTip.Tip`… and element text such as `<Button>Save</Button>`. Bindings, resources, `{}` escapes and URIs are ignored, as are `Design.*` blocks and names.
  - **C#:** a lexer plus context analysis picks up UI property assignments, dialogs/notifications, `[Required(ErrorMessage = …)]` / `[Display(Name = …)]`, and ViewModel fields and properties (including `[ObservableProperty]` partial properties). Interpolated strings become `string.Format`.
  - **Never extracted:** `Console`/`Debug`/`Trace`, `ILogger`/Serilog/NLog calls, exceptions, `nameof`, `const`, comparisons, switch labels, indexer keys, paths, URLs, SQL, regexes and non-UI attributes.
  - Your own rules come from the Settings UI: ignored invocations, ignored types (e.g. `AuditLog`) and ignored attributes.
  - String `StyledProperty`s of your custom controls (`<local:Badge Text="New">`, `badge.Caption = "…"`) and `new FormattedText("…")` in `Render()` are extracted as UI text.
- **Two formats** (`avalonia.i18n.format`):
  - **resx**: `Lang/Strings.resx`, plus a generated `Strings.Designer.cs` and csproj generator items. AXAML uses `{x:Static lang:Strings.Key}` and C# uses `Strings.Key`. Attribute arguments become `ErrorMessageResourceType`/`ResourceType` pairs.
  - **axaml**: `Lang/Strings.axaml` merged into `App.axaml`, plus a generated `Localizer` with `Localizer.SetLanguage("bg-BG")` for runtime switching. AXAML uses `{DynamicResource Key}` and C# uses `Localizer.Get("Key")`.
- **Translation Studio** (`Avalonia: Open Translation Manager`): a grid of key × language with inline editing that writes straight to the files (formatting and comments preserved). It also has:
  - missing and unused filters, plus usage links to the exact file and line
  - key rename, which updates every reference
  - an Add Language wizard
  - CSV import/export
  - ✨ auto-translate through any OpenAI-compatible endpoint. The key is kept in secret storage, you confirm before anything is sent, and placeholders are validated.
- Generated output is verified by building the real `avalonia.mvvm` template after extraction in both formats.

## Development

```sh
npm install
npm run compile            # type-check + bundle to dist/
npm run watch              # incremental bundle (F5 uses this)
npm test                   # unit tests (node:test) for all VS Code–independent modules
npm run test:integration   # smoke tests inside a downloaded VS Code against test/fixtures/workspace
                           # (set AVALONIA_IT_BUILD=1 to also build the project and run the live previewer)
npm run vsix               # package
```

The unit test fixtures in `test/fixtures` are unmodified output of `dotnet new avalonia.mvvm` and `avalonia.xplat` (Avalonia 12.1.4).

## Layout

```
├── package.json                  manifest: commands, menus, keybindings, settings, grammar, tasks
├── esbuild.mjs                   bundles src/ → dist/extension.js (and tests → out/)
├── language-configuration.json   brackets, comments, folding and indentation for AXAML
├── syntaxes/axaml.tmLanguage.json
├── snippets/axaml.code-snippets
├── src/
│   ├── extension.ts              activation, command registration, shared services
│   ├── constants.ts              command ids, context keys, state keys, pending-command table
│   ├── pendingFeatures.ts        stubs for commands of later phases
│   ├── project/
│   │   ├── msbuild.ts            static MSBuild evaluation (properties, CPM, TFMs, Avalonia version)
│   │   ├── ProjectService.ts     project discovery, caching and folder → namespace mapping
│   │   └── csprojEdit.ts         DevTools package selection and Debug-only reference edits
│   ├── scaffolding/
│   │   ├── templates.ts          Window/UserControl/TemplatedControl/ResourceDictionary/Styles/ViewModel/code-behind
│   │   ├── appRegistration.ts    StyleInclude/ResourceInclude insertion into App.axaml
│   │   ├── ItemGenerator.ts      "New Avalonia Item" flow
│   │   ├── templateHelp.ts       parses `dotnet new <template> --help`
│   │   └── ProjectWizard.ts      "Create New Project" flow
│   ├── controls/                 controlAnalysis (pure), CustomControlRegistry (custom C# control discovery)
│   ├── language/                 schema, axamlContext, csharpOutline, colors, geometry, refactorings (pure);
│   │                             ProjectIndex, AxamlAnalyzer, completion/hover/definition/colors/inlay/code actions
│   ├── navigation/codeBehind.ts  AXAML ↔ code-behind toggle
│   ├── workspace/
│   │   ├── StartupProjectManager.ts  status bar selector, build/run tasks
│   │   ├── launchArgs.ts         dotnet arguments per platform
│   │   ├── fileNesting.ts        explorer.fileNesting configuration
│   │   └── nestingPatterns.ts
│   ├── devtools/diagnostics.ts   DevTools verification/installation
│   ├── i18n/                     extraction (axamlExtractor, csharpLexer, csharpExtractor), keys, resx/axaml
│   │                             dictionaries, refactor, LocalizationService, ExtractionService,
│   │                             TranslationStudioPanel, AutoTranslator, code action
│   ├── preview/                  bson, designerProtocol, DesignerSession (host process + TCP), DesignTimeSandbox
│   │                             (theme injection, wireframes, inspector, isolated host), xamlTransforms
│   │                             (theme/size/culture), previewTargets, PreviewTargetResolver, shadowCopy, PreviewManager
│   ├── ui/                       ControlCenterSidebarProvider, CustomControlsTreeProvider, SettingsPanel,
│   │                             StatusBarManager, Projects/Localization trees, webview HTML shell
│   ├── webview/                  browser-side apps (studio, home, preview, settings) bundled to dist/webview
│   ├── xaml/                     XML tokenizer with offsets, comment masking, root/x:Class parsing
│   └── util/                     config, logger, dotnet CLI, process runner, naming, workspace helpers
├── data/avalonia-schema.json     generated Avalonia metadata (controls, properties, events, enums, docs)
├── tools/schema-gen/             .NET tool that regenerates the schema for another Avalonia version
└── test/                         unit tests, fixtures, integration smoke tests
```

Modules that don't import `vscode` (`msbuild`, `templates`, `appRegistration`, `xmlText`, `naming`, and others) can be unit-tested directly. 
