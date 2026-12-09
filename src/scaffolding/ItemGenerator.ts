import * as path from 'node:path';
import * as vscode from 'vscode';
import { majorVersion, supportsFileScopedNamespaces } from '../project/msbuild';
import type { AvaloniaProject, ProjectService } from '../project/ProjectService';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { isValidNamespace, sanitizeNamespace, validateTypeName, viewModelNameFor } from '../util/naming';
import { detectEol, displayPath, exists, readText, replaceFileContent, resolveTargetDirectory, writeText } from '../util/workspace';
import { addResourceInclude, addStyleInclude } from './appRegistration';
import {
  appRegistrationFor,
  generateItem,
  generateViewModel,
  ITEM_KINDS,
  itemKindInfo,
  withEol,
  type ItemKind,
  type TypeRef,
  type ViewModelStyle,
} from './templates';
import { APP_MARKUP_GLOB } from '../constants';

const BUILD_OUTPUT_EXCLUDE = '**/{bin,obj}/**';

type ViewModelPlan =
  | { readonly kind: 'none' }
  | { readonly kind: 'cancel' }
  | {
      readonly kind: 'create';
      readonly className: string;
      readonly namespace: string;
      readonly uri: vscode.Uri;
      readonly alreadyExists: boolean;
      readonly style: ViewModelStyle;
      readonly baseClass?: TypeRef;
    };

/** Creates Avalonia items (Window, UserControl, TemplatedControl, ResourceDictionary, Styles). */
export class ItemGenerator {
  constructor(
    private readonly projects: ProjectService,
    private readonly logger: Logger,
  ) {}

  async createItem(kindArg: ItemKind | undefined, resource?: vscode.Uri): Promise<void> {
    const kind = kindArg ?? (await this.pickKind());
    if (!kind) {
      return;
    }
    const info = itemKindInfo(kind);

    const folder = await resolveTargetDirectory(resource);
    if (!folder) {
      return;
    }

    const project = await this.projects.findProjectForUri(folder);
    const namespace = project ? this.namespaceFor(project, folder) : await this.askNamespace(folder);
    if (namespace === undefined) {
      return;
    }

    const className = await vscode.window.showInputBox({
      title: `New Avalonia ${info.label}`,
      prompt: `Name of the ${info.label} in ${displayPath(folder)} (namespace ${namespace})`,
      value: info.defaultName,
      valueSelection: [0, info.defaultName.length],
      validateInput: async (value) => validateTypeName(value) ?? (await this.conflictMessage(kind, folder, value.trim())),
    });
    if (!className) {
      return;
    }
    const name = className.trim();

    const avaloniaMajor = majorVersion(project?.avaloniaVersion) ?? 11;
    const fileScopedNamespace = this.useFileScopedNamespaces(project, folder);

    const viewModel = info.supportsViewModel && project ? await this.planViewModel(project, folder, name) : ({ kind: 'none' } as const);
    if (viewModel.kind === 'cancel') {
      return;
    }

    const files = generateItem(kind, {
      className: name,
      namespace,
      avaloniaMajor,
      fileScopedNamespace,
      viewModel: viewModel.kind === 'create' ? { name: viewModel.className, namespace: viewModel.namespace } : undefined,
    });

    const eol = await this.preferredEol(project, folder);
    const created: vscode.Uri[] = [];
    for (const file of files) {
      const uri = vscode.Uri.joinPath(folder, file.fileName);
      if (await exists(uri)) {
        throw new Error(`${displayPath(uri)} already exists.`);
      }
      await writeText(uri, withEol(file.content, eol));
      created.push(uri);
    }

    if (viewModel.kind === 'create' && !viewModel.alreadyExists) {
      const content = generateViewModel({
        className: viewModel.className,
        namespace: viewModel.namespace,
        fileScopedNamespace,
        style: viewModel.style,
        baseClass: viewModel.baseClass,
        nullable: project?.nullable ?? false,
      });
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(viewModel.uri, '..'));
      await writeText(viewModel.uri, withEol(content, eol));
      created.push(viewModel.uri);
    }

    this.logger.info(`Created ${created.map((uri) => displayPath(uri)).join(', ')}`);

