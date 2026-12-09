import * as path from 'node:path';
import * as vscode from 'vscode';
import { combineNamespace } from '../util/naming';
import type { Logger } from '../util/logger';
import { readText, relativeUriPath } from '../util/workspace';
import { evaluateProject, parseMsBuildXml, type MsBuildDocument, type ProjectModel } from './msbuild';

/** A project model bound to its location in the workspace. */
export interface AvaloniaProject extends ProjectModel {
  readonly uri: vscode.Uri;
  readonly dirUri: vscode.Uri;
}

const PROJECT_EXCLUDE = '**/{bin,obj,node_modules,.git,.vs}/**';
const IGNORED_PATH_SEGMENT = /(?:^|\/)(?:bin|obj|node_modules|\.git|\.vs)(?:\/|$)/i;

/**
 * Discovers `.csproj` files, statically evaluates them and caches the result.
 * The cache is invalidated by a file system watcher on project and props files.
 */
export class ProjectService implements vscode.Disposable {
  private readonly cache = new Map<string, Promise<AvaloniaProject | undefined>>();
  private readonly propsCache = new Map<string, Promise<MsBuildDocument | undefined>>();
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [];
  private debounce: NodeJS.Timeout | undefined;
  private disposed = false;

  /** Fires (debounced) when any project or props file changes. */
  readonly onDidChangeProjects = this.changeEmitter.event;

