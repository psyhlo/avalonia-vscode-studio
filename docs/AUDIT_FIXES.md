# Security & Quality Audit — Remediation Log

This document records every finding from the comprehensive codebase audit of **Avalonia Studio for VS Code**, the root cause, the files updated to remediate it, and how each fix is verified.

---

## Summary

- **Files changed**: 75 source/config/test files updated, 1 obsolete file deleted (`src/pendingFeatures.ts`), 1 comprehensive test suite added (`test/security-and-hardening.test.ts`).
- **Verification**:
  - `npm run check-types` (`tsconfig.json` + `tsconfig.webview.json`): **0 errors**
  - `npm run lint` (`eslint.config.mjs` with type-aware `@typescript-eslint/no-floating-promises`): **0 errors, 0 warnings**
  - `npm test`: **163/163 unit tests passing** across 45 suites (including 28 new security & hardening tests)
  - `AVALONIA_IT_BUILD=1 npm run test:integration`: **17/17 VS Code integration tests passing** (including real `dotnet build` + live previewer rendering, wireframe fallback, isolated control preview, and error recovery)
  - `npm run package`: **clean production bundle**
  - `npm audit --omit=dev`: **0 vulnerabilities** in production dependencies

---

## P0 — Security Hardening

### 1. Workspace Trust & Sensitive Translation Settings
- **Issue**: `avalonia.i18n.translation.endpoint` and `avalonia.i18n.translation.model` could be overridden by `.vscode/settings.json` in an untrusted repository, risking exfiltration of the user's stored translation API key to an attacker-controlled endpoint.
- **Fix**:
  - Added both settings to `capabilities.untrustedWorkspaces.restrictedConfigurations` and marked them `"scope": "application"` in `package.json`.
  - Updated `translationEndpoint()` and `translationModel()` in `src/util/config.ts` to read strictly from `inspect(...)?.globalValue`.
  - Added path, identifier, culture, and XML NCName validation for i18n configuration readers in `src/util/config.ts`.
  - Added explicit `vscode.workspace.isTrusted` enforcement in `PreviewTargetResolver.evaluate()`, `PreviewManager`, and `ProjectWizard` (`ensureTrusted()`).

### 2. Translation API Transport, Redirects & Secret Redaction
- **Issue**: Auto-translation allowed arbitrary HTTP URLs, followed redirects (potentially leaking `Authorization: Bearer` headers across origins), had no request timeout, and could leak secrets in error payloads.
- **Fix**:
  - Added pure `validateTranslationEndpoint()` in `src/i18n/translationPrompt.ts` (re-exported by `src/i18n/AutoTranslator.ts`), enforcing `https://` or `http://` strictly on loopback (`localhost`, `127.0.0.1`, `::1`).
  - Set `redirect: 'error'`, added a 60-second `AbortController` timeout, added single-retry handling for HTTP `429`, implemented `redactSecret()`, and replaced plain-object lookups with own-property checks.
- **Verified by**: `test/security-and-hardening.test.ts` (`translation endpoint & prompt hardening`).

### 3. Webview CSP, HTML/DOM Sinks & Message Validation
- **Issue**: Webview titles were unescaped, CSP lacked `base-uri 'none'` / `form-action 'none'` and permitted `data:` in `img-src`, the DOM helper `h()` allowed assigning raw `innerHTML`/`outerHTML`/`srcdoc`, `SettingsPanel` wrote arbitrary keys without allowlisting, and `TranslationStudioPanel` opened arbitrary URIs.
- **Fix**:
  - Escaped `<title>` and hardened CSP in `src/ui/webviewHtml.ts`.
  - Blocked `innerHTML`, `outerHTML`, and `srcdoc` in `src/webview/dom.ts`.
  - Added `ALLOWED_KEYS`, `validateValue()`, `scope` validation, `userOnly` enforcement, untrusted default `'user'` scope, and a `disposed` guard in `src/ui/settingsProtocol.ts` and `src/ui/SettingsPanel.ts`, plus `CSS.escape()` in `src/webview/settings/main.ts`.
  - Added a `disposed` guard and restricted `openLocation` to `file:` URIs inside active workspace folders in `src/i18n/TranslationStudioPanel.ts`.

