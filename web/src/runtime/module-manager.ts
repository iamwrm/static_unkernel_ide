import { FsError, type Fs, type FsAttr, type FsDirEntry, type FsFile, type KernelHandle } from "unkernel";

export type ModuleMountType = "overlay" | "opt";

export interface BaseImageEntry {
  id: string;
  name: string;
  version: string;
  url: string;
  size: number;
  sha256: string;
}

export interface ModuleManifestEntry {
  id: string;
  name: string;
  description: string;
  version: string;
  url: string;
  size: number;
  sha256: string;
  mountType: ModuleMountType;
  mountPoint: string;
  env?: Record<string, string>;
  verifyCmd?: string;
  custom?: boolean;
}

export interface BakeImageOptions {
  id: string;
  name: string;
  sourceDir: string;
  mountType: ModuleMountType;
  mountPoint: string;
  verifyCmd?: string;
}

export interface ToolchainManifest {
  schemaVersion: number;
  generatedAt: string;
  base: BaseImageEntry;
  modules: ModuleManifestEntry[];
}

export type ModuleStatus =
  | "not-cached"
  | "downloading"
  | "cached"
  | "mounting"
  | "mounted"
  | "error";

export type BaseImageStatus =
  | "not-cached"
  | "downloading"
  | "cached"
  | "booted"
  | "error";

export interface BaseImageState {
  entry: BaseImageEntry;
  status: BaseImageStatus;
  cachedBytes: number;
  downloadProgress: number;
  error?: string;
}

export interface ModuleState {
  entry: ModuleManifestEntry;
  status: ModuleStatus;
  cachedBytes: number;
  downloadProgress: number; // 0..1
  versionOutput?: string;
  error?: string;
}

const OPFS_APP_DIR = "unkernel-ide";
const OPFS_MODULES_DIR = "modules";
const CUSTOM_MODULES_STORAGE_KEY = "unkernel-ide-custom-modules-v1";

function loadCustomModuleEntries(): ModuleManifestEntry[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(CUSTOM_MODULES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ModuleManifestEntry[]) : [];
  } catch {
    return [];
  }
}

function saveCustomModuleEntries(entries: ModuleManifestEntry[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(CUSTOM_MODULES_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore storage quota errors
  }
}

async function getOpfsModulesDir(): Promise<FileSystemDirectoryHandle | null> {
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
    return await appDir.getDirectoryHandle(OPFS_MODULES_DIR, { create: true });
  } catch {
    return null;
  }
}

/**
 * Rewrites a GitHub Releases or external URL through a user-configured CORS proxy.
 */
export function resolveProxiedUrl(targetUrl: string, proxyBase: string): string {
  const trimmedProxy = proxyBase.trim();
  if (!trimmedProxy) return targetUrl;
  if (trimmedProxy.includes("{url}")) {
    return trimmedProxy.replace("{url}", encodeURIComponent(targetUrl));
  }
  if (trimmedProxy.endsWith("=") || trimmedProxy.endsWith("?")) {
    return `${trimmedProxy}${encodeURIComponent(targetUrl)}`;
  }
  const base = trimmedProxy.endsWith("/") ? trimmedProxy : `${trimmedProxy}/`;
  return `${base}?url=${encodeURIComponent(targetUrl)}`;
}

/**
 * Read-only 9p filesystem exposing cached .img files at /mnt/images/<id>.img.
 * Uses Blob/File.slice() so even multi-hundred-MB images stream on demand with near-zero RAM.
 */
export class ModuleImagesFs implements Fs {
  private files = new Map<string, Blob>();

  register(filename: string, blob: Blob): void {
    this.files.set(filename, blob);
  }

  unregister(filename: string): void {
    this.files.delete(filename);
  }

  has(filename: string): boolean {
    return this.files.has(filename);
  }

  getattr(path: string): FsAttr {
    if (path === "/") {
      return { type: "dir", mode: 0o555, size: 0 };
    }
    const name = path.replace(/^\/+/, "");
    const blob = this.files.get(name);
    if (!blob) {
      throw new FsError("ENOENT", `No such image: ${path}`);
    }
    return { type: "file", mode: 0o444, size: blob.size };
  }

  readdir(path: string): FsDirEntry[] {
    if (path !== "/") {
      throw new FsError("ENOTDIR", `Not a directory: ${path}`);
    }
    return Array.from(this.files.keys()).map((name) => ({
      name,
      type: "file" as const,
    }));
  }

