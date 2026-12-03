import { createKernel, type BootProgress, type KernelHandle, type Pty } from "unkernel";
import type { WorkspaceFS } from "./workspace-fs";
import type { ModuleManager } from "./module-manager";

export interface VmConfig {
  memoryMiB: number;
  cpus: number;
  distroUrl?: string;
}

export type VmBootState = "idle" | "booting" | "ready" | "error" | "stopped";

export interface VmStatus {
  state: VmBootState;
  bootMs: number | null;
  stage: string;
  cpus: number;
  memoryMiB: number;
  crossOriginIsolated: boolean;
  offline: true;
  error?: string;
}

export function defaultVmConfig(): VmConfig {
  const hw = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 2 : 2;
  const cpus = Math.min(Math.max(1, Math.floor(hw / 2)), 4);
  return {
    memoryMiB: 1024,
    cpus,
  };
}

export class UnkernelRuntime {
  private kernel: KernelHandle | null = null;
  private status: VmStatus = {
    state: "idle",
    bootMs: null,
    stage: "Not started",
    cpus: defaultVmConfig().cpus,
    memoryMiB: defaultVmConfig().memoryMiB,
    crossOriginIsolated: typeof window !== "undefined" ? Boolean(window.crossOriginIsolated) : false,
    offline: true,
  };
  private listeners = new Set<() => void>();
  private logs: string[] = [];

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  getStatus(): VmStatus {
    return this.status;
  }

  getKernel(): KernelHandle | null {
    return this.kernel;
  }

  getLogs(): string[] {
    return this.logs;
  }

  private pushLog(msg: string): void {
    this.logs.push(msg);
    if (this.logs.length > 200) this.logs.shift();
  }

  async boot(
    workspaceFs: WorkspaceFS,
    moduleManager: ModuleManager,
    config: VmConfig = defaultVmConfig()
  ): Promise<KernelHandle> {
    if (this.kernel) {
      await this.stop();
    }

    const t0 = performance.now();
    this.status = {
      state: "booting",
      bootMs: null,
      stage: "Loading unkernel.wasm...",
      cpus: config.cpus,
      memoryMiB: config.memoryMiB,
      crossOriginIsolated: typeof window !== "undefined" ? Boolean(window.crossOriginIsolated) : false,
      offline: true,
    };
    this.emit();

    try {
      const kernel = await createKernel({
        worker: true,
        // Strictly offline: no `net` device is attached (net=0)
        cpus: config.cpus,
        memoryMiB: config.memoryMiB,
        distro: config.distroUrl || undefined,
        vsock: true,
        mounts: {
          "/work": workspaceFs.fs,
          "/mnt/images": { fs: moduleManager.imagesFs, readOnly: true },
        },
        onProgress: (p: BootProgress) => {
          this.status = {
            ...this.status,
            stage: `${p.stage}`,
          };
          this.emit();
        },
        log: (msg: string) => {
          this.pushLog(msg);
        },
      });

      this.kernel = kernel;
      const stats = kernel.stats();
      const bootMs = Math.round(performance.now() - t0);

      this.status = {
        state: "ready",
        bootMs,
        stage: "Running",
        cpus: stats.cpus,
        memoryMiB: kernel.memoryMiB,
        crossOriginIsolated: typeof window !== "undefined" ? Boolean(window.crossOriginIsolated) : false,
        offline: true,
      };
      this.emit();

      kernel.exited.then((res) => {
        if (this.kernel === kernel) {
          this.status = {
            ...this.status,
            state: "stopped",
            stage: `Exited (${res.kind})`,
          };
          this.emit();
        }
      });

      return kernel;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = {
        ...this.status,
        state: "error",
        stage: "Boot failed",
        error: msg,
      };
      this.emit();
      throw err;
    }
  }

  async spawnShell(cols: number, rows: number): Promise<Pty> {
    if (!this.kernel) {
      throw new Error("Kernel is not running");
    }
    return await this.kernel.spawn(undefined, undefined, {
      cwd: "/work",
      cols,
      rows,
      env: {
        TERM: "xterm-256color",
        PATH: "/opt/lean4/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      },
    });
  }

  async stop(): Promise<void> {
    if (!this.kernel) return;
    const k = this.kernel;
    this.kernel = null;
    await k.stop().catch(() => {});
    this.status = {
      ...this.status,
      state: "stopped",
      stage: "Stopped",
    };
    this.emit();
  }
}
