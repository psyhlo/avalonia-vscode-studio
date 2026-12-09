// Runs the designer from a private copy of the build output, so the user's own builds are never
// blocked by the previewer locking bin/ (Windows locks loaded assemblies). Node-only module.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const COPY_CONCURRENCY = 8;

/** Stable per-output folder under a private root directory (prefer VS Code globalStorageUri). */
export function shadowDirectoryFor(outputDir: string, root = path.join(os.tmpdir(), 'avalonia-studio-preview')): string {
  const hash = createHash('sha1').update(path.resolve(outputDir).toLowerCase()).digest('hex').slice(0, 12);
  return path.join(root, `${path.basename(outputDir)}-${hash}`);
}

/**
 * Mirrors `source` into `destination`, copying only files whose size or modification time differ,
 * and pruning stale files/directories that no longer exist in `source`.
 * Returns the number of files copied.
 */
export async function shadowCopy(source: string, destination: string): Promise<number> {
  await fs.mkdir(destination, { recursive: true, mode: 0o700 });
  const sourceEntries = await fs.readdir(source, { withFileTypes: true });
  const sourceNames = new Set(sourceEntries.map((e) => e.name));

  // Prune stale entries in destination that were deleted/renamed in source.
  const existingEntries = await fs.readdir(destination, { withFileTypes: true }).catch(() => []);
  for (const existing of existingEntries) {
    if (!sourceNames.has(existing.name)) {
      await fs.rm(path.join(destination, existing.name), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  let copied = 0;
  const files: { from: string; to: string }[] = [];
  for (const entry of sourceEntries) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      copied += await shadowCopy(from, to);
    } else if (entry.isFile()) {
      files.push({ from, to });
    }
  }

  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      const item = files[cursor++];
      const sourceStat = await fs.stat(item.from);
      const targetStat = await fs.lstat(item.to).catch(() => undefined);
      if (targetStat?.isSymbolicLink()) {
        await fs.unlink(item.to);
      } else if (
        targetStat &&
        targetStat.isFile() &&
        targetStat.size === sourceStat.size &&
        Math.abs(targetStat.mtimeMs - sourceStat.mtimeMs) < 1
      ) {
        continue;
      }
      await copyWithRetry(item.from, item.to);
      await fs.utimes(item.to, sourceStat.atime, sourceStat.mtime);
      copied++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(COPY_CONCURRENCY, files.length) }, () => worker()));
  return copied;
}

/** Windows reports EBUSY/EPERM for a short time after a process that loaded the file exits. */
async function copyWithRetry(from: string, to: string, attempts = 8): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.copyFile(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= attempts || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    }
  }
}

/** Maps a path inside `fromDir` to the same relative path inside `toDir`. */
export function remap(file: string, fromDir: string, toDir: string): string {
  return path.join(toDir, path.relative(fromDir, file));
}
