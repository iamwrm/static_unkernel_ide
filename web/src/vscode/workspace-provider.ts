import {
  FileChangeType,
  FileSystemProviderCapabilities,
  FileSystemProviderError,
  FileSystemProviderErrorCode,
  FileType,
  type IFileChange,
  type IFileDeleteOptions,
  type IFileOverwriteOptions,
  type IFileSystemProviderWithFileReadWriteCapability,
  type IFileWriteOptions,
  type IStat,
  type IWatchOptions,
} from "@codingame/monaco-vscode-files-service-override";
import * as vscode from "vscode";
import type { WorkspaceFS } from "../runtime/workspace-fs";

const WORK_PREFIX = "/work";

function uriToRelPath(uri: vscode.Uri): string | null {
  const p = uri.path.replace(/\/+$/, "");
  if (p === WORK_PREFIX || p === "") return "";
  if (p.startsWith(`${WORK_PREFIX}/`)) {
    return p.slice(WORK_PREFIX.length + 1);
  }
  return null;
}

/**
 * VS Code FileSystemProvider overlay that maps file:///work/* directly to our
 * OPFS-persisted WorkspaceFS (which is simultaneously mounted at /work in unkernel via 9p).
 */
export class UnkernelWorkspaceProvider
  implements IFileSystemProviderWithFileReadWriteCapability
{
  readonly capabilities =
    FileSystemProviderCapabilities.FileReadWrite |
    FileSystemProviderCapabilities.PathCaseSensitive;

  readonly onDidChangeCapabilities = new vscode.EventEmitter<void>().event;
  private readonly changeEmitter = new vscode.EventEmitter<readonly IFileChange[]>();
  readonly onDidChangeFile = this.changeEmitter.event;

  private workspace: WorkspaceFS;
  private unsub: (() => void) | null = null;

  constructor(workspace: WorkspaceFS) {
    this.workspace = workspace;
    this.unsub = workspace.subscribe(() => {
      this.changeEmitter.fire([
        {
          resource: vscode.Uri.file(WORK_PREFIX),
          type: FileChangeType.UPDATED,
        },
      ]);
    });
  }

  dispose(): void {
    this.unsub?.();
    this.unsub = null;
    this.changeEmitter.dispose();
  }

  watch(_resource: vscode.Uri, _opts: IWatchOptions): vscode.Disposable {
    return { dispose: () => {} };
  }

  async stat(resource: vscode.Uri): Promise<IStat> {
    const rel = uriToRelPath(resource);
    if (rel === null) {
      throw FileSystemProviderError.create(
        `Path outside /work: ${resource.path}`,
        FileSystemProviderErrorCode.FileNotFound
      );
    }
    if (rel === "") {
      return {
        type: FileType.Directory,
        ctime: 0,
        mtime: Date.now(),
        size: 0,
      };
    }
    const st = this.workspace.fs.stat(`/${rel}`);
    if (!st) {
      throw FileSystemProviderError.create(
        `File not found: ${resource.path}`,
        FileSystemProviderErrorCode.FileNotFound
      );
    }
    return {
      type: st.type === "dir" ? FileType.Directory : FileType.File,
      ctime: st.ctimeMs ?? 0,
      mtime: st.mtimeMs ?? Date.now(),
      size: st.size ?? 0,
    };
  }

  async mkdir(resource: vscode.Uri): Promise<void> {
    const rel = uriToRelPath(resource);
    if (!rel) return;
    await this.workspace.mkdir(rel);
    this.changeEmitter.fire([{ resource, type: FileChangeType.ADDED }]);
  }

  async readdir(resource: vscode.Uri): Promise<[string, FileType][]> {
    const rel = uriToRelPath(resource);
    if (rel === null) {
      throw FileSystemProviderError.create(
        `Path outside /work: ${resource.path}`,
        FileSystemProviderErrorCode.FileNotFound
      );
    }
    const memPath = rel ? `/${rel}` : "/";
    if (!this.workspace.fs.exists(memPath)) {
      throw FileSystemProviderError.create(
        `Directory not found: ${resource.path}`,
        FileSystemProviderErrorCode.FileNotFound
      );
    }
    return this.workspace.fs.readdir(memPath).map((entry) => [
      entry.name,
      entry.type === "dir" ? FileType.Directory : FileType.File,
    ]);
  }

  async readFile(resource: vscode.Uri): Promise<Uint8Array> {
    const rel = uriToRelPath(resource);
    if (!rel || !this.workspace.exists(rel)) {
      throw FileSystemProviderError.create(
        `File not found: ${resource.path}`,
        FileSystemProviderErrorCode.FileNotFound
      );
    }
    return this.workspace.readFileBytes(rel);
  }

  async writeFile(
    resource: vscode.Uri,
    content: Uint8Array,
    _opts: IFileWriteOptions
  ): Promise<void> {
    const rel = uriToRelPath(resource);
    if (!rel) {
      throw FileSystemProviderError.create(
        `Cannot write outside /work: ${resource.path}`,
        FileSystemProviderErrorCode.NoPermissions
      );
    }
    const existed = this.workspace.exists(rel);
    await this.workspace.writeFile(rel, content);
    this.changeEmitter.fire([
      {
        resource,
        type: existed ? FileChangeType.UPDATED : FileChangeType.ADDED,
      },
    ]);
  }

  async delete(resource: vscode.Uri, _opts: IFileDeleteOptions): Promise<void> {
    const rel = uriToRelPath(resource);
    if (!rel) return;
    await this.workspace.deletePath(rel);
    this.changeEmitter.fire([{ resource, type: FileChangeType.DELETED }]);
  }

  async rename(
    from: vscode.Uri,
    to: vscode.Uri,
    _opts: IFileOverwriteOptions
  ): Promise<void> {
    const fromRel = uriToRelPath(from);
    const toRel = uriToRelPath(to);
    if (!fromRel || !toRel) {
      throw FileSystemProviderError.create(
        "Cannot rename outside /work",
        FileSystemProviderErrorCode.NoPermissions
      );
    }
    const bytes = this.workspace.readFileBytes(fromRel);
    await this.workspace.writeFile(toRel, bytes);
    await this.workspace.deletePath(fromRel);
    this.changeEmitter.fire([
      { resource: from, type: FileChangeType.DELETED },
      { resource: to, type: FileChangeType.ADDED },
    ]);
  }
}
