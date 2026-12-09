// Choosing which executable project hosts the previewer for a given AXAML file. Pure module.

import * as path from 'node:path';
import { platformOf } from '../project/msbuild';

export interface ProjectRef {
  /** Absolute path of the .csproj. */
  readonly path: string;
  readonly name: string;
  readonly isExecutable: boolean;
  readonly isAvalonia: boolean;
  readonly targetFrameworks: readonly string[];
  /** ProjectReference Include values (relative to the project directory). */
  readonly projectReferences: readonly string[];
}

const normalize = (p: string) => path.resolve(p).toLowerCase();

/** First target framework that runs on the desktop (the previewer host is a desktop process). */
export function desktopFramework(frameworks: readonly string[]): string | undefined {
  return frameworks.find((tfm) => platformOf(tfm) === 'desktop');
}

/** True when `from` references `to` directly or transitively. */
export function referencesProject(from: ProjectRef, to: string, all: readonly ProjectRef[]): boolean {
  const byPath = new Map(all.map((p) => [normalize(p.path), p]));
  const target = normalize(to);
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const include of current.projectReferences) {
      const resolved = normalize(path.resolve(path.dirname(current.path), include.replace(/\\/g, '/')));
      if (resolved === target) {
        return true;
      }
      if (!seen.has(resolved)) {
        seen.add(resolved);
        const next = byPath.get(resolved);
        if (next) {
          queue.push(next);
        }
      }
    }
  }
  return false;
}

/**
 * Executable projects able to preview a file of `owner`, best first: the owner itself when it is a
 * desktop app, then desktop apps referencing it, preferring the startup project and `*.Desktop` heads.
 */
export function previewHosts(owner: ProjectRef, all: readonly ProjectRef[], startupPath?: string): ProjectRef[] {
  const candidates = all.filter(
    (p) =>
      p.isAvalonia &&
      p.isExecutable &&
      desktopFramework(p.targetFrameworks.length > 0 ? p.targetFrameworks : ['net']) !== undefined &&
      (normalize(p.path) === normalize(owner.path) || referencesProject(p, owner.path, all)),
  );
  const score = (p: ProjectRef) =>
    (normalize(p.path) === normalize(owner.path) ? 0 : 10) +
    (startupPath && normalize(p.path) === normalize(startupPath) ? 0 : 2) +
    (/\.Desktop$/i.test(p.name) ? 0 : 1);
  return candidates.sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}

export interface BuildError {
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly code?: string;
  readonly message: string;
}

/**
 * Parses MSBuild diagnostics, e.g.
 * `path(10,37): error CS0103: message [project]` and the Avalonia XAML compiler's
 * `path(19,6,19,6): Avalonia error AVLN2000: message [project]`. Duplicates (MSBuild repeats errors
 * in its summary) are removed.
 */
export function parseBuildErrors(output: string): BuildError[] {
  const pattern =
    /^\s*(?<origin>[^:(]+?|[A-Za-z]:[^:(]+?)(?:\((?<line>\d+)(?:,(?<column>\d+))?(?:,\d+,\d+)?\))?\s*:\s*(?:[\w.-]+\s+)?error(?:\s+(?<code>[A-Z]+\d+))?\s*:\s*(?<message>.*?)(?:\s+\[[^\]]*\])?\s*$/;
  const errors: BuildError[] = [];
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (!match?.groups) {
      continue;
    }
    const { origin, line: lineText, column, code, message } = match.groups;
    const key = `${origin}|${lineText}|${column ?? ''}|${code}|${message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const isTool = /^(CSC|MSBUILD|EXEC|NETSDK|VBCSCompiler)$/i.test(origin.trim()) || !/[\\/.]/.test(origin);
    errors.push({
      file: isTool ? undefined : origin.trim(),
      line: lineText ? Number(lineText) : undefined,
      column: column ? Number(column) : undefined,
      code,
      message,
    });
  }
  return errors;
}

/** Project-relative path with a leading slash, as the designer expects (`/Views/MainWindow.axaml`). */
export function xamlProjectPath(projectDir: string, file: string): string {
  const isWinPath = /^[A-Za-z]:[\\/]/.test(projectDir) || /^[A-Za-z]:[\\/]/.test(file);
  const rel = isWinPath ? path.win32.relative(projectDir, file) : path.relative(projectDir, file);
  const normalized = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  return '/' + normalized;
}
