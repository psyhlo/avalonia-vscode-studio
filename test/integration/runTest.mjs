// Runs the integration smoke tests in a downloaded VS Code against a throwaway copy of the fixture workspace.
import { runTests } from '@vscode/test-electron';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// When launched from a terminal inside VS Code this is inherited and would start Code as plain Node.
delete process.env.ELECTRON_RUN_AS_NODE;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// AVALONIA_IT_SUITE=catalog|hosts runs `catalog.ts`/`hosts.ts` in place against AVALONIA_IT_WORKSPACE (an external solution).
const suite = process.env.AVALONIA_IT_SUITE ?? 'index';
const external = process.env.AVALONIA_IT_WORKSPACE;
const workspace = external ?? mkdtempSync(join(tmpdir(), 'avalonia-studio-it-'));
if (!external) {
  cpSync(join(root, 'test', 'fixtures', 'workspace'), workspace, { recursive: true });
}

try {
  await runTests({
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, 'out', 'integration', `${suite}.js`),
    launchArgs: [
      workspace,
      '--disable-extensions',
      '--disable-workspace-trust',
      ...(process.env.AVALONIA_IT_TRACE ? ['--log', 'avalonia-studio.avalonia-studio:trace'] : []),
    ],
  });
} catch (error) {
  console.error('Integration tests failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  try {
    if (!external) rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch (error) {
    console.warn(`Could not remove ${workspace}: ${error instanceof Error ? error.message : error}`);
  }
}
