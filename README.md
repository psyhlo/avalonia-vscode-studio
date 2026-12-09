<p align="center">
  <img src="media/icon.png" alt="Avalonia Studio Logo" width="128" height="128" />
</p>

<h1 align="center">Avalonia Studio for VS Code</h1>

<p align="center">
  <strong>Complete, fast, security-hardened tooling for <a href="https://avaloniaui.net">Avalonia UI</a> in Visual Studio Code.</strong><br/>
  Live AXAML Previewer • Custom-Control Sandbox • Schema-Driven IntelliSense • MVVM Scaffolding • End-to-End Localization Studio
</p>

<p align="center">
  <a href="https://github.com/psyhlo/avalonia-vscode-studio/actions/workflows/ci.yml">
    <img src="https://github.com/psyhlo/avalonia-vscode-studio/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/psyhlo/avalonia-vscode-studio/releases/latest">
    <img src="https://img.shields.io/github/v/release/psyhlo/avalonia-vscode-studio?color=7c3aed&label=Release" alt="Latest Release" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" />
  </a>
  <img src="https://img.shields.io/badge/VS%20Code-1.90%2B-007ACC.svg" alt="VS Code 1.90+" />
  <img src="https://img.shields.io/badge/Avalonia%20UI-11%20%7C%2012-8b5cf6.svg" alt="Avalonia UI 11 | 12" />
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> •
  <a href="#features">Features</a> •
  <a href="#installation">Installation</a> •
  <a href="#shortcuts--commands">Shortcuts</a> •
  <a href="#security--workspace-trust">Security</a> •
  <a href="#development">Development</a>
</p>

---

<p align="center">
  <img src="docs/images/demo.gif" alt="Avalonia Studio Interactive Overview — Live Previewer, Translation Studio, Control Center & Settings UI" width="100%" />
  <br/>
  <sub><b>Avalonia Studio in Action</b> — real-time interactive AXAML Previewer (Inspector &amp; DI Wireframe fallback), multi-locale Translation Studio, Control Center sidebar, and visual Settings UI.</sub>
</p>

---

## Why Avalonia Studio?

Developing cross-platform Avalonia UI apps in VS Code shouldn't require juggling half a dozen extensions or rebuilding after every XAML tweak. **Avalonia Studio** bundles the entire design, coding, refactoring, and localization workflow into one lightweight, zero-bloat extension:

| Area | Highlights |
| --- | --- |
| **Live Previewer** | Interactive as-you-type rendering via `Avalonia.Designer.HostApp`, shadow-copied assemblies (never locks `bin/`), shared library → desktop head resolution, zoom, device presets, Light/Dark & Fluent/Simple/High-Contrast themes, live culture switching |
| **Custom-Control Sandbox** | Automatic theme injection for unmerged `ControlTheme`s, dashed **Wireframe fallback** for DI-only or broken controls (keeps layout intact), **Inspector overlay**, **Isolated `.cs` control preview**, and background C# rebuilds on save |
| **AXAML IntelliSense** | Driven by real Avalonia 12.1.4 metadata (`366` types, `154` enums, XML docs) + incremental live C# index: elements, attached properties, compiled bindings (`[ObservableProperty]`, `[RelayCommand]`), style selectors, SVG geometry hover, inline color picker, Go to Definition (`F12`), inlay hints |
| **Refactorings & Scaffolding** | `Wrap with…`, `Extract to UserControl`, `Generate ViewModel`, `Create New Project` wizard (`dotnet new`), `New Avalonia Item` with CPM & `App.axaml` auto-registration, AXAML ↔ code-behind toggle (`Alt+O`), DevTools setup helper, file nesting |
| **Localization (i18n) Studio** | Extracts UI strings from AXAML **and** C# (skipping logs, exceptions, SQL, URLs, paths, custom exclusions), supports `.resx` (`Strings.Designer.cs`) & AXAML dictionaries (`Localizer`), grid editor, cross-file key rename, CSV import/export, and optional OpenAI-compatible AI auto-translate |
| **Control Center & Settings UI** | Dedicated Activity Bar sidebar (host status badge, startup project/theme/culture pickers, discovered custom controls tree, localization overview) + manifest-driven visual Settings editor synced with `settings.json` |

