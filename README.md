# Static Unkernel IDE

A **100% static, zero-backend** browser IDE powered by [`unkernel`](https://github.com/pithings/unkernel) (a real Linux 7.x kernel compiled to WebAssembly) that runs **GCC / G++ / GDB** and **Lean 4** completely offline in a Web Worker (`net=0`) and periodically syncs `/work` to GitHub via the GitHub Git Data API.

## Live Deployment (GitHub Pages)

- **URL**: `https://iamwrm.github.io/static_unkernel_ide/`
- **Cross-Origin Isolation**: Enabled automatically on GitHub Pages via [`web/public/coi-serviceworker.js`](web/public/coi-serviceworker.js) (and [`web/public/_headers`](web/public/_headers) for Cloudflare Pages).

## Architecture

| Layer | Implementation |
| --- | --- |
| **Linux Kernel** | `unkernel` WebAssembly kernel in a Web Worker (`net=0`, SMP, configurable 512–2048 MiB RAM) |
| **Unified Base** | `images/base/Dockerfile` (`debian:13-slim`, `linux/arm64`) packed into `base.img` (`kwroot`) |
| **GCC Module** | `images/modules/gcc/build.sh` — incremental `/usr` delta packed into read-only `gcc.img`, hot-mounted via `overlayfs` |
| **Lean 4 Module** | `images/modules/lean4/build.sh` — official `linux_aarch64` release packed into `lean4.img`, hot-mounted at `/opt/lean4` |
| **Workspace (`/work`)** | OPFS-persisted host filesystem mounted into the Linux guest over 9p (`workspace-fs.ts`) |
| **IDE UI** | Full **VS Code Web Workbench** (`@codingame/monaco-vscode-api`) — Explorer, Editor, Command Palette, Search, Status Bar, and Integrated Terminal bridged to `unkernel` PTY |
| **GitHub Sync** | Zero-backend browser `fetch` using GitHub Git Data API (`blobs` → `trees` → `commits` → `refs`) with conflict protection & IndexedDB PAT storage |
| **CORS/CORP Proxy** | Optional Cloudflare Worker (`proxy/worker.js`) for GitHub Pages users downloading `.img` assets from GitHub Releases under COEP (`require-corp`) |

## Local Development

```bash
cd web
npm install
npm run dev
```

Open `http://localhost:5173`. Vite dev server automatically sets `COOP`/`COEP` headers so `window.crossOriginIsolated === true`.

## Building Toolchain Images

Run via GitHub Actions (`.github/workflows/build-images.yml`) or on a Linux host with Docker + QEMU (`linux/arm64`) + `e2fsprogs`:

```bash
bash images/base/build.sh
bash images/modules/gcc/build.sh
bash images/modules/lean4/build.sh
```

## Running the Optional GitHub CORS Proxy

GitHub Release downloads redirect to `objects.githubusercontent.com`, which does not return `Access-Control-Allow-Origin` or `Cross-Origin-Resource-Policy: cross-origin` headers required under `COEP: require-corp`.

### Option A: Local Proxy on `127.0.0.1` (Zero Dependencies)

```bash
node proxy/local-proxy.mjs
```

Then paste `http://127.0.0.1:8787/?url=` into **Settings → Image / Release CORS Proxy URL** (and optionally `http://127.0.0.1:8787` into **GitHub API Proxy URL**). Includes `Access-Control-Allow-Private-Network: true` for Chrome/Edge from `https://iamwrm.github.io`.

### Option B: Cloudflare Workers

```bash
cd proxy
npx wrangler deploy
```

Then paste your Worker URL (e.g. `https://static-unkernel-ide-proxy.<subdomain>.workers.dev/?url=`) into **Settings → Image / Release CORS Proxy URL**.