  open(path: string): FsFile {
    const name = path.replace(/^\/+/, "");
    const blob = this.files.get(name);
    if (!blob) {
      throw new FsError("ENOENT", `No such image: ${path}`);
    }
    return {
      async read(offset: number, length: number): Promise<Uint8Array> {
        if (offset >= blob.size) return new Uint8Array(0);
        const end = Math.min(blob.size, offset + length);
        const ab = await blob.slice(offset, end).arrayBuffer();
        return new Uint8Array(ab);
      },
      getattr(): FsAttr {
        return { type: "file", mode: 0o444, size: blob.size };
      },
    };
  }
}

async function computeSha256Hex(blob: Blob): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) return "";
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export class ModuleManager {
  readonly imagesFs = new ModuleImagesFs();
  private manifest: ToolchainManifest | null = null;
  private baseState: BaseImageState | null = null;
  private states = new Map<string, ModuleState>();
  private listeners = new Set<() => void>();
  private proxyUrl = "";

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  setProxyUrl(proxyUrl: string): void {
    this.proxyUrl = proxyUrl.trim();
  }

  getProxyUrl(): string {
    return this.proxyUrl;
  }

  getManifest(): ToolchainManifest | null {
    return this.manifest;
  }

  getBaseState(): BaseImageState | null {
    return this.baseState;
  }

  getStates(): ModuleState[] {
    return Array.from(this.states.values());
  }

  setBaseBooted(booted: boolean): void {
    if (!this.baseState) return;
    if (booted) {
      this.baseState = { ...this.baseState, status: "booted", error: undefined };
    } else if (this.baseState.status === "booted") {
      this.baseState = {
        ...this.baseState,
        status: this.baseState.cachedBytes > 0 ? "cached" : "not-cached",
      };
    }
    this.emit();
  }

  async loadManifest(manifestUrl = "./manifest.json"): Promise<ToolchainManifest> {
    const fetchUrl =
      manifestUrl.startsWith("http://") || manifestUrl.startsWith("https://")
        ? resolveProxiedUrl(manifestUrl, this.proxyUrl)
        : manifestUrl;

    const resp = await fetch(fetchUrl);
    if (!resp.ok) {
      throw new Error(`Failed to fetch manifest (${resp.status}): ${fetchUrl}`);
    }
    const manifest = (await resp.json()) as ToolchainManifest;
    this.manifest = manifest;

    const opfsDir = await getOpfsModulesDir();

    // Check base.img OPFS cache
    let baseCachedSize = 0;
    if (opfsDir) {
      try {
        const fh = await opfsDir.getFileHandle("base.img");
        const file = await fh.getFile();
        baseCachedSize = file.size;
      } catch {
        // Not cached yet
      }
    }
    this.baseState = {
      entry: manifest.base,
      status:
        this.baseState?.status === "booted"
          ? "booted"
          : baseCachedSize > 0
          ? "cached"
          : "not-cached",
      cachedBytes: baseCachedSize,
      downloadProgress: baseCachedSize > 0 ? 1 : 0,
    };

    const allEntries = [...manifest.modules, ...loadCustomModuleEntries()];
    for (const entry of allEntries) {
      const existing = this.states.get(entry.id);
      let cachedBlob: Blob | null = null;
      if (opfsDir) {
        try {
          const fh = await opfsDir.getFileHandle(`${entry.id}.img`);
          const file = await fh.getFile();
          if (file.size > 0) {
            cachedBlob = file;
          }
        } catch {
          // Not cached yet
        }
      }

      if (cachedBlob) {
        this.imagesFs.register(`${entry.id}.img`, cachedBlob);
      }

      this.states.set(entry.id, {
        entry,
        status: existing?.status === "mounted" ? "mounted" : cachedBlob ? "cached" : "not-cached",
        cachedBytes: cachedBlob?.size ?? 0,
        downloadProgress: cachedBlob ? 1 : 0,
        versionOutput: existing?.versionOutput,
      });
    }

    this.emit();
    return manifest;
  }

  /**
   * Returns a same-origin Service Worker Range-capable URL for base.img when cached in OPFS.
   * Requires coi-serviceworker.js to be active so HTTP 206 Partial Content Range requests work.
   */
  async getCachedBaseImageUrl(): Promise<string | null> {
    const opfsDir = await getOpfsModulesDir();
    if (!opfsDir) return null;
    try {
      const fh = await opfsDir.getFileHandle("base.img");
      const file = await fh.getFile();
      if (file.size > 0 && typeof window !== "undefined") {
        return new URL("./__opfs_images__/base.img", window.location.href).href;
      }
    } catch {
      // Not cached
    }
    return null;
  }

  async importLocalBase(file: File): Promise<void> {
    if (!this.baseState) return;
    const opfsDir = await getOpfsModulesDir();
    if (!opfsDir) {
      throw new Error("OPFS is required to cache base.img for booting.");
    }
    const fh = await opfsDir.getFileHandle("base.img", { create: true });
    const writable = await fh.createWritable();
    await file.stream().pipeTo(writable);
    const stored = await fh.getFile();

    this.baseState = {
      ...this.baseState,
      status: "cached",
      cachedBytes: stored.size,
      downloadProgress: 1,
      error: undefined,
    };
    this.emit();
  }

  async downloadBase(): Promise<void> {
    if (!this.baseState) return;
    const entry = this.baseState.entry;
    const url = resolveProxiedUrl(entry.url, this.proxyUrl);

    this.baseState = {
      ...this.baseState,
      status: "downloading",
      downloadProgress: 0,
      error: undefined,
    };
    this.emit();

    try {
      const resp = await fetch(url, { mode: "cors" });
      if (!resp.ok) {
        throw new Error(
          `HTTP ${resp.status} downloading base.img. Configure a CORS Proxy URL in Settings or import local base.img.`
        );
      }
      const contentLength = Number(resp.headers.get("content-length")) || entry.size || 0;
      const opfsDir = await getOpfsModulesDir();
      if (!opfsDir || !resp.body) {
        throw new Error("OPFS streaming is required to cache base.img.");
      }

      const fh = await opfsDir.getFileHandle("base.img", { create: true });
      const writable = await fh.createWritable();
      const reader = resp.body.getReader();
      let received = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            await writable.write(value);
            received += value.byteLength;
            this.baseState = {
              ...this.baseState,
              cachedBytes: received,
              downloadProgress:
                contentLength > 0 ? Math.min(received / contentLength, 0.99) : 0.5,
            };
            this.emit();
          }
        }
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }

      const stored = await fh.getFile();
      this.baseState = {
        ...this.baseState,
        status: "cached",
        cachedBytes: stored.size,
        downloadProgress: 1,
        error: undefined,
      };
      this.emit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.baseState = {
        ...this.baseState,
        status: "error",
        error: msg,
      };
      this.emit();
      throw err;
    }
  }

  async clearBaseCache(): Promise<void> {
    if (!this.baseState) return;
    const opfsDir = await getOpfsModulesDir();
    if (opfsDir) {
      await opfsDir.removeEntry("base.img").catch(() => {});
    }
    this.baseState = {
      ...this.baseState,
      status: "not-cached",
      cachedBytes: 0,
      downloadProgress: 0,
      error: undefined,
    };
    this.emit();
  }

  async importLocalImage(moduleId: string, file: File): Promise<void> {
    const state = this.states.get(moduleId);
    if (!state) throw new Error(`Unknown module: ${moduleId}`);

    const opfsDir = await getOpfsModulesDir();
    let storedBlob: Blob = file;
    if (opfsDir) {
      const fh = await opfsDir.getFileHandle(`${moduleId}.img`, { create: true });
      const writable = await fh.createWritable();
      await file.stream().pipeTo(writable);
      storedBlob = await fh.getFile();
    }

    this.imagesFs.register(`${moduleId}.img`, storedBlob);
    this.states.set(moduleId, {
      ...state,
      status: "cached",
      cachedBytes: storedBlob.size,
      downloadProgress: 1,
      error: undefined,
    });
    this.emit();
  }

  async downloadModule(moduleId: string): Promise<void> {
    const state = this.states.get(moduleId);
    if (!state) throw new Error(`Unknown module: ${moduleId}`);

    const url = resolveProxiedUrl(state.entry.url, this.proxyUrl);
    this.states.set(moduleId, {
      ...state,
      status: "downloading",
      downloadProgress: 0,
      error: undefined,
    });
    this.emit();

    try {
      const resp = await fetch(url, { mode: "cors" });
      if (!resp.ok) {
        throw new Error(
          `HTTP ${resp.status} downloading ${state.entry.id}.img. If downloading from GitHub Releases, configure a CORS Proxy URL in Settings or import a local .img file.`
        );
      }

      const contentLength =
        Number(resp.headers.get("content-length")) || state.entry.size || 0;

      const opfsDir = await getOpfsModulesDir();
      let storedBlob: Blob;

      if (opfsDir && resp.body) {
        const fh = await opfsDir.getFileHandle(`${moduleId}.img`, { create: true });
        const writable = await fh.createWritable();
        const reader = resp.body.getReader();
        let received = 0;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              await writable.write(value);
              received += value.byteLength;
              const cur = this.states.get(moduleId);
              if (cur) {
                this.states.set(moduleId, {
                  ...cur,
                  cachedBytes: received,
                  downloadProgress: contentLength > 0 ? Math.min(received / contentLength, 0.99) : 0.5,
                });
                this.emit();
              }
            }
          }
          await writable.close();
        } catch (err) {
          await writable.abort().catch(() => {});
          throw err;
        }
        storedBlob = await fh.getFile();
      } else {
        storedBlob = await resp.blob();
      }

      if (state.entry.sha256) {
        const actualSha = await computeSha256Hex(storedBlob);
        if (actualSha && actualSha !== state.entry.sha256.toLowerCase()) {
          throw new Error(
            `SHA-256 mismatch for ${moduleId}.img (expected ${state.entry.sha256.slice(0, 12)}..., got ${actualSha.slice(0, 12)}...)`
          );
        }
      }

      this.imagesFs.register(`${moduleId}.img`, storedBlob);
      this.states.set(moduleId, {
        ...state,
        status: "cached",
        cachedBytes: storedBlob.size,
        downloadProgress: 1,
        error: undefined,
      });
      this.emit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.states.set(moduleId, {
        ...state,
        status: "error",
        error: msg,
      });
      this.emit();
      throw err;
    }
  }

  async mountModule(vm: KernelHandle, moduleId: string): Promise<string> {
    const state = this.states.get(moduleId);
    if (!state) throw new Error(`Unknown module: ${moduleId}`);

    if (!this.imagesFs.has(`${moduleId}.img`)) {
      await this.downloadModule(moduleId);
    }

    const updated = this.states.get(moduleId)!;
    this.states.set(moduleId, {
      ...updated,
      status: "mounting",
      error: undefined,
    });
    this.emit();

    const { entry } = updated;
    const imgPath = `/mnt/images/${entry.id}.img`;

    try {
      // Verify Debian 13 glibc dynamic linker is present before mounting glibc toolchains
      const glibcCheck = await vm.exec(
        "/bin/sh",
        ["-c", "test -e /lib/ld-linux-aarch64.so.1 -o -e /usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1"],
        { user: "root" }
      );
      if (glibcCheck.exitCode !== 0) {
        throw new Error(
          `Debian 13 Unified Base (base.img) is not booted yet (glibc /lib/ld-linux-aarch64.so.1 missing). Import or download base.img above and click "Boot Debian Base" first.`
        );
      }

      let mountScript = "";
      if (entry.mountType === "opt") {
        mountScript = [
          `set -e`,
          `mkdir -p "${entry.mountPoint}" /usr/local/bin`,
          `if ! mountpoint -q "${entry.mountPoint}" 2>/dev/null; then`,
          `  mount -o ro,loop "${imgPath}" "${entry.mountPoint}"`,
          `fi`,
          `mkdir -p /etc/profile.d`,
          `if [ -d "${entry.mountPoint}/bin" ]; then`,
          `  grep -q "${entry.mountPoint}/bin" /etc/profile.d/unkernel-modules.sh 2>/dev/null || echo 'export PATH="${entry.mountPoint}/bin:$PATH"' >> /etc/profile.d/unkernel-modules.sh`,
          `  for b in "${entry.mountPoint}"/bin/*; do [ -e "$b" ] && ln -sf "$b" "/usr/local/bin/$(basename "$b")"; done`,
          `fi`,
        ].join("\n");
      } else {
        const lowerMount = `/mnt/modules/${entry.id}`;
        const upperDir = `/tmp/overlay/${entry.id}-upper`;
        const workDir = `/tmp/overlay/${entry.id}-work`;
        mountScript = [
          `set -e`,
          `mkdir -p "${lowerMount}" "${upperDir}" "${workDir}"`,
          `if ! mountpoint -q "${lowerMount}" 2>/dev/null; then`,
          `  mount -o ro,loop "${imgPath}" "${lowerMount}"`,
          `fi`,
          `mount -t overlay overlay -o "lowerdir=${lowerMount}:${entry.mountPoint},upperdir=${upperDir},workdir=${workDir}" "${entry.mountPoint}"`,
        ].join("\n");
      }

      const mountRes = await vm.exec("/bin/sh", ["-c", mountScript], {
        user: "root",
      });
      if (mountRes.exitCode !== 0) {
        throw new Error(
          `Mount failed (exit ${mountRes.exitCode}): ${mountRes.stderr || mountRes.stdout}`
        );
      }

      let versionOutput = "Mounted";
      if (entry.verifyCmd) {
        const verifyScript = [
          `export PATH="/opt/lean4/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"`,
          `[ -f /etc/profile.d/unkernel-modules.sh ] && . /etc/profile.d/unkernel-modules.sh`,
          entry.verifyCmd,
        ].join("\n");
        const verRes = await vm.exec("/bin/sh", ["-c", verifyScript], {
          user: "root",
        });
        if (verRes.exitCode !== 0) {
          throw new Error(
            `Mounted ${entry.id}.img, but verification failed (exit ${verRes.exitCode}): ${(verRes.stderr || verRes.stdout).trim()}`
          );
        }
        versionOutput = verRes.stdout.trim() || "Verified";
      }

      this.states.set(moduleId, {
        ...updated,
        status: "mounted",
        versionOutput,
        error: undefined,
      });
      this.emit();
      return versionOutput;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.states.set(moduleId, {
        ...updated,
        status: "error",
        error: msg,
      });
      this.emit();
      throw err;
    }
  }

  async unmountModule(vm: KernelHandle, moduleId: string): Promise<void> {
    const state = this.states.get(moduleId);
    if (!state) return;

    const { entry } = state;
    const script =
      entry.mountType === "opt"
        ? `for b in "${entry.mountPoint}"/bin/*; do [ -e "$b" ] && rm -f "/usr/local/bin/$(basename "$b")"; done 2>/dev/null || true; umount "${entry.mountPoint}" 2>/dev/null || true`
        : `umount "${entry.mountPoint}" 2>/dev/null || true; umount "/mnt/modules/${entry.id}" 2>/dev/null || true`;

    await vm.exec("/bin/sh", ["-c", script], { user: "root" });

    this.states.set(moduleId, {
      ...state,
      status: this.imagesFs.has(`${moduleId}.img`) ? "cached" : "not-cached",
      versionOutput: undefined,
      error: undefined,
    });
    this.emit();
  }

  async clearCache(moduleId: string): Promise<void> {
    const state = this.states.get(moduleId);
    if (!state) return;
    const opfsDir = await getOpfsModulesDir();
    if (opfsDir) {
      await opfsDir.removeEntry(`${moduleId}.img`).catch(() => {});
    }
    this.imagesFs.unregister(`${moduleId}.img`);
    this.states.set(moduleId, {
      ...state,
      status: "not-cached",
      cachedBytes: 0,
      downloadProgress: 0,
      versionOutput: undefined,
      error: undefined,
    });
    this.emit();
  }

  /**
   * Bake a directory inside the running Linux VM into a compressed EROFS (or ext4 fallback) .img,
   * cache it in OPFS, and register it as a persistent custom module.
   */
  async bakeImage(
    vm: KernelHandle,
    opts: BakeImageOptions
  ): Promise<{ sizeBytes: number; format: string }> {
    const cleanId = opts.id
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-");
    if (!cleanId) {
      throw new Error("Module ID must contain letters or numbers.");
    }
    if (!opts.sourceDir.startsWith("/")) {
      throw new Error("Source directory must be an absolute path (e.g. /work or /opt/mytool).");
    }

    const outTmp = `/tmp/bake-${cleanId}.img`;
    const label = `kwmod_${cleanId}`.slice(0, 16);

    const bakeScript = [
      `set -e`,
      `SRC="${opts.sourceDir}"`,
      `OUT="${outTmp}"`,
      `if [ ! -d "$SRC" ]; then echo "Source directory does not exist: $SRC" >&2; exit 1; fi`,
      `rm -f "$OUT"`,
      `if command -v mkfs.erofs >/dev/null 2>&1; then`,
      `  if mkfs.erofs -zzstd,6 -C131072 -L "${label}" "$OUT" "$SRC" >/dev/null 2>&1; then`,
      `    echo "FORMAT=erofs-zstd"`,
      `  else`,
      `    mkfs.erofs -L "${label}" "$OUT" "$SRC" >/dev/null`,
      `    echo "FORMAT=erofs"`,
      `  fi`,
      `elif command -v mksquashfs >/dev/null 2>&1; then`,
      `  mksquashfs "$SRC" "$OUT" -comp zstd -noappend -quiet`,
      `  echo "FORMAT=squashfs-zstd"`,
      `elif command -v mke2fs >/dev/null 2>&1; then`,
      `  KB=$(du -sk "$SRC" | awk '{print $1}')`,
      `  MB=$(( (KB + KB / 5 + 8192) / 1024 ))`,
      `  [ "$MB" -lt 4 ] && MB=4`,
      `  truncate -s "\${MB}M" "$OUT"`,
      `  mke2fs -t ext4 -L "${label}" -O ^has_journal -m 0 -d "$SRC" -F "$OUT" >/dev/null 2>&1`,
      `  echo "FORMAT=ext4"`,
      `else`,
      `  echo "No filesystem packer found (install erofs-utils or e2fsprogs, or boot Debian base.img)." >&2`,
      `  exit 127`,
      `fi`,
    ].join("\n");

    const res = await vm.exec("/bin/sh", ["-c", bakeScript], { user: "root" });
    if (res.exitCode !== 0) {
      throw new Error(
        `Bake failed (exit ${res.exitCode}): ${(res.stderr || res.stdout).trim()}`
      );
    }

    const fmtMatch = /FORMAT=([a-z0-9-]+)/.exec(res.stdout);
    const format = fmtMatch ? fmtMatch[1] : "img";

    // Read baked image bytes from guest over vsock
    const readRes = await vm.exec("/bin/cat", [outTmp], {
      user: "root",
      encoding: "buffer",
      maxBuffer: 512 * 1024 * 1024,
    });
    await vm.exec("/bin/rm", ["-f", outTmp], { user: "root" }).catch(() => {});

    if (readRes.exitCode !== 0 || readRes.stdout.byteLength === 0) {
      throw new Error("Failed to read baked .img from guest VM.");
    }

    const bytes = new Uint8Array(readRes.stdout.byteLength);
    bytes.set(readRes.stdout);
    const blob = new Blob([bytes], { type: "application/octet-stream" });

    const opfsDir = await getOpfsModulesDir();
    let storedBlob: Blob = blob;
    if (opfsDir) {
      const fh = await opfsDir.getFileHandle(`${cleanId}.img`, { create: true });
      const writable = await fh.createWritable();
      await writable.write(bytes);
      await writable.close();
      storedBlob = await fh.getFile();
    }

    const entry: ModuleManifestEntry = {
      id: cleanId,
      name: opts.name.trim() || cleanId,
      description: `Custom baked ${format} image from ${opts.sourceDir}`,
      version: "custom",
      url: "",
      size: storedBlob.size,
      sha256: "",
      mountType: opts.mountType,
      mountPoint: opts.mountPoint.trim() || `/opt/${cleanId}`,
      verifyCmd: opts.verifyCmd?.trim() || undefined,
      custom: true,
    };

    const customs = loadCustomModuleEntries().filter((e) => e.id !== cleanId);
    customs.push(entry);
    saveCustomModuleEntries(customs);

    this.imagesFs.register(`${cleanId}.img`, storedBlob);
    this.states.set(cleanId, {
      entry,
      status: "cached",
      cachedBytes: storedBlob.size,
      downloadProgress: 1,
      error: undefined,
    });
    this.emit();

    return { sizeBytes: storedBlob.size, format };
  }

  async getCachedImageBlob(moduleId: string): Promise<Blob | null> {
    const opfsDir = await getOpfsModulesDir();
    if (opfsDir) {
      try {
        const fh = await opfsDir.getFileHandle(`${moduleId}.img`);
        return await fh.getFile();
      } catch {
        // fall through
      }
    }
    return null;
  }

  async removeCustomModule(moduleId: string): Promise<void> {
    await this.clearCache(moduleId);
    const customs = loadCustomModuleEntries().filter((e) => e.id !== moduleId);
    saveCustomModuleEntries(customs);
    this.states.delete(moduleId);
    this.emit();
  }
}
