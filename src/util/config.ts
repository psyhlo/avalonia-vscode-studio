import * as vscode from 'vscode';
import { CONFIG_SECTION } from '../constants';

export type AskAlwaysNever = 'ask' | 'always' | 'never';
export type FileNestingMode = 'user' | 'workspace' | 'off';
export type FileScopedNamespaceMode = 'auto' | 'always' | 'never';
export type MvvmToolkit = 'CommunityToolkit' | 'ReactiveUI';

/** Typed accessors for the `avalonia.*` settings. Values are read on every call so changes apply immediately. */
export const config = {
  section(scope?: vscode.ConfigurationScope): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(CONFIG_SECTION, scope);
  },

  dotnetPath(): string {
    const value = this.section().get<string>('dotnet.path', 'dotnet').trim();
    return value.length > 0 ? value : 'dotnet';
  },

  fileNestingMode(): FileNestingMode {
    return this.section().get<FileNestingMode>('fileNesting.mode', 'user');
  },

  defaultFramework(): string {
    return this.section().get<string>('project.defaultFramework', '').trim();
  },

  mvvmToolkit(): MvvmToolkit {
    return this.section().get<MvvmToolkit>('project.mvvmToolkit', 'CommunityToolkit');
  },

  createViewModel(scope?: vscode.Uri): AskAlwaysNever {
    return this.section(scope).get<AskAlwaysNever>('items.createViewModel', 'ask');
  },

  registerInApp(scope?: vscode.Uri): AskAlwaysNever {
    return this.section(scope).get<AskAlwaysNever>('items.registerInApp', 'ask');
  },

  fileScopedNamespaces(scope?: vscode.Uri): FileScopedNamespaceMode {
    return this.section(scope).get<FileScopedNamespaceMode>('items.fileScopedNamespaces', 'auto');
  },

  openAfterCreate(scope?: vscode.Uri): boolean {
    return this.section(scope).get<boolean>('items.openAfterCreate', true);
  },

  i18nFormat(scope?: vscode.Uri): 'resx' | 'axaml' {
    return this.section(scope).get<'resx' | 'axaml'>('i18n.format', 'resx');
  },

  i18nResourceDirectory(scope?: vscode.Uri): string {
    return this.section(scope).get<string>('i18n.resourceDirectory', 'Lang').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  },

  i18nResourceBaseName(scope?: vscode.Uri): string {
    return this.section(scope).get<string>('i18n.resourceBaseName', 'Strings').trim() || 'Strings';
  },

  i18nDefaultCulture(scope?: vscode.Uri): string {
    return this.section(scope).get<string>('i18n.defaultCulture', 'en').trim() || 'en';
  },

  i18nXmlnsPrefix(scope?: vscode.Uri): string {
    return this.section(scope).get<string>('i18n.xmlnsPrefix', 'lang').trim() || 'lang';
  },

  i18nKeyPattern(scope?: vscode.Uri): string {
    return this.section(scope).get<string>('i18n.keyPattern', '{View}_{Element}_{Property}');
  },

  i18nLocalizableAttributes(scope?: vscode.Uri): string[] {
    return this.section(scope).get<string[]>('i18n.localizableAttributes', []);
  },

  i18nIgnoredInvocations(scope?: vscode.Uri): string[] {
    return this.section(scope).get<string[]>('i18n.ignoredInvocations', []);
  },

  i18nIgnoredTypes(scope?: vscode.Uri): string[] {
    return this.section(scope).get<string[]>('i18n.ignoredTypes', []);
  },

  i18nIgnoredAttributes(scope?: vscode.Uri): string[] {
    return this.section(scope).get<string[]>('i18n.ignoredAttributes', []);
  },

  mvvmFramework(scope?: vscode.Uri): 'auto' | 'CommunityToolkit' | 'ReactiveUI' | 'Plain' {
    return this.section(scope).get<'auto' | 'CommunityToolkit' | 'ReactiveUI' | 'Plain'>('mvvm.framework', 'auto');
  },

  namespaceStrategy(scope?: vscode.Uri): 'folder' | 'root' {
    return this.section(scope).get<'folder' | 'root'>('items.namespaceStrategy', 'folder');
  },

  translationEndpoint(): string {
    return this.section().get<string>('i18n.translation.endpoint', '').trim();
  },

  translationModel(): string {
    return this.section().get<string>('i18n.translation.model', '').trim();
  },
};
