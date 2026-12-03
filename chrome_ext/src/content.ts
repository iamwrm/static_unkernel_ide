/**
 * Content script injected into https://vscode.dev, https://insiders.vscode.dev, and https://github.dev.
 *
 * 1. Injects a VS Code-styled resizable bottom Linux terminal dock powered by unkernel.wasm.
 * 2. Detects the open GitHub repo from the URL (/github/owner/repo or github.dev/owner/repo)
 *    and sends it to the terminal so /work is populated automatically.
 * 3. Watches vscode.dev's IndexedDB working-copy stores & editor saves (Ctrl+S / typing)
 *    so local uncommitted edits in vscode.dev are reflected immediately in /work inside unkernel.
 */

(() => {
  if (document.getElementById("unkernel-vscode-dock-root")) return;

  const STORAGE_HEIGHT_KEY = "unkernel_ext_dock_height";
  const DEFAULT_HEIGHT = 300;
  let open = false;
  let dockHeight = Number(localStorage.getItem(STORAGE_HEIGHT_KEY)) || DEFAULT_HEIGHT;
  dockHeight = Math.max(160, Math.min(window.innerHeight - 100, dockHeight));

  const root = document.createElement("div");
  root.id = "unkernel-vscode-dock-root";
  const shadow = root.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .toggle-pill {
      position: fixed;
      right: 14px;
      bottom: 28px;
      z-index: 2147483640;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 11px;
      border-radius: 999px;
      border: 1px solid #3c3c3c;
      background: #1e1e1e;
      color: #cccccc;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      box-shadow: 0 4px 14px rgba(0,0,0,0.45);
      transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
    }
    .toggle-pill:hover {
      background: #2a2d2e;
      border-color: #007acc;
      color: #ffffff;
    }
    .toggle-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #3fb950;
    }
    .dock {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 22px;
      z-index: 2147483639;
      background: #1e1e1e;
      border-top: 1px solid #007acc;
      box-shadow: 0 -8px 28px rgba(0,0,0,0.55);
      display: none;
      flex-direction: column;
    }
    .dock.open {
      display: flex;
    }
    .resize-handle {
      height: 5px;
      cursor: ns-resize;
      background: transparent;
      flex-shrink: 0;
    }
    .resize-handle:hover,
    .resize-handle.dragging {
      background: rgba(0, 122, 204, 0.55);
    }
    .dock-header {
      height: 30px;
      background: #252526;
      border-bottom: 1px solid #333333;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 10px;
      font-size: 11px;
      color: #cccccc;
      user-select: none;
      flex-shrink: 0;
    }
    .dock-title {
      display: flex;
      align-items: center;
      gap: 8px;
      letter-spacing: 0.04em;
      font-weight: 600;
    }
    .dock-badge {
      font-weight: 400;
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(63, 185, 80, 0.14);
      color: #3fb950;
      border: 1px solid rgba(63, 185, 80, 0.35);
    }
    .dock-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .dock-btn {
      background: transparent;
      border: 1px solid transparent;
      color: #cccccc;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 4px;
      cursor: pointer;
    }
    .dock-btn:hover {
      background: #37373d;
      color: #ffffff;
    }
    iframe {
      flex: 1;
      width: 100%;
      border: none;
      background: #0d1117;
    }
  `;

  const toggleBtn = document.createElement("button");
  toggleBtn.className = "toggle-pill";
  toggleBtn.title = "Toggle Unkernel Linux Terminal (Ctrl+`)";
  toggleBtn.innerHTML = `<span class="toggle-dot"></span><span>Unkernel Terminal</span>`;

  const dock = document.createElement("div");
  dock.className = "dock";
  dock.style.height = `${dockHeight}px`;

  const resizeHandle = document.createElement("div");
  resizeHandle.className = "resize-handle";

  const header = document.createElement("div");
  header.className = "dock-header";
  header.innerHTML = `
    <div class="dock-title">
      <span>TERMINAL · UNKERNEL LINUX</span>
      <span class="dock-badge">aarch64 Wasm · offline</span>
    </div>
    <div class="dock-actions">
      <button class="dock-btn" id="uk-sync-now" title="Push current vscode.dev edits to /work">Sync Edits</button>
      <button class="dock-btn" id="uk-max" title="Toggle Maximize">Max</button>
      <button class="dock-btn" id="uk-close" title="Hide Terminal (Ctrl+\`)">✕</button>
    </div>
  `;

  const iframe = document.createElement("iframe");
  iframe.allow = "cross-origin-isolated; clipboard-read; clipboard-write";
  let iframeLoaded = false;
  let iframeReady = false;

  dock.appendChild(resizeHandle);
  dock.appendChild(header);
  dock.appendChild(iframe);
  shadow.appendChild(style);
  shadow.appendChild(toggleBtn);
  shadow.appendChild(dock);
  document.documentElement.appendChild(root);

  // ---- Repo URL detection ----
  interface RepoContext {
    owner: string;
    repo: string;
    branch?: string;
    url: string;
  }

  function parseRepoFromLocation(): RepoContext | null {
    const { hostname, pathname, href } = window.location;
    const parts = pathname.split("/").filter(Boolean);

    // https://vscode.dev/github/<owner>/<repo>[/blob|tree/<branch>/...]
    if (
      (hostname === "vscode.dev" || hostname === "insiders.vscode.dev") &&
      parts[0] === "github" &&
      parts.length >= 3
    ) {
      const owner = parts[1];
      const repo = parts[2];
      let branch: string | undefined;
      if ((parts[3] === "blob" || parts[3] === "tree") && parts[4]) {
        branch = parts[4];
      }
      return { owner, repo, branch, url: href };
    }

    // https://github.dev/<owner>/<repo>[/blob|tree/<branch>/...]
    if (hostname === "github.dev" && parts.length >= 2) {
      const owner = parts[0];
      const repo = parts[1];
      let branch: string | undefined;
      if ((parts[2] === "blob" || parts[2] === "tree") && parts[3]) {
        branch = parts[3];
      }
      return { owner, repo, branch, url: href };
    }

    return null;
  }

  function postToTerminal(msg: unknown): void {
    if (!iframeLoaded || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage(msg, "*");
  }

  let lastSentRepoKey = "";
  function sendRepoContext(force = false): void {
    const ctx = parseRepoFromLocation();
    if (!ctx) return;
    const key = `${ctx.owner}/${ctx.repo}@${ctx.branch || ""}`;
    if (!force && key === lastSentRepoKey) return;
    lastSentRepoKey = key;
    postToTerminal({ type: "UNKERNEL_REPO_CONTEXT", ...ctx });
  }

  // ---- Local edit sync (vscode.dev IndexedDB working copies + active editor DOM) ----
  const syncedDigests = new Map<string, string>();

  function quickDigest(text: string): string {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${text.length}:${(h >>> 0).toString(16)}`;
  }

  function getActiveEditorRelativePath(): string | null {
    // VS Code sets the full workspace-relative path on the active tab's title or aria-label
    const activeTab = document.querySelector<HTMLElement>(
      ".tabs-container .tab.active"
    );
    if (activeTab) {
      const title = activeTab.getAttribute("title") || "";
      // Format is often "src/main.c • repo" or "/owner/repo/src/main.c" or "main.c"
      const cleaned = title.split("•")[0].trim().replace(/^\/+/, "");
      if (cleaned && !cleaned.includes("Welcome") && !cleaned.includes("Settings")) {
        const ctx = parseRepoFromLocation();
        if (ctx) {
          const prefix1 = `${ctx.owner}/${ctx.repo}/`;
          if (cleaned.startsWith(prefix1)) return cleaned.slice(prefix1.length);
          const prefix2 = `${ctx.repo}/`;
          if (cleaned.startsWith(prefix2)) return cleaned.slice(prefix2.length);
        }
        return cleaned;
      }
    }

    // Fallback: breadcrumbs
    const crumbs = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".monaco-breadcrumbs .monaco-breadcrumb-item .label-name"
      )
    )
      .map((el) => el.textContent?.trim() || "")
      .filter(Boolean);
    if (crumbs.length > 0) {
      return crumbs.join("/");
    }
    return null;
  }

  function captureActiveEditorDom(): { path: string; content: string } | null {
    const path = getActiveEditorRelativePath();
    if (!path) return null;

    // Collect rendered lines sorted by their vertical `top` pixel offset
    const activeEditor =
      document.querySelector<HTMLElement>(".editor-instance .monaco-editor.focused") ||
      document.querySelector<HTMLElement>(".editor-instance .monaco-editor");
    if (!activeEditor) return null;

    const lineEls = Array.from(
      activeEditor.querySelectorAll<HTMLElement>(".view-lines .view-line")
    );
    if (lineEls.length === 0) return null;

    const ordered = lineEls
      .map((el) => ({
        top: parseFloat(el.style.top || "0"),
        text: (el.textContent || "").replace(/\u00a0/g, " "),
      }))
      .sort((a, b) => a.top - b.top);

    const content = ordered.map((l) => l.text).join("\n") + "\n";
    return { path, content };
  }

  async function scanVscodeIndexedDbEdits(): Promise<
    Array<{ path: string; content: string }>
  > {
    const results: Array<{ path: string; content: string }> = [];
    if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
      return results;
    }

    const ctx = parseRepoFromLocation();
    try {
      const dbs = await indexedDB.databases();
      for (const info of dbs) {
        if (!info.name) continue;
        // Inspect VS Code / remotehub databases that hold working copies
        const lower = info.name.toLowerCase();
        if (
          !lower.includes("vscode") &&
          !lower.includes("remotehub") &&
          !lower.includes("github")
        ) {
          continue;
        }

        const db = await new Promise<IDBDatabase | null>((resolve) => {
          const req = indexedDB.open(info.name!);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        });
        if (!db) continue;

        try {
          for (const storeName of Array.from(db.objectStoreNames)) {
            const sLower = storeName.toLowerCase();
            if (
              !sLower.includes("file") &&
              !sLower.includes("data") &&
              !sLower.includes("state") &&
              !sLower.includes("backup") &&
              !sLower.includes("working")
            ) {
              continue;
            }
            const entries = await new Promise<Array<[unknown, unknown]>>((resolve) => {
              try {
                const tx = db.transaction(storeName, "readonly");
                const store = tx.objectStore(storeName);
                const out: Array<[unknown, unknown]> = [];
                const cursorReq = store.openCursor();
                let count = 0;
                cursorReq.onsuccess = () => {
                  const cursor = cursorReq.result;
                  if (!cursor || count > 300) {
                    resolve(out);
                    return;
                  }
                  out.push([cursor.key, cursor.value]);
                  count++;
                  cursor.continue();
                };
                cursorReq.onerror = () => resolve(out);
              } catch {
                resolve([]);
              }
            });

            for (const [rawKey, rawVal] of entries) {
              const keyStr = typeof rawKey === "string" ? rawKey : "";
              if (!keyStr) continue;

              // Look for vscode-vfs://github/<owner>/<repo>/<path> or /<owner>/<repo>/<path>
              let relPath: string | null = null;
              if (ctx) {
                const marker = `/${ctx.owner}/${ctx.repo}/`;
                const idx = keyStr.indexOf(marker);
                if (idx >= 0) {
                  relPath = keyStr.slice(idx + marker.length).replace(/^\/+/, "");
                }
              }
              if (!relPath || relPath.includes("?") || relPath.startsWith(".git/")) {
                continue;
              }

              let text: string | null = null;
              if (typeof rawVal === "string") {
                text = rawVal;
              } else if (rawVal instanceof Uint8Array) {
                text = new TextDecoder().decode(rawVal);
              } else if (rawVal instanceof ArrayBuffer) {
                text = new TextDecoder().decode(new Uint8Array(rawVal));
              } else if (
                rawVal &&
                typeof rawVal === "object" &&
                "content" in (rawVal as Record<string, unknown>)
              ) {
                const c = (rawVal as Record<string, unknown>).content;
                if (typeof c === "string") text = c;
                else if (c instanceof Uint8Array) text = new TextDecoder().decode(c);
              }

              if (text !== null) {
                results.push({ path: relPath, content: text });
              }
            }
          }
        } finally {
          db.close();
        }
      }
    } catch {
      // Ignore IndexedDB access restrictions
    }
    return results;
  }

  let syncingEdits = false;
  async function syncLocalEditsToTerminal(forceActive = false): Promise<void> {
    if (!iframeReady || syncingEdits) return;
    syncingEdits = true;
    try {
      const updates: Array<{ path: string; content: string }> = [];
      const seenPaths = new Set<string>();

      // 1. Complete working-copy files from vscode.dev's IndexedDB
      const idbEdits = await scanVscodeIndexedDbEdits();
      for (const item of idbEdits) {
        seenPaths.add(item.path);
        const dig = quickDigest(item.content);
        if (forceActive || syncedDigests.get(item.path) !== dig) {
          syncedDigests.set(item.path, dig);
          updates.push(item);
        }
      }

      // 2. Fallback: active editor buffer (instant even before IndexedDB flushes)
      const domEdit = captureActiveEditorDom();
      if (domEdit && !seenPaths.has(domEdit.path)) {
        const dig = quickDigest(domEdit.content);
        if (forceActive || syncedDigests.get(domEdit.path) !== dig) {
          syncedDigests.set(domEdit.path, dig);
          updates.push(domEdit);
        }
      }

      if (updates.length > 0) {
        postToTerminal({ type: "UNKERNEL_SYNC_FILES", files: updates });
      }
    } finally {
      syncingEdits = false;
    }
  }

  function setOpen(next: boolean) {
    open = next;
    if (open && !iframeLoaded) {
      iframe.src = chrome.runtime.getURL("terminal.html");
      iframeLoaded = true;
    }
    dock.classList.toggle("open", open);
    toggleBtn.style.display = open ? "none" : "inline-flex";
    if (open && iframeReady) {
      sendRepoContext(false);
      void syncLocalEditsToTerminal(false);
    }
  }

  toggleBtn.addEventListener("click", () => setOpen(!open));
  header.querySelector("#uk-close")?.addEventListener("click", () => setOpen(false));
  header.querySelector("#uk-sync-now")?.addEventListener("click", () => {
    void syncLocalEditsToTerminal(true);
  });

  let maximized = false;
  header.querySelector("#uk-max")?.addEventListener("click", () => {
    maximized = !maximized;
    dock.style.height = maximized
      ? `${Math.max(240, window.innerHeight - 60)}px`
      : `${dockHeight}px`;
  });

  // Drag-to-resize top handle
  let dragging = false;
  let startY = 0;
  let startH = dockHeight;

  resizeHandle.addEventListener("mousedown", (e) => {
    dragging = true;
    startY = e.clientY;
    startH = dock.getBoundingClientRect().height;
    resizeHandle.classList.add("dragging");
    iframe.style.pointerEvents = "none";
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const nextH = Math.max(
      140,
      Math.min(window.innerHeight - 60, startH + (startY - e.clientY))
    );
    dockHeight = Math.round(nextH);
    dock.style.height = `${dockHeight}px`;
  });

  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    resizeHandle.classList.remove("dragging");
    iframe.style.pointerEvents = "";
    localStorage.setItem(STORAGE_HEIGHT_KEY, String(dockHeight));
  });

  // Keyboard shortcuts: Ctrl+` toggles terminal; Ctrl+S / Cmd+S triggers immediate edit sync
  let editSyncTimer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === "Backquote") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(!open);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        setTimeout(() => void syncLocalEditsToTerminal(true), 250);
      }
    },
    true
  );

  // Debounced sync while editing inside vscode.dev
  window.addEventListener(
    "keyup",
    () => {
      if (!iframeReady) return;
      if (editSyncTimer) clearTimeout(editSyncTimer);
      editSyncTimer = setTimeout(() => void syncLocalEditsToTerminal(false), 900);
    },
    true
  );

  // Periodic background sync (every 2.5s) + URL change detection
  setInterval(() => {
    if (!iframeReady) return;
    sendRepoContext(false);
    if (open) {
      void syncLocalEditsToTerminal(false);
    }
  }, 2500);

  // Handshake with terminal iframe
  window.addEventListener("message", (event) => {
    if (event.source !== iframe.contentWindow) return;
    if (event.data?.type === "UNKERNEL_TERMINAL_READY") {
      iframeReady = true;
      sendRepoContext(true);
      setTimeout(() => void syncLocalEditsToTerminal(true), 500);
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "UNKERNEL_TOGGLE_DOCK") {
      setOpen(!open);
    }
  });
})();
