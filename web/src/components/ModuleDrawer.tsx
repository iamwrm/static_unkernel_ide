import React, { useRef, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Download,
  Flame,
  HardDrive,
  Loader2,
  Package,
  Play,
  Save,
  Trash2,
  Unplug,
  Upload,
  X,
} from "lucide-react";
import type {
  BakeImageOptions,
  BaseImageState,
  ModuleMountType,
  ModuleState,
} from "../runtime/module-manager";

interface ModuleDrawerProps {
  open: boolean;
  baseState: BaseImageState | null;
  modules: ModuleState[];
  vmReady: boolean;
  proxyUrl: string;
  onClose: () => void;
  onDownloadBase: () => void;
  onImportLocalBase: (file: File) => void;
  onBootBase: () => void;
  onClearBase: () => void;
  onLoadModule: (id: string) => void;
  onUnloadModule: (id: string) => void;
  onImportLocal: (id: string, file: File) => void;
  onClearCache: (id: string) => void;
  onBakeModule: (opts: BakeImageOptions) => Promise<void>;
  onExportModule: (id: string) => void;
  onRemoveCustomModule: (id: string) => void;
  onOpenSettings: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export const ModuleDrawer: React.FC<ModuleDrawerProps> = ({
  open,
  baseState,
  modules,
  vmReady,
  proxyUrl,
  onClose,
  onDownloadBase,
  onImportLocalBase,
  onBootBase,
  onClearBase,
  onLoadModule,
  onUnloadModule,
  onImportLocal,
  onClearCache,
  onBakeModule,
  onExportModule,
  onRemoveCustomModule,
  onOpenSettings,
}) => {
  const baseInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const [bakeOpen, setBakeOpen] = useState(false);
  const [bakeId, setBakeId] = useState("my-tools");
  const [bakeName, setBakeName] = useState("My Custom Toolchain");
  const [bakeSourceDir, setBakeSourceDir] = useState("/work");
  const [bakeMountType, setBakeMountType] = useState<ModuleMountType>("opt");
  const [bakeMountPoint, setBakeMountPoint] = useState("/opt/my-tools");
  const [bakeVerifyCmd, setBakeVerifyCmd] = useState("");
  const [baking, setBaking] = useState(false);
  const [bakeError, setBakeError] = useState<string | null>(null);

  if (!open) return null;

  const handleBakeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBaking(true);
    setBakeError(null);
    try {
      await onBakeModule({
        id: bakeId,
        name: bakeName,
        sourceDir: bakeSourceDir,
        mountType: bakeMountType,
        mountPoint: bakeMountType === "overlay" ? "/usr" : bakeMountPoint,
        verifyCmd: bakeVerifyCmd || undefined,
      });
      setBakeOpen(false);
    } catch (err) {
      setBakeError(err instanceof Error ? err.message : String(err));
    } finally {
      setBaking(false);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div className="drawer-title">
            <Package size={16} />
            <span>Toolchain Modules (.img Hot-Mount)</span>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button
              className="btn btn-sm"
              onClick={() => setBakeOpen((v) => !v)}
              title="Pack a directory from the running Linux VM into a reusable .img"
            >
              <Flame size={13} />
              Bake .img
            </button>
            <button className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {bakeOpen && (
            <form className="module-card" onSubmit={(e) => void handleBakeSubmit(e)}>
              <div className="module-name">
                <Flame
                  size={13}
                  style={{ verticalAlign: "-2px", marginRight: 5 }}
                />
                Bake Custom .img from Linux VM
              </div>
              <p className="module-desc">
                Packs any directory inside the running VM using{" "}
                <code>mkfs.erofs</code> (zstd) or <code>mke2fs</code> into a
                reusable <code>.img</code> cached in OPFS &amp; exportable to
                disk.
              </p>

              <div className="form-row">
                <label style={{ flex: 1 }}>
                  Module ID
                  <input
                    type="text"
                    required
                    value={bakeId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setBakeId(next);
                      if (bakeMountType === "opt") {
                        setBakeMountPoint(`/opt/${next.trim() || "custom"}`);
                      }
                    }}
                    placeholder="my-tools"
                  />
                </label>
                <label style={{ flex: 1.4 }}>
                  Display Name
                  <input
                    type="text"
                    value={bakeName}
                    onChange={(e) => setBakeName(e.target.value)}
                    placeholder="My Custom Toolchain"
                  />
                </label>
              </div>

              <label>
                Source Directory in Linux VM
                <input
                  type="text"
                  required
                  value={bakeSourceDir}
                  onChange={(e) => setBakeSourceDir(e.target.value)}
                  placeholder="/opt/my-tools or /work"
                />
              </label>

              <div className="form-row">
                <label style={{ flex: 1 }}>
                  Mount Mode
                  <select
                    value={bakeMountType}
                    onChange={(e) => {
                      const t = e.target.value as ModuleMountType;
                      setBakeMountType(t);
                      setBakeMountPoint(
                        t === "overlay" ? "/usr" : `/opt/${bakeId.trim() || "custom"}`
                      );
                    }}
                  >
                    <option value="opt">Standalone (/opt/...)</option>
                    <option value="overlay">OverlayFS (/usr)</option>
                  </select>
                </label>
                <label style={{ flex: 1.2 }}>
                  Mount Point
                  <input
                    type="text"
                    required
                    value={bakeMountPoint}
                    onChange={(e) => setBakeMountPoint(e.target.value)}
                    placeholder="/opt/my-tools"
                  />
                </label>
              </div>

              <label>
                Verify Command (optional)
                <input
                  type="text"
                  value={bakeVerifyCmd}
                  onChange={(e) => setBakeVerifyCmd(e.target.value)}
                  placeholder="ls -la /opt/my-tools"
                />
              </label>

              {bakeError && <div className="module-error">{bakeError}</div>}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setBakeOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={baking || !vmReady}
                >
                  {baking ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <Flame size={12} />
                  )}
                  {baking ? "Baking..." : "Bake & Cache .img"}
                </button>
              </div>
            </form>
          )}

