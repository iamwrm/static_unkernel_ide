import type { WorkspaceFS } from "../runtime/workspace-fs";

export interface GitHubSyncConfig {
  ownerRepo: string; // "owner/repo"
  branch: string; // e.g. "main"
  pat: string; // Fine-grained PAT (Contents: Read & Write)
  apiProxyUrl: string; // Optional proxy base for api.github.com
  imageProxyUrl: string; // Optional CORS proxy base for GitHub Releases .img
  autoSyncEnabled: boolean;
  debounceSec: number; // default 30
  intervalSec: number; // default 300
}

export interface GitHubSyncPersistedState {
  config: GitHubSyncConfig;
  lastSyncedSha: string | null;
  lastSyncedAt: string | null;
  lastSnapshotHashes: Record<string, string>;
}

export type SyncStatusKind =
  | "idle"
  | "syncing"
  | "pulling"
  | "synced"
  | "conflict"
  | "error";

export interface SyncConflict {
  localBaseSha: string;
  remoteSha: string;
}

export interface SyncStatus {
  kind: SyncStatusKind;
  message: string;
  lastSyncedSha: string | null;
  lastSyncedAt: string | null;
  pendingChanges: number;
  conflict: SyncConflict | null;
}

const DB_NAME = "unkernel-ide-sync";
const DB_VERSION = 1;
const STORE_NAME = "kv";
const STATE_KEY = "github-sync-state";

export const DEFAULT_IGNORE_PATTERNS = [
  "*.o",
  "*.obj",
  "*.a",
  "*.so",
  "*.so.*",
  "*.out",
  "a.out",
  "*.olean",
  "*.ilean",
  "*.trace",
  "*.img",
  ".git",
  ".git/*",
  ".lake",
  ".lake/*",
  "node_modules",
  "node_modules/*",
];

const MAX_SYNC_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB

export function defaultSyncConfig(): GitHubSyncConfig {
  return {
    ownerRepo: "",
    branch: "main",
    pat: "",
    apiProxyUrl: "",
    imageProxyUrl: "",
    autoSyncEnabled: false,
    debounceSec: 30,
    intervalSec: 300,
  };
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "::DOUBLE_STAR::")
    .replace(/\*/g, "[^/]*")
    .replace(/::DOUBLE_STAR::/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`(^|/)${escaped}$`);
}

export function shouldIgnorePath(
  relPath: string,
  extraPatterns: string[] = []
): boolean {
  const clean = relPath.replace(/^\/+/, "");
  if (!clean) return true;
  const patterns = [...DEFAULT_IGNORE_PATTERNS, ...extraPatterns];
  for (const raw of patterns) {
    const p = raw.trim();
    if (!p || p.startsWith("#")) continue;
    const regex = globToRegExp(p.replace(/\/$/, ""));
    if (regex.test(clean)) return true;
  }
  return false;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Simple fallback hash for non-subtle environments
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function openSyncDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openSyncDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve((req.result as T) ?? null);
    req.onerror = () => resolve(null);
  });
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  const db = await openSyncDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function buildGitHubApiUrl(path: string, apiProxyUrl: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const proxy = apiProxyUrl.trim();
  if (!proxy) {
    return `https://api.github.com${normalizedPath}`;
  }
  const target = `https://api.github.com${normalizedPath}`;
  if (proxy.includes("{url}")) {
    return proxy.replace("{url}", encodeURIComponent(target));
  }
  if (proxy.endsWith("=") || proxy.endsWith("?")) {
    return `${proxy}${encodeURIComponent(target)}`;
  }
  return `${proxy.replace(/\/+$/, "")}${normalizedPath}`;
}

export class GitHubSyncEngine {
  private workspace: WorkspaceFS;
  private state: GitHubSyncPersistedState = {
    config: defaultSyncConfig(),
    lastSyncedSha: null,
    lastSyncedAt: null,
    lastSnapshotHashes: {},
  };
  private status: SyncStatus = {
    kind: "idle",
    message: "Not configured",
    lastSyncedSha: null,
    lastSyncedAt: null,
    pendingChanges: 0,
    conflict: null,
  };
  private listeners = new Set<() => void>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private unsubWorkspace: (() => void) | null = null;
  private busy = false;

