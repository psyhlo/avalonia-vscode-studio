import * as path from 'node:path';
import * as vscode from 'vscode';
import { majorVersion, supportsFileScopedNamespaces } from '../project/msbuild';
import type { ProjectService } from '../project/ProjectService';
import { generateCodeBehind, withEol } from '../scaffolding/templates';
import { config } from '../util/config';
import { splitQualifiedName } from '../util/naming';
import { detectEol, displayPath, exists, readText, writeText } from '../util/workspace';
import { clrNamespaceOf, codeBehindCandidates, parseAxamlRoot } from '../xaml/xmlText';

/**
 * Switches between `View.axaml` and `View.axaml.cs` (or `Control.axaml` and `Control.cs`).
 * When the code-behind is missing, offers to create it from the file's `x:Class`.
 */
export async function toggleCodeBehind(projects: ProjectService, resource?: vscode.Uri): Promise<void> {
  const uri = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
  if (!uri) {
    return;
  }

  for (const candidate of codeBehindCandidates(uri.path)) {
    const target = uri.with({ path: candidate });
    if (await exists(target)) {
      await vscode.window.showTextDocument(target, { preview: false });
      return;
    }
  }

  if (!/\.(axaml|xaml|paml)$/i.test(uri.path)) {
    void vscode.window.showInformationMessage(`No AXAML file matches ${path.posix.basename(uri.path)}.`);
    return;
  }

  const text = await readText(uri);
  const root = parseAxamlRoot(text);
  if (!root?.xClass) {
    void vscode.window.showInformationMessage(`${path.posix.basename(uri.path)} has no x:Class, so it has no code-behind.`);
    return;
  }

  const codeBehindUri = uri.with({ path: `${uri.path}.cs` });
  const create = 'Create Code-Behind';
  const choice = await vscode.window.showInformationMessage(`${displayPath(codeBehindUri)} does not exist.`, create);
  if (choice !== create) {
    return;
  }

  const project = await projects.findProjectForUri(uri);
  const { namespace, name } = splitQualifiedName(root.xClass);
  const fileScopedSetting = config.fileScopedNamespaces(uri);
  const fileScoped =
    fileScopedSetting === 'always' || (fileScopedSetting === 'auto' && (project ? supportsFileScopedNamespaces(project) : true));

  const content = generateCodeBehind({
    className: name,
    namespace,
    baseType: {
      name: root.localName,
      namespace: root.prefix ? clrNamespaceOf(root.namespaces.get(root.prefix)) : undefined,
    },
    fileScopedNamespace: fileScoped,
    avaloniaMajor: majorVersion(project?.avaloniaVersion),
  });
  await writeText(codeBehindUri, withEol(content, detectEol(text)));
  await vscode.window.showTextDocument(codeBehindUri, { preview: false });
}
