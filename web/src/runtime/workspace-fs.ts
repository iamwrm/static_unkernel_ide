import { MemoryFs, type MemoryFsChange } from "unkernel";

export interface FileNode {
  name: string;
  path: string; // relative to /work, e.g. "main.c" or "src/util.h"
  type: "file" | "dir";
  size?: number;
  children?: FileNode[];
}

const STARTER_FILES: Record<string, string> = {
  "main.c": `#include <stdio.h>

int main(void) {
    printf("Hello from Static Unkernel IDE (aarch64 Linux in Wasm)!\\n");
    return 0;
}
`,
  "Main.lean": `theorem add_zero_right (n : Nat) : n + 0 = n := by
  rfl

#eval s!"Lean 4 theorem proved locally! 2 + 2 = {2 + 2}"
`,
  "README.md": `# Static Unkernel IDE Workspace

This directory is mounted at \`/work\` inside the offline Linux VM over 9p
and persisted to your browser's Origin Private File System (OPFS).

## Quick Commands
- **C (after mounting GCC module)**: \`gcc /work/main.c -o /tmp/a.out && /tmp/a.out\`
- **Lean 4 (after mounting Lean 4 module)**: \`lean /work/Main.lean\`
`,
};

const OPFS_APP_DIR = "unkernel-ide";
const OPFS_WORK_DIR = "work";

type ChangeListener = () => void;

async function getOpfsWorkRoot(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (
      typeof navigator === "undefined" ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== "function"
    ) {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    const appDir = await root.getDirectoryHandle(OPFS_APP_DIR, { create: true });
    return await appDir.getDirectoryHandle(OPFS_WORK_DIR, { create: true });
  } catch {
    return null;
  }
}

function normalizeRelPath(p: string): string {
  return p.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\/+/g, "/");
}

function toMemPath(relPath: string): string {
  const norm = normalizeRelPath(relPath);
  return norm ? `/${norm}` : "/";
}

async function ensureOpfsParentDir(
  root: FileSystemDirectoryHandle,
  relPath: string
): Promise<{ dir: FileSystemDirectoryHandle; name: string }> {
  const parts = normalizeRelPath(relPath).split("/").filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Empty file path");
  }
  const name = parts.pop()!;
  let cur = root;
  for (const part of parts) {
    cur = await cur.getDirectoryHandle(part, { create: true });
  }
  return { dir: cur, name };
}

async function writeOpfsFile(
  root: FileSystemDirectoryHandle,
  relPath: string,
  bytes: Uint8Array
): Promise<void> {
  const { dir, name } = await ensureOpfsParentDir(root, relPath);
  const fh = await dir.getFileHandle(name, { create: true });
  const writable = await fh.createWritable();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await writable.write(copy);
  await writable.close();
}

async function mkdirOpfs(
  root: FileSystemDirectoryHandle,
  relPath: string
): Promise<void> {
  const parts = normalizeRelPath(relPath).split("/").filter(Boolean);
  let cur = root;
  for (const part of parts) {
    cur = await cur.getDirectoryHandle(part, { create: true });
  }
}

async function removeOpfsEntry(
  root: FileSystemDirectoryHandle,
  relPath: string
): Promise<void> {
  const parts = normalizeRelPath(relPath).split("/").filter(Boolean);
  if (parts.length === 0) return;
  const name = parts.pop()!;
  let cur = root;
  for (const part of parts) {
    try {
      cur = await cur.getDirectoryHandle(part, { create: false });
    } catch {
      return;
    }
  }
  try {
    await cur.removeEntry(name, { recursive: true });
  } catch {
    // Already removed
  }
}

async function loadOpfsIntoMemoryFs(
  dir: FileSystemDirectoryHandle,
  mem: MemoryFs,
  prefix = ""
): Promise<number> {
  let count = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for await (const [name, handle] of (dir as any).entries() as AsyncIterable<
    [string, FileSystemHandle]
  >) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === "directory") {
      mem.mkdirp(toMemPath(rel));
      count += await loadOpfsIntoMemoryFs(
        handle as FileSystemDirectoryHandle,
        mem,
        rel
      );
    } else if (handle.kind === "file") {
      const file = await (handle as FileSystemFileHandle).getFile();
      const buf = new Uint8Array(await file.arrayBuffer());
      mem.writeFile(toMemPath(rel), buf);
      count++;
    }
  }
  return count;
}

