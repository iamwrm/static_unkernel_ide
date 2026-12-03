# Unkernel Terminal for `vscode.dev` (Chrome Extension)

A Manifest V3 Chrome Extension that adds a real, offline **aarch64 Linux terminal** powered by [`unkernel`](https://github.com/pithings/unkernel) directly inside `https://vscode.dev`, `https://insiders.vscode.dev`, and `https://github.dev`.

## Features
- **Resizable Bottom Terminal Dock**: Press `` Ctrl+` `` (or click **Unkernel Terminal** in the bottom-right corner or the extension toolbar icon) to toggle a VS Code-styled terminal panel directly inside `vscode.dev`.
- **Chrome Side Panel Support**: Also works in Chrome's Side Panel.
- **Link Local Folder (`/work`)**: Use **Link Local Folder** (File System Access API) to mount the exact same local directory you opened in `vscode.dev` into `/work` over 9p — edits in `vscode.dev` appear immediately inside Linux.
- **Mount `.img` Modules**: Click **Mount `.img`** to hot-mount local EROFS/ext4 images (e.g. `lean4.img` or custom baked images) at `/opt/<name>` and symlink binaries into `/usr/local/bin`.
- **Zero Backend & CSP-Safe**: Runs `unkernel.wasm` + `xterm.js` inside the extension's isolated origin so `vscode.dev`'s strict CSP never blocks WebAssembly or Web Workers.

## Build & Load in Chrome

```bash
cd chrome_ext
npm install
npm run build
```

1. Open `chrome://extensions` in Chrome or Edge.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `chrome_ext/dist`.
4. Open `https://vscode.dev` and press `` Ctrl+` `` (or click **Unkernel Terminal**).
