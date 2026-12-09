// Explorer file nesting patterns for Avalonia sources. Pure module (no `vscode` import).

/** Nesting patterns contributed for Avalonia sources. Existing user patterns for the same key are never overwritten. */
export const AVALONIA_NESTING_PATTERNS: Readonly<Record<string, string>> = {
  '*.axaml': '${capture}.axaml.cs, ${capture}.axaml.designer.cs',
  '*.paml': '${capture}.paml.cs',
  '*.resx': '${capture}.Designer.cs',
};

/** Returns the patterns from `wanted` whose key is not configured yet. */
export function missingPatterns(
  effective: Readonly<Record<string, string>> | undefined,
  wanted: Readonly<Record<string, string>> = AVALONIA_NESTING_PATTERNS,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(wanted)) {
    if (!effective || !Object.prototype.hasOwnProperty.call(effective, key)) {
      result[key] = value;
    }
  }
  return result;
}