/**
 * Host workspace filesystem mounted at /work inside unkernel via 9p.
 * Mirrors every host and guest mutation to browser OPFS for zero-loss persistence.
 */
export class WorkspaceFS {
  readonly fs: MemoryFs;
  private opfsRoot: FileSystemDirectoryHandle | null = null;
  private listeners = new Set<ChangeListener>();
  private opfsPersistent = false;
  private persistQueue: Promise<void> = Promise.resolve();
  private unsubMem: (() => void) | null = null;

  constructor() {
    this.fs = new MemoryFs();
  }

  get isPersistent(): boolean {
    return this.opfsPersistent;
  }

  async init(): Promise<void> {
    this.opfsRoot = await getOpfsWorkRoot();
    this.opfsPersistent = this.opfsRoot !== null;

    let loadedCount = 0;
    if (this.opfsRoot) {
      loadedCount = await loadOpfsIntoMemoryFs(this.opfsRoot, this.fs);
    }

    if (loadedCount === 0) {
      const encoder = new TextEncoder();
      for (const [relPath, content] of Object.entries(STARTER_FILES)) {
        const bytes = encoder.encode(content);
        this.fs.writeFile(toMemPath(relPath), bytes);
        if (this.opfsRoot) {
          await writeOpfsFile(this.opfsRoot, relPath, bytes);
        }
      }
    }

    // Mirror guest 9p writes back to OPFS and notify UI
    this.unsubMem = this.fs.onChange((change: MemoryFsChange) => {
      this.handleGuestChange(change);
    });
  }

  dispose(): void {
    this.unsubMem?.();
    this.unsubMem = null;
    this.listeners.clear();
  }

  subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private enqueueOpfs(task: (root: FileSystemDirectoryHandle) => Promise<void>): void {
    if (!this.opfsRoot) return;
    const root = this.opfsRoot;
    this.persistQueue = this.persistQueue
      .then(() => task(root))
      .catch((err) => {
        console.warn("[workspace-fs] OPFS persist error:", err);
      });
  }

  private handleGuestChange(change: MemoryFsChange): void {
    const rel = normalizeRelPath(change.path);
    switch (change.type) {
      case "create":
      case "write":
      case "truncate": {
        if (rel && this.fs.exists(toMemPath(rel))) {
          try {
            const bytes = this.fs.readFile(toMemPath(rel));
            this.enqueueOpfs((root) => writeOpfsFile(root, rel, bytes));
          } catch {
            // Might be a directory or transient file
          }
        }
        break;
      }
      case "mkdir": {
        if (rel) {
          this.enqueueOpfs((root) => mkdirOpfs(root, rel));
        }
        break;
      }
      case "remove": {
        if (rel) {
          this.enqueueOpfs((root) => removeOpfsEntry(root, rel));
        }
        break;
      }
      case "rename": {
        const toRel = change.to ? normalizeRelPath(change.to) : "";
        if (rel) {
          this.enqueueOpfs((root) => removeOpfsEntry(root, rel));
        }
        if (toRel && this.fs.exists(toMemPath(toRel))) {
          const stat = this.fs.stat(toMemPath(toRel));
          if (stat?.type === "file") {
            const bytes = this.fs.readFile(toMemPath(toRel));
            this.enqueueOpfs((root) => writeOpfsFile(root, toRel, bytes));
          } else if (stat?.type === "dir") {
            this.enqueueOpfs((root) => this.syncSubtreeToOpfs(root, toRel));
          }
        }
        break;
      }
      default:
        break;
    }
    this.emitChange();
  }

