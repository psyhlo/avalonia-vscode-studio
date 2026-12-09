// Messages between the extension host and the Settings webview. Pure types.

export type SettingsTabId = 'preview' | 'i18n' | 'codegen';

export interface SettingField {
  /** Full key, e.g. `avalonia.preview.autoBuildOnSave`. */
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly type: 'boolean' | 'string' | 'number' | 'enum' | 'list';
  readonly options?: readonly { readonly value: string; readonly label: string; readonly description?: string }[];
  readonly value: unknown;
  readonly defaultValue: unknown;
  /** The value is set at workspace level (overrides the user value). */
  readonly workspaceOverride: boolean;
  /** True when the setting can only be changed at user/application level (e.g. restricted or application-scoped). */
  readonly userOnly?: boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly placeholder?: string;
}

export interface SettingsSection {
  readonly title: string;
  readonly fields: readonly SettingField[];
}

export interface SettingsTab {
  readonly id: SettingsTabId;
  readonly title: string;
  readonly icon: string;
  readonly sections: readonly SettingsSection[];
}

export type HostToSettings =
  | { readonly type: 'state'; readonly tabs: readonly SettingsTab[]; readonly scope: 'user' | 'workspace'; readonly hasWorkspace: boolean }
  | { readonly type: 'show'; readonly tab: SettingsTabId };

export type SettingsToHost =
  | { readonly type: 'ready' }
  | { readonly type: 'set'; readonly key: string; readonly value: unknown }
  | { readonly type: 'reset'; readonly key: string }
  | { readonly type: 'scope'; readonly scope: 'user' | 'workspace' }
  | { readonly type: 'openJson' };
