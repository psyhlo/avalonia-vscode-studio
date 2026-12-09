import * as path from 'node:path';
import * as vscode from 'vscode';
import { DEVTOOLS_ATTACH_PATTERN, DEVTOOLS_PACKAGE_IDS, devToolsPackageFor, makeDebugOnlyReference } from '../project/csprojEdit';
import { majorVersion } from '../project/msbuild';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import type { DotnetCli } from '../util/dotnet';
import type { Logger } from '../util/logger';
import { displayPath, ensureTrusted, readText, replaceFileContent } from '../util/workspace';
import type { StartupProjectManager } from '../workspace/StartupProjectManager';

const decoder = new TextDecoder('utf-8');

function stripCSharpComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '');
}

/** Verifies that Avalonia DevTools are referenced and attached, offering to fix what is missing. */
export class DevToolsHelper {
  constructor(
    private readonly projects: ProjectService,
    private readonly startup: StartupProjectManager,
    private readonly dotnet: DotnetCli,
    private readonly logger: Logger,
  ) {}

  async ensureDiagnostics(resource?: vscode.Uri): Promise<void> {
    const project = await this.resolveProject(resource);
    if (!project) {
      return;
    }
    // Cross-platform solutions reference DevTools from the shared project, not from each head.
    const scope = [project, ...(await this.referencedProjects(project))];
    const avaloniaVersion = scope.map((p) => p.avaloniaVersion).find((v) => v !== undefined);
    const expected = devToolsPackageFor(majorVersion(avaloniaVersion), avaloniaVersion);

    const owner = scope.find((p) => DEVTOOLS_PACKAGE_IDS.some((id) => p.packages.has(id)));
    if (owner) {
      const reference = DEVTOOLS_PACKAGE_IDS.map((id) => owner.packages.get(id)).find((p) => p !== undefined)!;
      let note = '';
      if (reference.name.toLowerCase() !== expected.id.toLowerCase()) {
        note = ` Avalonia ${avaloniaVersion ?? ''} uses ${expected.id} instead.`;
      } else if (expected.version && reference.version && reference.version !== expected.version) {
        note = ` Its version (${reference.version}) differs from Avalonia (${expected.version}); keep them aligned.`;
      }
      await this.checkAttachCall(
        scope,
        expected.attachSnippet,
        expected.attachHint,
        `${reference.name} is referenced by ${owner.name}.${note}`,
      );
      return;
    }

    const add = 'Add Package';
    const choice = await vscode.window.showInformationMessage(
      `${project.name} does not reference Avalonia DevTools (${expected.id}).`,
      { detail: `"dotnet add package ${expected.id}" will be run and the reference limited to Debug builds.` },
      add,
    );
    if (choice !== add || !(await ensureTrusted('Adding NuGet packages'))) {
      return;
    }

    // With Central Package Management (Directory.Packages.props), passing `--version` to `dotnet add package` fails.
    const includeVersion = expected.version && !project.usesCentralPackageManagement;
    const args = ['add', project.uri.fsPath, 'package', expected.id, ...(includeVersion ? ['--version', expected.version!] : [])];
    const ok = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Adding ${expected.id} to ${project.name}…`, cancellable: true },
      async (_progress, token) => (await this.dotnet.run(args, { token, echo: true, timeoutMs: 300_000 })).exitCode === 0,
    );
    if (!ok) {
      this.logger.show();
      void vscode.window.showErrorMessage(`Adding ${expected.id} failed. See the Avalonia output for details.`);
      return;
    }

    // Read directly from disk because `dotnet add package` just modified the file outside VS Code's editor buffer.
    const csproj = decoder.decode(await vscode.workspace.fs.readFile(project.uri)).replace(/^\uFEFF/, '');
    const debugOnly = makeDebugOnlyReference(csproj, expected.id);
    if (debugOnly && debugOnly !== csproj) {
      await replaceFileContent(project.uri, debugOnly);
    }
    this.logger.info(`Added ${expected.id} to ${displayPath(project.uri)}`);
    await this.checkAttachCall(scope, expected.attachSnippet, expected.attachHint, `${expected.id} was added to ${project.name}.`);
  }

  private async referencedProjects(project: AvaloniaProject): Promise<AvaloniaProject[]> {
    const loaded = await Promise.all(
      project.projectReferences.map((include) =>
        this.projects.loadProject(vscode.Uri.joinPath(project.dirUri, ...include.replace(/\\/g, '/').split('/'))),
      ),
    );
    return loaded.filter((p): p is AvaloniaProject => p !== undefined);
  }

  private async resolveProject(resource?: vscode.Uri): Promise<AvaloniaProject | undefined> {
    if (resource instanceof vscode.Uri && resource.path.toLowerCase().endsWith('.csproj')) {
      return this.projects.loadProject(resource);
    }
    const active = vscode.window.activeTextEditor?.document.uri;
    const fromEditor = active ? await this.projects.findProjectForUri(active) : undefined;
    if (fromEditor?.isAvalonia) {
      return fromEditor;
    }
    if (this.startup.startupProject) {
      return this.startup.startupProject;
    }
    const all = await this.projects.findAllProjects({ avaloniaOnly: true });
    if (all.length <= 1) {
      if (all.length === 0) {
        void vscode.window.showInformationMessage('No Avalonia projects were found in this workspace.');
      }
      return all[0];
    }
    const picked = await vscode.window.showQuickPick(
      all.map((project) => ({ label: project.name, description: displayPath(project.uri), project })),
      { title: 'Select the project that should host Avalonia DevTools' },
    );
    return picked?.project;
  }

  /** The package alone is not enough: the app must also attach the tools at startup. */
  private async checkAttachCall(scope: readonly AvaloniaProject[], snippet: string, hint: string, statusMessage: string): Promise<void> {
    for (const project of scope) {
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, '**/*.cs'), '**/{bin,obj}/**', 2000);
      for (const file of files) {
        if (DEVTOOLS_ATTACH_PATTERN.test(stripCSharpComments(await readText(file)))) {
          void vscode.window.showInformationMessage(
            `${statusMessage} DevTools are attached in ${displayPath(file)}; press F12 in the running app.`,
          );
          return;
        }
      }
    }
    const copy = 'Copy Snippet';
    const choice = await vscode.window.showWarningMessage(
      `${statusMessage} DevTools are not attached anywhere in ${scope.map((p) => path.posix.basename(p.uri.path)).join(', ')}: ${hint}.`,
      copy,
    );
    if (choice === copy) {
      await vscode.env.clipboard.writeText(snippet);
    }
  }
}
