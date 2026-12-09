# Changelog

All notable changes to **Avalonia Studio for VS Code** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-09

### Added

- **Automated Release & Maintenance Workflows**: Added `.github/workflows/release.yml` (automated VSIX packaging, GitHub Release publishing, and optional VS Code Marketplace / Open VSX publishing), `.github/workflows/integration.yml` (VS Code integration tests under `xvfb-run` with `.NET 10 SDK`), and `.github/workflows/update-schema.yml` (`npm run schema:gen`).
- **Host-Adapter Unit Tests**: Extracted pure `KeyedAsyncMutex` (`src/util/asyncMutex.ts`), `validateSettingValue()` (`src/ui/settingsProtocol.ts`), and `sanitizePreviewSettings()` (`src/preview/previewProtocol.ts`) with 7 new unit tests in `test/host-adapters.test.ts` (**170/170** unit tests passing).
- **Formatting & Cross-OS Parity**: Added Prettier (`.prettierrc.json`, `npm run format`, `npm run format:check`), `.editorconfig`, LF checkout enforcement in `.gitattributes`, and expanded CI to `ubuntu-latest` (Node 22 & 24) and `windows-latest` (Node 22).
- **Visual Showcase**: Added extension icon (`media/icon.png`), UI screenshots, and an animated showcase GIF (`docs/images/demo.gif`) in `README.md`.

## [0.2.0] - 2026-12-09

### Security

- **Workspace Trust & Restricted Settings**: Marked `avalonia.i18n.translation.endpoint` and `avalonia.i18n.translation.model` as `application`-scoped and added them to `capabilities.untrustedWorkspaces.restrictedConfigurations`; `config.ts` now reads both strictly from `globalValue`.
- **Translation Endpoint & Secret Handling**: Enforced HTTPS (or HTTP strictly on loopback `localhost`/`127.0.0.1`/`::1`) in `validateTranslationEndpoint()`, disabled HTTP redirects (`redirect: 'error'`), added a 60-second request timeout with single `429` retry, and redacted API keys from error messages.
- **Webview Hardening**: Escaped webview HTML `<title>`, tightened Content Security Policy (`base-uri 'none'; form-action 'none'`; removed `data:` from `img-src`), blocked `innerHTML`/`outerHTML`/`srcdoc` in the DOM helper `h()`, escaped CSS selectors with `CSS.escape()`, and enforced strict key/scope/type allowlists in `SettingsPanel` and workspace-boundary checks for `openLocation` in `TranslationStudioPanel`.
- **BSON & Designer Protocol Hardening**: Added full bounds checking, NUL-terminator validation, prototype-pollution protection (`Object.defineProperty`), and a 64-level nesting depth cap in `bson.ts`; added a 128 MB frame limit, non-slab-pinning buffer slicing, pixel buffer copying, and dimension sanitization in `designerProtocol.ts`.
- **Shadow Copy Isolation & Path Safety**: Moved preview shadow copies out of shared `/tmp` into private `globalStorageUri/preview-shadow` (`0o700` permissions), added symlink unlinking and stale-file pruning, enforced path-containment checks across preview/i18n/scaffolding, and rejected leading hyphens and Windows reserved device names (`CON`, `NUL`, `PRN`, `AUX`, `COM1-9`, `LPT1-9`) in `naming.ts`.
- **CSV Formula Neutralization**: Prefixed formula-triggering values (`=`, `+`, `-`, `@`, tab, CR) on CSV export.
- **Dependencies**: Updated `fast-xml-parser` in `package-lock.json` to eliminate all production `npm audit --omit=dev` vulnerabilities (0 critical/high/moderate/low in production dependencies).

### Fixed

- **Previewer Lifecycle & Process Cleanup**:
  - Replaced blocked `window.prompt()` in the preview webview with a host `showInputBox` round-trip (`pickCustomSize`).
  - Added monotonic `generation` and `xamlSequence` guards, `disposed` checks, per-panel disposable cleanup, and awaited `disposeAndWait()` before rebuilding.
  - Closed the designer TCP listener after the first connection, rejected pending `start()` calls on early dispose, terminated orphaned host processes with `SIGKILL`/`taskkill /T /F` escalation, and tracked/cleaned up active subprocesses on extension deactivate.
  - Attached an `error` listener before `.unref()` in `stopBuildServers` and added 4 MB output caps and `ProcessTimeoutError` in `runProcess`.
- **MSBuild & Project Evaluation**:
  - Fixed Central Package Management (CPM) by merging `Directory.Packages.props` properties during evaluation.
  - Fixed intra-file and cross-file self-appending properties (e.g., `$(TargetFrameworks);net9.0-browser`) and preserved versions on `PackageReference Update`.
  - Bounded recursive MSBuild property expansion (depth, steps, length, and cycle detection) against expansion DoS.
  - Fixed BOM stripping, `parseMsBuildJsonProperties()` robustness, and non-sticky error caching in `PreviewTargetResolver`.
