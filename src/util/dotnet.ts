import * as vscode from 'vscode';
import { AVALONIA_TEMPLATES_PACKAGE } from '../constants';
import { noteBuild } from './buildServers';
import { config } from './config';
import type { Logger } from './logger';
import { ProcessError, runProcess, type ProcessResult } from './process';

export interface DotnetRunOptions {
  readonly cwd?: string;
  readonly token?: vscode.CancellationToken;
  /** Mirror process output into the Avalonia output channel. */
  readonly echo?: boolean;
  readonly timeoutMs?: number;
}

function formatCommandLine(command: string, args: readonly string[]): string {
  return [command, ...args].map((part) => (/[\s"]/.test(part) ? `"${part.replace(/"/g, '\\"')}"` : part)).join(' ');
}

/** Wrapper around the `dotnet` CLI. */
export class DotnetCli {
  constructor(private readonly logger: Logger) {}

  get executable(): string {
    return config.dotnetPath();
  }

  async run(args: readonly string[], options: DotnetRunOptions = {}): Promise<ProcessResult> {
    const commandLine = formatCommandLine(this.executable, args);
    this.logger.info(`> ${commandLine}${options.cwd ? `  (in ${options.cwd})` : ''}`);
    if (args[0] === 'build' || args[0] === 'run') {
      noteBuild();
    }
    const result = await runProcess(this.executable, args, {
      cwd: options.cwd,
      token: options.token,
      timeoutMs: options.timeoutMs,
      onOutput: options.echo ? (chunk) => this.logger.appendRaw(chunk) : undefined,
    });
    if (result.exitCode !== 0) {
      this.logger.warn(`'${commandLine}' exited with code ${result.exitCode}`);
      if (!options.echo) {
        this.logger.appendRaw(result.stdout + result.stderr);
      }
    }
    return result;
  }

  /** Like {@link run} but throws a {@link ProcessError} on a non-zero exit code. */
  async runChecked(args: readonly string[], options: DotnetRunOptions = {}): Promise<ProcessResult> {
    const result = await this.run(args, options);
    if (result.exitCode !== 0) {
      const detail = (result.stderr.trim() || result.stdout.trim()).split(/\r?\n/).slice(-5).join('\n');
      throw new ProcessError(`dotnet ${args[0] ?? ''} failed (exit code ${result.exitCode}).${detail ? `\n${detail}` : ''}`, result);
    }
    return result;
  }

  /** Returns the SDK version, or shows an actionable error and returns `undefined` when .NET is unavailable. */
  async ensureAvailable(): Promise<string | undefined> {
    try {
      const result = await this.run(['--version'], { timeoutMs: 30_000 });
      if (result.exitCode === 0) {
        return result.stdout.trim();
      }
      throw new ProcessError(result.stderr.trim() || 'No .NET SDK is installed.');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('Unable to run the .NET CLI', error);
      const download = 'Download .NET';
      const settings = 'Configure Path';
      const choice = await vscode.window.showErrorMessage(
        `Avalonia: the .NET SDK could not be found (${message}).`,
        download,
        settings,
      );
      if (choice === download) {
        void vscode.env.openExternal(vscode.Uri.parse('https://dotnet.microsoft.com/download'));
      } else if (choice === settings) {
        void vscode.commands.executeCommand('workbench.action.openSettings', 'avalonia.dotnet.path');
      }
      return undefined;
    }
  }

  /** Short names of installed templates whose short name starts with `avalonia`. */
  async installedAvaloniaTemplates(token?: vscode.CancellationToken): Promise<Set<string>> {
    const result = await this.run(['new', 'list', 'avalonia'], { token, timeoutMs: 120_000 });
    const names = new Set<string>();
    if (result.exitCode !== 0) {
      return names;
    }
    for (const match of result.stdout.matchAll(/\bavalonia\.[\w.-]+/gi)) {
      // A row may list several comma-separated short names; each is captured separately.
      names.add(match[0].toLowerCase());
    }
    return names;
  }

  async installAvaloniaTemplates(token?: vscode.CancellationToken): Promise<void> {
    await this.runChecked(['new', 'install', AVALONIA_TEMPLATES_PACKAGE], { token, echo: true, timeoutMs: 300_000 });
  }

  /** `dotnet new <template> --help` output, used to detect which options a template version supports. */
  async templateHelp(shortName: string, token?: vscode.CancellationToken): Promise<string> {
    const result = await this.run(['new', shortName, '--help'], { token, timeoutMs: 120_000 });
    return result.exitCode === 0 ? result.stdout : '';
  }
}
