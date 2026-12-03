/**
 * Content script injected into https://vscode.dev, https://insiders.vscode.dev, and https://github.dev.
 * Adds a VS Code-styled resizable bottom Linux terminal dock powered by unkernel.wasm
 * running inside the extension's isolated origin (bypassing vscode.dev's strict CSP).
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
      bottom: 22px; /* Sit cleanly right above vscode.dev's 22px status bar */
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
      <button class="dock-btn" id="uk-max" title="Toggle Maximize">Max</button>
      <button class="dock-btn" id="uk-close" title="Hide Terminal (Ctrl+\`)">✕</button>
    </div>
  `;

  const iframe = document.createElement("iframe");
  iframe.allow = "cross-origin-isolated; clipboard-read; clipboard-write";
  let iframeLoaded = false;

  dock.appendChild(resizeHandle);
  dock.appendChild(header);
  dock.appendChild(iframe);
  shadow.appendChild(style);
  shadow.appendChild(toggleBtn);
  shadow.appendChild(dock);
  document.documentElement.appendChild(root);

  function setOpen(next: boolean) {
    open = next;
    if (open && !iframeLoaded) {
      iframe.src = chrome.runtime.getURL("terminal.html");
      iframeLoaded = true;
    }
    dock.classList.toggle("open", open);
    toggleBtn.style.display = open ? "none" : "inline-flex";
  }

  toggleBtn.addEventListener("click", () => setOpen(!open));

  header.querySelector("#uk-close")?.addEventListener("click", () => setOpen(false));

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

  // Keyboard shortcut: Ctrl+` (when focused in vscode.dev)
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === "Backquote") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(!open);
      }
    },
    true
  );

  // Listen for toolbar icon clicks from background.js
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "UNKERNEL_TOGGLE_DOCK") {
      setOpen(!open);
    }
  });
})();
