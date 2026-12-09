import * as vscode from 'vscode';
import { StateKeys } from '../constants';
import { config } from '../util/config';
import type { Logger } from '../util/logger';
import { missingPatterns } from './nestingPatterns';

/**
 * Adds the Avalonia patterns to `explorer.fileNesting.patterns` so `.axaml.cs` files nest under `.axaml`.
 * Runs automatically once per installation (`interactive = false`) and on demand via the command.
 */
export async function configureFileNesting(context: vscode.ExtensionContext, logger: Logger, interactive: boolean): Promise<void> {
  const mode = config.fileNestingMode();
  if (mode === 'off') {
    if (interactive) {
      const open = 'Open Setting';
      const choice = await vscode.window.showInformationMessage('Avalonia file nesting is disabled by "avalonia.fileNesting.mode".', open);
      if (choice === open) {
        void vscode.commands.executeCommand('workbench.action.openSettings', 'avalonia.fileNesting.mode');
      }
    }
    return;
  }
  const stateStore = mode === 'workspace' ? context.workspaceState : context.globalState;
  if (!interactive && stateStore.get<boolean>(StateKeys.fileNestingApplied)) {
    return;
  }
  if (mode === 'workspace' && !vscode.workspace.workspaceFolders?.length) {
    return;
  }

  const target = mode === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  const explorer = vscode.workspace.getConfiguration('explorer');
  const patternsInspect = explorer.inspect<Record<string, string>>('fileNesting.patterns');
  const enabledInspect = explorer.inspect<boolean>('fileNesting.enabled');

  const missing = missingPatterns(explorer.get<Record<string, string>>('fileNesting.patterns'));
  const explicitlyDisabled =
    enabledInspect?.globalValue === false || enabledInspect?.workspaceValue === false || enabledInspect?.workspaceFolderValue === false;
  const enabled = explorer.get<boolean>('fileNesting.enabled', false);

  const changes: string[] = [];
  if (Object.keys(missing).length > 0) {
    const current = (target === vscode.ConfigurationTarget.Global ? patternsInspect?.globalValue : patternsInspect?.workspaceValue) ?? {};
    await explorer.update('fileNesting.patterns', { ...current, ...missing }, target);
    changes.push(`added nesting patterns for ${Object.keys(missing).join(', ')}`);
  }

  if (!enabled) {
    let enable = !explicitlyDisabled;
    if (explicitlyDisabled && interactive) {
      const choice = await vscode.window.showInformationMessage('Explorer file nesting is turned off. Turn it on?', 'Turn On', 'Keep Off');
      enable = choice === 'Turn On';
    }
    if (enable) {
      await explorer.update('fileNesting.enabled', true, target);
      changes.push('enabled explorer file nesting');
    }
  }

  await stateStore.update(StateKeys.fileNestingApplied, true);

  if (changes.length > 0) {
    const where = target === vscode.ConfigurationTarget.Global ? 'user' : 'workspace';
    logger.info(`File nesting: ${changes.join('; ')} (${where} settings).`);
    if (!interactive) {
      const undo = 'Undo';
      const choice = await vscode.window.showInformationMessage(
        `Avalonia: ${changes.join(' and ')} in your ${where} settings so .axaml.cs files nest under .axaml.`,
        undo,
      );
      if (choice === undo) {
        await explorer.update(
          'fileNesting.patterns',
          patternsInspect?.[target === vscode.ConfigurationTarget.Global ? 'globalValue' : 'workspaceValue'],
          target,
        );
        const previousEnabled = target === vscode.ConfigurationTarget.Global ? enabledInspect?.globalValue : enabledInspect?.workspaceValue;
        await explorer.update('fileNesting.enabled', previousEnabled, target);
        logger.info('File nesting changes reverted.');
      }
    } else {
      void vscode.window.showInformationMessage(`Avalonia: ${changes.join(' and ')}.`);
    }
  } else if (interactive) {
    void vscode.window.showInformationMessage('Avalonia: file nesting for AXAML is already configured.');
  }
}