### 4. BSON Codec Bounds, Depth & Prototype Pollution
- **Issue**: `src/preview/bson.ts` lacked bounds checks, nesting depth limits, NUL-terminator validation, and assigned decoded keys directly to `{}` (allowing `__proto__` pollution).
- **Fix**:
  - Added strict offset/length bounds checks for headers, strings, binary buffers, and primitives.
  - Added `MAX_BSON_DEPTH = 64`, `nameEnd` and trailing NUL validation, NUL rejection in `cstring()`, and `Object.defineProperty` key assignment to prevent prototype pollution while keeping `Object.prototype`.
- **Verified by**: `test/security-and-hardening.test.ts` (`BSON hardening`).

### 5. Private Shadow Copy & Path Traversal / Naming Safety
- **Issue**: Preview shadow copies were written under shared `os.tmpdir()` with default permissions, did not remove symlinks or stale files, and project/item names allowed leading hyphens or Windows reserved device names.
- **Fix**:
  - Relocated shadow copies under private `globalStorageUri/preview-shadow` with `0o700` directory mode, symlink unlinking, stale file pruning, and bounded copy concurrency (`COPY_CONCURRENCY = 8`) in `src/preview/shadowCopy.ts` and `src/preview/PreviewManager.ts`.
  - Rejected leading hyphens (`-`) and Windows reserved names (`CON`, `NUL`, `PRN`, `AUX`, `COM1–9`, `LPT1–9`) and tightened `IDENTIFIER_START` in `src/util/naming.ts`.
  - Added path-containment validation in `PreviewManager.ts`, `LocalizationService.ts`, `ProjectWizard.ts`, and `ItemGenerator.ts`, plus `SAFE_FRAMEWORK` validation for target frameworks.
- **Verified by**: `test/security-and-hardening.test.ts` (`naming hardening`).

### 6. CSV Formula Injection Neutralization
- **Issue**: Exporting translations to CSV wrote raw strings starting with `=`, `+`, `-`, `@`, `\t`, or `\r`, enabling spreadsheet formula injection.
- **Fix**: Neutralized formula-leading cells on export in `src/i18n/csv.ts`.
- **Verified by**: `test/security-and-hardening.test.ts` (`neutralizes CSV spreadsheet formula injection on export`).

### 7. Dependency Vulnerability Remediation
- **Issue**: `fast-xml-parser` had high/critical advisories in `package-lock.json`.
- **Fix**: Ran `npm audit fix` to patch `fast-xml-parser` cleanly without breaking changes. `npm audit --omit=dev` now reports **0 vulnerabilities** (3 remaining moderate advisories are isolated to dev-only transitive `@vscode/vsce` → `glob`/`minimatch`).

---

## P1 — Stability, Lifecycle & Correctness

### 8. Previewer Lifecycle, Protocol Framing & Process Cleanup
- **Files**: `src/util/buildServers.ts`, `src/util/process.ts`, `src/preview/designerProtocol.ts`, `src/preview/DesignerSession.ts`, `src/preview/previewProtocol.ts`, `src/webview/preview/main.ts`, `src/preview/PreviewManager.ts`, `src/extension.ts`.
- **Fixes**:
  - Replaced `window.prompt()` (blocked in VS Code webviews) with a `pickCustomSize` webview-to-host message using `vscode.window.showInputBox`.
  - Added `MAX_MESSAGE_BYTES = 128 MB`, non-concat `peek()`, non-slab-pinning `take()`, copied pixel buffers, and sanitized negative/NaN frame dimensions in `designerProtocol.ts`.
  - Closed the single-use TCP listener after first connection, cleared timers, rejected pending `start()` promises on early `dispose()`, killed the designer host on unexpected socket close, and escalated termination to `SIGKILL` / `taskkill /T /F` in `DesignerSession.ts`.
  - Added monotonic `generation` and `xamlSequence` guards, `disposed` checks, awaited `disposeAndWait()` during rebuilds, per-panel disposables, dynamic `autoOpen`, and `parseModifiers()`/`sanitizePreviewSettings()` in `PreviewManager.ts`.
  - Added `ProcessTimeoutError`, 4 MB stdout/stderr caps, process-group/tree cleanup, and `terminateActiveProcesses()` on extension `deactivate()` in `src/util/process.ts` and `src/extension.ts`.
  - Attached `child.on('error', () => undefined)` prior to `.unref()` in `src/util/buildServers.ts`.
