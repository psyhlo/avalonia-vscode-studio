// Keeps the .NET build servers that our builds start from outliving VS Code. Node-only module.

import { spawn } from 'node:child_process';

/**
 * Environment for every dotnet process we start. MSBuild worker nodes (started for multi-project
 * builds) would otherwise stay alive for ~15 minutes after VS Code closes; disabling node reuse
 * costs nothing measurable. An explicit user setting of the variable wins.
 */
export function buildEnvironment(): NodeJS.ProcessEnv {
  return { MSBUILDDISABLENODEREUSE: process.env.MSBUILDDISABLENODEREUSE ?? '1' };
}

let compiled = false;

/** Records that a build ran in this session (it may have started the shared C# compiler server). */
export function noteBuild(): void {
  compiled = true;
}

/**
 * Stops the C# compiler server (VBCSCompiler) if one of our builds may have started it. It is kept
 * warm while VS Code runs because it halves incremental build times. The shutdown runs detached so
 * it completes even when the extension host is torn down right after.
 */
export function stopCompilerServer(dotnetPath: string): boolean {
  if (!compiled) {
    return false;
  }
  compiled = false;
  try {
    const child = spawn(dotnetPath, ['build-server', 'shutdown', '--vbcscompiler'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}
