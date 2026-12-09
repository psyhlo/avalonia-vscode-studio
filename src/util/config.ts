import * as vscode from 'vscode';
import { CONFIG_SECTION } from '../constants';
import { isValidCultureName } from '../i18n/cultures';
import { isValidIdentifier } from './naming';

const XMLNS_PREFIX = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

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
    const raw = this.section(scope).get<string>('i18n.resourceDirectory', 'Lang');
    const segments = raw
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== '.');
    if (segments.some((s) => s === '..')) {
      return 'Lang';
    }
    return segments.join('/');
  },

  i18nResourceBaseName(scope?: vscode.Uri): string {
    const value = this.section(scope).get<string>('i18n.resourceBaseName', 'Strings').trim();
    return value.length > 0 && isValidIdentifier(value) ? value : 'Strings';
  },

  i18nDefaultCulture(scope?: vscode.Uri): string {
    const value = this.section(scope).get<string>('i18n.defaultCulture', 'en').trim();
    return value.length > 0 && isValidCultureName(value) ? value : 'en';
  },

  i18nXmlnsPrefix(scope?: vscode.Uri): string {
    const value = this.section(scope).get<string>('i18n.xmlnsPrefix', 'lang').trim();
    return value.length > 0 && XMLNS_PREFIX.test(value) ? value : 'lang';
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
    // Only read user/application-scoped value so a workspace .vscode/settings.json cannot redirect API keys.
    const inspected = this.section().inspect<string>('i18n.translation.endpoint');
    return (inspected?.globalValue ?? inspected?.defaultValue ?? '').trim();
  },

  translationModel(): string {
    const inspected = this.section().inspect<string>('i18n.translation.model');
    return (inspected?.globalValue ?? inspected?.defaultValue ?? '').trim();
  },
};