          <div className="info-banner">
            <strong>zstd-compressed EROFS images</strong> are cached directly in
            OPFS and decompressed on-demand by the Linux kernel (zero extraction
            overhead).
            <br />
            <strong>Step 1:</strong> Load &amp; boot <code>base.img</code>{" "}
            (Debian 13 arm64 glibc base).
            <br />
            <strong>Step 2:</strong> Hot-mount <code>gcc.img</code> or{" "}
            <code>lean4.img</code> via <code>loop</code> /{" "}
            <code>overlayfs</code>.
            {!proxyUrl && (
              <div style={{ marginTop: 6 }}>
                Downloading from GitHub Releases?{" "}
                <button className="link-btn" onClick={onOpenSettings}>
                  Configure a CORS Proxy
                </button>{" "}
                or import local <code>.img</code> files below.
              </div>
            )}
          </div>

          {baseState && (
            <div className="module-card">
              <div className="module-card-top">
                <div>
                  <div className="module-name">
                    <Cpu
                      size={13}
                      style={{ verticalAlign: "-2px", marginRight: 5 }}
                    />
                    {baseState.entry.name}
                  </div>
                  <div className="module-meta">
                    <code>base.img</code> · RootFS (<code>kwroot</code>, required
                    for GCC &amp; Lean 4)
                  </div>
                </div>
                <span
                  className={`pill ${
                    baseState.status === "booted"
                      ? "ok"
                      : baseState.status === "error"
                      ? "err"
                      : baseState.cachedBytes > 0
                      ? "info"
                      : ""
                  }`}
                >
                  {baseState.status}
                </span>
              </div>

              {baseState.status === "downloading" && (
                <div className="progress-bar">
                  <div
                    className="progress-fill"
                    style={{
                      width: `${Math.round(baseState.downloadProgress * 100)}%`,
                    }}
                  />
                </div>
              )}

              {baseState.status === "booted" && (
                <div className="module-version">
                  <CheckCircle2 size={13} />
                  <code>Debian 13 arm64 glibc active</code>
                </div>
              )}

              {baseState.error && (
                <div className="module-error">{baseState.error}</div>
              )}

              <div className="module-footer">
                <span className="module-size">
                  <HardDrive size={12} />{" "}
                  {baseState.cachedBytes > 0
                    ? `Cached: ${formatBytes(baseState.cachedBytes)}`
                    : `Size: ${formatBytes(baseState.entry.size)}`}
                </span>
                <div className="module-actions">
                  <input
                    type="file"
                    accept=".img"
                    style={{ display: "none" }}
                    ref={baseInputRef}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onImportLocalBase(f);
                      e.target.value = "";
                    }}
                  />
                  <button
                    className="btn btn-sm"
                    disabled={baseState.status === "downloading"}
                    onClick={() => baseInputRef.current?.click()}
                  >
                    <Upload size={12} />
                    Local .img
                  </button>
                  {baseState.cachedBytes > 0 && (
                    <button
                      className="btn btn-sm"
                      disabled={baseState.status === "downloading"}
                      title="Remove base.img from OPFS cache"
                      onClick={onClearBase}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                  {baseState.cachedBytes > 0 ? (
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={baseState.status === "booted"}
                      onClick={onBootBase}
                    >
                      <Play size={12} />
                      {baseState.status === "booted"
                        ? "Booted"
                        : "Boot Debian Base"}
                    </button>
                  ) : (
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={baseState.status === "downloading"}
                      onClick={onDownloadBase}
                    >
                      {baseState.status === "downloading" ? (
                        <Loader2 size={12} className="spin" />
                      ) : (
                        <Download size={12} />
                      )}
                      Download &amp; Boot
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {modules.map((mod) => {
            const busy =
              mod.status === "downloading" || mod.status === "mounting";
            const isMounted = mod.status === "mounted";
            const isCached = mod.cachedBytes > 0;

            return (
              <div key={mod.entry.id} className="module-card">
                <div className="module-card-top">
                  <div>
                    <div className="module-name">{mod.entry.name}</div>
                    <div className="module-meta">
                      <code>{mod.entry.id}.img</code> ·{" "}
                      <span>
                        {mod.entry.mountType === "overlay"
                          ? "OverlayFS"
                          : "Standalone"}
                      </span>{" "}
                      → <code>{mod.entry.mountPoint}</code>
                    </div>
                  </div>
                  <span
                    className={`pill ${
                      isMounted
                        ? "ok"
                        : mod.status === "error"
                        ? "err"
                        : isCached
                        ? "info"
                        : ""
                    }`}
                  >
                    {mod.status}
                  </span>
                </div>

                <p className="module-desc">{mod.entry.description}</p>

                {mod.status === "downloading" && (
                  <div className="progress-bar">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${Math.round(mod.downloadProgress * 100)}%`,
                      }}
                    />
                  </div>
                )}

                {mod.versionOutput && (
                  <div className="module-version">
                    <CheckCircle2 size={13} />
                    <code>{mod.versionOutput}</code>
                  </div>
                )}

                {mod.error && <div className="module-error">{mod.error}</div>}

                <div className="module-footer">
                  <span className="module-size">
                    <HardDrive size={12} />{" "}
                    {isCached
                      ? `Cached: ${formatBytes(mod.cachedBytes)}`
                      : `Size: ${formatBytes(mod.entry.size)}`}
                  </span>

                  <div className="module-actions">
                    <input
                      type="file"
                      accept=".img"
                      style={{ display: "none" }}
                      ref={(el) => {
                        fileInputRefs.current[mod.entry.id] = el;
                      }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) onImportLocal(mod.entry.id, f);
                        e.target.value = "";
                      }}
                    />
                    <button
                      className="btn btn-sm"
                      disabled={busy}
                      title="Import local .img file into OPFS cache"
                      onClick={() =>
                        fileInputRefs.current[mod.entry.id]?.click()
                      }
                    >
                      <Upload size={12} />
                      Local .img
                    </button>

                    {isCached && (
                      <button
                        className="btn btn-sm"
                        disabled={busy}
                        title={`Download ${mod.entry.id}.img to disk`}
                        onClick={() => onExportModule(mod.entry.id)}
                      >
                        <Save size={12} />
                      </button>
                    )}

                    {(isCached || mod.entry.custom) && !isMounted && (
                      <button
                        className="btn btn-sm"
                        disabled={busy}
                        title={
                          mod.entry.custom
                            ? "Delete custom module"
                            : "Remove from OPFS cache"
                        }
                        onClick={() =>
                          mod.entry.custom
                            ? onRemoveCustomModule(mod.entry.id)
                            : onClearCache(mod.entry.id)
                        }
                      >
                        <Trash2 size={12} />
                      </button>
                    )}

                    {isMounted ? (
                      <button
                        className="btn btn-sm"
                        disabled={busy || !vmReady}
                        onClick={() => onUnloadModule(mod.entry.id)}
                      >
                        <Unplug size={12} />
                        Unmount
                      </button>
                    ) : (
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={busy || !vmReady || (!isCached && !mod.entry.url)}
                        onClick={() => onLoadModule(mod.entry.id)}
                      >
                        {busy ? (
                          <Loader2 size={12} className="spin" />
                        ) : (
                          <Download size={12} />
                        )}
                        {isCached ? "Mount" : "Download & Mount"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
