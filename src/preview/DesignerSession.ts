// One running Avalonia designer host (Avalonia.Designer.HostApp) connected over the avalonia-remote
// protocol. Node-only (no `vscode` import) so it can be exercised directly against a real host.

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as net from 'node:net';
import {
  frameReceived,
  MessageReader,
  PixelFormat,
  readFrame,
  readXamlResult,
  renderInfo,
  supportedPixelFormats,
  updateXaml,
  viewportAllocated,
  type FrameData,
  type XamlResult,
} from './designerProtocol';

export interface DesignerLaunchOptions {
  readonly dotnetPath: string;
  /** Avalonia.Designer.HostApp.dll */
  readonly hostAppPath: string;
  /** Executable project outputs. */
  readonly runtimeConfigPath: string;
  readonly depsFilePath: string;
  readonly targetPath: string;
  /**
   * NuGet package folders passed as `--additionalprobingpath`, so package assemblies that are not
   * copied next to the output (libraries, CopyLocalLockFileAssemblies=false) still resolve.
   */
  readonly probingPaths?: readonly string[];
  readonly cwd?: string;
  readonly startTimeoutMs?: number;
  /** Render DPI; 96 × devicePixelRatio gives crisp frames on high-DPI screens. */
  readonly dpi?: number;
  /** Local TCP port for the designer transport; 0 picks a free port. */
  readonly port?: number;
}

export interface DesignerSessionEvents {
  frame: [FrameData];
  result: [XamlResult];
  resize: [{ width: number; height: number }];
  log: [string];
  /** `code` is the exit code, or the signal name when the process was killed. */
  exit: [{ code: number | string | null; output: string }];
}

/** Lifecycle: `start()` → `update()` (any number of times) → `dispose()`. Emits typed events. */
export class DesignerSession extends EventEmitter<DesignerSessionEvents> {
  private server: net.Server | undefined;
  private socket: net.Socket | undefined;
  private process: ChildProcess | undefined;
  private output: string[] = [];
  private disposed = false;
  private cancelStart: (() => void) | undefined;
  private readonly dpi: number;

  constructor(private readonly options: DesignerLaunchOptions) {
    super();
    this.dpi = options.dpi ?? 96;
  }

  get isRunning(): boolean {
    return !this.disposed && this.socket !== undefined && !this.socket.destroyed;
  }

  /** Last lines of the host's console output (for error reporting). */
  get recentOutput(): string {
    return this.output.slice(-40).join('');
  }

