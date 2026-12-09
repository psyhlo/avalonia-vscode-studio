# Security Policy

## Supported Versions

Security fixes are applied to the latest release on the default branch.

| Version | Supported |
| --- | --- |
| `0.2.x` | Yes |
| `< 0.2.0` | No |

## Security Model

Avalonia Studio executes local `.NET` build and designer processes on your behalf and optionally communicates with an OpenAI-compatible translation endpoint. The extension enforces the following safeguards:

- **VS Code Workspace Trust**: Building, running, scaffolding, installing packages, MSBuild evaluation, and starting the live previewer are blocked in untrusted workspaces. Sensitive settings (`avalonia.dotnet.path`, `avalonia.preview.designerHostPath`, `avalonia.i18n.translation.endpoint`, `avalonia.i18n.translation.model`) are restricted to User (application) scope and cannot be overridden by a workspace's `.vscode/settings.json`.
- **Translation API Transport & Secrets**: API keys are stored exclusively in VS Code `SecretStorage` (never written to `settings.json` or logs) and redacted from error diagnostics. Translation endpoints must use `https://` (or `http://` strictly for loopback hosts `localhost`, `127.0.0.1`, `::1`), with redirects disabled (`redirect: 'error'`) so credentials are never forwarded cross-origin.
- **Sandboxed Webviews**: All webviews (Live Preview, Control Center, Translation Studio, Settings UI) use a strict Content Security Policy (`default-src 'none'`, nonce-gated scripts, `base-uri 'none'`, `form-action 'none'`), escape dynamic HTML/titles, block raw HTML sinks (`innerHTML`/`outerHTML`/`srcdoc`), and validate all messages sent from webviews against strict allowlists.
- **Local Previewer Isolation**: The designer host communicates over a single-connection loopback TCP socket, uses bounds-checked BSON decoding with nesting-depth and frame-size caps, and runs from a private per-user shadow copy inside `globalStorageUri` (`0o700` permissions on POSIX).
- **Safe File & Export Handling**: Workspace paths and resource names are validated against path traversal and Windows reserved device names; CSV exports neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, tab, CR).

## Reporting a Vulnerability

If you discover a security vulnerability in Avalonia Studio, **please do not open a public GitHub issue**.

Instead:

1. Use GitHub's **Private Vulnerability Reporting** ("Report a vulnerability" under the repository's **Security** tab), or
2. Contact the maintainer privately via email (see git commit metadata or repository profile).

Please include:

- A clear description of the vulnerability and potential impact.
- Minimal reproduction steps or a proof of concept.
- Affected extension version, VS Code version, OS, and `.NET` SDK version.

We aim to acknowledge reports within 72 hours and provide a remediation timeline once reproduced.
