import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  createKernel,
  FsError,
  MemoryFs,
  type Fs,
  type FsAttr,
  type FsDirEntry,
  type FsFile,
  type KernelHandle,
  type Pty,
} from "unkernel";

const PAT_STORAGE_KEY = "unkernel_ext_github_pat";

/**
 * Read-only 9p filesystem for mounting local .img files into /mnt/images.
 */
class BlobImagesFs implements Fs {
  private files = new Map<string, Blob>();

  register(name: string, blob: Blob): void {
    this.files.set(name, blob);
  }

  getattr(path: string): FsAttr {
    if (path === "/") return { type: "dir", mode: 0o555, size: 0 };
    const name = path.replace(/^\/+/, "");
    const blob = this.files.get(name);
    if (!blob) throw new FsError("ENOENT", `No such image: ${path}`);
    return { type: "file", mode: 0o444, size: blob.size };
  }

  readdir(path: string): FsDirEntry[] {
    if (path !== "/") throw new FsError("ENOTDIR", path);
    return Array.from(this.files.keys()).map((name) => ({
      name,
      type: "file" as const,
    }));
  }

  open(path: string): FsFile {
    const name = path.replace(/^\/+/, "");
    const blob = this.files.get(name);
    if (!blob) throw new FsError("ENOENT", `No such image: ${path}`);
    return {
      async read(offset: number, length: number): Promise<Uint8Array> {
        if (offset >= blob.size) return new Uint8Array(0);
        const ab = await blob
          .slice(offset, Math.min(blob.size, offset + length))
          .arrayBuffer();
        return new Uint8Array(ab);
      },
      getattr: () => ({ type: "file", mode: 0o444, size: blob.size }),
    };
  }
}

/**
 * Real-time read/write 9p filesystem backed by a user-picked local OS folder
 * (File System Access API), so the exact folder open in vscode.dev is live at /work!
 */
class LocalDirectoryFs implements Fs {
  private root: FileSystemDirectoryHandle;

  constructor(root: FileSystemDirectoryHandle) {
    this.root = root;
  }

  private split(path: string): string[] {
    return path.replace(/^\/+/, "").replace(/\/+$/, "").split("/").filter(Boolean);
  }

  private async resolveParent(
    path: string
  ): Promise<{ dir: FileSystemDirectoryHandle; name: string }> {
    const parts = this.split(path);
    const name = parts.pop();
    if (!name) throw new FsError("EINVAL", path);
    let cur = this.root;
    for (const part of parts) {
      try {
        cur = await cur.getDirectoryHandle(part);
      } catch {
        throw new FsError("ENOENT", path);
      }
    }
    return { dir: cur, name };
  }

  private async resolveHandle(path: string): Promise<FileSystemHandle> {
    const parts = this.split(path);
    if (parts.length === 0) return this.root;
    const { dir, name } = await this.resolveParent(path);
    try {
      return await dir.getFileHandle(name);
    } catch {
      try {
        return await dir.getDirectoryHandle(name);
      } catch {
        throw new FsError("ENOENT", path);
      }
    }
  }

  async getattr(path: string): Promise<FsAttr> {
    const handle = await this.resolveHandle(path);
    if (handle.kind === "directory") {
      return { type: "dir", mode: 0o755, size: 0 };
    }
    const file = await (handle as FileSystemFileHandle).getFile();
    return {
      type: "file",
      mode: 0o644,
      size: file.size,
      mtimeMs: file.lastModified,
    };
  }

  async readdir(path: string): Promise<FsDirEntry[]> {
    const handle = await this.resolveHandle(path);
    if (handle.kind !== "directory") throw new FsError("ENOTDIR", path);
    const entries: FsDirEntry[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const [name, child] of (handle as any).entries() as AsyncIterable<
      [string, FileSystemHandle]
    >) {
      entries.push({
        name,
        type: child.kind === "directory" ? "dir" : "file",
      });
    }
    return entries;
  }

  private openHandle(fh: FileSystemFileHandle): FsFile {
    let buffer: Uint8Array | null = null;
    let dirty = false;

    const load = async (): Promise<Uint8Array> => {
      if (!buffer) {
        const f = await fh.getFile();
        buffer = new Uint8Array(await f.arrayBuffer());
      }
      return buffer;
    };

    const flush = async (): Promise<void> => {
      if (!dirty || !buffer) return;
      const w = await fh.createWritable();
      const copy = new Uint8Array(buffer.byteLength);
      copy.set(buffer);
      await w.write(copy);
      await w.close();
      dirty = false;
    };

    return {
      async read(offset: number, length: number): Promise<Uint8Array> {
        const data = await load();
        if (offset >= data.byteLength) return new Uint8Array(0);
        return data.slice(offset, Math.min(data.byteLength, offset + length));
      },
      async write(offset: number, chunk: Uint8Array): Promise<number> {
        const cur = await load();
        const end = offset + chunk.byteLength;
        if (end > cur.byteLength) {
          const next = new Uint8Array(end);
          next.set(cur);
          buffer = next;
        }
        buffer!.set(chunk, offset);
        dirty = true;
        return chunk.byteLength;
      },
      async getattr(): Promise<FsAttr> {
        const data = await load();
        return { type: "file", mode: 0o644, size: data.byteLength };
      },
      async setattr(attr): Promise<void> {
        if (typeof attr.size === "number") {
          const cur = await load();
          const next = new Uint8Array(attr.size);
          next.set(cur.subarray(0, Math.min(cur.byteLength, attr.size)));
          buffer = next;
          dirty = true;
        }
      },
      fsync: flush,
      close: flush,
    };
  }

