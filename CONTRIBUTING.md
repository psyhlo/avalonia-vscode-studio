# Contributing to Avalonia Studio

Thank you for your interest in contributing to **Avalonia Studio for VS Code**!

## Prerequisites

- **Node.js** 20+ (tested on Node 20 and Node 22) and `npm`
- **VS Code** 1.90.0+
- **.NET SDK** 8.0 / 9.0 / 10.0 (required for integration tests, running the live previewer, and regenerating the Avalonia schema)

## Getting Started

```sh
git clone https://github.com/psyhlo/avalonia-vscode-studio.git
cd avalonia-vscode-studio
npm ci
npm run compile
npm test
```

To debug the extension inside VS Code:

1. Open the repository folder in VS Code.
2. Start `npm run watch` (or press **F5**, which runs the watch task and launches an Extension Development Host).
3. Open any Avalonia project (for example `test/fixtures/workspace`) in the Extension Development Host window.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run check-types` | Type-check both the Node extension host (`tsconfig.json`) and webview bundles (`tsconfig.webview.json`) |
| `npm run lint` | Run type-aware ESLint across `src/` and `test/` |
| `npm run compile` | Type-check and build development bundles to `dist/` |
| `npm run watch` | Incremental `esbuild` watcher for extension and webview bundles |
| `npm run package` | Production minified build to `dist/` |
| `npm test` | Run all fast `node:test` unit tests (no VS Code host required) |
| `npm run test:integration` | Launch VS Code test runner against `test/fixtures/workspace` (set `AVALONIA_IT_BUILD=1` to include live build + previewer checks) |
| `npm run vsix` | Package the extension as a `.vsix` archive using `@vscode/vsce` |

## Architecture Overview

The codebase intentionally splits **pure TypeScript modules** (no `vscode` import, fast unit-testable under `node:test`) from **VS Code host adapters**:

- `src/project/` — Static MSBuild evaluation (`msbuild.ts`), `.csproj` editing (`csprojEdit.ts`), and workspace project discovery (`ProjectService.ts`).
- `src/xaml/` — Offset-preserving XML tokenizer (`xmlTokenizer.ts`) and lightweight AXAML inspection helpers (`xmlText.ts`).
- `src/preview/` — BSON codec (`bson.ts`), `avalonia-remote` protocol framing (`designerProtocol.ts`), designer host process manager (`DesignerSession.ts`), design-time sandbox (`DesignTimeSandbox.ts`), XAML preview transforms (`xamlTransforms.ts`), shadow copy (`shadowCopy.ts`), and webview coordinator (`PreviewManager.ts`).
- `src/language/` — Avalonia metadata schema (`schema.ts`), AXAML cursor context (`axamlContext.ts`), C# outline parser (`csharpOutline.ts`), colors, path geometry, refactorings, incremental workspace index (`ProjectIndex.ts`), analyzer, and VS Code language providers.
- `src/controls/` — Custom C# control analysis (`controlAnalysis.ts`) and incremental workspace registry (`CustomControlRegistry.ts`).
- `src/i18n/` — AXAML and C# string extractors, `.resx`/AXAML resource editors, CSV import/export, key generation, refactoring, Translation Studio webview, and OpenAI-compatible auto-translator.
- `src/scaffolding/` — Project wizard (`dotnet new`), item templates, `App.axaml` registration.
- `src/ui/` & `src/webview/` — Activity Bar Control Center, Settings UI, Status Bar, tree views, CSP-hardened webview shell, and browser-side webview apps.
- `src/util/` — Configuration, logging, `.NET` CLI helpers, bounded subprocess runner with process-tree cleanup, naming validation, and workspace guards.
- `tools/schema-gen/` — `.NET` tool that reflects over Avalonia assemblies to regenerate `data/avalonia-schema.json`.

## Regenerating the Avalonia Schema

To update `data/avalonia-schema.json` for a newer Avalonia release, update the package versions in `tools/schema-gen/SchemaGen.csproj` and run:

```sh
dotnet run --project tools/schema-gen -- data/avalonia-schema.json
```

Then run `npm test` to verify all schema-dependent unit tests pass.

## Pull Request Guidelines

- Keep new logic pure (free of `vscode` imports) wherever practical and add unit tests under `test/`.
- Respect VS Code Workspace Trust boundaries: never execute external binaries, MSBuild, or workspace code in untrusted workspaces.
- Validate all untrusted inputs (webview messages, XML/XAML, BSON, file paths, settings) and avoid raw HTML injection sinks (`innerHTML`, `outerHTML`, `srcdoc`).
- Run `npm run check-types`, `npm run lint`, `npm test`, and `npm run package` before opening a pull request.
- Keep pull requests focused, explain the motivation clearly, and link any related issue.
