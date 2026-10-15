// Messages exchanged between the extension host and the Translation Studio / Home webviews.
// Pure types (no `vscode` import) shared by both sides.

import type { Confidence, LocalizationFormat } from './types';

export interface StudioProject {
  /** Project file URI (string). */
  readonly id: string;
  readonly name: string;
  readonly format: LocalizationFormat;
  readonly initialized: boolean;
  /** Workspace-relative path of the neutral resource file. */
  readonly resourcePath: string;
}

export interface StudioUsage {
  readonly label: string;
  readonly uri: string;
  readonly line: number;
}

export interface StudioRow {
  readonly key: string;
  /** Culture (`''` = neutral) → value. Missing cultures are absent. */
  readonly values: Record<string, string>;
  readonly comment?: string;
  readonly usages: readonly StudioUsage[];
}

export interface StudioState {
  readonly projects: readonly StudioProject[];
  readonly projectId?: string;
  readonly format: LocalizationFormat;
  readonly defaultCulture: string;
  /** Cultures with a file, neutral (`''`) first. */
  readonly cultures: readonly string[];
  readonly rows: readonly StudioRow[];
  readonly translationConfigured: boolean;
  /** Whether usages were computed (they are scanned lazily). */
  readonly usagesScanned: boolean;
}

export interface ExtractionRow {
  readonly id: string;
  readonly file: string;
  readonly uri: string;
  readonly line: number;
  readonly language: 'axaml' | 'csharp';
  readonly value: string;
  readonly confidence: Confidence;
  readonly reason: string;
  readonly key: string;
  readonly selected: boolean;
  readonly supported: boolean;
  /** Why the row cannot be extracted with the current format, or that the key already exists. */
  readonly note?: string;
}

export type StudioTab = 'translations' | 'extract';
export type StudioFilter = 'all' | 'missing' | 'unused';

export type HostToStudio =
  | { readonly type: 'state'; readonly state: StudioState }
  | { readonly type: 'extraction'; readonly items: readonly ExtractionRow[]; readonly scope: string }
  | { readonly type: 'busy'; readonly message?: string }
  | { readonly type: 'show'; readonly tab: StudioTab; readonly filter?: StudioFilter; readonly culture?: string }
  | { readonly type: 'error'; readonly message: string };

export type StudioToHost =
  | { readonly type: 'ready' }
  | { readonly type: 'selectProject'; readonly projectId: string }
  | { readonly type: 'initialize'; readonly format: LocalizationFormat }
  | { readonly type: 'setValue'; readonly key: string; readonly culture: string; readonly value: string }
  | { readonly type: 'addKey'; readonly key: string; readonly value: string }
  | { readonly type: 'deleteKey'; readonly key: string }
  | { readonly type: 'renameKey'; readonly oldKey: string; readonly newKey: string }
  | { readonly type: 'addLanguage' }
  | { readonly type: 'openLocation'; readonly uri: string; readonly line: number }
  | { readonly type: 'exportCsv' }
  | { readonly type: 'importCsv' }
  | { readonly type: 'autoTranslate'; readonly culture: string }
  | { readonly type: 'configureTranslation' }
  | { readonly type: 'scanUsages' }
  | { readonly type: 'scan' }
  | { readonly type: 'applyExtraction'; readonly items: readonly { readonly id: string; readonly key: string }[] }
  | { readonly type: 'refresh' };

export interface HomeState {
  readonly hasProject: boolean;
  readonly startup?: {
    readonly name: string;
    readonly framework?: string;
    readonly avaloniaVersion?: string;
    readonly platform: string;
  };
  readonly localization?: {
    readonly project: string;
    readonly format: LocalizationFormat;
    readonly initialized: boolean;
    readonly keys: number;
    readonly cultures: readonly { readonly name: string; readonly missing: number }[];
  };
  /** Commands that are still pending a later phase. */
  readonly pending: readonly string[];
  readonly trusted: boolean;
  /** Executable projects for the startup project dropdown. */
  readonly projects: readonly { readonly id: string; readonly name: string; readonly platform: string }[];
  readonly startupId?: string;
  readonly host: { readonly status: 'idle' | 'compiling' | 'ready' | 'error'; readonly message?: string };
  readonly preview: {
    readonly themeFamily: 'Fluent' | 'Simple' | 'HighContrast';
    /** Some Avalonia project references Avalonia.Themes.Simple (the Simple family can be previewed). */
    readonly simpleAvailable: boolean;
    readonly culture: string;
    readonly cultures: readonly { readonly value: string; readonly label: string }[];
  };
}

export type HostToHome = { readonly type: 'state'; readonly state: HomeState };
export type HomeToHost =
  | { readonly type: 'ready' }
  | { readonly type: 'command'; readonly command: string }
  | { readonly type: 'selectStartup'; readonly id: string }
  | { readonly type: 'previewSettings'; readonly themeFamily?: 'Fluent' | 'Simple' | 'HighContrast'; readonly culture?: string };
