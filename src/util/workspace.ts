import * as path from 'node:path';
import * as vscode from 'vscode';

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

export async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(uri: vscode.Uri): Promise<boolean> {
  try {
    return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0;
  } catch {
    return false;
  }
}

function sameUri(a: vscode.Uri, b: vscode.Uri): boolean {
  if (a.scheme === 'file' && b.scheme === 'file') {
    const pa = path.resolve(a.fsPath);
    const pb = path.resolve(b.fsPath);
    return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
  }
  return a.toString() === b.toString();
}

/** Reads a text file, preferring the content of an open (possibly dirty) editor. */
export async function readText(uri: vscode.Uri): Promise<string> {
  const open = vscode.workspace.textDocuments.find((doc) => sameUri(doc.uri, uri));
  if (open) {
    return open.getText();
  }
  return decoder.decode(await vscode.workspace.fs.readFile(uri)).replace(/^\uFEFF/, '');
}

export async function writeText(uri: vscode.Uri, content: string): Promise<void> {
  await vscode.workspace.fs.writeFile(uri, encoder.encode(content));
}

/**
 * Replaces the whole content of a file through a `WorkspaceEdit` so the change is undoable and
 * respects open editors, then saves it.
 */
export async function replaceFileContent(uri: vscode.Uri, newContent: string): Promise<boolean> {
  const document = await vscode.workspace.openTextDocument(uri);
  const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, fullRange, newContent);
  if (!(await vscode.workspace.applyEdit(edit))) {
    return false;
  }
  return document.save();
}

/** Uses the line ending of the existing text, defaulting to the platform's. */
export function detectEol(text: string): string {
  const match = /\r?\n/.exec(text);
  return match ? match[0] : process.platform === 'win32' ? '\r\n' : '\n';
}

/**
 * Path of `to` relative to `from` with forward slashes, or `undefined` when `to` is not inside `from`.
 * File URIs go through the platform path module so drive-letter casing (`/c:/` vs `/C:/`) does not matter.
 */
export function relativeUriPath(from: vscode.Uri, to: vscode.Uri): string | undefined {
  if (from.scheme !== to.scheme || from.authority !== to.authority) {
    return undefined;
  }
  const relative =
    from.scheme === 'file' ? path.relative(from.fsPath, to.fsPath).split(path.sep).join('/') : path.posix.relative(from.path, to.path);
  if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) {
    return undefined;
  }
  return relative;
}

/** Workspace-relative path for display. */
export function displayPath(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(
    uri,
    vscode.workspace.workspaceFolders !== undefined && vscode.workspace.workspaceFolders.length > 1,
  );
}

/** Returns false (and tells the user why) when the workspace is not trusted. */
export async function ensureTrusted(action: string): Promise<boolean> {
  if (vscode.workspace.isTrusted) {
    return true;
  }
  const manage = 'Manage Workspace Trust';
  const choice = await vscode.window.showWarningMessage(
    `Avalonia: ${action} runs code from this workspace and requires a trusted workspace.`,
    manage,
  );
  if (choice === manage) {
    void vscode.commands.executeCommand('workbench.trust.manage');
  }
  return false;
}

/** Directory to use as a target for commands invoked from the explorer, an editor or the palette. */
export async function resolveTargetDirectory(resource: vscode.Uri | undefined): Promise<vscode.Uri | undefined> {
  const candidate = resource ?? vscode.window.activeTextEditor?.document.uri;
  if (candidate && candidate.scheme === 'file') {
    return (await isDirectory(candidate)) ? candidate : vscode.Uri.joinPath(candidate, '..');
  }
  const folders = vscode.workspace.workspaceFolders ?? [];
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri: folders[0]?.uri,
    openLabel: 'Select Folder',
  });
  return picked?.[0];
}
