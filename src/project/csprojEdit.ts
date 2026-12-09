// Minimal, formatting-preserving edits to project files. Pure module (no `vscode` import).

import { detectIndentUnit, maskComments } from '../xaml/xmlText';
import { escapeXmlAttribute, escapeXmlText } from '../xaml/xmlTokenizer';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turns `<PackageReference Include="id" Version="x" />` into the Debug-only form used by the
 * Avalonia templates (assets excluded and not flowing to consumers outside Debug builds).
 * Returns the unchanged text when the reference already has child elements, or `undefined` when it is missing.
 */
export function makeDebugOnlyReference(csproj: string, packageId: string): string | undefined {
  const masked = maskComments(csproj);
  const pattern = new RegExp(`<PackageReference\\b[^>]*\\bInclude\\s*=\\s*(["'])${escapeRegExp(packageId)}\\1[^>]*?(/?)>`, 'i');
  const match = pattern.exec(masked);
  if (!match || match.index === undefined) {
    return undefined;
  }
  if (match[2] !== '/') {
    return csproj;
  }
  const eol = /\r?\n/.exec(csproj)?.[0] ?? '\n';
  const unit = detectIndentUnit(csproj);
  const lineStart = csproj.lastIndexOf('\n', match.index - 1) + 1;
  const indentation = /^[ \t]*/.exec(csproj.slice(lineStart))?.[0] ?? '';
  const openTag = csproj.slice(match.index, match.index + match[0].length).replace(/\s*\/>$/, '>');
  const condition = `Condition="'$(Configuration)' != 'Debug'"`;
  const replacement = [
    openTag,
    `${indentation}${unit}<IncludeAssets ${condition}>None</IncludeAssets>`,
    `${indentation}${unit}<PrivateAssets ${condition}>All</PrivateAssets>`,
    `${indentation}</PackageReference>`,
  ].join(eol);
  return csproj.slice(0, match.index) + replacement + csproj.slice(match.index + match[0].length);
}

/**
 * Declares the code generator for a .resx file, as Visual Studio does, so VS and Rider keep the
 * Designer.cs in sync too. `resxInclude` is project-relative with backslashes (`Lang\Strings.resx`).
 * Returns the text unchanged when the items already exist, or `undefined` without `</Project>`.
 */
export function ensureResxDesignerItems(
  csproj: string,
  resxInclude: string,
  accessModifier: 'public' | 'internal' = 'public',
): string | undefined {
  const masked = maskComments(csproj);
  const normalized = resxInclude.replace(/\//g, '\\');
  const lower = masked.toLowerCase().replace(/\s*=\s*/g, '=');
  const forms = [normalized, normalized.replace(/\\/g, '/')].map((form) => `update="${form.toLowerCase()}"`);
  if (forms.some((form) => lower.includes(form))) {
    return csproj;
  }
  const projectClose = /<\/Project\s*>/i.exec(masked);
  if (!projectClose) {
    return undefined;
  }
  const eol = /\r?\n/.exec(csproj)?.[0] ?? '\n';
  const unit = detectIndentUnit(csproj);
  const fileName = normalized.split('\\').pop()!;
  const baseName = fileName.replace(/\.resx$/i, '');
  const designerInclude = normalized.replace(/\.resx$/i, '.Designer.cs');
  const generator = accessModifier === 'public' ? 'PublicResXFileCodeGenerator' : 'ResXFileCodeGenerator';
  const block = [
    `${unit}<ItemGroup>`,
    `${unit}${unit}<EmbeddedResource Update="${escapeXmlAttribute(normalized)}">`,
    `${unit}${unit}${unit}<Generator>${generator}</Generator>`,
    `${unit}${unit}${unit}<LastGenOutput>${escapeXmlText(baseName)}.Designer.cs</LastGenOutput>`,
    `${unit}${unit}</EmbeddedResource>`,
    `${unit}${unit}<Compile Update="${escapeXmlAttribute(designerInclude)}">`,
    `${unit}${unit}${unit}<DesignTime>True</DesignTime>`,
    `${unit}${unit}${unit}<AutoGen>True</AutoGen>`,
    `${unit}${unit}${unit}<DependentUpon>${escapeXmlText(fileName)}</DependentUpon>`,
    `${unit}${unit}</Compile>`,
    `${unit}</ItemGroup>`,
    '',
  ].join(eol);
  const lineStart = csproj.lastIndexOf('\n', projectClose.index - 1) + 1;
  if (/^[ \t]*$/.test(csproj.slice(lineStart, projectClose.index))) {
    return csproj.slice(0, lineStart) + eol + block + csproj.slice(lineStart);
  }
  return csproj.slice(0, projectClose.index) + eol + block + csproj.slice(projectClose.index);
}

export interface DevToolsPackage {
  readonly id: string;
  /** Version to request, or `undefined` for the latest. */
  readonly version?: string;
  /** Snippet that attaches the tools at runtime. */
  readonly attachSnippet: string;
  readonly attachHint: string;
}

/** Avalonia 12 replaced Avalonia.Diagnostics with the new Developer Tools (AvaloniaUI.DiagnosticsSupport). */
export function devToolsPackageFor(avaloniaMajor: number | undefined, avaloniaVersion: string | undefined): DevToolsPackage {
  if (avaloniaMajor === undefined || avaloniaMajor >= 12) {
    return {
      id: 'AvaloniaUI.DiagnosticsSupport',
      attachSnippet: '#if DEBUG\n            .WithDeveloperTools()\n#endif\n',
      attachHint: 'add .WithDeveloperTools() to BuildAvaloniaApp() in Program.cs (inside #if DEBUG)',
    };
  }
  return {
    id: 'Avalonia.Diagnostics',
    version: avaloniaVersion,
    attachSnippet: '#if DEBUG\n        this.AttachDevTools();\n#endif\n',
    attachHint: "call this.AttachDevTools() in your main window's constructor after InitializeComponent()",
  };
}

export const DEVTOOLS_PACKAGE_IDS = ['avaloniaui.diagnosticssupport', 'avalonia.diagnostics'] as const;

/** Matches the runtime calls that enable either generation of DevTools. */
export const DEVTOOLS_ATTACH_PATTERN = /\.(AttachDevTools|AttachDeveloperTools|WithDeveloperTools)\s*\(/;
