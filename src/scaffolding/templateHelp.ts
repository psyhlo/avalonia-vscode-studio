// Parsing of `dotnet new <template> --help` output. Pure module (no `vscode` import).

export interface TemplateOptions {
  readonly supportsFramework: boolean;
  readonly supportsMvvm: boolean;
  readonly frameworks?: readonly string[];
  readonly mvvmToolkits?: readonly string[];
}

/**
 * Extracts the options we care about from `dotnet new <template> --help` output, e.g.
 * `  -f, --framework <net10.0|net8.0|net9.0>     The target framework for the project.`
 */
export function parseTemplateHelp(help: string): TemplateOptions {
  // Choices are printed inline on the option's own line: `--name <a|b|c>`.
  const choices = (longName: string): string[] | undefined => {
    const match = new RegExp(`--${longName}\\s+<([^>\\r\\n]+)>`).exec(help);
    return match
      ? match[1]
          .split('|')
          .map((choice) => choice.trim())
          .filter((choice) => choice.length > 0)
      : undefined;
  };
  const supportsFramework = /(^|\s)--framework\b/m.test(help);
  const supportsMvvm = /(^|\s)--mvvm\b/m.test(help);
  return {
    supportsFramework,
    supportsMvvm,
    frameworks: supportsFramework ? choices('framework')?.filter((tfm) => /^net\d/i.test(tfm)) : undefined,
    mvvmToolkits: supportsMvvm ? choices('mvvm') : undefined,
  };
}
