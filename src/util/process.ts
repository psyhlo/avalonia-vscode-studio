import { spawn, type ChildProcess } from 'node:child_process';
import type { CancellationToken } from 'vscode';
import { buildEnvironment } from './buildServers';

/** Cap in-memory stdout/stderr capture per process to prevent OOM on runaway output. */
const MAX_CAPTURE_CHARS = 4 * 1024 * 1024;
const KILL_GRACE_MS = 2_000;

const activeChildren = new Set<ChildProcess>();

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

export class ProcessTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The process timed out after ${Math.round(timeoutMs / 1000)}s.`);
    this.name = 'ProcessTimeoutError';
  }
}

function terminateChildTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const pid = child.pid;
  if (process.platform === 'win32' && pid) {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          // Process already exited.
        }
      });
    } catch {
      try {
        child.kill();
      } catch {
        // Process already exited.
      }
    }
    return;
  }
  if (pid && process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // Process already exited.
      }
    }
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process already exited.
          }
        }
      }
    }, KILL_GRACE_MS);
    force.unref();
    return;
  }
  try {
    child.kill();
  } catch {
    // Process already exited.
  }
}

/** Terminates any processes still running when the extension deactivates. */
export function terminateActiveProcesses(): void {
  for (const child of activeChildren) {
    terminateChildTree(child);
  }
  activeChildren.clear();
}

function appendCapped(current: string, chunk: string): string {
  if (current.length >= MAX_CAPTURE_CHARS) {
    return current;
  }
  const remaining = MAX_CAPTURE_CHARS - current.length;
  return chunk.length <= remaining ? current + chunk : current + chunk.slice(0, remaining) + '\n[output truncated]';
}

/**
 * Runs a process without a shell (arguments are passed verbatim, so no quoting/injection issues)
 * and resolves with its exit code and captured output. Rejects only when the process cannot start,
 * times out, or is cancelled; a non-zero exit code is reported through `exitCode`.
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
      detached: process.platform !== 'win32',
    });
    activeChildren.add(child);

    let stdout = '';
    let stderr = '';
    let cancelled = false;
    let timedOut = false;
    let settled = false;

    const cancellation = options.token?.onCancellationRequested(() => {
      cancelled = true;
      terminateChildTree(child);
    });
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          terminateChildTree(child);
        }, options.timeoutMs)
      : undefined;

    const finish = (action: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      activeChildren.delete(child);
      cancellation?.dispose();
      if (timer) {
        clearTimeout(timer);
      }
      action();
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout = appendCapped(stdout, chunk);
      options.onOutput?.(chunk);
    });
    child.stderr.on('data', (chunk: string) => {
      stderr = appendCapped(stderr, chunk);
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
        } else if (timedOut && options.timeoutMs) {
          reject(new ProcessTimeoutError(options.timeoutMs));
        } else {
          resolve({ exitCode: code ?? -1, stdout, stderr });
        }
      });
    });
  });
}
