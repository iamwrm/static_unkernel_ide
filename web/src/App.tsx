import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Cloud,
  CloudOff,
  Cpu,
  Package,
  Settings,
  ShieldCheck,
  ShieldAlert,
  WifiOff,
} from "lucide-react";
import { WorkspaceFS, type FileNode } from "./runtime/workspace-fs";
import { ModuleManager, type ModuleState } from "./runtime/module-manager";
import { UnkernelRuntime, defaultVmConfig, type VmStatus } from "./runtime/vm";
import {
  GitHubSyncEngine,
  type GitHubSyncConfig,
  type SyncStatus,
} from "./sync/github-sync";
import { FileTree } from "./components/FileTree";
import { Editor } from "./components/Editor";
import { Terminal, type TerminalHandle } from "./components/Terminal";
import { ModuleDrawer } from "./components/ModuleDrawer";
import { SyncSettingsModal } from "./components/SyncSettingsModal";

export const App: React.FC = () => {
  const workspaceRef = useRef<WorkspaceFS | null>(null);
  const moduleMgrRef = useRef<ModuleManager | null>(null);
  const runtimeRef = useRef<UnkernelRuntime | null>(null);
  const syncRef = useRef<GitHubSyncEngine | null>(null);
  const terminalRef = useRef<TerminalHandle | null>(null);

  if (!workspaceRef.current) workspaceRef.current = new WorkspaceFS();
  if (!moduleMgrRef.current) moduleMgrRef.current = new ModuleManager();
  if (!runtimeRef.current) runtimeRef.current = new UnkernelRuntime();
  if (!syncRef.current) syncRef.current = new GitHubSyncEngine(workspaceRef.current);

  const workspace = workspaceRef.current;
  const moduleMgr = moduleMgrRef.current;
  const runtime = runtimeRef.current;
  const syncEngine = syncRef.current;

  const [tree, setTree] = useState<FileNode[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState<string>("");
  const [dirty, setDirty] = useState(false);
  const [isPersistent, setIsPersistent] = useState(false);

  const [vmStatus, setVmStatus] = useState<VmStatus>(runtime.getStatus());
  const [memoryMiB, setMemoryMiB] = useState<number>(defaultVmConfig().memoryMiB);
  const [modules, setModules] = useState<ModuleState[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(syncEngine.getStatus());
  const [syncConfig, setSyncConfig] = useState<GitHubSyncConfig>(syncEngine.getConfig());

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 4500);
  }, []);

  const refreshTree = useCallback(() => {
    const nextTree = workspace.listTree();
    setTree(nextTree);
  }, [workspace]);

  const openFile = useCallback(
    (path: string) => {
      if (!workspace.exists(path)) return;
      const text = workspace.readFileText(path);
      setActivePath(path);
      setEditorContent(text);
      setDirty(false);
    },
    [workspace]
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
    },
    [moduleMgr, runtime, workspace]
  );

  useEffect(() => {
    let mounted = true;
    const unsubWs = workspace.subscribe(() => {
      if (mounted) refreshTree();
    });
    const unsubVm = runtime.subscribe(() => {
      if (mounted) setVmStatus(runtime.getStatus());
    });
    const unsubMod = moduleMgr.subscribe(() => {
      if (mounted) setModules(moduleMgr.getStates());
    });
    const unsubSync = syncEngine.subscribe(() => {
      if (mounted) {
        setSyncStatus(syncEngine.getStatus());
        setSyncConfig(syncEngine.getConfig());
      }
    });

    (async () => {
      await workspace.init();
      if (!mounted) return;
      setIsPersistent(workspace.isPersistent);
      refreshTree();

      if (workspace.exists("main.c")) {
        openFile("main.c");
      } else {
        const first = workspace.listTree().find((n) => n.type === "file");
        if (first) openFile(first.path);
      }

      await syncEngine.init();
      const cfg = syncEngine.getConfig();
      if (cfg.imageProxyUrl) {
        moduleMgr.setProxyUrl(cfg.imageProxyUrl);
      }

      await moduleMgr.loadManifest("./manifest.json").catch((err) => {
        console.warn("[manifest] load failed:", err);
      });

      await bootVm(defaultVmConfig().memoryMiB).catch((err) => {
        console.error("[vm] boot failed:", err);
      });
    })();

    return () => {
      mounted = false;
      unsubWs();
      unsubVm();
      unsubMod();
      unsubSync();
      syncEngine.dispose();
      workspace.dispose();
      void runtime.stop();
    };
  }, [bootVm, moduleMgr, openFile, refreshTree, runtime, syncEngine, workspace]);

  const handleSaveFile = useCallback(async () => {
    if (!activePath) return;
    await workspace.writeFile(activePath, editorContent);
    setDirty(false);
  }, [activePath, editorContent, workspace]);

  const handleCreateFile = useCallback(
    async (path: string) => {
      await workspace.writeFile(path, "");
      refreshTree();
      openFile(path);
    },
    [openFile, refreshTree, workspace]
  );

  const handleCreateFolder = useCallback(
    async (path: string) => {
      await workspace.mkdir(path);
      refreshTree();
    },
    [refreshTree, workspace]
  );

  const handleDeletePath = useCallback(
    async (path: string) => {
      await workspace.deletePath(path);
      if (activePath === path) {
        setActivePath(null);
        setEditorContent("");
        setDirty(false);
      }
      refreshTree();
    },
    [activePath, refreshTree, workspace]
  );

  const handleRunFile = useCallback((path: string) => {
    const full = `/work/${path}`;
    if (path.endsWith(".c")) {
      terminalRef.current?.sendCommand(`gcc "${full}" -o /tmp/a.out && /tmp/a.out`);
    } else if (path.endsWith(".cpp") || path.endsWith(".cc")) {
      terminalRef.current?.sendCommand(`g++ "${full}" -o /tmp/a.out && /tmp/a.out`);
    } else if (path.endsWith(".lean")) {
      terminalRef.current?.sendCommand(`lean "${full}"`);
    } else if (path.endsWith(".sh")) {
      terminalRef.current?.sendCommand(`sh "${full}"`);
    }
  }, []);

  const handleLoadModule = useCallback(
    async (id: string) => {
      const k = runtime.getKernel();
      if (!k) {
        showToast("VM is not running yet.");
        return;
      }
      try {
        const ver = await moduleMgr.mountModule(k, id);
        showToast(`Mounted ${id}: ${ver}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [moduleMgr, runtime, showToast]
  );

  const handleUnloadModule = useCallback(
    async (id: string) => {
      const k = runtime.getKernel();
      if (!k) return;
      await moduleMgr.unmountModule(k, id);
      showToast(`Unmounted ${id}`);
    },
    [moduleMgr, runtime, showToast]
  );

  const handleImportLocal = useCallback(
    async (id: string, file: File) => {
      await moduleMgr.importLocalImage(id, file);
      showToast(`Cached ${file.name} in OPFS for module '${id}'. Click Mount to activate.`);
    },
    [moduleMgr, showToast]
  );

  const handleSaveSettings = useCallback(
    async (nextCfg: GitHubSyncConfig, nextMemMiB: number) => {
      await syncEngine.updateConfig(nextCfg);
      moduleMgr.setProxyUrl(nextCfg.imageProxyUrl);
      if (nextMemMiB !== memoryMiB) {
        setMemoryMiB(nextMemMiB);
        showToast(`Rebooting VM with ${nextMemMiB} MiB RAM...`);
        void bootVm(nextMemMiB);
      } else {
        showToast("Settings saved.");
      }
    },
    [bootVm, memoryMiB, moduleMgr, showToast, syncEngine]
  );

  const handlePull = useCallback(async () => {
    try {
      const count = await syncEngine.pullFromGitHub();
      refreshTree();
      if (activePath && workspace.exists(activePath)) {
        openFile(activePath);
      }
      showToast(`Pulled ${count} files from GitHub.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }, [activePath, openFile, refreshTree, showToast, syncEngine, workspace]);

  const handleSyncNow = useCallback(
    async (force = false) => {
      try {
        if (dirty && activePath) {
          await workspace.writeFile(activePath, editorContent);
          setDirty(false);
        }
        const res = await syncEngine.syncNow({ force });
        if (res.committed && res.sha) {
          showToast(`Committed to GitHub (${res.sha.slice(0, 7)})`);
        } else if (syncEngine.getStatus().kind === "conflict") {
          setSettingsOpen(true);
        } else {
          showToast("Workspace is already up to date.");
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activePath, dirty, editorContent, showToast, syncEngine, workspace]
  );

  const mountedCount = modules.filter((m) => m.status === "mounted").length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <Cpu size={18} />
            <span>Static Unkernel IDE</span>
          </div>
          <span className="pill ok" title="unkernel runs with net=0 (pure local Wasm)">
            <WifiOff size={12} /> Offline VM (net=0)
          </span>
          <span
            className={`pill ${vmStatus.crossOriginIsolated ? "ok" : "warn"}`}
            title="Cross-Origin Isolation (COOP/COEP) enables SharedArrayBuffer & SMP"
          >
            {vmStatus.crossOriginIsolated ? (
              <>
                <ShieldCheck size={12} /> COOP/COEP Isolated
              </>
            ) : (
              <>
                <ShieldAlert size={12} /> Not Isolated
              </>
            )}
          </span>
        </div>

        <div className="topbar-right">
          <button
            className="btn btn-sm"
            onClick={() => setDrawerOpen(true)}
            title="Manage GCC & Lean 4 toolchain .img modules"
          >
            <Package size={14} />
            Modules ({mountedCount}/{modules.length})
          </button>

          <button
            className={`btn btn-sm ${syncStatus.kind === "conflict" ? "btn-danger" : ""}`}
            onClick={() =>
              syncEngine.isConfigured() ? void handleSyncNow(false) : setSettingsOpen(true)
            }
            title={syncStatus.message}
          >
            {syncEngine.isConfigured() ? <Cloud size={14} /> : <CloudOff size={14} />}
            <span>
              {syncStatus.kind === "conflict"
                ? "Sync Conflict!"
                : syncStatus.kind === "syncing"
                ? "Syncing..."
                : syncEngine.isConfigured()
                ? syncStatus.pendingChanges > 0
                  ? `Sync (${syncStatus.pendingChanges})`
                  : "Synced"
                : "GitHub Sync"}
            </span>
          </button>

          <button
            className="btn btn-sm"
            onClick={() => setSettingsOpen(true)}
            title="GitHub Sync, CORS Proxy & VM Settings"
          >
            <Settings size={14} />
          </button>
        </div>
      </header>

      <main className="workspace-grid">
        <FileTree
          nodes={tree}
          activePath={activePath}
          isPersistent={isPersistent}
          onSelect={openFile}
          onCreateFile={(p) => void handleCreateFile(p)}
          onCreateFolder={(p) => void handleCreateFolder(p)}
          onDelete={(p) => void handleDeletePath(p)}
          onRefresh={refreshTree}
        />

        <div className="main-split">
          <Editor
            filePath={activePath}
            content={editorContent}
            dirty={dirty}
            onChange={(val) => {
              setEditorContent(val);
              setDirty(true);
            }}
            onSave={() => void handleSaveFile()}
            onRunFile={handleRunFile}
          />

          <Terminal
            ref={terminalRef}
            runtime={runtime}
            vmStatus={vmStatus}
            onRestart={() => void bootVm(memoryMiB)}
          />
        </div>
      </main>

      <ModuleDrawer
        open={drawerOpen}
        modules={modules}
        vmReady={vmStatus.state === "ready"}
        proxyUrl={syncConfig.imageProxyUrl}
        onClose={() => setDrawerOpen(false)}
        onLoadModule={(id) => void handleLoadModule(id)}
        onUnloadModule={(id) => void handleUnloadModule(id)}
        onImportLocal={(id, file) => void handleImportLocal(id, file)}
        onClearCache={(id) => void moduleMgr.clearCache(id)}
        onOpenSettings={() => {
          setDrawerOpen(false);
          setSettingsOpen(true);
        }}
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

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};
