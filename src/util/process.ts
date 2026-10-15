import { spawn } from 'node:child_process';
import type { CancellationToken } from 'vscode';
import { buildEnvironment } from './buildServers';

export interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly token?: CancellationToken;
  readonly onOutput?: (chunk: string) => void;
  /** Kill the process after this many milliseconds. */
  readonly timeoutMs?: number;
}

export class ProcessError extends Error {
  constructor(
    message: string,
    readonly result?: ProcessResult,
  ) {
    super(message);
    this.name = 'ProcessError';
  }
}

export class ProcessCancelledError extends Error {
  constructor() {
    super('The operation was cancelled.');
    this.name = 'ProcessCancelledError';
  }
}

/**
 * Runs a process without a shell (arguments are passed verbatim, so no quoting/injection issues)
 * and resolves with its exit code and captured output. Rejects only when the process cannot start
 * or is cancelled; a non-zero exit code is reported through `exitCode`.
 */
export function runProcess(command: string, args: readonly string[], options: RunOptions = {}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.token?.isCancellationRequested) {
      reject(new ProcessCancelledError());
      return;
    }

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: {
        ...process.env,
        DOTNET_CLI_TELEMETRY_OPTOUT: process.env.DOTNET_CLI_TELEMETRY_OPTOUT ?? '1',
        DOTNET_NOLOGO: '1',
        DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
        ...buildEnvironment(),
        ...options.env,
      },
      shell: false,
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let cancelled = false;
    let settled = false;

    const kill = () => {
      if (!child.killed) {
        child.kill();
      }
    };
    const cancellation = options.token?.onCancellationRequested(() => {
      cancelled = true;
      kill();
    });
    const timer = options.timeoutMs ? setTimeout(kill, options.timeoutMs) : undefined;

    const finish = (action: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      cancellation?.dispose();
      if (timer) {
        clearTimeout(timer);
      }
      action();
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      options.onOutput?.(chunk);
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      options.onOutput?.(chunk);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(() =>
        reject(
          error.code === 'ENOENT'
            ? new ProcessError(`'${command}' was not found. Make sure it is installed and on PATH.`)
            : error,
        ),
      );
    });
    child.on('close', (code) => {
      finish(() => {
        if (cancelled) {
          reject(new ProcessCancelledError());
        } else {
          resolve({ exitCode: code ?? -1, stdout, stderr });
        }
      });
    });
  });
}
