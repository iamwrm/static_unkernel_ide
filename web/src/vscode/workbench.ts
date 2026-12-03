import * as monaco from "monaco-editor";
import * as vscode from "vscode";
import { initialize as initializeMonacoService } from "@codingame/monaco-vscode-api";
import { registerExtension } from "@codingame/monaco-vscode-api/extensions";
import getWorkbenchServiceOverride from "@codingame/monaco-vscode-workbench-service-override";
import getFilesServiceOverride, {
  registerFileSystemOverlay,
} from "@codingame/monaco-vscode-files-service-override";
import getExplorerServiceOverride from "@codingame/monaco-vscode-explorer-service-override";
import getTerminalServiceOverride from "@codingame/monaco-vscode-terminal-service-override";
import getConfigurationServiceOverride, {
  initUserConfiguration,
} from "@codingame/monaco-vscode-configuration-service-override";
import getKeybindingsServiceOverride from "@codingame/monaco-vscode-keybindings-service-override";
import getModelServiceOverride from "@codingame/monaco-vscode-model-service-override";
import getNotificationsServiceOverride from "@codingame/monaco-vscode-notifications-service-override";
import getDialogsServiceOverride from "@codingame/monaco-vscode-dialogs-service-override";
import getQuickAccessServiceOverride from "@codingame/monaco-vscode-quickaccess-service-override";
import getSearchServiceOverride from "@codingame/monaco-vscode-search-service-override";
import getStorageServiceOverride from "@codingame/monaco-vscode-storage-service-override";
import getTextmateServiceOverride from "@codingame/monaco-vscode-textmate-service-override";
import getThemeServiceOverride from "@codingame/monaco-vscode-theme-service-override";
import getLanguagesServiceOverride from "@codingame/monaco-vscode-languages-service-override";
import getLifecycleServiceOverride from "@codingame/monaco-vscode-lifecycle-service-override";
import getExtensionsServiceOverride, {
  ExtensionHostKind,
} from "@codingame/monaco-vscode-extensions-service-override";
import getExtensionGalleryServiceOverride from "@codingame/monaco-vscode-extension-gallery-service-override";
import getPreferencesServiceOverride from "@codingame/monaco-vscode-preferences-service-override";
import getStatusBarServiceOverride from "@codingame/monaco-vscode-view-status-bar-service-override";
import getTitleBarServiceOverride from "@codingame/monaco-vscode-view-title-bar-service-override";
import getWorkingCopyServiceOverride from "@codingame/monaco-vscode-working-copy-service-override";
import getWorkspaceTrustServiceOverride from "@codingame/monaco-vscode-workspace-trust-service-override";
import "vscode/localExtensionHost";

// Built-in VS Code themes, icons & language grammars
import "@codingame/monaco-vscode-theme-defaults-default-extension";
import "@codingame/monaco-vscode-theme-seti-default-extension";
import "@codingame/monaco-vscode-cpp-default-extension";
import "@codingame/monaco-vscode-markdown-basics-default-extension";
import "@codingame/monaco-vscode-shellscript-default-extension";
import "@codingame/monaco-vscode-json-default-extension";

import extensionHostWorkerUrl from "@codingame/monaco-vscode-api/workers/extensionHost.worker?worker&url";

import type { WorkspaceFS } from "../runtime/workspace-fs";
import type { ModuleManager } from "../runtime/module-manager";
import type { UnkernelRuntime } from "../runtime/vm";
import type { GitHubSyncEngine } from "../sync/github-sync";
import { UnkernelWorkspaceProvider } from "./workspace-provider";
import { UnkernelTerminalBackend } from "./terminal-backend";

export interface WorkbenchCallbacks {
  onOpenModules: () => void;
  onOpenMonitor: () => void;
  onOpenSettings: () => void;
  onSyncNow: () => void;
  onPullNow: () => void;
  onRebootVm: () => void;
}

export interface WorkbenchHandle {
  terminalBackend: UnkernelTerminalBackend;
  runActiveFile: () => void;
  notify: (msg: string, kind?: "info" | "warn" | "error") => void;
  dispose: () => void;
}