---

## Screenshots

### Live AXAML Previewer & Custom-Control Sandbox

<p align="center">
  <img src="docs/images/live-previewer.png" alt="Avalonia Studio Live AXAML Previewer with Inspector & Wireframe Fallback" width="100%" />
  <br/>
  <sub>Real-time interactive rendering over <code>avalonia-remote</code> with Fluent/Simple/High-Contrast themes, device presets, culture switcher, custom-control Inspector, and DI Wireframe fallback.</sub>
</p>

### Translation Studio (End-to-End Localization)

<p align="center">
  <img src="docs/images/translation-studio.png" alt="Avalonia Translation Studio" width="100%" />
  <br/>
  <sub>Edit <code>.resx</code> or AXAML string dictionaries side-by-side across cultures, filter missing/unused keys, jump directly to AXAML & C# usages, export formula-safe CSV, or auto-translate missing entries with placeholder validation.</sub>
</p>

### Avalonia Control Center & Visual Settings UI

<table>
  <tr>
    <td width="34%" valign="top" align="center">
      <img src="docs/images/control-center.png" alt="Avalonia Control Center Sidebar" width="100%" />
      <br/>
      <sub><b>Control Center Sidebar</b><br/>Host status, startup target, theme &amp; locale switchers, quick actions, and i18n progress.</sub>
    </td>
    <td width="66%" valign="top" align="center">
      <img src="docs/images/settings-ui.png" alt="Avalonia Studio Visual Settings UI" width="100%" />
      <br/>
      <sub><b>Visual Settings UI</b><br/>Tabbed User/Workspace editor synchronized with <code>settings.json</code> and Workspace Trust boundaries.</sub>
    </td>
  </tr>
</table>

---

## Requirements

- **VS Code** `1.90.0` or newer
- **.NET SDK** `8.0`, `9.0`, or `10.0` (required for building, running, scaffolding, and the live previewer)
- **Avalonia UI** `11.x` or `12.x` *(legacy Avalonia `0.10` item templates are also supported)*

---

## Installation

### Option 1: Install from GitHub Releases (Recommended)

