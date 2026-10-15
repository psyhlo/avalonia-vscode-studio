// Runs the designer from a private copy of the build output, so the user's own builds are never
// blocked by the previewer locking bin/ (Windows locks loaded assemblies). Node-only module.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Stable per-output folder under the OS temp directory. */
export function shadowDirectoryFor(outputDir: string, root = path.join(os.tmpdir(), 'avalonia-studio-preview')): string {
  const hash = createHash('sha1').update(path.resolve(outputDir).toLowerCase()).digest('hex').slice(0, 12);
  return path.join(root, `${path.basename(outputDir)}-${hash}`);
}

/**
 * Mirrors `source` into `destination`, copying only files whose size or modification time differ.
 * Returns the number of files copied.
 */
export async function shadowCopy(source: string, destination: string): Promise<number> {
  let copied = 0;
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      copied += await shadowCopy(from, to);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const sourceStat = await fs.stat(from);
    const targetStat = await fs.stat(to).catch(() => undefined);
    if (targetStat && targetStat.size === sourceStat.size && Math.abs(targetStat.mtimeMs - sourceStat.mtimeMs) < 1) {
      continue;
    }
    await fs.copyFile(from, to);
    await fs.utimes(to, sourceStat.atime, sourceStat.mtime);
    copied++;
  }
  return copied;
}

/** Maps a path inside `fromDir` to the same relative path inside `toDir`. */
export function remap(file: string, fromDir: string, toDir: string): string {
  return path.join(toDir, path.relative(fromDir, file));
}
