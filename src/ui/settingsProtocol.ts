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

export interface ManifestPropertyMeta {
  readonly type?: string | readonly string[];
  readonly enum?: readonly string[];
  readonly enumDescriptions?: readonly string[];
  readonly description?: string;
  readonly markdownDescription?: string;
  readonly default?: unknown;
  readonly scope?: string;
  readonly minimum?: number;
  readonly maximum?: number;
}

/** Validates an incoming webview setting value against its manifest schema. */
export function validateSettingValue(
  meta: ManifestPropertyMeta,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (meta.enum) {
    if (typeof value !== 'string' || !meta.enum.includes(value)) {
      return { ok: false, reason: 'value is not in allowed enum options' };
    }
    return { ok: true, value };
  }
  const type = Array.isArray(meta.type) ? meta.type[0] : meta.type;
  switch (type) {
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true, value } : { ok: false, reason: 'expected boolean' };
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, reason: 'expected finite number' };
      }
      const normalized = type === 'integer' ? Math.trunc(value) : value;
      if (meta.minimum !== undefined && normalized < meta.minimum) {
        return { ok: false, reason: `must be >= ${meta.minimum}` };
      }
      if (meta.maximum !== undefined && normalized > meta.maximum) {
        return { ok: false, reason: `must be <= ${meta.maximum}` };
      }
      return { ok: true, value: normalized };
    }
    case 'array':
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
        return { ok: false, reason: 'expected array of strings' };
      }
      return { ok: true, value };
    case 'string':
    default:
      return typeof value === 'string' ? { ok: true, value } : { ok: false, reason: 'expected string' };
  }
}
