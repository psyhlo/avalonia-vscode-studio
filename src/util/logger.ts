import * as vscode from 'vscode';
import { OUTPUT_CHANNEL_NAME } from '../constants';

/** Thin wrapper over a `LogOutputChannel` so the rest of the extension has one logging surface. */
export class Logger implements vscode.Disposable {
  private readonly channel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, { log: true });

  trace(message: string): void {
    this.channel.trace(message);
  }

  info(message: string): void {
    this.channel.info(message);
  }

  warn(message: string): void {
    this.channel.warn(message);
  }

  error(message: string, error?: unknown): void {
    if (error === undefined) {
      this.channel.error(message);
    } else if (error instanceof Error) {
      this.channel.error(`${message}: ${error.message}${error.stack ? `\n${error.stack}` : ''}`);
    } else {
      this.channel.error(`${message}: ${String(error)}`);
    }
  }

  /** Writes raw process output without a log prefix. */
  appendRaw(text: string): void {
    this.channel.append(text);
  }

  show(preserveFocus = true): void {
    this.channel.show(preserveFocus);
  }

  dispose(): void {
    this.channel.dispose();
  }
}