  async open(path: string, flags: { truncate: boolean }): Promise<FsFile> {
    const { dir, name } = await this.resolveParent(path);
    let fh: FileSystemFileHandle;
    try {
      fh = await dir.getFileHandle(name);
    } catch {
      throw new FsError("ENOENT", path);
    }
    if (flags.truncate) {
      const w = await fh.createWritable();
      await w.truncate(0);
      await w.close();
    }
    return this.openHandle(fh);
  }

  async create(path: string): Promise<FsFile> {
    const { dir, name } = await this.resolveParent(path);
    const fh = await dir.getFileHandle(name, { create: true });
    return this.openHandle(fh);
  }

  async mkdir(path: string): Promise<void> {
    const { dir, name } = await this.resolveParent(path);
    await dir.getDirectoryHandle(name, { create: true });
  }

  async remove(path: string, isDir: boolean): Promise<void> {
    const { dir, name } = await this.resolveParent(path);
    await dir.removeEntry(name, { recursive: isDir });
  }
}

const statusEl = document.getElementById("status")!;
const folderPillEl = document.getElementById("folder-pill")!;
const syncPillEl = document.getElementById("sync-pill")!;
const btnRepo = document.getElementById("btn-repo") as HTMLButtonElement;
const btnPat = document.getElementById("btn-pat") as HTMLButtonElement;
const btnFolder = document.getElementById("btn-folder") as HTMLButtonElement;
const btnImg = document.getElementById("btn-img") as HTMLButtonElement;
const imgInput = document.getElementById("img-input") as HTMLInputElement;
const btnReboot = document.getElementById("btn-reboot") as HTMLButtonElement;
const termContainer = document.getElementById("terminal")!;

const term = new Terminal({
  cursorBlink: true,
  fontSize: 13,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  theme: {
    background: "#0d1117",
    foreground: "#e6edf3",
    cursor: "#58a6ff",
  },
  scrollback: 5000,
});
const fit = new FitAddon();
term.loadAddon(fit);
term.open(termContainer);
fit.fit();

const imagesFs = new BlobImagesFs();
const memWorkFs = new MemoryFs({
  "README.txt":
    "Welcome to Unkernel Terminal for vscode.dev!\nOpening a GitHub repo in vscode.dev loads it here automatically, or click 'Link Local Folder'.\n",
});
let activeWorkFs: Fs = memWorkFs;
let usingLocalDir = false;
let kernel: KernelHandle | null = null;
let activePty: Pty | null = null;
let loadedRepoKey = "";

function getPat(): string {
  return localStorage.getItem(PAT_STORAGE_KEY) || "";
}

function githubHeaders(): HeadersInit {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  const pat = getPat().trim();
  if (pat) h.Authorization = `Bearer ${pat}`;
  return h;
}

function flashSyncBadge(text: string): void {
  syncPillEl.style.display = "inline-block";
  syncPillEl.className = "status-pill info";
  syncPillEl.textContent = text;
}

/**
 * Fetch a GitHub repository's files into memWorkFs (/work) in parallel batches.
 */