1. Download the latest `avalonia-studio-*.vsix` from the [Releases page](https://github.com/psyhlo/avalonia-vscode-studio/releases/latest).
2. Install via the VS Code CLI:
   ```sh
   code --install-extension avalonia-studio-0.2.1.vsix
   ```
   Or in VS Code: open the **Extensions** view (`Ctrl+Shift+X`) → **`...` menu** → **Install from VSIX…**.

### Option 2: Build from Source

```sh
git clone https://github.com/psyhlo/avalonia-vscode-studio.git
cd avalonia-vscode-studio
npm ci
npm run vsix
code --install-extension avalonia-studio-0.2.1.vsix
```

---

## Features

<details open>
<summary><b>Live Previewer &amp; Custom-Control Sandbox</b></summary>

- **As-you-type rendering**: Open with `Ctrl+K V` or the editor title button — edits render immediately over a local TCP/BSON `avalonia-remote` connection with full pointer, scroll, and keyboard forwarding.
- **Zero DLL locks**: Launches `Avalonia.Designer.HostApp` from a private per-user shadow copy inside VS Code's `globalStorageUri`, so `dotnet build` and `Run` never fail with file-lock errors.
- **Multi-project & cross-platform aware**: Opening an `.axaml` file inside a shared library automatically previews through its referencing desktop head (e.g., `MyApp.Desktop`).
- **Theme families & variants**: Switch between **Fluent**, **Simple** (when `Avalonia.Themes.Simple` is referenced), and a **High contrast** palette in Light or Dark mode.
- **Custom-control resilience**:
  - Auto-injects unmerged `ControlTheme` / `Style` files into the preview while flagging missing `App.axaml` merges in the Custom Controls tree.
  - **Wireframe fallback** (`avalonia.preview.wireframeFallback`): Replaces controls that require DI constructors, throw designer exceptions, or live in files with C# compile errors with dashed layout-preserving diagnostic placeholders.
  - **Isolated preview**: Preview any custom C# control file directly without creating a host AXAML view.
  - **Inspector overlay**: Outlines every custom control with its name and live property values.
  - **Background rebuilds** (`avalonia.preview.autoBuildOnSave`): Incrementally rebuilds on C# save while keeping the last good preview visible.

</details>

<details>
<summary><b>AXAML Language Intelligence &amp; Refactorings</b></summary>

- **Schema-backed IntelliSense**: Generated directly from Avalonia 12.1.4 assemblies (`data/avalonia-schema.json`: `366` types, `154` enums, XML docs, `DataGrid`, `ColorPicker`) combined with a fast per-file incremental index of your workspace C# and AXAML files.
- **Smart completions**: Elements, property elements (`Grid.RowDefinitions`), custom controls (`xmlns:local`), attached properties (`Grid.Row`, `ToolTip.Tip`, `Design.Width`), style selectors (`:pseudo-classes`, `.classes`, `#names`, `/template/`), `StaticResource`/`DynamicResource` keys, and compiled bindings from `x:DataType` (including CommunityToolkit `[ObservableProperty]` and `[RelayCommand]`).
- **Rich hovers**: Type/property docs, enum values, localized key translations across all cultures, resource definitions, and inline **SVG previews** for `PathIcon`/`Path` `Data` and `StreamGeometry`.
- **Navigation & decorators**: Go to Definition (`F12`) across AXAML & C#, inline alpha-first color picker (`#AARRGGBB` + named colors), and localized value inlay hints.
- **Code Actions (`Ctrl+.`)**:
  - **Wrap with** `Border`, `Grid`, `StackPanel`, `ScrollViewer`, etc.
  - **Extract to UserControl** (preserves `xmlns`, `x:DataType`, and multi-element containers).
  - **Generate ViewModel** (matches project MVVM toolkit and wires `xmlns:vm`, `x:DataType`, and `Design.DataContext`).

</details>

<details>
<summary><b>End-to-End Localization (i18n) Suite</b></summary>

- **Smart string extraction** (AXAML + C#): Detects UI attributes, element text, custom `StyledProperty` strings, `FormattedText`, dialogs, validation attributes (`[Required]`, `[Display]`), and ViewModel properties — while automatically skipping logging (`ILogger`, Serilog, NLog, `Console`, `Debug`), exceptions, `nameof`, constants, URLs, file paths, SQL, regexes, and custom exclusion rules.
- **Two storage formats (`avalonia.i18n.format`)**:
  - **`resx`**: Standard `Lang/Strings.resx` + strongly typed `Strings.Designer.cs` and `.csproj` items (`{x:Static lang:Strings.Key}` / `Strings.Key`).
  - **`axaml`**: `Lang/Strings.axaml` merged in `App.axaml` + generated `Localizer` with runtime `Localizer.SetLanguage("bg-BG")` switching (`{DynamicResource Key}` / `Localizer.Get("Key")`).
- **Translation Studio**: Inline editing (preserves XML formatting & comments), missing/unused filters, clickable code usages, cross-file key rename, Add Language wizard, formula-safe CSV import/export, and optional OpenAI-compatible AI auto-translate with placeholder validation.

</details>

<details>
<summary><b>Scaffolding, Build/Run &amp; DevTools</b></summary>

- **Create New Project…**: Guided wizard around `dotnet new avalonia.mvvm|xplat|app` (installs `Avalonia.Templates` if absent and discovers `--framework` / `--mvvm` choices dynamically).
- **New Avalonia Item**: `Window`, `UserControl`, `TemplatedControl`, `ResourceDictionary`, and `Styles` with namespace inference (supports `Directory.Build.props` and Central Package Management), optional ViewModel generation (`CommunityToolkit.Mvvm`, `ReactiveUI`, or plain), and automatic `App.axaml` registration.
- **Status bar target switcher**: Switch startup head (Desktop / Browser / Android / iOS) and target framework; Build & Run execute as VS Code tasks with `$msCompile` diagnostics.
- **DevTools helper**: Adds `AvaloniaUI.DiagnosticsSupport` (Avalonia 12+) or `Avalonia.Diagnostics` (Avalonia 11) as a Debug-only package via `dotnet add package` and verifies `WithDeveloperTools()` / `AttachDevTools()`.
- **File nesting**: Optional nesting for `.axaml.cs` under `.axaml` and `.Designer.cs` under `.resx`.

</details>

---

## Shortcuts & Commands

| Shortcut | Command | Description |
| --- | --- | --- |
| `Ctrl+K V` *(macOS: `Cmd+K V`)* | `Avalonia: Open Preview to the Side` | Open live AXAML preview beside the active editor |
| `Alt+O` | `Avalonia: Switch Between AXAML and Code-Behind` | Toggle `.axaml` ↔ `.axaml.cs` / `.cs` (or create missing code-behind) |
| `Ctrl+.` *(macOS: `Cmd+.`)* | Quick Fix / Refactorings | Wrap with container, Extract to UserControl, Generate ViewModel, Extract String |
| `F12` | Go to Definition | Jump across `x:Class`, `x:DataType`, bindings, handlers, custom controls & i18n keys |
| Command Palette | `Avalonia: Open Translation Manager` | Open the Translation Studio grid |
| Command Palette | `Avalonia: Open Extension Settings UI` | Open the visual Settings editor |
| Command Palette | `Avalonia: Create New Project…` | Launch the Avalonia project scaffolding wizard |
| Command Palette | `Avalonia: Verify / Setup DevTools` | Check or install Avalonia DevTools for Debug builds |

---

## Security & Workspace Trust

Avalonia Studio is built with defense-in-depth for VS Code's **Restricted Mode** (`capabilities.untrustedWorkspaces.supported = "limited"`):

- **No code execution in untrusted workspaces**: Building, running, scaffolding, package installation, MSBuild evaluation, and launching the previewer are blocked until you trust the workspace.
- **Application-scoped sensitive settings**: `avalonia.dotnet.path`, `avalonia.preview.designerHostPath`, `avalonia.i18n.translation.endpoint`, and `avalonia.i18n.translation.model` cannot be overridden by a repository's `.vscode/settings.json`.
- **Safe API & secret handling**: Translation API keys live exclusively in VS Code `SecretStorage`, are redacted from diagnostics, and are sent only over `https://` (or `http://` strictly on loopback) with redirects disabled.
- **Hardened webviews & protocols**: Strict nonce-gated CSP, allowlisted webview messages, bounds/depth-checked BSON decoding with prototype-pollution protection, private `0o700` shadow copies, and CSV formula neutralization.

See [SECURITY.md](SECURITY.md) for the full security policy and [docs/AUDIT_FIXES.md](docs/AUDIT_FIXES.md) for the complete security & quality audit remediation log.

---

## Development

```sh
npm ci
npm run check-types        # strict TypeScript checks (extension host + webviews)
npm run lint               # type-aware ESLint across src/ and test/
npm run format:check       # Prettier style check (use `npm run format` to fix)
npm test                   # 170 fast unit tests (node:test) for all pure modules
npm run compile            # type-check + bundle to dist/
npm run watch              # incremental esbuild watcher (used by F5 debugging)
npm run test:integration   # 17 VS Code integration tests (set AVALONIA_IT_BUILD=1 for build + live previewer)
npm run schema:gen         # regenerate data/avalonia-schema.json from Avalonia assemblies
npm run package            # production minified bundle
npm run vsix               # build .vsix package
```

Unit test fixtures in `test/fixtures/` are unmodified outputs of `dotnet new avalonia.mvvm` and `avalonia.xplat` (Avalonia 12.1.4). To regenerate `data/avalonia-schema.json` for a newer Avalonia release, see [CONTRIBUTING.md](CONTRIBUTING.md#regenerating-the-avalonia-schema).

---

## Contributing & License

- Contributions are welcome — please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
- Release history is tracked in [CHANGELOG.md](CHANGELOG.md).
- Licensed under the [MIT License](LICENSE).
