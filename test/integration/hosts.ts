// Preview host selection in a solution where the views live in a shared library that a desktop head
// references (the `avalonia.xplat` layout). Launched by `runTest.mjs` with AVALONIA_IT_SUITE=hosts and
// AVALONIA_IT_WORKSPACE pointing at the solution folder; AVALONIA_IT_VIEW is the workspace-relative
// AXAML file to preview (default `Shared/Views/MainView.axaml`).

import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { AvaloniaServices } from '../../src/extension';
import type { PreviewStateChange } from '../../src/preview/PreviewManager';

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<AvaloniaServices>('avalonia-studio.avalonia-studio');
  assert.ok(extension, 'extension not found');
  const api = await extension.activate();
  const root = vscode.workspace.workspaceFolders![0].uri;
  const view = vscode.Uri.joinPath(root, ...(process.env.AVALONIA_IT_VIEW ?? 'Shared/Views/MainView.axaml').split('/'));

  const projects = await api.projects.findAllProjects({ avaloniaOnly: true });
  console.log(`    projects: ${projects.map((p) => `${p.name} (${p.isExecutable ? 'exe' : 'lib'})`).join(', ')}`);

  const statuses: string[] = [];
  const result = new Promise<PreviewStateChange>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out. Statuses: ${statuses.slice(-6).join(' | ')}`)), 300_000);
    api.preview.onDidChangeState((change) => {
      if (change.kind === 'status') {
        statuses.push(`${change.status}: ${change.message ?? ''}`);
      }
      const failed = change.kind === 'problem' && change.problem && change.problem.kind !== 'warning';
      if ((change.kind === 'frame' && change.width >= 100) || failed) {
        clearTimeout(timer);
        resolve(change);
      }
    });
  });
  await vscode.window.showTextDocument(view);
  await vscode.commands.executeCommand('avalonia.preview.openToSide');
  const change = await result;
  console.log(`    statuses: ${statuses.join(' | ')}`);
  if (change.kind === 'problem') {
    assert.fail(`${change.problem!.title}: ${change.problem!.message}\n${change.problem!.details ?? ''}`);
  }
  assert.equal(change.kind, 'frame');
  console.log(`    frame ${change.width}x${change.height}`);
  assert.ok(
    statuses.some((s) => /Starting previewer \([^)]*\.Desktop,/.test(s)),
    `the preview must be hosted by the desktop head, not the library: ${statuses.join(' | ')}`,
  );
  console.log('  ✔ previews a shared-library view through the desktop head');
}