- **XML, XAML, Sandbox & Scaffolding**:
  - Stripped illegal XML 1.0 control characters, escaped single quotes in XML attributes, handled `<` inside unquoted attributes, and guarded invalid Unicode code points in numeric entities.
  - Fixed self-closing `<ResourceDictionary.MergedDictionaries />` expansion and XML-escaped duplicate detection in `appRegistration.ts`.
  - Fixed balanced tag insertion in `DesignTimeSandbox.ts`, regex escaping in `controlsMentioned()`, XML-escaped attributes in `isolatedControlXaml()`, and cross-platform path normalization in `previewTargets.ts`.
  - Fixed single-quoted attribute handling and XML escaping in `csprojEdit.ts`, and validated `viewName`/`className` in `ItemGenerator.ts`.
- **Localization (i18n)**:
  - Serialized concurrent per-project resource mutations via an async mutex in `LocalizationService` and checked `applyEdit()` results before notifying listeners.
  - Prevented `$`-pattern replacement corruption in `.resx` and AXAML dictionary renames, rejected C# keywords as resource keys, fixed UTF-16 comment masking, improved fenced JSON parsing and `{{}}` placeholder validation, collapsed catastrophic ReDoS patterns in `globToRegExp`, and honored `ignoredTypes`/`ignoredAttributes` in `ExtractionService`.
- **Language Intelligence, C# Outline & UI**:
  - Fixed positional `record` parsing and generic base-type stripping in `csharpOutline.ts`.
  - Fixed `AxamlAnalyzer` disposal and non-sticky error cache, bounded SVG geometry bounds/length, fixed `extractToUserControl` xmlns prefix collision, eliminated quadratic regex in `axamlContext.ts`, and used safe `Object.prototype.hasOwnProperty` lookups in `colors.ts`, `schema.ts`, and `nestingPatterns.ts`.
  - Removed obsolete `src/pendingFeatures.ts` dead module and cleaned up stale TextMate grammar, manifest test, and `schema-gen` issues.

### Changed

- **Performance**:
  - Converted `ProjectIndex` to per-file incremental caching (`classesByFile`/`resourcesByFile` with dirty/deleted tracking), ignoring `bin`/`obj`/`node_modules`/`.git`/`.vs` and avoiding $O(N^2)$ base-member lookups.
  - Split theme caching in `CustomControlRegistry` so `.cs` edits no longer re-scan all AXAML files, and replaced $O(N^2)$ partial-class scans with a `Map`.
  - Cached `Directory.Build.props`/`Directory.Packages.props` in `ProjectService` and parallelized file stat/copy loops with bounded concurrency.
- **Documentation, Linting & Repository Setup**:
  - Added `LICENSE` (MIT), `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, detailed `docs/AUDIT_FIXES.md`, GitHub CI workflow, and issue/PR templates.
  - Configured type-aware ESLint (`eslint.config.mjs`, `npm run lint`) with `@typescript-eslint/no-floating-promises` and security rules, integrated into CI.
  - Added 28 security and hardening unit tests in `test/security-and-hardening.test.ts` (163 unit tests + 17 VS Code integration tests passing).

## [0.1.2] - 2025-10-15

### Fixed

- Fixed live previewer behavior on Linux and hybrid multi-target solutions.
- Stopped lingering `.NET` build servers when the extension exits.

## [0.1.1] - 2025-10-15

### Added

- Avalonia Control Center Activity Bar sidebar (Quick Actions, Discovered Custom Controls, Localization Overview, Projects).
- Custom-control-aware design-time sandbox (theme auto-resolution, wireframe fallback, inspector overlay, isolated control preview, background rebuilds).
- Visual Extension Settings UI panel synchronized with `settings.json`.

## [0.1.0] - 2025-10-15

### Added

- Initial release covering Phases 1–5:
  - AXAML TextMate grammar, language configuration, and snippets.
  - Project & item scaffolding, code-behind toggle, startup target selector, build/run tasks, DevTools helper, and file nesting.
  - Localization suite (AXAML + C# string extraction, `.resx` / AXAML dictionary managers, Translation Studio, CSV import/export, OpenAI-compatible auto-translate).
  - Live AXAML previewer over the `avalonia-remote` protocol with zoom, theme, culture, and device presets.
  - AXAML IntelliSense, hovers, Go to Definition, color picker, inlay hints, and Wrap / Extract / Generate ViewModel refactorings.
