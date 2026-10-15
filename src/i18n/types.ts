// Shared localization types. Pure module (no `vscode` import).

export type Confidence = 'high' | 'medium' | 'low';

export type LocalizationFormat = 'resx' | 'axaml';

/** Where generated references point to. */
export interface LocalizationTarget {
  readonly format: LocalizationFormat;
  /** CLR namespace of the generated `Strings` class (resx) or of the `Localizer` helper (axaml). */
  readonly namespace: string;
  /** Strongly typed resource class name (resx), e.g. `Strings`. */
  readonly className: string;
  /** Prefix used for the `xmlns` that points at {@link namespace}, e.g. `lang`. */
  readonly xmlnsPrefix: string;
  /** Helper class used from C# with the axaml format. */
  readonly localizerClass: string;
}
