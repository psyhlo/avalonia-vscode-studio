import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Reads a file under `test/fixtures`. Tests run from the repository root (`npm test`). */
export function fixture(...segments: string[]): string {
  return readFileSync(join(process.cwd(), 'test', 'fixtures', ...segments), 'utf8');
}
