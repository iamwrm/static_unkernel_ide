import React, { useRef } from "react";
import {
  CheckCircle2,
  Download,
  HardDrive,
  Loader2,
  Package,
  Trash2,
  Unplug,
  Upload,
  X,
} from "lucide-react";
import type { ModuleState } from "../runtime/module-manager";

interface ModuleDrawerProps {
  open: boolean;
  modules: ModuleState[];
  vmReady: boolean;
  proxyUrl: string;
  onClose: () => void;
  onLoadModule: (id: string) => void;
  onUnloadModule: (id: string) => void;
  onImportLocal: (id: string, file: File) => void;
  onClearCache: (id: string) => void;
  onOpenSettings: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export const ModuleDrawer: React.FC<ModuleDrawerProps> = ({
  open,
  modules,
  vmReady,
  proxyUrl,
  onClose,
  onLoadModule,
  onUnloadModule,
  onImportLocal,
  onClearCache,
  onOpenSettings,
}) => {
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  if (!open) return null;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div className="drawer-title">
            <Package size={16} />
            <span>Toolchain Modules (.img Hot-Mount)</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="drawer-body">
          <div className="info-banner">
            <strong>Read-only ext4 images</strong> are cached in OPFS and mounted
            directly into Linux via <code>loop</code> / <code>overlayfs</code>{" "}
            with zero extraction overhead.
            {!proxyUrl && (
              <div style={{ marginTop: 6 }}>
                Downloading from GitHub Releases?{" "}
                <button className="link-btn" onClick={onOpenSettings}>
                  Configure a CORS Proxy
                </button>{" "}
                or import a local <code>.img</code> file below.
              </div>
            )}
          </div>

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
                      <span>{mod.entry.mountType === "overlay" ? "OverlayFS" : "Standalone"}</span>{" "}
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

                    {isCached && !isMounted && (
                      <button
                        className="btn btn-sm"
                        disabled={busy}
                        title="Remove from OPFS cache"
                        onClick={() => onClearCache(mod.entry.id)}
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
                        disabled={busy || !vmReady}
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