  constructor(private readonly logger: Logger) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/{*.csproj,Directory.Build.props,Directory.Packages.props}');
    const invalidate = (uri: vscode.Uri) => {
      if (this.disposed || IGNORED_PATH_SEGMENT.test(uri.path)) {
        return;
      }
      if (/\.props$/i.test(uri.path)) {
        this.propsCache.clear();
        this.cache.clear();
      } else {
        // Evict the changed project and any project that might transitively reference it.
        this.cache.clear();
      }
      if (this.debounce) {
        clearTimeout(this.debounce);
      }
      this.debounce = setTimeout(() => {
        this.debounce = undefined;
        if (!this.disposed) {
          this.changeEmitter.fire();
        }
      }, 300);
    };
    watcher.onDidCreate(invalidate, undefined, this.disposables);
    watcher.onDidChange(invalidate, undefined, this.disposables);
    watcher.onDidDelete(invalidate, undefined, this.disposables);
    this.disposables.push(watcher, this.changeEmitter);
  }

  dispose(): void {
    this.disposed = true;
    if (this.debounce) {
      clearTimeout(this.debounce);
      this.debounce = undefined;
    }
    vscode.Disposable.from(...this.disposables).dispose();
  }

  /** Loads and evaluates a project file (cached). Returns `undefined` if it cannot be read or parsed. */
  loadProject(csprojUri: vscode.Uri): Promise<AvaloniaProject | undefined> {
    const key = csprojUri.toString();
    let pending = this.cache.get(key);
    if (!pending) {
      pending = this.evaluate(csprojUri);
      this.cache.set(key, pending);
    }
    return pending;
  }

  /** Finds the project that owns a file or folder by walking up the directory tree. */
  async findProjectForUri(uri: vscode.Uri): Promise<AvaloniaProject | undefined> {
    let dir = (await this.isFile(uri)) ? vscode.Uri.joinPath(uri, '..') : uri;
    for (;;) {
      const projectFile = await this.findProjectFileInDirectory(dir);
      if (projectFile) {
        return this.loadProject(projectFile);
      }
      const parent = vscode.Uri.joinPath(dir, '..');
      if (parent.path === dir.path) {
        return undefined;
      }
      dir = parent;
    }
  }

  /** All projects in the workspace. Pass `avaloniaOnly` to filter out non-Avalonia projects. */
  async findAllProjects(options: { avaloniaOnly?: boolean; token?: vscode.CancellationToken } = {}): Promise<AvaloniaProject[]> {
    const files = await vscode.workspace.findFiles('**/*.csproj', PROJECT_EXCLUDE, 500, options.token);
    const projects = await Promise.all(files.map((file) => this.loadProject(file)));
    return projects
      .filter((project): project is AvaloniaProject => project !== undefined)
      .filter((project) => !options.avaloniaOnly || project.isAvalonia)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Namespace for a type created in `folder`: root namespace plus the folder path relative to the project. */
  namespaceForFolder(project: AvaloniaProject, folder: vscode.Uri): string {
    const relative = relativeUriPath(project.dirUri, folder);
    if (relative === undefined) {
      return project.rootNamespace;
    }
    const segments = relative.split('/').filter((segment) => segment.length > 0);
    return combineNamespace(project.rootNamespace, segments);
  }

  /** Project-relative path with forward slashes (as used by `avares://` URIs), or `undefined` if outside the project. */
  relativeToProject(project: AvaloniaProject, uri: vscode.Uri): string | undefined {
    return relativeUriPath(project.dirUri, uri);
  }

  private async evaluate(csprojUri: vscode.Uri): Promise<AvaloniaProject | undefined> {
    const project = await this.evaluateOwn(csprojUri);
    if (project && !project.isAvalonia && (await this.referencesAvalonia(project, new Set([csprojUri.toString()])))) {
      return { ...project, isAvalonia: true };
    }
    return project;
  }

  /** True when a project referenced (transitively) by `project` uses Avalonia. Uncached, so reference cycles cannot deadlock. */
  private async referencesAvalonia(project: AvaloniaProject, visited: Set<string>): Promise<boolean> {
    for (const include of project.projectReferences) {
      const uri = vscode.Uri.file(path.resolve(project.dirUri.fsPath, include.trim().replace(/\\/g, '/')));
      if (visited.has(uri.toString())) {
        continue;
      }
      visited.add(uri.toString());
      const referenced = await this.evaluateOwn(uri);
      if (referenced && (referenced.isAvalonia || (await this.referencesAvalonia(referenced, visited)))) {
        return true;
      }
    }
    return false;
  }

  /** Evaluates a single project file without looking at the projects it references. */
  private async evaluateOwn(csprojUri: vscode.Uri): Promise<AvaloniaProject | undefined> {
    try {
      const dirUri = vscode.Uri.joinPath(csprojUri, '..');
      const projectName = path.posix.basename(csprojUri.path).replace(/\.csproj$/i, '');
      const [project, buildProps, packagesProps] = await Promise.all([
        this.parse(csprojUri),
        this.findAndParseAbove(dirUri, 'Directory.Build.props'),
        this.findAndParseAbove(dirUri, 'Directory.Packages.props'),
      ]);
      if (!project) {
        return undefined;
      }
      const model = evaluateProject(projectName, project, { buildProps, packagesProps });
      return { ...model, uri: csprojUri, dirUri };
    } catch (error) {
      this.logger.error(`Failed to evaluate ${csprojUri.fsPath}`, error);
      return undefined;
    }
  }

  private async parse(uri: vscode.Uri): Promise<MsBuildDocument | undefined> {
    try {
      return parseMsBuildXml(await readText(uri));
    } catch (error) {
      this.logger.warn(`Could not parse ${uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** MSBuild imports only the nearest `Directory.*.props` found walking upwards. */
  private findAndParseAbove(startDir: vscode.Uri, fileName: string): Promise<MsBuildDocument | undefined> {
    const key = `${fileName}\0${startDir.toString()}`;
    let pending = this.propsCache.get(key);
    if (!pending) {
      pending = (async () => {
        let dir = startDir;
        for (;;) {
          const candidate = vscode.Uri.joinPath(dir, fileName);
          try {
            await vscode.workspace.fs.stat(candidate);
            return this.parse(candidate);
          } catch {
            // not here, keep walking
          }
          const parent = vscode.Uri.joinPath(dir, '..');
          if (parent.path === dir.path) {
            return undefined;
          }
          dir = parent;
        }
      })();
      this.propsCache.set(key, pending);
    }
    return pending;
  }

  private async findProjectFileInDirectory(dir: vscode.Uri): Promise<vscode.Uri | undefined> {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      return undefined;
    }
    const projects = entries
      .filter(([name, type]) => (type & vscode.FileType.File) !== 0 && name.toLowerCase().endsWith('.csproj'))
      .map(([name]) => name);
    if (projects.length === 0) {
      return undefined;
    }
    // Prefer the project named after its folder when several share a directory.
    const folderName = path.posix.basename(dir.path).toLowerCase();
    const preferred = projects.find((name) => name.toLowerCase() === `${folderName}.csproj`) ?? projects.sort()[0];
    return vscode.Uri.joinPath(dir, preferred);
  }

  private async isFile(uri: vscode.Uri): Promise<boolean> {
    try {
      return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.File) !== 0;
    } catch {
      // Not created yet: treat paths with an extension as files.
      return path.posix.extname(uri.path).length > 0;
    }
  }
}