- **Verified by**: `test/security-and-hardening.test.ts` (`designer protocol hardening`).

### 9. MSBuild Evaluation & Central Package Management (CPM)
- **Files**: `src/project/msbuild.ts`, `src/preview/PreviewTargetResolver.ts`, `src/project/csprojEdit.ts`.
- **Fixes**:
  - Merged `Directory.Packages.props` properties during evaluation so CPM version variables resolve accurately.
  - Supported intra-file and cross-file self-appending properties (e.g. `$(TargetFrameworks);net9.0-browser`) and preserved versions when `PackageReference Update` follows `Include`.
  - Added bounded recursive property expansion (`MAX_EXPANSION_DEPTH = 8`, `MAX_EXPANSION_STEPS = 200`, `MAX_EXPANSION_LENGTH = 8192`, cycle detection) to prevent billion-laughs DoS.
  - Stripped UTF-8 BOM (`/^\uFEFF/`), hardened `parseMsBuildJsonProperties()`, removed sticky rejected cache entries, and bounded `stat` concurrency (`STAT_CONCURRENCY = 16`).
  - Handled single-quoted XML attributes and proper attribute escaping in `csprojEdit.ts`.
- **Verified by**: `test/security-and-hardening.test.ts` (`MSBuild hardening and CPM fixes`).

### 10. XML / XAML Tokenizer, Sandbox & App Registration
- **Files**: `src/xaml/xmlTokenizer.ts`, `src/xaml/xmlText.ts`, `src/scaffolding/appRegistration.ts`, `src/preview/DesignTimeSandbox.ts`, `src/preview/xamlTransforms.ts`, `src/preview/previewTargets.ts`.
- **Fixes**:
  - Stripped illegal XML 1.0 control characters, escaped `'` in attributes, stopped unquoted attribute values at `<`, and validated numeric entity code points.
  - Expanded self-closing `<ResourceDictionary.MergedDictionaries />` and decoded XML entities when checking for duplicate registrations in `appRegistration.ts`.
  - Fixed balanced tag insertion when inspector wrappers and theme styles share an offset, escaped regex metacharacters in `controlsMentioned()`, XML-escaped attributes in `isolatedControlXaml()`, normalized designer paths cross-platform, and preserved column numbers during build-error deduplication.
- **Verified by**: `test/security-and-hardening.test.ts` (`XML, XAML, App registration, and sandbox fixes`).

