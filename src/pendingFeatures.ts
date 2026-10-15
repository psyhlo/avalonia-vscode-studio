import * as vscode from 'vscode';
import { PENDING_COMMANDS } from './constants';

export function registerPendingCommands(context: vscode.ExtensionContext): void {
  for (const [command, phase] of PENDING_COMMANDS) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, () => {
        void vscode.window.showInformationMessage(`Avalonia: this command is not available yet. It is planned for ${phase}.`);
      }),
    );
  }
}