  /** Launches the host and waits until it has connected and started a designer session. */
  start(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new Error('Designer session has been disposed.'));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(
        () =>
          fail(new Error(`The previewer did not start within ${(this.options.startTimeoutMs ?? 60_000) / 1000}s.\n${this.recentOutput}`)),
        this.options.startTimeoutMs ?? 60_000,
      );
      const fail = (error: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.cancelStart = undefined;
          this.dispose();
          reject(error);
        }
      };
      this.cancelStart = () => fail(new Error('Designer session was disposed before starting.'));

      const server = net.createServer((socket) => {
        if (this.disposed || this.socket) {
          socket.destroy();
          return;
        }
        this.socket = socket;
        // Stop accepting further local connections once the designer host has connected.
        server.close();
        socket.setNoDelay(true);
        const reader = new MessageReader();
        socket.on('data', (chunk) => {
          let messages;
          try {
            messages = reader.push(chunk);
          } catch (error) {
            this.emit('log', `Protocol error: ${error instanceof Error ? error.message : String(error)}\n`);
            socket.destroy();
            return;
          }
          for (const message of messages) {
            switch (message.name) {
              case 'startDesignerSession':
                // Negotiate before the first XAML arrives: RGBA frames need no conversion in the webview.
                this.send(supportedPixelFormats([PixelFormat.Rgba8888]));
                this.send(renderInfo(this.dpi));
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  this.cancelStart = undefined;
                  resolve();
                }
                break;
              case 'frame': {
                const frame = readFrame(message.body);
                // Acknowledge immediately; the host waits for this before rendering the next frame.
                this.send(frameReceived(frame.sequenceId));
                this.emit('frame', frame);
                break;
              }
              case 'updateXamlResult':
                this.emit('result', readXamlResult(message.body));
                break;
              case 'requestViewportResize': {
                const width = Number(message.body.Width ?? 0);
                const height = Number(message.body.Height ?? 0);
                this.send(viewportAllocated(width, height, this.dpi));
                this.emit('resize', { width, height });
                break;
              }
              default:
                break;
            }
          }
        });
        socket.on('error', (error) => this.emit('log', `Socket error: ${error.message}\n`));
        socket.on('close', () => {
          this.socket = undefined;
          if (!this.disposed) {
            if (!settled) {
              fail(new Error(`The designer connection closed before starting.\n${this.recentOutput}`));
            } else if (this.process && this.process.exitCode === null && this.process.signalCode === null) {
              this.process.kill();
            }
          }
        });
      });
      this.server = server;
      server.on('error', (error) => fail(error));
      server.listen(this.options.port ?? 0, '127.0.0.1', () => {
        if (this.disposed) {
          server.close();
          return;
        }
        const address = server.address() as net.AddressInfo;
        const args = [
          'exec',
          '--runtimeconfig',
          this.options.runtimeConfigPath,
          '--depsfile',
          this.options.depsFilePath,
          ...(this.options.probingPaths ?? []).flatMap((dir) => ['--additionalprobingpath', dir]),
          this.options.hostAppPath,
          '--transport',
          `tcp-bson://127.0.0.1:${address.port}/`,
          '--method',
          'avalonia-remote',
          this.options.targetPath,
        ];
        this.emit('log', `> ${this.options.dotnetPath} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}\n`);
        const child = spawn(this.options.dotnetPath, args, {
          cwd: this.options.cwd,
          windowsHide: true,
          env: { ...process.env, DOTNET_NOLOGO: '1' },
        });
        this.process = child;
        const capture = (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          this.output.push(text);
          if (this.output.length > 200) {
            this.output.splice(0, this.output.length - 200);
          }
          this.emit('log', text);
        };
        child.stdout?.on('data', capture);
        child.stderr?.on('data', capture);
        child.on('error', (error) => fail(error));
        child.on('exit', (exitCode, signal) => {
          // On Linux/macOS an unhandled .NET exception aborts the process (SIGABRT) and there is no exit code.
          const code = exitCode ?? signal;
          if (!settled) {
            fail(
              new Error(
                `The previewer exited with ${exitCode === null ? 'signal' : 'code'} ${code} before connecting.\n${this.recentOutput}`,
              ),
            );
          } else if (!this.disposed) {
            this.emit('exit', { code, output: this.recentOutput });
          }
          this.process = undefined;
        });
      });
    });
  }

  /** Sends XAML to render. `assemblyPath` is the assembly owning the file; `projectPath` is like `/Views/Main.axaml`. */
  update(xaml: string, assemblyPath: string, projectPath: string): void {
    this.send(updateXaml(xaml, assemblyPath, projectPath));
  }

  /** Forwards an already encoded input message. */
  sendRaw(message: Buffer): void {
    this.send(message);
  }

  private send(message: Buffer): void {
    if (this.socket && !this.socket.destroyed) {
      this.socket.write(message);
    }
  }

  /** Disposes and resolves once the host process has exited (so its files are no longer locked). */
  async disposeAndWait(timeoutMs = 5000): Promise<void> {
    const child = this.process;
    const isAlive = (c: ChildProcess | undefined): c is ChildProcess => !!c && c.exitCode === null && c.signalCode === null;
    const exited = isAlive(child)
      ? new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (isAlive(child)) {
              try {
                child.kill('SIGKILL');
              } catch {
                // Process already exited.
              }
            }
            resolve();
          }, timeoutMs);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        })
      : Promise.resolve();
    this.dispose();
    await exited;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const cancel = this.cancelStart;
    this.cancelStart = undefined;
    cancel?.();
    this.socket?.destroy();
    this.server?.close();
    if (this.process && this.process.exitCode === null && this.process.signalCode === null) {
      this.process.kill();
    }
    this.removeAllListeners();
  }
}