async function loadGitHubRepoIntoWork(
  owner: string,
  repo: string,
  branchHint?: string
): Promise<void> {
  if (usingLocalDir) return;
  const key = `${owner}/${repo}@${branchHint || ""}`;
  if (key === loadedRepoKey) return;
  loadedRepoKey = key;

  folderPillEl.className = "status-pill info";
  folderPillEl.textContent = `Loading ${owner}/${repo}...`;

  try {
    let branch = branchHint;
    if (!branch) {
      const repoResp = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
        headers: githubHeaders(),
      });
      if (!repoResp.ok) {
        throw new Error(`GitHub API ${repoResp.status} (set PAT for private repos)`);
      }
      const repoJson = (await repoResp.json()) as { default_branch?: string };
      branch = repoJson.default_branch || "main";
    }

    const treeResp = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
      { headers: githubHeaders() }
    );
    if (!treeResp.ok) {
      throw new Error(`Tree fetch failed (${treeResp.status})`);
    }
    const treeJson = (await treeResp.json()) as {
      tree: Array<{ path: string; type: string; sha: string; size?: number }>;
    };

    const blobs = treeJson.tree.filter(
      (item) =>
        item.type === "blob" &&
        (item.size ?? 0) <= 5 * 1024 * 1024 &&
        !item.path.startsWith("node_modules/") &&
        !item.path.includes("/node_modules/")
    );

    // Clear existing /work entries in memWorkFs
    for (const entry of memWorkFs.readdir("/")) {
      memWorkFs.rm(`/${entry.name}`, { recursive: true, force: true });
    }

    const pat = getPat().trim();
    const CONCURRENCY = 8;
    let doneCount = 0;

    for (let i = 0; i < blobs.length; i += CONCURRENCY) {
      const batch = blobs.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (item) => {
          try {
            let bytes: Uint8Array;
            if (pat) {
              const r = await fetch(
                `https://api.github.com/repos/${owner}/${repo}/git/blobs/${item.sha}`,
                { headers: githubHeaders() }
              );
              if (!r.ok) return;
              const j = (await r.json()) as { content: string; encoding: string };
              if (j.encoding === "base64") {
                const bin = atob(j.content.replace(/\s+/g, ""));
                bytes = new Uint8Array(bin.length);
                for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
              } else {
                bytes = new TextEncoder().encode(j.content);
              }
            } else {
              const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch!)}/${item.path}`;
              const r = await fetch(rawUrl);
              if (!r.ok) return;
              bytes = new Uint8Array(await r.arrayBuffer());
            }
            memWorkFs.writeFile(`/${item.path}`, bytes);
            doneCount++;
          } catch {
            // Skip individual failed file
          }
        })
      );
      folderPillEl.textContent = `${owner}/${repo} (${doneCount}/${blobs.length})`;
    }

    folderPillEl.className = "status-pill ok";
    folderPillEl.textContent = `/work: ${owner}/${repo}@${branch} (${doneCount} files)`;
    term.writeln(
      `\r\n\x1b[32m[workspace] Loaded ${owner}/${repo}@${branch} (${doneCount} files) into /work\x1b[0m`
    );
  } catch (err) {
    loadedRepoKey = "";
    const msg = err instanceof Error ? err.message : String(err);
    folderPillEl.className = "status-pill err";
    folderPillEl.textContent = `Repo load failed`;
    term.writeln(`\r\n\x1b[31m[workspace error] ${msg}\x1b[0m`);
  }
}

term.onData((data) => {
  if (activePty) {
    void activePty.write(data);
  } else if (kernel) {
    kernel.write(data);
  }
});

new ResizeObserver(() => {
  try {
    fit.fit();
    const cols = term.cols || 80;
    const rows = term.rows || 24;
    if (activePty) activePty.resize(cols, rows);
    else kernel?.resize(cols, rows);
  } catch {
    // ignore resize race
  }
}).observe(termContainer);

async function bootVm(): Promise<void> {
  if (activePty) {
    await activePty.close().catch(() => {});
    activePty = null;
  }
  if (kernel) {
    await kernel.stop().catch(() => {});
    kernel = null;
  }

  statusEl.className = "status-pill";
  statusEl.textContent = "Booting unkernel.wasm...";
  const t0 = performance.now();

  try {
    const cpus = window.crossOriginIsolated
      ? Math.min(Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)), 4)
      : 1;

    const vm = await createKernel({
      worker: true,
      cpus,
      memoryMiB: 512,
      vsock: true,
      mounts: {
        "/work": activeWorkFs,
        "/mnt/images": { fs: imagesFs, readOnly: true },
      },
    });

    kernel = vm;
    const ms = Math.round(performance.now() - t0);
    statusEl.className = "status-pill ok";
    statusEl.textContent = `Ready (${ms}ms · ${vm.stats().cpus} CPU · net=0)`;

    fit.fit();
    const pty = await vm.spawn(undefined, undefined, {
      cwd: "/work",
      cols: term.cols || 80,
      rows: term.rows || 24,
      env: {
        TERM: "xterm-256color",
        PATH: "/opt/lean4/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      },
    });
    activePty = pty;

    const decoder = new TextDecoder();
    const reader = pty.output.getReader();
    void (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) term.write(decoder.decode(value, { stream: true }));
      }
    })();

    // Notify parent content script on vscode.dev that terminal is ready for repo + live edits
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "UNKERNEL_TERMINAL_READY" }, "*");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.className = "status-pill err";
    statusEl.textContent = "Boot failed";
    term.writeln(`\r\n\x1b[31m[unkernel error] ${msg}\x1b[0m`);
  }
}

// Receive repo context and live local edits from content.ts on vscode.dev
window.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "UNKERNEL_REPO_CONTEXT" && msg.owner && msg.repo) {
    void loadGitHubRepoIntoWork(msg.owner, msg.repo, msg.branch);
  } else if (msg.type === "UNKERNEL_SYNC_FILES" && Array.isArray(msg.files)) {
    if (usingLocalDir) return;
    let count = 0;
    for (const f of msg.files as Array<{ path: string; content: string }>) {
      if (!f?.path || typeof f.content !== "string") continue;
      const clean = f.path.replace(/^\/+/, "");
      if (!clean) continue;
      memWorkFs.writeFile(`/${clean}`, new TextEncoder().encode(f.content));
      count++;
    }
    if (count > 0) {
      const lastPath = (msg.files as Array<{ path: string }>)[count - 1]?.path;
      flashSyncBadge(`Synced ${count === 1 ? lastPath : `${count} files`}`);
    }
  }
});

btnRepo.addEventListener("click", () => {
  const input = window.prompt("Enter GitHub repository (owner/repo or owner/repo@branch):");
  if (!input) return;
  const [repoPart, branch] = input.trim().split("@");
  const [owner, repo] = repoPart.split("/");
  if (!owner || !repo) {
    term.writeln("\r\n\x1b[33mFormat: owner/repo or owner/repo@branch\x1b[0m");
    return;
  }
  usingLocalDir = false;
  activeWorkFs = memWorkFs;
  loadedRepoKey = "";
  void loadGitHubRepoIntoWork(owner, repo, branch);
});

btnPat.addEventListener("click", () => {
  const cur = getPat();
  const next = window.prompt(
    "GitHub PAT (optional, for private repos or higher rate limits; leave blank to clear):",
    cur
  );
  if (next === null) return;
  if (next.trim()) {
    localStorage.setItem(PAT_STORAGE_KEY, next.trim());
    term.writeln("\r\n\x1b[32m[auth] Saved GitHub PAT.\x1b[0m");
  } else {
    localStorage.removeItem(PAT_STORAGE_KEY);
    term.writeln("\r\n\x1b[33m[auth] Cleared GitHub PAT.\x1b[0m");
  }
});

btnFolder.addEventListener("click", async () => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const picker = (window as any).showDirectoryPicker as
      | (() => Promise<FileSystemDirectoryHandle>)
      | undefined;
    if (!picker) {
      term.writeln("\r\n\x1b[33mFile System Access API not available in this context.\x1b[0m");
      return;
    }
    const dirHandle = await picker();
    usingLocalDir = true;
    activeWorkFs = new LocalDirectoryFs(dirHandle);
    folderPillEl.className = "status-pill ok";
    folderPillEl.textContent = `/work: ${dirHandle.name} (local)`;
    syncPillEl.style.display = "none";
    term.writeln(`\r\n\x1b[36m[9p] Linked local folder '${dirHandle.name}' -> /work. Rebooting...\x1b[0m`);
    await bootVm();
  } catch (err) {
    if ((err as Error)?.name !== "AbortError") {
      term.writeln(`\r\n\x1b[31m[folder link error] ${(err as Error).message}\x1b[0m`);
    }
  }
});

btnImg.addEventListener("click", () => imgInput.click());

imgInput.addEventListener("change", async () => {
  const file = imgInput.files?.[0];
  imgInput.value = "";
  if (!file || !kernel) return;

  const baseName = file.name.replace(/\.img$/i, "").replace(/[^a-zA-Z0-9_-]/g, "-");
  imagesFs.register(file.name, file);
  const mountPoint = `/opt/${baseName}`;

  term.writeln(`\r\n\x1b[36m[mount] Mounting ${file.name} -> ${mountPoint}...\x1b[0m`);
  const script = [
    `set -e`,
    `mkdir -p "${mountPoint}" /usr/local/bin`,
    `mount -o ro,loop "/mnt/images/${file.name}" "${mountPoint}"`,
    `if [ -d "${mountPoint}/bin" ]; then for b in "${mountPoint}"/bin/*; do [ -e "$b" ] && ln -sf "$b" "/usr/local/bin/$(basename "$b")"; done; fi`,
  ].join("\n");

  const res = await kernel.exec("/bin/sh", ["-c", script], { user: "root" });
  if (res.exitCode === 0) {
    term.writeln(`\x1b[32m[mount] Mounted ${file.name} at ${mountPoint}\x1b[0m`);
  } else {
    term.writeln(`\x1b[31m[mount failed] ${res.stderr || res.stdout}\x1b[0m`);
  }
});

btnReboot.addEventListener("click", () => {
  term.writeln("\r\n\x1b[33m[reboot] Rebooting unkernel...\x1b[0m");
  void bootVm();
});

term.writeln("\x1b[1;36mUnkernel Terminal for vscode.dev\x1b[0m — Offline aarch64 Linux in Wasm");
void bootVm();