    const markupIndex = files.findIndex((file) => file.role === 'markup');
    const markupUri = created[markupIndex];
    if (project && markupUri) {
      await this.registerInApplication(project, kind, markupUri, avaloniaMajor);
    }

    if (config.openAfterCreate(folder)) {
      await vscode.window.showTextDocument(markupUri ?? created[0]);
    }
  }

  private async pickKind(): Promise<ItemKind | undefined> {
    const picked = await vscode.window.showQuickPick(
      ITEM_KINDS.map((info) => ({ label: info.label, description: info.description, itemKind: info.kind })),
      { title: 'New Avalonia Item', placeHolder: 'Select the kind of item to create' },
    );
    return picked?.itemKind;
  }

  private async askNamespace(folder: vscode.Uri): Promise<string | undefined> {
    const suggestion = sanitizeNamespace(path.posix.basename(folder.path));
    void vscode.window.showWarningMessage(`No .csproj was found above ${displayPath(folder)}. Enter the namespace manually.`);
    const value = await vscode.window.showInputBox({
      title: 'Namespace',
      prompt: 'C# namespace for the new item',
      value: suggestion,
      validateInput: (input) => (isValidNamespace(input.trim()) ? undefined : 'Enter a valid C# namespace.'),
    });
    return value?.trim();
  }

  private async conflictMessage(kind: ItemKind, folder: vscode.Uri, name: string): Promise<string | undefined> {
    const files = generateItem(kind, { className: name, namespace: '', fileScopedNamespace: true });
    for (const file of files) {
      if (await exists(vscode.Uri.joinPath(folder, file.fileName))) {
        return `${file.fileName} already exists in this folder.`;
      }
    }
    return undefined;
  }

  private useFileScopedNamespaces(project: AvaloniaProject | undefined, scope: vscode.Uri): boolean {
    switch (config.fileScopedNamespaces(scope)) {
      case 'always':
        return true;
      case 'never':
        return false;
      default:
        return project ? supportsFileScopedNamespaces(project) : true;
    }
  }

  private async preferredEol(project: AvaloniaProject | undefined, scope: vscode.Uri): Promise<string> {
    if (project) {
      try {
        return detectEol(await readText(project.uri));
      } catch {
        // fall through to the files.eol setting
      }
    }
    const setting = vscode.workspace.getConfiguration('files', scope).get<string>('eol', 'auto');
    return setting === '\n' || setting === '\r\n' ? setting : process.platform === 'win32' ? '\r\n' : '\n';
  }

  /**
   * Creates the ViewModel for a view (unless it already exists) using the project's conventions
   * (ViewModels folder, ViewModelBase, MVVM toolkit). Used by "Generate ViewModel Stub".
   */
  async ensureViewModel(
    project: AvaloniaProject,
    viewUri: vscode.Uri,
    viewName: string,
  ): Promise<{ className: string; namespace: string; uri: vscode.Uri; created: boolean }> {
    const nameError = validateTypeName(viewName);
    if (nameError) {
      throw new Error(`Invalid view name '${viewName}': ${nameError}`);
    }
    const viewFolder = vscode.Uri.joinPath(viewUri, '..');
    const className = viewModelNameFor(viewName);
    const folder = await this.viewModelFolder(project, viewFolder);
    const uri = vscode.Uri.joinPath(folder, `${className}.cs`);
    const namespace = this.namespaceFor(project, folder);
    if (await exists(uri)) {
      return { className, namespace, uri, created: false };
    }
    const { style, baseClass } = await this.detectViewModelConventions(project, namespace);
    const content = generateViewModel({
      className,
      namespace,
      fileScopedNamespace: this.useFileScopedNamespaces(project, folder),
      style,
      baseClass,
      nullable: project.nullable,
    });
    await vscode.workspace.fs.createDirectory(folder);
    await writeText(uri, withEol(content, await this.preferredEol(project, folder)));
    return { className, namespace, uri, created: true };
  }

  /** Writes `Name.axaml` (given markup) and its code-behind into `folder`. Used by "Extract to UserControl". */
  async writeUserControl(
    project: AvaloniaProject,
    folder: vscode.Uri,
    className: string,
    namespace: string,
    markup: string,
  ): Promise<vscode.Uri> {
    const nameError = validateTypeName(className);
    if (nameError) {
      throw new Error(`Invalid UserControl name '${className}': ${nameError}`);
    }
    const eol = await this.preferredEol(project, folder);
    const files = generateItem('userControl', {
      className,
      namespace,
      avaloniaMajor: majorVersion(project.avaloniaVersion) ?? 11,
      fileScopedNamespace: this.useFileScopedNamespaces(project, folder),
    });
    const code = files.find((f) => f.role === 'code');
    if (!code) {
      throw new Error('Could not generate UserControl code-behind.');
    }
    const markupUri = vscode.Uri.joinPath(folder, `${className}.axaml`);
    for (const uri of [markupUri, vscode.Uri.joinPath(folder, code.fileName)]) {
      if (await exists(uri)) {
        throw new Error(`${displayPath(uri)} already exists.`);
      }
    }
    await writeText(markupUri, withEol(markup.replace(/\r\n/g, '\n'), eol));
    await writeText(vscode.Uri.joinPath(folder, code.fileName), withEol(code.content, eol));
    return markupUri;
  }

  // -------------------------------------------------------------------------------------------
  // ViewModel

  private async planViewModel(project: AvaloniaProject, viewFolder: vscode.Uri, viewName: string): Promise<ViewModelPlan> {
    const setting = config.createViewModel(viewFolder);
    if (setting === 'never') {
      return { kind: 'none' };
    }

    const className = viewModelNameFor(viewName);
    const folder = await this.viewModelFolder(project, viewFolder);
    const uri = vscode.Uri.joinPath(folder, `${className}.cs`);
    const alreadyExists = await exists(uri);
    const { style, baseClass } = await this.detectViewModelConventions(project, this.namespaceFor(project, folder));

    if (setting === 'ask') {
      const styleLabel =
        style === 'communityToolkit' ? 'CommunityToolkit.Mvvm' : style === 'reactiveUI' ? 'ReactiveUI' : 'INotifyPropertyChanged';
      const create = {
        label: `$(symbol-class) With ${className}`,
        description: alreadyExists ? `${displayPath(uri)} (exists, will be bound)` : `${displayPath(uri)} · ${styleLabel}`,
        create: true,
      };
      const skip = { label: '$(circle-slash) Without ViewModel', description: '', create: false };
      const hasViewModelsFolder = await exists(vscode.Uri.joinPath(project.dirUri, 'ViewModels'));
      const picked = await vscode.window.showQuickPick(hasViewModelsFolder ? [create, skip] : [skip, create], {
        title: `Generate a ViewModel for ${viewName}?`,
      });
      if (!picked) {
        return { kind: 'cancel' };
      }
      if (!picked.create) {
        return { kind: 'none' };
      }
    }

    return {
      kind: 'create',
      className,
      namespace: this.namespaceFor(project, folder),
      uri,
      alreadyExists,
      style,
      baseClass,
    };
  }

  /** `Views/Sub` → `ViewModels/Sub`; otherwise the project's `ViewModels` folder, or the view's own folder. */
  private async viewModelFolder(project: AvaloniaProject, viewFolder: vscode.Uri): Promise<vscode.Uri> {
    const segments = (this.projects.relativeToProject(project, viewFolder) ?? '').split('/').filter((s) => s.length > 0 && s !== '.');
    if (segments[0] === 'Views') {
      return vscode.Uri.joinPath(project.dirUri, 'ViewModels', ...segments.slice(1));
    }
    const viewModels = vscode.Uri.joinPath(project.dirUri, 'ViewModels');
    return (await exists(viewModels)) ? viewModels : viewFolder;
  }

  /** Project conventions, unless `avalonia.mvvm.framework` forces a toolkit. */
  private async detectViewModelConventions(
    project: AvaloniaProject,
    viewModelNamespace: string,
  ): Promise<{ style: ViewModelStyle; baseClass?: TypeRef }> {
    const detected = await this.detectFromProject(project, viewModelNamespace);
    const forced = config.mvvmFramework(project.uri);
    if (forced === 'auto') {
      return detected;
    }
    const style: ViewModelStyle = forced === 'CommunityToolkit' ? 'communityToolkit' : forced === 'ReactiveUI' ? 'reactiveUI' : 'plain';
    // The project's ViewModelBase only fits when it is built on the same toolkit.
    return { style, baseClass: detected.style === style ? detected.baseClass : undefined };
  }

  /** Namespace for new types: per folder (Visual Studio convention) or always the root namespace. */
  private namespaceFor(project: AvaloniaProject, folder: vscode.Uri): string {
    return config.namespaceStrategy(project.uri) === 'root' ? project.rootNamespace : this.projects.namespaceForFolder(project, folder);
  }

  private async detectFromProject(
    project: AvaloniaProject,
    viewModelNamespace: string,
  ): Promise<{ style: ViewModelStyle; baseClass?: TypeRef }> {
    let style: ViewModelStyle = project.packages.has('communitytoolkit.mvvm')
      ? 'communityToolkit'
      : ['reactiveui', 'avalonia.reactiveui', 'reactiveui.avalonia'].some((id) => project.packages.has(id))
        ? 'reactiveUI'
        : 'plain';

    const [baseFile] = await vscode.workspace.findFiles(
      new vscode.RelativePattern(project.dirUri, '**/ViewModelBase.cs'),
      BUILD_OUTPUT_EXCLUDE,
      1,
    );
    if (!baseFile) {
      return { style };
    }
    const text = await readText(baseFile);
    if (!/\bclass\s+ViewModelBase\b/.test(text)) {
      return { style };
    }
    if (/\bObservableObject\b|\bObservableValidator\b|\bObservableRecipient\b/.test(text)) {
      style = 'communityToolkit';
    } else if (/\bReactiveObject\b/.test(text)) {
      style = 'reactiveUI';
    }
    const baseNamespace = /^\s*namespace\s+([\w.]+)/m.exec(text)?.[1];
    return {
      style,
      baseClass: { name: 'ViewModelBase', namespace: baseNamespace && baseNamespace !== viewModelNamespace ? baseNamespace : undefined },
    };
  }

  // -------------------------------------------------------------------------------------------
  // App.axaml registration

  private async registerInApplication(
    project: AvaloniaProject,
    kind: ItemKind,
    markupUri: vscode.Uri,
    avaloniaMajor: number,
  ): Promise<void> {
    const registration = appRegistrationFor(kind, avaloniaMajor);
    const mode = config.registerInApp(markupUri);
    if (!registration || mode === 'never') {
      return;
    }
    const relativePath = this.projects.relativeToProject(project, markupUri);
    const appUri = await this.findAppAxaml(project);
    if (!appUri || relativePath === undefined) {
      this.logger.info('No App.axaml found for the project; skipping registration of the new item.');
      return;
    }

    const source = `avares://${project.assemblyName}/${relativePath}`;
    const element = registration === 'styleInclude' ? 'StyleInclude' : 'ResourceInclude';
    if (mode === 'ask') {
      const register = 'Register';
      const choice = await vscode.window.showInformationMessage(
        `Add a <${element}> for ${path.posix.basename(markupUri.path)} to ${displayPath(appUri)}?`,
        register,
        'Not Now',
      );
      if (choice !== register) {
        return;
      }
    }

    const text = await readText(appUri);
    const result = registration === 'styleInclude' ? addStyleInclude(text, source) : addResourceInclude(text, source);
    if (!result) {
      void vscode.window.showWarningMessage(
        `Could not find an <Application> root in ${displayPath(appUri)}. Add <${element} Source="${source}" /> manually.`,
      );
      return;
    }
    if (result.changed && !(await replaceFileContent(appUri, result.text))) {
      void vscode.window.showWarningMessage(`Failed to update ${displayPath(appUri)}.`);
      return;
    }
    this.logger.info(`Registered ${source} in ${displayPath(appUri)}`);
  }

  private async findAppAxaml(project: AvaloniaProject): Promise<vscode.Uri | undefined> {
    const [local] = await vscode.workspace.findFiles(new vscode.RelativePattern(project.dirUri, APP_MARKUP_GLOB), BUILD_OUTPUT_EXCLUDE, 1);
    if (local) {
      return local;
    }
    // Platform head projects (e.g. *.Desktop) usually reference a shared project that owns App.axaml.
    const all = await vscode.workspace.findFiles(APP_MARKUP_GLOB, BUILD_OUTPUT_EXCLUDE, 2);
    return all.length === 1 ? all[0] : undefined;
  }
}
