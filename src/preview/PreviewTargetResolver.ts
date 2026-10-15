import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import { config } from '../util/config';
import type { DotnetCli } from '../util/dotnet';
import { exists } from '../util/workspace';
import type { StartupProjectManager } from '../workspace/StartupProjectManager';
import { desktopFramework, previewHosts, type ProjectRef } from './previewTargets';

const EXCLUDE = '**/{bin,obj,node_modules,.git,.vs}/**';

/** Everything needed to launch the designer host for one AXAML file. */
export interface PreviewTarget {
  /** Project that owns the AXAML file. */
  readonly owner: AvaloniaProject;
  /** Executable project whose output hosts the previewer. */
  readonly host: AvaloniaProject;
  readonly framework: string;
  readonly targetPath: string;
  readonly runtimeConfigPath: string;
  readonly depsFilePath: string;
  readonly hostAppPath: string;
  /** Assembly of the owner project as found in the host's output folder. */
  readonly ownerAssemblyPath: string;
  /** NuGet package folders of the host project (`NuGetPackageFolders`). */
  readonly packageFolders: readonly string[];
}

export class PreviewSetupError extends Error {
  constructor(
    message: string,
    readonly details?: string,
  ) {
    super(message);
  }
}

const toRef = (p: AvaloniaProject): ProjectRef => ({
  path: p.uri.fsPath,
  name: p.name,
  isExecutable: p.isExecutable,
  isAvalonia: p.isAvalonia,
  targetFrameworks: p.targetFrameworks,
  projectReferences: p.projectReferences,
});