function setupMonacoWorkers(): void {
  const workerLoaders: Record<string, () => Worker> = {
    editorWorkerService: () =>
      new Worker(
        new URL("monaco-editor/esm/vs/editor/editor.worker.js", import.meta.url),
        { type: "module" }
      ),
    extensionHostWorkerMain: () =>
      new Worker(
        new URL(
          "@codingame/monaco-vscode-api/workers/extensionHost.worker",
          import.meta.url
        ),
        { type: "module" }
      ),
    TextMateWorker: () =>
      new Worker(
        new URL(
          "@codingame/monaco-vscode-textmate-service-override/worker",
          import.meta.url
        ),
        { type: "module" }
      ),
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).MonacoEnvironment = {
    getWorker(_moduleId: string, label: string) {
      const loader = workerLoaders[label] ?? workerLoaders.editorWorkerService;
      return loader();
    },
    getWorkerUrl(_moduleId: string, label: string) {
      if (label === "extensionHostWorkerMain") {
        return extensionHostWorkerUrl;
      }
      return undefined;
    },
    getWorkerOptions(_moduleId: string, label: string) {
      if (label === "extensionHostWorkerMain") {
        return { type: "module" };
      }
      return undefined;
    },
  };
}

function registerLean4Language(): void {
  monaco.languages.register({ id: "lean4", extensions: [".lean"] });
  monaco.languages.setMonarchTokensProvider("lean4", {
    keywords: [
      "theorem",
      "lemma",
      "def",
      "definition",
      "inductive",
      "structure",
      "class",
      "instance",
      "where",
      "by",
      "have",
      "show",
      "from",
      "let",
      "in",
      "fun",
      "match",
      "with",
      "if",
      "then",
      "else",
      "import",
      "open",
      "namespace",
      "end",
      "section",
      "variable",
      "example",
      "sorry",
      "rfl",
      "simp",
      "rw",
      "exact",
      "apply",
      "intro",
      "cases",
      "induction",
      "#eval",
      "#check",
      "#print",
    ],
    tokenizer: {
      root: [
        [/--.*$/, "comment"],
        [/\/-/, "comment", "@comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/#[a-zA-Z_]\w*/, "keyword"],
        [
          /[a-zA-Z_]\w*/,
          {
            cases: {
              "@keywords": "keyword",
              "@default": "identifier",
            },
          },
        ],
        [/\d+/, "number"],
        [/[∀∃→↔λ:=<>+\-*/]/, "operator"],
      ],
      comment: [
        [/[^/-]+/, "comment"],
        [/-\//, "comment", "@pop"],
        [/[/-]/, "comment"],
      ],
    },
  });
}

let initialized = false;

export async function mountVSCodeWorkbench(
  container: HTMLElement,
  workspace: WorkspaceFS,
  moduleMgr: ModuleManager,
  runtime: UnkernelRuntime,
  syncEngine: GitHubSyncEngine,
  vmReadyPromise: Promise<void>,
  callbacks: WorkbenchCallbacks
): Promise<WorkbenchHandle> {
  if (initialized) {
    throw new Error("VS Code Workbench can only be initialized once per page load.");
  }
  initialized = true;

  setupMonacoWorkers();

  const workspaceProvider = new UnkernelWorkspaceProvider(workspace);
  registerFileSystemOverlay(1, workspaceProvider);

  const terminalBackend = new UnkernelTerminalBackend(runtime, vmReadyPromise);

  await initUserConfiguration(
    JSON.stringify(
      {
        "workbench.colorTheme": "Default Dark Modern",
        "workbench.iconTheme": "vs-seti",
        "editor.fontSize": 14,
        "editor.minimap.enabled": false,
        "terminal.integrated.fontSize": 13,
        "files.autoSave": "afterDelay",
        "files.autoSaveDelay": 1000,
      },
      null,
      2
    )
  );

  await initializeMonacoService(
    {
      ...getWorkbenchServiceOverride(),
      ...getFilesServiceOverride(),
      ...getExplorerServiceOverride(),
      ...getTerminalServiceOverride(terminalBackend),
      ...getConfigurationServiceOverride(),
      ...getKeybindingsServiceOverride(),
      ...getModelServiceOverride(),
      ...getNotificationsServiceOverride(),
      ...getDialogsServiceOverride(),
      ...getQuickAccessServiceOverride({
        isKeybindingConfigurationVisible: () => true,
        shouldUseGlobalPicker: () => true,
      }),
      ...getSearchServiceOverride(),
      ...getStorageServiceOverride(),
      ...getTextmateServiceOverride(),
      ...getThemeServiceOverride(),
      ...getLanguagesServiceOverride(),
      ...getLifecycleServiceOverride(),
      ...getExtensionsServiceOverride({ enableWorkerExtensionHost: true }),
      ...getExtensionGalleryServiceOverride({ webOnly: true }),
      ...getPreferencesServiceOverride(),
      ...getStatusBarServiceOverride(),
      ...getTitleBarServiceOverride(),
      ...getWorkingCopyServiceOverride(),
      ...getWorkspaceTrustServiceOverride(),
    },
    container,
    {
      workspaceProvider: {
        trusted: true,
        async open() {
          window.open(window.location.href);
          return true;
        },
        workspace: {
          folderUri: vscode.Uri.file("/work"),
        },
      },
      productConfiguration: {
        nameShort: "Static Unkernel IDE",
        nameLong: "Static Unkernel IDE (VS Code Web + Offline Linux Wasm)",
        extensionsGallery: {
          serviceUrl: "https://open-vsx.org/vscode/gallery",
          resourceUrlTemplate:
            "https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}",
          extensionUrlTemplate:
            "https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest",
          controlUrl: "",
          nlsBaseUrl: "",
        },
      },
      defaultLayout: {
        editors: [
          {
            uri: vscode.Uri.file("/work/main.c"),
            viewColumn: 1,
          },
        ],
        views: [],
        force: false,
      },
    }
  );

  registerLean4Language();

  // Register built-in local extension for Unkernel commands & VS Code Status Bar items
  const { getApi } = registerExtension(
    {
      name: "static-unkernel-ide",
      publisher: "unkernel",
      version: "0.1.0",
      engines: { vscode: "*" },
      contributes: {
        commands: [
          {
            command: "unkernel.openModules",
            title: "Open Toolchain Modules (GCC / Lean 4)",
            category: "Unkernel",
          },
          {
            command: "unkernel.openMonitor",
            title: "Open System Monitor (CPU / RAM / JIT / I/O)",
            category: "Unkernel",
          },
          {
            command: "unkernel.runActiveFile",
            title: "Run Active File in Linux Terminal",
            category: "Unkernel",
          },
          {
            command: "unkernel.syncNow",
            title: "Sync Workspace to GitHub Now",
            category: "Unkernel",
          },
          {
            command: "unkernel.pullNow",
            title: "Pull Workspace from GitHub",
            category: "Unkernel",
          },
          {
            command: "unkernel.openSettings",
            title: "Open GitHub Sync, Proxy & VM Settings",
            category: "Unkernel",
          },
          {
            command: "unkernel.rebootVm",
            title: "Reboot Offline Linux VM",
            category: "Unkernel",
          },
        ],
      },
    },
    ExtensionHostKind.LocalProcess
  );

  const api = await getApi();

  const runActiveFile = () => {
    const doc = api.window.activeTextEditor?.document;
    if (!doc) {
      void api.window.showWarningMessage("No active file open to run.");
      return;
    }
    void doc.save();
    const full = doc.uri.path;
    if (full.endsWith(".c")) {
      terminalBackend.sendCommand(`gcc "${full}" -o /tmp/a.out && /tmp/a.out`);
    } else if (full.endsWith(".cpp") || full.endsWith(".cc")) {
      terminalBackend.sendCommand(`g++ "${full}" -o /tmp/a.out && /tmp/a.out`);
    } else if (full.endsWith(".lean")) {
      terminalBackend.sendCommand(`PATH="/opt/lean4/bin:$PATH" lean "${full}"`);
    } else if (full.endsWith(".sh")) {
      terminalBackend.sendCommand(`sh "${full}"`);
    } else {
      void api.window.showInformationMessage(
        `No default runner for ${full}. Run it directly in the integrated terminal.`
      );
    }
  };

  api.commands.registerCommand("unkernel.openModules", callbacks.onOpenModules);
  api.commands.registerCommand("unkernel.openMonitor", callbacks.onOpenMonitor);
  api.commands.registerCommand("unkernel.runActiveFile", runActiveFile);
  api.commands.registerCommand("unkernel.syncNow", callbacks.onSyncNow);
  api.commands.registerCommand("unkernel.pullNow", callbacks.onPullNow);
  api.commands.registerCommand("unkernel.openSettings", callbacks.onOpenSettings);
  api.commands.registerCommand("unkernel.rebootVm", callbacks.onRebootVm);

  // Status bar items
  const vmItem = api.window.createStatusBarItem(api.StatusBarAlignment.Left, 100);
  vmItem.command = "unkernel.rebootVm";
  vmItem.show();

  const coiItem = api.window.createStatusBarItem(api.StatusBarAlignment.Left, 95);
  coiItem.text = window.crossOriginIsolated
    ? "$(shield) COOP/COEP Isolated"
    : "$(warning) Not Isolated";
  coiItem.tooltip = "Cross-Origin Isolation status (required for SharedArrayBuffer & SMP)";
  coiItem.show();

  const runItem = api.window.createStatusBarItem(api.StatusBarAlignment.Left, 90);
  runItem.text = "$(play) Run File";
  runItem.tooltip = "Save and compile/run active C, C++, Lean 4, or Shell file in unkernel";
  runItem.command = "unkernel.runActiveFile";
  runItem.show();

  const modItem = api.window.createStatusBarItem(api.StatusBarAlignment.Right, 100);
  modItem.command = "unkernel.openModules";
  modItem.tooltip = "Download & hot-mount GCC / Lean 4 .img modules";
  modItem.show();

  const monitorItem = api.window.createStatusBarItem(api.StatusBarAlignment.Right, 98);
  monitorItem.text = "$(pulse) Monitor";
  monitorItem.tooltip = "Open live Linux System Monitor (CPU, RAM, kwemu JIT, Block/9p I/O, OPFS)";
  monitorItem.command = "unkernel.openMonitor";
  monitorItem.show();

  const syncItem = api.window.createStatusBarItem(api.StatusBarAlignment.Right, 95);
  syncItem.command = "unkernel.syncNow";
  syncItem.show();

  const settingsItem = api.window.createStatusBarItem(api.StatusBarAlignment.Right, 90);
  settingsItem.text = "$(gear) Proxy & Sync";
  settingsItem.tooltip = "Configure GitHub Sync PAT, CORS Proxy URL & VM Memory";
  settingsItem.command = "unkernel.openSettings";
  settingsItem.show();

  const updateVmStatus = () => {
    const s = runtime.getStatus();
    if (s.state === "ready") {
      vmItem.text = `$(vm) unkernel (${s.bootMs ?? "?"}ms · ${s.cpus} CPU · ${s.memoryMiB}M · net=0)`;
      vmItem.tooltip = "Offline aarch64 Linux Wasm VM running. Click to reboot.";
    } else if (s.state === "error") {
      vmItem.text = `$(error) unkernel: Boot Failed`;
      vmItem.tooltip = s.error || "Boot failed";
    } else {
      vmItem.text = `$(sync~spin) unkernel: ${s.stage}`;
      vmItem.tooltip = "Booting offline Linux kernel in Web Worker...";
    }
  };

  const updateModulesStatus = () => {
    const list = moduleMgr.getStates();
    const mounted = list.filter((m) => m.status === "mounted").length;
    modItem.text = `$(package) Modules (${mounted}/${list.length})`;
  };

  const updateSyncStatus = () => {
    const st = syncEngine.getStatus();
    if (!syncEngine.isConfigured()) {
      syncItem.text = "$(cloud) GitHub Sync";
      syncItem.tooltip = "Click to configure zero-backend GitHub Sync";
      syncItem.command = "unkernel.openSettings";
      return;
    }
    syncItem.command = "unkernel.syncNow";
    if (st.kind === "conflict") {
      syncItem.text = "$(warning) Sync Conflict";
      syncItem.tooltip = st.message;
      syncItem.command = "unkernel.openSettings";
    } else if (st.kind === "syncing" || st.kind === "pulling") {
      syncItem.text = `$(sync~spin) ${st.message}`;
      syncItem.tooltip = st.message;
    } else if (st.pendingChanges > 0) {
      syncItem.text = `$(cloud-upload) Sync (${st.pendingChanges})`;
      syncItem.tooltip = `${st.pendingChanges} pending change(s). Click to commit & push.`;
    } else {
      syncItem.text = "$(cloud) Synced";
      syncItem.tooltip = st.message;
    }
  };

  updateVmStatus();
  updateModulesStatus();
  updateSyncStatus();

  const unsubVm = runtime.subscribe(updateVmStatus);
  const unsubMod = moduleMgr.subscribe(updateModulesStatus);
  const unsubSync = syncEngine.subscribe(updateSyncStatus);

  // Open starter file and integrated terminal automatically
  try {
    if (workspace.exists("main.c")) {
      await api.window.showTextDocument(api.Uri.file("/work/main.c"));
    }
    const term = api.window.createTerminal({ name: "unkernel (aarch64 Linux)" });
    term.show(true);
  } catch (err) {
    console.warn("[workbench] initial editor/terminal open warning:", err);
  }

  return {
    terminalBackend,
    runActiveFile,
    notify(msg: string, kind: "info" | "warn" | "error" = "info") {
      if (kind === "error") void api.window.showErrorMessage(msg);
      else if (kind === "warn") void api.window.showWarningMessage(msg);
      else void api.window.showInformationMessage(msg);
    },
    dispose() {
      unsubVm();
      unsubMod();
      unsubSync();
      workspaceProvider.dispose();
    },
  };
}
