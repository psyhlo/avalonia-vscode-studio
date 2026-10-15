// Startup project selection and dotnet CLI arguments. Pure module (no `vscode` import).

/** Prefers the conventional desktop head of a cross-platform solution. */
export function pickDefaultStartupProject<T extends { name: string }>(candidates: readonly T[]): T | undefined {
  return candidates.find((p) => /\.Desktop$/i.test(p.name)) ?? candidates[0];
}

/** Arguments for building or running a project with the dotnet CLI. */
export function dotnetArgsFor(command: 'build' | 'run', projectPath: string, framework: string | undefined): string[] {
  const frameworkArgs = framework ? ['--framework', framework] : [];
  if (command === 'build') {
    return ['build', projectPath, ...frameworkArgs];
  }
  // Mobile heads are deployed through the MSBuild `Run` target rather than `dotnet run`.
  if (framework && /-(android|ios|tvos|maccatalyst)/i.test(framework)) {
    return ['build', projectPath, ...frameworkArgs, '-t:Run'];
  }
  return ['run', '--project', projectPath, ...frameworkArgs];
}