  constructor(workspace: WorkspaceFS) {
    this.workspace = workspace;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  getConfig(): GitHubSyncConfig {
    return { ...this.state.config };
  }

  getStatus(): SyncStatus {
    return { ...this.status };
  }

  async init(): Promise<void> {
    const saved = await idbGet<GitHubSyncPersistedState>(STATE_KEY);
    if (saved) {
      this.state = {
        config: { ...defaultSyncConfig(), ...saved.config },
        lastSyncedSha: saved.lastSyncedSha ?? null,
        lastSyncedAt: saved.lastSyncedAt ?? null,
        lastSnapshotHashes: saved.lastSnapshotHashes ?? {},
      };
    }

    this.status = {
      kind: this.isConfigured() ? "idle" : "idle",
      message: this.isConfigured()
        ? this.state.lastSyncedSha
          ? `Synced (${this.state.lastSyncedSha.slice(0, 7)})`
          : "Ready to sync"
        : "Not configured",
      lastSyncedSha: this.state.lastSyncedSha,
      lastSyncedAt: this.state.lastSyncedAt,
      pendingChanges: 0,
      conflict: null,
    };

    this.unsubWorkspace = this.workspace.subscribe(() => {
      this.onWorkspaceChanged();
    });

    this.restartTimers();
    this.emit();
  }

  dispose(): void {
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.listeners.clear();
  }

  isConfigured(): boolean {
    const { ownerRepo, branch, pat } = this.state.config;
    return Boolean(
      ownerRepo.includes("/") && branch.trim() && pat.trim()
    );
  }

  async updateConfig(next: Partial<GitHubSyncConfig>): Promise<void> {
    this.state.config = { ...this.state.config, ...next };
    await idbSet(STATE_KEY, this.state);
    this.restartTimers();
    if (this.isConfigured() && this.status.message === "Not configured") {
      this.status = { ...this.status, message: "Ready to sync" };
    }
    this.emit();
  }

  private restartTimers(): void {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    if (
      this.state.config.autoSyncEnabled &&
      this.isConfigured() &&
      this.state.config.intervalSec >= 15
    ) {
      this.intervalTimer = setInterval(() => {
        if (!this.busy && this.status.kind !== "conflict") {
          void this.syncNow({ auto: true });
        }
      }, this.state.config.intervalSec * 1000);
    }
  }

  private onWorkspaceChanged(): void {
    if (!this.isConfigured()) return;
    if (this.status.kind === "conflict") return;

    this.status = {
      ...this.status,
      pendingChanges: this.status.pendingChanges + 1,
    };
    this.emit();

    if (this.state.config.autoSyncEnabled) {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        if (!this.busy && this.status.kind !== "conflict") {
          void this.syncNow({ auto: true });
        }
      }, Math.max(5, this.state.config.debounceSec) * 1000);
    }
  }

  private parseRepo(): { owner: string; repo: string; branch: string } {
    const [owner, repo] = this.state.config.ownerRepo.trim().split("/");
    if (!owner || !repo) {
      throw new Error("Repository must be in 'owner/repo' format.");
    }
    const branch = this.state.config.branch.trim() || "main";
    return { owner, repo, branch };
  }

  private async apiRequest<T>(
    path: string,
    init: RequestInit = {}
  ): Promise<T> {
    const url = buildGitHubApiUrl(path, this.state.config.apiProxyUrl);
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("X-GitHub-Api-Version", "2022-11-28");
    if (this.state.config.pat.trim()) {
      headers.set("Authorization", `Bearer ${this.state.config.pat.trim()}`);
    }
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const resp = await fetch(url, { ...init, headers, mode: "cors" });
    if (!resp.ok) {
      let detail = "";
      try {
        const j = (await resp.json()) as { message?: string };
        detail = j.message ? `: ${j.message}` : "";
      } catch {
        // ignore
      }
      throw new Error(`GitHub API ${resp.status}${detail}`);
    }
    return (await resp.json()) as T;
  }

  private getExtraIgnorePatterns(files: Record<string, Uint8Array>): string[] {
    const gi = files[".gitignore"];
    if (!gi) return [];
    const text = new TextDecoder().decode(gi);
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  }

  async pullFromGitHub(): Promise<number> {
    if (this.busy) throw new Error("Sync operation already in progress");
    this.busy = true;
    this.status = {
      ...this.status,
      kind: "pulling",
      message: "Pulling repository files...",
      conflict: null,
    };
    this.emit();

    try {
      const { owner, repo, branch } = this.parseRepo();
      const ref = await this.apiRequest<{ object: { sha: string } }>(
        `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`
      );
      const commitSha = ref.object.sha;

      const commit = await this.apiRequest<{ tree: { sha: string } }>(
        `/repos/${owner}/${repo}/git/commits/${commitSha}`
      );
      const tree = await this.apiRequest<{
        tree: Array<{ path: string; type: string; sha: string; size?: number }>;
      }>(`/repos/${owner}/${repo}/git/trees/${commit.tree.sha}?recursive=1`);

      const newFiles: Record<string, Uint8Array> = {};
      const newHashes: Record<string, string> = {};

      for (const item of tree.tree) {
        if (item.type !== "blob") continue;
        if (shouldIgnorePath(item.path)) continue;
        if ((item.size ?? 0) > MAX_SYNC_FILE_BYTES) continue;

        const blob = await this.apiRequest<{ content: string; encoding: string }>(
          `/repos/${owner}/${repo}/git/blobs/${item.sha}`
        );
        const bytes =
          blob.encoding === "base64"
            ? base64ToBytes(blob.content)
            : new TextEncoder().encode(blob.content);
        newFiles[item.path] = bytes;
        newHashes[item.path] = await sha256Hex(bytes);
      }

      await this.workspace.replaceAllFiles(newFiles);

      this.state.lastSyncedSha = commitSha;
      this.state.lastSyncedAt = new Date().toISOString();
      this.state.lastSnapshotHashes = newHashes;
      await idbSet(STATE_KEY, this.state);

      const count = Object.keys(newFiles).length;
      this.status = {
        kind: "synced",
        message: `Pulled ${count} files (${commitSha.slice(0, 7)})`,
        lastSyncedSha: commitSha,
        lastSyncedAt: this.state.lastSyncedAt,
        pendingChanges: 0,
        conflict: null,
      };
      this.emit();
      return count;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = {
        ...this.status,
        kind: "error",
        message: msg,
      };
      this.emit();
      throw err;
    } finally {
      this.busy = false;
    }
  }

  async syncNow(opts: { force?: boolean; auto?: boolean; message?: string } = {}): Promise<{
    committed: boolean;
    sha?: string;
  }> {
    if (!this.isConfigured()) {
      throw new Error("Configure repository, branch, and PAT first.");
    }
    if (this.busy) {
      return { committed: false };
    }

    this.busy = true;
    this.status = {
      ...this.status,
      kind: "syncing",
      message: opts.force ? "Force pushing to GitHub..." : "Checking remote branch...",
      conflict: null,
    };
    this.emit();

    try {
      const { owner, repo, branch } = this.parseRepo();
      const ref = await this.apiRequest<{ object: { sha: string } }>(
        `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`
      );
      const remoteSha = ref.object.sha;

      // Conflict check: remote advanced since our last sync
      if (
        !opts.force &&
        this.state.lastSyncedSha &&
        remoteSha !== this.state.lastSyncedSha
      ) {
        this.status = {
          kind: "conflict",
          message: `Remote branch changed (${remoteSha.slice(0, 7)} != ${this.state.lastSyncedSha.slice(0, 7)}). Choose Pull or Force Push.`,
          lastSyncedSha: this.state.lastSyncedSha,
          lastSyncedAt: this.state.lastSyncedAt,
          pendingChanges: this.status.pendingChanges,
          conflict: {
            localBaseSha: this.state.lastSyncedSha,
            remoteSha,
          },
        };
        this.emit();
        return { committed: false };
      }

      const rawFiles = this.workspace.snapshotFiles();
      const extraIgnore = this.getExtraIgnorePatterns(rawFiles);

      const currentHashes: Record<string, string> = {};
      const eligibleFiles: Record<string, Uint8Array> = {};

      for (const [path, bytes] of Object.entries(rawFiles)) {
        if (shouldIgnorePath(path, extraIgnore)) continue;
        if (bytes.byteLength > MAX_SYNC_FILE_BYTES) continue;
        eligibleFiles[path] = bytes;
        currentHashes[path] = await sha256Hex(bytes);
      }

      const prevHashes = this.state.lastSnapshotHashes;
      const changedPaths: string[] = [];
      const deletedPaths: string[] = [];

      for (const [path, hash] of Object.entries(currentHashes)) {
        if (prevHashes[path] !== hash) {
          changedPaths.push(path);
        }
      }
      for (const path of Object.keys(prevHashes)) {
        if (!(path in currentHashes)) {
          deletedPaths.push(path);
        }
      }

      if (changedPaths.length === 0 && deletedPaths.length === 0) {
        this.state.lastSyncedSha = remoteSha;
        this.state.lastSyncedAt = new Date().toISOString();
        await idbSet(STATE_KEY, this.state);
        this.status = {
          kind: "synced",
          message: `Up to date (${remoteSha.slice(0, 7)})`,
          lastSyncedSha: remoteSha,
          lastSyncedAt: this.state.lastSyncedAt,
          pendingChanges: 0,
          conflict: null,
        };
        this.emit();
        return { committed: false, sha: remoteSha };
      }

      this.status = {
        ...this.status,
        message: `Uploading ${changedPaths.length} file(s)...`,
      };
      this.emit();

      // 1. Get baseTreeSha from remote commit
      const remoteCommit = await this.apiRequest<{ tree: { sha: string } }>(
        `/repos/${owner}/${repo}/git/commits/${remoteSha}`
      );
      const baseTreeSha = remoteCommit.tree.sha;

      // 2. Create blobs only for added/modified files
      const treeEntries: Array<{
        path: string;
        mode: "100644";
        type: "blob";
        sha: string | null;
      }> = [];

      for (const path of changedPaths) {
        const blob = await this.apiRequest<{ sha: string }>(
          `/repos/${owner}/${repo}/git/blobs`,
          {
            method: "POST",
            body: JSON.stringify({
              content: bytesToBase64(eligibleFiles[path]),
              encoding: "base64",
            }),
          }
        );
        treeEntries.push({
          path,
          mode: "100644",
          type: "blob",
          sha: blob.sha,
        });
      }

      for (const path of deletedPaths) {
        treeEntries.push({
          path,
          mode: "100644",
          type: "blob",
          sha: null,
        });
      }

      // 3. Create new tree
      const newTree = await this.apiRequest<{ sha: string }>(
        `/repos/${owner}/${repo}/git/trees`,
        {
          method: "POST",
          body: JSON.stringify({
            base_tree: baseTreeSha,
            tree: treeEntries,
          }),
        }
      );

      // 4. Create atomic commit
      const commitMsg =
        opts.message ||
        (opts.auto
          ? "chore: auto-sync from static unkernel IDE"
          : "chore: sync workspace from static unkernel IDE");

      const newCommit = await this.apiRequest<{ sha: string }>(
        `/repos/${owner}/${repo}/git/commits`,
        {
          method: "POST",
          body: JSON.stringify({
            message: commitMsg,
            tree: newTree.sha,
            parents: [remoteSha],
          }),
        }
      );

      // 5. Update branch ref
      await this.apiRequest(
        `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            sha: newCommit.sha,
            force: Boolean(opts.force),
          }),
        }
      );

      this.state.lastSyncedSha = newCommit.sha;
      this.state.lastSyncedAt = new Date().toISOString();
      this.state.lastSnapshotHashes = currentHashes;
      await idbSet(STATE_KEY, this.state);

      this.status = {
        kind: "synced",
        message: `Synced ${changedPaths.length}↑ ${deletedPaths.length}✕ (${newCommit.sha.slice(0, 7)})`,
        lastSyncedSha: newCommit.sha,
        lastSyncedAt: this.state.lastSyncedAt,
        pendingChanges: 0,
        conflict: null,
      };
      this.emit();
      return { committed: true, sha: newCommit.sha };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = {
        ...this.status,
        kind: "error",
        message: msg,
      };
      this.emit();
      throw err;
    } finally {
      this.busy = false;
    }
  }
}