  private async syncSubtreeToOpfs(
    root: FileSystemDirectoryHandle,
    relDir: string
  ): Promise<void> {
    await mkdirOpfs(root, relDir);
    const memDir = toMemPath(relDir);
    for (const entry of this.fs.readdir(memDir)) {
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.type === "dir") {
        await this.syncSubtreeToOpfs(root, childRel);
      } else if (entry.type === "file") {
        const bytes = this.fs.readFile(toMemPath(childRel));
        await writeOpfsFile(root, childRel, bytes);
      }
    }
  }

  async writeFile(relPath: string, content: string | Uint8Array): Promise<void> {
    const norm = normalizeRelPath(relPath);
    if (!norm) throw new Error("Invalid file path");
    const bytes =
      typeof content === "string" ? new TextEncoder().encode(content) : content;
    this.fs.writeFile(toMemPath(norm), bytes);
    if (this.opfsRoot) {
      await writeOpfsFile(this.opfsRoot, norm, bytes);
    }
    this.emitChange();
  }

  readFileText(relPath: string): string {
    const norm = normalizeRelPath(relPath);
    return this.fs.readText(toMemPath(norm));
  }

  readFileBytes(relPath: string): Uint8Array {
    const norm = normalizeRelPath(relPath);
    return this.fs.readFile(toMemPath(norm));
  }

  exists(relPath: string): boolean {
    const norm = normalizeRelPath(relPath);
    return this.fs.exists(toMemPath(norm));
  }

  async mkdir(relPath: string): Promise<void> {
    const norm = normalizeRelPath(relPath);
    if (!norm) return;
    this.fs.mkdirp(toMemPath(norm));
    if (this.opfsRoot) {
      await mkdirOpfs(this.opfsRoot, norm);
    }
    this.emitChange();
  }

  async deletePath(relPath: string): Promise<void> {
    const norm = normalizeRelPath(relPath);
    if (!norm) return;
    this.fs.rm(toMemPath(norm), { recursive: true, force: true });
    if (this.opfsRoot) {
      await removeOpfsEntry(this.opfsRoot, norm);
    }
    this.emitChange();
  }

  async replaceAllFiles(files: Record<string, Uint8Array>): Promise<void> {
    // Clear existing entries
    for (const entry of this.fs.readdir("/")) {
      this.fs.rm(`/${entry.name}`, { recursive: true, force: true });
      if (this.opfsRoot) {
        await removeOpfsEntry(this.opfsRoot, entry.name);
      }
    }
    for (const [relPath, bytes] of Object.entries(files)) {
      const norm = normalizeRelPath(relPath);
      if (!norm) continue;
      this.fs.writeFile(toMemPath(norm), bytes);
      if (this.opfsRoot) {
        await writeOpfsFile(this.opfsRoot, norm, bytes);
      }
    }
    this.emitChange();
  }

  listTree(dirRel = ""): FileNode[] {
    const memDir = toMemPath(dirRel);
    if (!this.fs.exists(memDir)) return [];
    const entries = this.fs.readdir(memDir);
    const nodes: FileNode[] = [];
    for (const entry of entries) {
      const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      if (entry.type === "dir") {
        nodes.push({
          name: entry.name,
          path: childRel,
          type: "dir",
          children: this.listTree(childRel),
        });
      } else if (entry.type === "file") {
        const stat = this.fs.stat(toMemPath(childRel));
        nodes.push({
          name: entry.name,
          path: childRel,
          type: "file",
          size: stat?.size ?? 0,
        });
      }
    }
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return nodes;
  }

  /** Returns a flat map of relativePath -> Uint8Array for all files in /work. */
  snapshotFiles(dirRel = "", out: Record<string, Uint8Array> = {}): Record<string, Uint8Array> {
    const memDir = toMemPath(dirRel);
    if (!this.fs.exists(memDir)) return out;
    for (const entry of this.fs.readdir(memDir)) {
      const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      if (entry.type === "dir") {
        this.snapshotFiles(childRel, out);
      } else if (entry.type === "file") {
        out[childRel] = this.fs.readFile(toMemPath(childRel));
      }
    }
    return out;
  }

  async flushOpfs(): Promise<void> {
    await this.persistQueue;
  }
}
