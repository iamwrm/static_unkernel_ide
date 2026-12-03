import {
  type ITerminalChildProcess,
  SimpleTerminalBackend,
  SimpleTerminalProcess,
} from "@codingame/monaco-vscode-terminal-service-override";
import * as vscode from "vscode";
import type { Pty } from "unkernel";
import type { UnkernelRuntime } from "../runtime/vm";

/**
 * Bridges VS Code's built-in Integrated Terminal directly to unkernel's Linux PTY.
 */
export class UnkernelTerminalBackend extends SimpleTerminalBackend {
  private runtime: UnkernelRuntime;
  private activeProcess: UnkernelTerminalProcess | null = null;
  private readyPromise: Promise<void>;

  constructor(runtime: UnkernelRuntime, readyPromise: Promise<void>) {
    super();
    this.runtime = runtime;
    this.readyPromise = readyPromise;
  }

  override getDefaultSystemShell = async (): Promise<string> => "/bin/sh";

  /** Send a shell command into the active VS Code terminal (e.g. from Run command). */
  sendCommand(cmd: string): void {
    this.activeProcess?.input(`${cmd}\n`);
  }

  override createProcess = async (): Promise<ITerminalChildProcess> => {
    const dataEmitter = new vscode.EventEmitter<string>();
    const proc = new UnkernelTerminalProcess(
      this.runtime,
      this.readyPromise,
      dataEmitter
    );
    this.activeProcess = proc;
    return proc;
  };
}

class UnkernelTerminalProcess extends SimpleTerminalProcess {
  private runtime: UnkernelRuntime;
  private readyPromise: Promise<void>;
  private dataEmitter: vscode.EventEmitter<string>;
  private pty: Pty | null = null;
  private cols = 100;
  private rows = 24;
  private closed = false;
  private pendingInput: string[] = [];

  constructor(
    runtime: UnkernelRuntime,
    readyPromise: Promise<void>,
    dataEmitter: vscode.EventEmitter<string>
  ) {
    super(1, 1, "/work", dataEmitter.event);
    this.runtime = runtime;
    this.readyPromise = readyPromise;
    this.dataEmitter = dataEmitter;
  }

  async start(): Promise<undefined> {
    this.dataEmitter.fire(
      "\x1b[1;36mStatic Unkernel IDE\x1b[0m — Offline aarch64 Linux in WebAssembly (net=0)\r\n"
    );
    this.dataEmitter.fire("\x1b[90mBooting unkernel.wasm...\x1b[0m\r\n");

    void this.attachPty();
    return undefined;
  }

  private async attachPty(): Promise<void> {
    try {
      await this.readyPromise;
      if (this.closed) return;

      const pty = await this.runtime.spawnShell(this.cols, this.rows);
      if (this.closed) {
        await pty.close().catch(() => {});
        return;
      }
      this.pty = pty;

      // Flush any input typed while VM was booting
      for (const chunk of this.pendingInput) {
        await pty.write(chunk);
      }
      this.pendingInput = [];

      const decoder = new TextDecoder();
      const reader = pty.output.getReader();
      while (!this.closed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          this.dataEmitter.fire(decoder.decode(value, { stream: true }));
        }
      }
    } catch (err) {
      if (!this.closed) {
        const msg = err instanceof Error ? err.message : String(err);
        this.dataEmitter.fire(`\r\n\x1b[31m[unkernel terminal error] ${msg}\x1b[0m\r\n`);
      }
    }
  }

  override shutdown(_immediate: boolean): void {
    this.closed = true;
    if (this.pty) {
      const p = this.pty;
      this.pty = null;
      void p.close().catch(() => {});
    }
  }

  override input(data: string): void {
    if (this.pty) {
      void this.pty.write(data);
    } else {
      this.pendingInput.push(data);
    }
  }

  resize(cols: number, rows: number): void {
    this.cols = Math.max(20, cols);
    this.rows = Math.max(5, rows);
    if (this.pty) {
      this.pty.resize(this.cols, this.rows);
    }
  }

  override clearBuffer(): void {}

  override sendSignal(): void {}
}
