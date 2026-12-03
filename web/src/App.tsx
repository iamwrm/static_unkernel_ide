import React, { useCallback, useEffect, useRef, useState } from "react";
import { WorkspaceFS } from "./runtime/workspace-fs";
import {
  ModuleManager,
  type BakeImageOptions,
  type BaseImageState,
  type ModuleState,
} from "./runtime/module-manager";
import { UnkernelRuntime, defaultVmConfig, type VmStatus } from "./runtime/vm";
import {
  GitHubSyncEngine,
  type GitHubSyncConfig,
  type SyncStatus,
} from "./sync/github-sync";
import { mountVSCodeWorkbench, type WorkbenchHandle } from "./vscode/workbench";
import { ModuleDrawer } from "./components/ModuleDrawer";
import { SystemMonitorDrawer } from "./components/SystemMonitorDrawer";
import { SyncSettingsModal } from "./components/SyncSettingsModal";

export const App: React.FC = () => {
  const workbenchContainerRef = useRef<HTMLDivElement | null>(null);
  const workbenchRef = useRef<WorkbenchHandle | null>(null);
  const workspaceRef = useRef<WorkspaceFS | null>(null);
  const moduleMgrRef = useRef<ModuleManager | null>(null);
  const runtimeRef = useRef<UnkernelRuntime | null>(null);
  const syncRef = useRef<GitHubSyncEngine | null>(null);

  if (!workspaceRef.current) workspaceRef.current = new WorkspaceFS();
  if (!moduleMgrRef.current) moduleMgrRef.current = new ModuleManager();
  if (!runtimeRef.current) runtimeRef.current = new UnkernelRuntime();
  if (!syncRef.current) syncRef.current = new GitHubSyncEngine(workspaceRef.current);

  const workspace = workspaceRef.current;
  const moduleMgr = moduleMgrRef.current;
  const runtime = runtimeRef.current;
  const syncEngine = syncRef.current;

  const [vmStatus, setVmStatus] = useState<VmStatus>(runtime.getStatus());
  const [memoryMiB, setMemoryMiB] = useState<number>(defaultVmConfig().memoryMiB);
  const [baseState, setBaseState] = useState<BaseImageState | null>(null);
  const [modules, setModules] = useState<ModuleState[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(syncEngine.getStatus());
  const [syncConfig, setSyncConfig] = useState<GitHubSyncConfig>(syncEngine.getConfig());

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const notify = useCallback(
    (msg: string, kind: "info" | "warn" | "error" = "info") => {
      if (workbenchRef.current) {
        workbenchRef.current.notify(msg, kind);
      } else {
        console.log(`[ide:${kind}] ${msg}`);
      }
    },
    []
  );

  const bootVm = useCallback(
    async (memMiB: number) => {
      const cfg = defaultVmConfig();
      const cachedBaseUrl = await moduleMgr.getCachedBaseImageUrl();
      await runtime.boot(workspace, moduleMgr, {
        ...cfg,
        memoryMiB: memMiB,
        distroUrl: cachedBaseUrl || undefined,
      });
      moduleMgr.setBaseBooted(Boolean(cachedBaseUrl));
    },
    [moduleMgr, runtime, workspace]
  );

  const handlePull = useCallback(async () => {
    try {
      const count = await syncEngine.pullFromGitHub();
      notify(`Pulled ${count} files from GitHub into /work.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  }, [notify, syncEngine]);

  const handleSyncNow = useCallback(
    async (force = false) => {
      try {
        const res = await syncEngine.syncNow({ force });
        if (res.committed && res.sha) {
          notify(`Committed to GitHub (${res.sha.slice(0, 7)})`);
        } else if (syncEngine.getStatus().kind === "conflict") {
          setSettingsOpen(true);
        } else {
          notify("Workspace is already up to date.");
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [notify, syncEngine]
  );

  useEffect(() => {
    let mounted = true;
    const unsubVm = runtime.subscribe(() => {
      if (mounted) setVmStatus(runtime.getStatus());
    });
    const unsubMod = moduleMgr.subscribe(() => {
      if (mounted) {
        setBaseState(moduleMgr.getBaseState());
        setModules(moduleMgr.getStates());
      }
    });
    const unsubSync = syncEngine.subscribe(() => {
      if (mounted) {
        setSyncStatus(syncEngine.getStatus());
        setSyncConfig(syncEngine.getConfig());
      }
    });

    (async () => {
      await workspace.init();
      await syncEngine.init();
      const cfg = syncEngine.getConfig();
      if (cfg.imageProxyUrl) {
        moduleMgr.setProxyUrl(cfg.imageProxyUrl);
      }
      await moduleMgr.loadManifest("./manifest.json").catch((err) => {
        console.warn("[manifest] load failed:", err);
      });

      const vmReadyPromise = bootVm(defaultVmConfig().memoryMiB)
        .then(() => undefined)
        .catch((err) => {
          console.error("[vm] boot failed:", err);
        });

      if (workbenchContainerRef.current && mounted) {
        try {
          workbenchRef.current = await mountVSCodeWorkbench(
            workbenchContainerRef.current,
            workspace,
            moduleMgr,
            runtime,
            syncEngine,
            vmReadyPromise,
            {
              onOpenModules: () => setDrawerOpen(true),
              onOpenMonitor: () => setMonitorOpen(true),
              onOpenSettings: () => setSettingsOpen(true),
              onSyncNow: () => void handleSyncNow(false),
              onPullNow: () => void handlePull(),
              onRebootVm: () => {
                notify("Rebooting offline Linux VM...");
                void bootVm(memoryMiB);
              },
            }
          );
        } catch (err) {
          console.error("[workbench] mount failed:", err);
        }
      }
    })();

    return () => {
      mounted = false;
      unsubVm();
      unsubMod();
      unsubSync();
      workbenchRef.current?.dispose();
      syncEngine.dispose();
      workspace.dispose();
      void runtime.stop();
    };
    // Mount once for the lifetime of the page (VS Code Workbench singleton)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDownloadBase = useCallback(async () => {
    try {
      await moduleMgr.downloadBase();
      notify("Downloaded base.img. Rebooting into Debian 13 arm64...");
      await bootVm(memoryMiB);
      notify("Debian 13 Unified Base is now running!");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  }, [bootVm, memoryMiB, moduleMgr, notify]);

  const handleImportLocalBase = useCallback(
    async (file: File) => {
      try {
        await moduleMgr.importLocalBase(file);
        notify(`Cached ${file.name} in OPFS. Rebooting into Debian 13 arm64...`);
        await bootVm(memoryMiB);
        notify("Debian 13 Unified Base is now running!");
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [bootVm, memoryMiB, moduleMgr, notify]
  );

  const handleBootBase = useCallback(async () => {
    try {
      notify("Rebooting VM with Debian 13 base.img...");
      await bootVm(memoryMiB);
      notify("Debian 13 Unified Base is now running!");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  }, [bootVm, memoryMiB, notify]);

  const handleClearBase = useCallback(async () => {
    await moduleMgr.clearBaseCache();
    notify("Removed base.img from OPFS cache.");
  }, [moduleMgr, notify]);

  const handleBakeModule = useCallback(
    async (opts: BakeImageOptions) => {
      const k = runtime.getKernel();
      if (!k) {
        throw new Error("Linux VM is not running yet.");
      }
      const { sizeBytes, format } = await moduleMgr.bakeImage(k, opts);
      const mb = (sizeBytes / (1024 * 1024)).toFixed(2);
      notify(`Baked ${opts.id}.img (${mb} MiB, ${format}) and cached in OPFS!`);
    },
    [moduleMgr, notify, runtime]
  );

  const handleExportModule = useCallback(
    async (id: string) => {
      const blob = await moduleMgr.getCachedImageBlob(id);
      if (!blob) {
        notify(`No cached .img found for '${id}'.`, "warn");
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${id}.img`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    },
    [moduleMgr, notify]
  );

  const handleRemoveCustomModule = useCallback(
    async (id: string) => {
      await moduleMgr.removeCustomModule(id);
      notify(`Removed custom module '${id}'.`);
    },
    [moduleMgr, notify]
  );

  const handleLoadModule = useCallback(
    async (id: string) => {
      const k = runtime.getKernel();
      if (!k) {
        notify("Linux VM is still booting.", "warn");
        return;
      }
      try {
        const ver = await moduleMgr.mountModule(k, id);
        notify(`Mounted ${id}: ${ver}`);
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [moduleMgr, notify, runtime]
  );

  const handleUnloadModule = useCallback(
    async (id: string) => {
      const k = runtime.getKernel();
      if (!k) return;
      await moduleMgr.unmountModule(k, id);
      notify(`Unmounted ${id}`);
    },
    [moduleMgr, notify, runtime]
  );

  const handleImportLocal = useCallback(
    async (id: string, file: File) => {
      await moduleMgr.importLocalImage(id, file);
      notify(`Cached ${file.name} in OPFS for '${id}'. Click Mount to activate.`);
    },
    [moduleMgr, notify]
  );

  const handleSaveSettings = useCallback(
    async (nextCfg: GitHubSyncConfig, nextMemMiB: number) => {
      await syncEngine.updateConfig(nextCfg);
      moduleMgr.setProxyUrl(nextCfg.imageProxyUrl);
      if (nextMemMiB !== memoryMiB) {
        setMemoryMiB(nextMemMiB);
        notify(`Rebooting VM with ${nextMemMiB} MiB RAM...`);
        void bootVm(nextMemMiB);
      } else {
        notify("Settings saved.");
      }
    },
    [bootVm, memoryMiB, moduleMgr, notify, syncEngine]
  );

  return (
    <>
      <div
        id="vscode-workbench"
        ref={workbenchContainerRef}
        style={{ width: "100vw", height: "100vh", overflow: "hidden" }}
      />

      <ModuleDrawer
        open={drawerOpen}
        baseState={baseState}
        modules={modules}
        vmReady={vmStatus.state === "ready"}
        proxyUrl={syncConfig.imageProxyUrl}
        onClose={() => setDrawerOpen(false)}
        onDownloadBase={() => void handleDownloadBase()}
        onImportLocalBase={(file) => void handleImportLocalBase(file)}
        onBootBase={() => void handleBootBase()}
        onClearBase={() => void handleClearBase()}
        onLoadModule={(id) => void handleLoadModule(id)}
        onUnloadModule={(id) => void handleUnloadModule(id)}
        onImportLocal={(id, file) => void handleImportLocal(id, file)}
        onClearCache={(id) => void moduleMgr.clearCache(id)}
        onBakeModule={handleBakeModule}
        onExportModule={(id) => void handleExportModule(id)}
        onRemoveCustomModule={(id) => void handleRemoveCustomModule(id)}
        onOpenSettings={() => {
          setDrawerOpen(false);
          setSettingsOpen(true);
        }}
      />

      <SystemMonitorDrawer
        open={monitorOpen}
        runtime={runtime}
        vmStatus={vmStatus}
        onClose={() => setMonitorOpen(false)}
      />

      <SyncSettingsModal
        open={settingsOpen}
        config={syncConfig}
        syncStatus={syncStatus}
        memoryMiB={memoryMiB}
        onClose={() => setSettingsOpen(false)}
        onSaveConfig={(cfg, mem) => void handleSaveSettings(cfg, mem)}
        onPull={() => void handlePull()}
        onSyncNow={(force) => void handleSyncNow(force)}
      />
    </>
  );
};