export class PreviewTargetResolver implements vscode.Disposable {
  /** MSBuild-evaluated OutputType per project and framework; cleared when projects change. */
  private readonly outputTypes = new Map<string, Promise<string | undefined>>();
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly projects: ProjectService,
    private readonly startup: StartupProjectManager,
    private readonly dotnet: DotnetCli,
  ) {
    this.subscription = projects.onDidChangeProjects(() => this.outputTypes.clear());
  }

  dispose(): void {
    this.subscription.dispose();
  }

  /** Finds the host project and framework for a file (no MSBuild evaluation yet). */
  async findHost(file: vscode.Uri): Promise<{ owner: AvaloniaProject; host: AvaloniaProject; framework: string }> {
    const owner = await this.projects.findProjectForUri(file);
    if (!owner) {
      throw new PreviewSetupError('This file does not belong to a .csproj project.');
    }
    if (!owner.isAvalonia) {
      throw new PreviewSetupError(`${owner.name} does not reference Avalonia.`);
    }
    const all = await this.projects.findAllProjects({ avaloniaOnly: true });
    if (!all.some((p) => p.uri.toString() === owner.uri.toString())) {
      all.push(owner);
    }
    const hosts = previewHosts(toRef(owner), all.map(toRef), this.startup.startupProject?.uri.fsPath);
    const libraries: string[] = [];
    for (const hostRef of hosts) {
      const host = all.find((p) => p.uri.fsPath === hostRef.path) ?? owner;
      const framework = desktopFramework(host.targetFrameworks) ?? host.targetFrameworks[0];
      if (!framework) {
        throw new PreviewSetupError(`Could not determine the target framework of ${host.name}.`);
      }
      // The static evaluation can misjudge OutputType (conditions, imported props); MSBuild has the final word.
      const outputType = await this.outputType(host, framework);
      if (outputType !== undefined && !/^(win)?exe$/i.test(outputType)) {
        libraries.push(`${host.name} (OutputType ${outputType})`);
        continue;
      }
      return { owner, host, framework };
    }
    throw new PreviewSetupError(
      `No desktop application references ${owner.name}.`,
      'The previewer runs inside a desktop executable project (for example the *.Desktop head) that references the project containing this file.' +
        (libraries.length > 0 ? `\nSkipped because MSBuild reports them as libraries: ${libraries.join(', ')}.` : ''),
    );
  }

  /** OutputType as evaluated by MSBuild, or `undefined` when evaluation fails (the static value is trusted then). */
  private outputType(project: AvaloniaProject, framework: string): Promise<string | undefined> {
    const key = `${project.uri.toString()}|${framework}`;
    let pending = this.outputTypes.get(key);
    if (!pending) {
      pending = this.evaluate(project, framework, ['OutputType']).then(
        (props) => props.OutputType || undefined,
        () => undefined,
      );
      this.outputTypes.set(key, pending);
    }
    return pending;
  }

  /** Evaluates the host project with MSBuild to find its outputs and the designer host app. */
  async resolve(file: vscode.Uri, token?: vscode.CancellationToken): Promise<PreviewTarget> {
    const { owner, host, framework } = await this.findHost(file);
    const props = await this.evaluate(host, framework, ['TargetPath', 'ProjectRuntimeConfigFilePath', 'ProjectDepsFilePath', 'AvaloniaPreviewerNetCoreToolPath', 'NuGetPackageFolders', 'NuGetPackageRoot'], token);

    let hostAppPath = config.section().get<string>('preview.designerHostPath', '').trim() || props.AvaloniaPreviewerNetCoreToolPath;
    if (!hostAppPath) {
      throw new PreviewSetupError(
        'The Avalonia designer host was not found.',
        'MSBuild did not report AvaloniaPreviewerNetCoreToolPath. Restore the project (dotnet restore) or set "avalonia.preview.designerHostPath".',
      );
    }
    hostAppPath = path.normalize(hostAppPath);

    let ownerAssemblyPath = props.TargetPath;
    if (owner.uri.toString() !== host.uri.toString()) {
      // The owner's assembly is copied next to the host's; the designer loads it from there.
      ownerAssemblyPath = path.join(path.dirname(props.TargetPath), `${owner.assemblyName}.dll`);
    }
    return {
      owner,
      host,
      framework,
      targetPath: props.TargetPath,
      runtimeConfigPath: props.ProjectRuntimeConfigFilePath,
      depsFilePath: props.ProjectDepsFilePath,
      hostAppPath,
      ownerAssemblyPath,
      packageFolders: [
        ...new Set(
          `${props.NuGetPackageFolders ?? ''};${props.NuGetPackageRoot ?? ''}`
            .split(';')
            .map((folder) => folder.trim())
            .filter((folder) => folder.length > 0)
            .map((folder) => path.normalize(folder).replace(/[\\/]+$/, '')),
        ),
      ],
    };
  }

  private async evaluate(project: AvaloniaProject, framework: string, names: readonly string[], token?: vscode.CancellationToken): Promise<Record<string, string>> {
    const result = await this.dotnet.run(
      ['msbuild', project.uri.fsPath, '-nologo', `-p:TargetFramework=${framework}`, ...names.map((n) => `-getProperty:${n}`)],
      { cwd: project.dirUri.fsPath, token, timeoutMs: 120_000 },
    );
    if (result.exitCode !== 0) {
      throw new PreviewSetupError(`MSBuild could not evaluate ${project.name}.`, (result.stdout + result.stderr).trim().slice(-2000));
    }
    if (names.length === 1) {
      // A single -getProperty prints the bare value instead of JSON.
      return { [names[0]]: result.stdout.trim() };
    }
    try {
      const json = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))) as { Properties: Record<string, string> };
      return json.Properties;
    } catch {
      throw new PreviewSetupError(
        'Could not read MSBuild properties.',
        `"dotnet msbuild -getProperty" requires the .NET 8 SDK or newer.\n${result.stdout.slice(0, 1000)}`,
      );
    }
  }

  /**
   * True when the host output is missing or older than any non-AXAML source of the owner or host
   * project. (AXAML edits of the previewed file are sent live and do not require a build.)
   */
  async isStale(target: PreviewTarget): Promise<boolean> {
    const output = vscode.Uri.file(target.targetPath);
    if (!(await exists(output)) || !(await exists(vscode.Uri.file(target.ownerAssemblyPath)))) {
      return true;
    }
    const built = (await vscode.workspace.fs.stat(output)).mtime;
    const dirs = [...new Map([target.owner, target.host].map((p) => [p.dirUri.toString(), p.dirUri])).values()];
    for (const dir of dirs) {
      const sources = await vscode.workspace.findFiles(new vscode.RelativePattern(dir, '**/*.{cs,csproj,props,targets,resx}'), EXCLUDE, 5000);
      for (const source of sources) {
        if ((await vscode.workspace.fs.stat(source)).mtime > built) {
          return true;
        }
      }
    }
    return false;
  }
}
