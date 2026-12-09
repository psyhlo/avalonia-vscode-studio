# Avalonia Studio for VS Code

[![CI](https://github.com/psyhlo/avalonia-vscode-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/psyhlo/avalonia-vscode-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Complete tooling for [Avalonia UI](https://avaloniaui.net) development in VS Code: a custom-control-aware live AXAML previewer, schema-driven IntelliSense and refactorings, project & item scaffolding, build/run integration, and an end-to-end localization (i18n) suite.

## Requirements

- **VS Code** `1.90.0` or newer
- **.NET SDK** `8.0` / `9.0` / `10.0` (for building, running, scaffolding, and the live previewer)
- **Avalonia UI** `11.x` or `12.x` (legacy Avalonia `0.10` item templates are also supported)

## Features

### AXAML Language & IntelliSense

Driven by a metadata schema generated directly from official Avalonia assemblies (`data/avalonia-schema.json`: 366 types, 154 enums, and XML docs from Avalonia 12.1.4, DataGrid, and ColorPicker) plus an incremental live index of your workspace C# code.

- **Syntax & Snippets**: `.axaml` / `.paml` association, TextMate grammar highlighting markup extensions (`{Binding …}`, `{x:Static …}`), attached properties, and `x:` / `d:` directives, plus snippets.
- **IntelliSense**:
  - Elements, property elements (`Grid.RowDefinitions`), and custom controls via `xmlns:local`.
  - Properties, events, attached properties (`Grid.Row`, `ToolTip.Tip`, `Design.Width`), and `x:` directives.
  - Enum & boolean values, named colors, and code-behind event handlers.
  - Style selectors (types, `:pseudo-classes`, `.classes`, `#names`, `/template/`) and `Setter Property/Value` scoped to the selector target type.
  - Markup extensions, `StaticResource` / `DynamicResource` keys, `x:Static lang:Strings.Key`, and compiled binding paths resolved from `x:DataType` (including `[ObservableProperty]` and `[RelayCommand]` members).
- **Hover**: Documentation for types, properties, and enums; translations for localized keys; `x:Key` resource previews; and inline SVG previews for `PathIcon` / `Path` `Data`, `StreamGeometry`, and geometry resources.
- **Go to Definition (`F12`)**: Jump from `x:Class`, `x:DataType`, event handlers, binding paths, resource keys, custom controls, `x:Name` usages, and C# `Strings.Key` / `Localizer.Get("Key")` references.
- **Color Picker**: Inline swatches for `#RGB` / `#ARGB` / `#RRGGBB` / `#AARRGGBB` and named colors, written back in Avalonia's alpha-first format.
- **Inlay Hints**: Default-language text displayed inline next to localized keys in AXAML and C# (`avalonia.inlayHints.localizedValues`).
- **Refactorings (`Ctrl+.`)**:
  - **Wrap with** `Border`, `Grid`, `StackPanel`, `ScrollViewer`, etc.
  - **Extract to UserControl**: preserves `xmlns` declarations, `x:DataType`, and multi-element layout containers.
  - **Generate ViewModel**: follows project MVVM conventions and wires `xmlns:vm`, `x:DataType`, and `Design.DataContext`.

### Live Previewer & Custom-Control Sandbox

`Avalonia: Open Preview to the Side` (`Ctrl+K V`, or the preview button in the editor title) follows the active `.axaml` editor and re-renders **as you type** without saving or rebuilding for XAML edits.

- **How it works**: Evaluates the target project with MSBuild, launches `Avalonia.Designer.HostApp` via `dotnet exec`, and communicates over the local `avalonia-remote` TCP/BSON protocol to render RGBA frames onto an interactive canvas.
  - Shared library views automatically preview through the referencing desktop head (e.g., `MyApp.Desktop`).
  - Runs from a private per-user shadow copy inside VS Code's `globalStorageUri`, keeping your `bin/` directory unlocked for `dotnet build` and `Run`.
- **Interactive Controls & Toolbar**:
  - Zoom (`Ctrl + wheel`, `Ctrl + / - / 0`, Fit / 100%).
  - Theme simulation: **Fluent**, **Simple** (when `Avalonia.Themes.Simple` is referenced), and **High contrast** (custom high-contrast Fluent palette), in Light or Dark variants.
  - **Language switcher** to preview any culture managed in the Translation Studio.
  - Device presets (Desktop 1080p, Laptop, Tablet, Mobile, or Custom dimensions).
  - Full pointer, wheel, and keyboard/text forwarding for live hover, pressed, and scroll states.
- **Custom-Control-Aware Sandbox**:
  - **Theme auto-resolution**: Automatically injects unmerged `ControlTheme` / `Style` files into the preview while warning that the control will be unstyled at runtime until merged in `App.axaml`.
  - **Wireframe fallback** (`avalonia.preview.wireframeFallback`): Renders dashed diagnostic placeholders (preserving layout placement and showing bounds/reason) for DI-only controls, designer exceptions, or files with C# compile errors.
  - **Isolated preview**: Preview a `.cs` custom control directly without an AXAML host.
  - **Inspector overlay**: Outlines every custom control with live property tooltips.
  - **Background builds** (`avalonia.preview.autoBuildOnSave`): Incrementally rebuilds on C# save while keeping the last good preview frame visible.

### Localization (i18n) Suite

- **Extract Localizable Strings** (Command Palette, Explorer context menu, Projects view, or `Ctrl+.`):
  - **AXAML**: Extracts UI attributes (`Text`, `Content`, `Header`, `Title`, `Watermark`, `PlaceholderText`, `ToolTip.Tip`, custom `StyledProperty` strings) and element text while ignoring bindings, resources, `{}` escapes, URIs, names, and `Design.*`.
  - **C#**: Lexer + context analysis extracts UI assignments, dialogs/notifications, validation attributes (`[Required]`, `[Display]`), ViewModel fields/properties (including `[ObservableProperty]`), and `FormattedText`, converting interpolated strings to `string.Format`. Automatically skips logging, exceptions, `nameof`, constants, paths, URLs, SQL, regexes, and user-configured exclusion rules.
- **Two Formats (`avalonia.i18n.format`)**:
  - **`resx`**: `Lang/Strings.resx` + strongly typed `Strings.Designer.cs` and `.csproj` items (`{x:Static lang:Strings.Key}` / `Strings.Key`).
  - **`axaml`**: `Lang/Strings.axaml` merged into `App.axaml` + generated `Localizer.SetLanguage(...)` (`{DynamicResource Key}` / `Localizer.Get("Key")`).
- **Translation Studio (`Avalonia: Open Translation Manager`)**:
  - Inline grid editing across all cultures (preserves XML formatting and comments).
  - Missing/unused filters, clickable code-usage links, cross-file key rename, Add Language wizard, and formula-safe CSV import/export.
  - Optional AI auto-translate via any OpenAI-compatible HTTPS (or loopback HTTP) endpoint, with API keys stored in VS Code `SecretStorage`, explicit send confirmation, and placeholder validation.

### Scaffolding, Control Center & Workspace Integration

- **Create New Project…**: Guided wizard wrapping `dotnet new avalonia.mvvm|xplat|app` (installs `Avalonia.Templates` if missing and reads supported `--framework` / `--mvvm` options dynamically).
- **New Avalonia Item**: `Window`, `UserControl`, `TemplatedControl`, `ResourceDictionary`, and `Styles` with namespace inference (including `Directory.Build.props` & Central Package Management), optional ViewModel generation (`CommunityToolkit.Mvvm`, `ReactiveUI`, or plain), automatic `App.axaml` registration, and project-matching line endings / C# language version.
- **Toggle AXAML ↔ Code-Behind (`Alt+O`)**: Switches between `.axaml` and `.axaml.cs` / `.cs` and can generate missing code-behind from `x:Class`.
- **Avalonia Control Center (Activity Bar)**:
  - **Quick Actions & Project**: Live preview host status badge, startup project/theme/culture selectors, Build/Run, and one-click scaffolding.
  - **Discovered Custom Controls**: Inspects workspace controls (`StyledProperty`, `DirectProperty`, `AttachedProperty`, `Render()`, themes), flags missing/unmerged themes or DI constructors, and offers inline preview, insert, and navigation.
  - **Localization Overview** & **Projects** trees.
- **Visual Settings UI** (`Avalonia: Open Extension Settings UI`): Manifest-driven User/Workspace settings editor synced with `settings.json`.
- **DevTools Helper**: Detects Avalonia `11` vs `12+` and adds `Avalonia.Diagnostics` / `AvaloniaUI.DiagnosticsSupport` as a Debug-only package via `dotnet add package`, while verifying `WithDeveloperTools()` / `AttachDevTools()`.
- **File Nesting**: Optional `.axaml.cs` under `.axaml` and `.Designer.cs` under `.resx` (`avalonia.fileNesting.mode`).

## Security & Workspace Trust

Avalonia Studio supports VS Code's **Restricted Mode** (`capabilities.untrustedWorkspaces.supported = "limited"`):

- Building, running, scaffolding, package installation, MSBuild evaluation, and launching the live previewer are disabled until you trust the workspace.
- Sensitive settings (`avalonia.dotnet.path`, `avalonia.preview.designerHostPath`, `avalonia.i18n.translation.endpoint`, `avalonia.i18n.translation.model`) are restricted to **User (application)** scope so untrusted repositories cannot hijack binaries or exfiltrate API keys.
- Translation API keys are stored exclusively in VS Code `SecretStorage` and sent only over `https://` (or `http://` on loopback).

See [SECURITY.md](SECURITY.md) for the full security model and vulnerability reporting instructions, and [docs/AUDIT_FIXES.md](docs/AUDIT_FIXES.md) for the detailed security & quality audit remediation log.

## Development

```sh
npm ci
npm run compile            # type-check + bundle extension & webviews to dist/
npm run watch              # incremental bundle watcher (used by F5 debugging)
npm run check-types        # strict TypeScript checks (Node + webview tsconfigs)
npm run lint               # type-aware ESLint across src/ and test/
npm test                   # fast unit tests (node:test) for all pure modules
npm run test:integration   # VS Code integration smoke tests (set AVALONIA_IT_BUILD=1 for build + previewer)
npm run package            # production minified bundle
npm run vsix               # build .vsix package
```

Unit test fixtures in `test/fixtures/` are unmodified outputs of `dotnet new avalonia.mvvm` and `avalonia.xplat` (Avalonia 12.1.4).

## Repository Layout

```text
├── package.json                  extension manifest (commands, menus, keybindings, settings, grammar, tasks)
├── esbuild.mjs                   bundles src/ → dist/extension.js, webviews → dist/webview/, tests → out/
├── language-configuration.json   brackets, comments, folding, and indentation for AXAML
├── syntaxes/axaml.tmLanguage.json
├── snippets/axaml.code-snippets
├── src/
│   ├── extension.ts              activation, command registration, lifecycle & process cleanup
│   ├── constants.ts              command IDs, context keys, and state keys
│   ├── project/                  static MSBuild/CPM evaluation, ProjectService, csproj editing
│   ├── scaffolding/              item templates, App.axaml registration, ProjectWizard, template help parser
│   ├── controls/                 custom C# control analysis and incremental CustomControlRegistry
│   ├── language/                 Avalonia schema, AXAML context, C# outline, colors, geometry, refactorings,
│   │                             incremental ProjectIndex, AxamlAnalyzer, and VS Code language providers
│   ├── navigation/               AXAML ↔ code-behind toggle
│   ├── workspace/                StartupProjectManager, launch args, build/run tasks, file nesting
│   ├── devtools/                 Avalonia DevTools diagnostics & setup helper
│   ├── i18n/                     AXAML/C# extractors, keys, resx/axaml dictionaries, CSV, refactoring,
│   │                             LocalizationService, TranslationStudioPanel, AutoTranslator
│   ├── preview/                  BSON codec, designerProtocol, DesignerSession, DesignTimeSandbox,
│   │                             xamlTransforms, PreviewTargetResolver, shadowCopy, PreviewManager
│   ├── ui/                       Control Center sidebar, Custom Controls/i18n/Projects trees, SettingsPanel,
│   │                             StatusBarManager, CSP-hardened webview HTML shell
│   ├── webview/                  browser-side apps (studio, home, preview, settings) bundled to dist/webview/
│   ├── xaml/                     offset-preserving XML tokenizer and lightweight AXAML helpers
│   └── util/                     config, logger, dotnet CLI, bounded process runner, naming, workspace helpers
├── data/avalonia-schema.json     generated Avalonia metadata (controls, properties, events, enums, docs)
├── tools/schema-gen/             .NET tool that regenerates data/avalonia-schema.json
├── docs/AUDIT_FIXES.md           detailed security & quality audit remediation log
└── test/                         unit tests (163 tests), fixtures, and VS Code integration tests
```

## Contributing & License

- Contributions are welcome — please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
- Release history is tracked in [CHANGELOG.md](CHANGELOG.md).
- Licensed under the [MIT License](LICENSE).