### 11. Localization (i18n) Extraction, Refactoring & Concurrency
- **Files**: `src/i18n/LocalizationService.ts`, `src/i18n/resx.ts`, `src/i18n/axamlStrings.ts`, `src/i18n/keys.ts`, `src/i18n/translationPrompt.ts`, `src/i18n/refactor.ts`, `src/i18n/axamlExtractor.ts`, `src/i18n/csharpLexer.ts`, `src/i18n/csharpExtractor.ts`, `src/i18n/ExtractionService.ts`, `src/i18n/LocalizationCommands.ts`, `src/i18n/ExtractCodeActionProvider.ts`.
- **Fixes**:
  - Added per-project async mutex `enqueue()` in `LocalizationService`, checked `vscode.workspace.applyEdit()` return values, validated culture names in `addLanguage()`, and moved `this.notify(uri)` after writes succeed.
  - Used function-callback replacements to prevent `$`-pattern corruption on `.resx` and AXAML dictionary renames, scoped replacements to start tags only, and filtered C# reserved keywords from resource keys and generated `Designer.cs`.
  - Fixed UTF-16 offset safety in `maskCSharpComments`, handled `global using`, comments inside interpolation holes, and qualified `throw` statements; skipped AXAML text containing leading comments; collapsed catastrophic ReDoS patterns in `globToRegExp`; improved fenced JSON extraction and ignored escaped `{{}}` in placeholder validation; passed `ignoredTypes`/`ignoredAttributes` through `ExtractionService`.
- **Verified by**: `test/security-and-hardening.test.ts` (`i18n, C# outline, language, and naming hardening`).

### 12. Language Intelligence, C# Outline, UI & Cleanup
- **Files**: `src/language/csharpOutline.ts`, `src/language/AxamlAnalyzer.ts`, `src/language/geometry.ts`, `src/language/refactorings.ts`, `src/language/axamlContext.ts`, `src/language/colors.ts`, `src/language/schema.ts`, `src/language/AxamlEditorFeatures.ts`, `src/language/AxamlNavigation.ts`, `src/controls/controlAnalysis.ts`, `src/ui/*`, `src/webview/*`, `src/workspace/*`, `src/devtools/diagnostics.ts`, `src/navigation/codeBehind.ts`, `src/constants.ts`, `syntaxes/axaml.tmLanguage.json`, `tools/schema-gen/Program.cs`, `test/manifest.test.ts`.
- **Fixes**:
  - Handled positional `record` declarations without desynchronizing subsequent classes and stripped generic arguments from base types in `csharpOutline.ts`.
  - Made `AxamlAnalyzer` properly disposable with a non-sticky error cache.
  - Bounded SVG geometry parsing (finite bounds + 64 KB cap), eliminated quadratic regex in `axamlContext.ts`, prevented xmlns prefix collision in `extractToUserControl`, ignored commented `Design.DataContext` in `wireViewModel`, masked comments in `isIncludedBy`, and used `Object.prototype.hasOwnProperty` in `colors.ts`, `schema.ts`, and `nestingPatterns.ts`.
  - Deleted obsolete `src/pendingFeatures.ts` and removed stale pending-command references from `src/constants.ts`, `src/extension.ts`, and `test/manifest.test.ts`.
- **Verified by**: `test/security-and-hardening.test.ts` and `test/manifest.test.ts`.

---

## P2 — Performance Optimizations

### 13. Incremental Per-File Indexing in `ProjectIndex`
- **File**: `src/language/ProjectIndex.ts`
- **Fix**: Replaced full-workspace rescans with per-file incremental maps (`classesByFile`, `resourcesByFile`) tracked via dirty/deleted URI sets, ignored `bin`/`obj`/`node_modules`/`.git`/`.vs`, used case-safe `relativeUriPath` matching, made error handling non-sticky, and indexed base-class traversal with a `Map` to eliminate $O(N^2)$ lookups.

### 14. Split Theme Caching & $O(N)$ Control Resolution in `CustomControlRegistry`
- **File**: `src/controls/CustomControlRegistry.ts`
- **Fix**: Separated `themesCache` so C# edits no longer re-scan every `.axaml` file, replaced $O(N^2)$ partial-class scans with `partsByFullName` `Map`, and made `collectThemes()` error-tolerant.

### 15. Cached MSBuild Props & Symlink-Safe Discovery in `ProjectService`
- **File**: `src/project/ProjectService.ts`
- **Fix**: Cached `Directory.Build.props` and `Directory.Packages.props` in `propsCache`, ignored `bin`/`obj` file watcher noise, and checked `(type & vscode.FileType.File) !== 0` for symlinked files.
