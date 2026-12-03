import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CloudDownload,
  CloudUpload,
  Settings,
  X,
} from "lucide-react";
import type { GitHubSyncConfig, SyncStatus } from "../sync/github-sync";

interface SyncSettingsModalProps {
  open: boolean;
  config: GitHubSyncConfig;
  syncStatus: SyncStatus;
  memoryMiB: number;
  onClose: () => void;
  onSaveConfig: (cfg: GitHubSyncConfig, memoryMiB: number) => void;
  onPull: () => void;
  onSyncNow: (force?: boolean) => void;
}

export const SyncSettingsModal: React.FC<SyncSettingsModalProps> = ({
  open,
  config,
  syncStatus,
  memoryMiB,
  onClose,
  onSaveConfig,
  onPull,
  onSyncNow,
}) => {
  const [form, setForm] = useState<GitHubSyncConfig>(config);
  const [mem, setMem] = useState<number>(memoryMiB);

  useEffect(() => {
    if (open) {
      setForm(config);
      setMem(memoryMiB);
    }
  }, [open, config, memoryMiB]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveConfig(form, mem);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <Settings size={16} />
            <span>GitHub Sync, CORS Proxy &amp; VM Settings</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form className="modal-body" onSubmit={handleSubmit}>
          {syncStatus.conflict && (
            <div className="conflict-box">
              <div className="conflict-title">
                <AlertTriangle size={15} />
                <span>Remote Branch Conflict Detected</span>
              </div>
              <p>
                Remote HEAD is{" "}
                <code>{syncStatus.conflict.remoteSha.slice(0, 7)}</code>, while
                your last synced commit was{" "}
                <code>{syncStatus.conflict.localBaseSha.slice(0, 7)}</code>.
                Auto-sync is paused.
              </p>
              <div className="conflict-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onPull}
                >
                  <CloudDownload size={13} />
                  Pull &amp; Overwrite Local
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => onSyncNow(true)}
                >
                  <CloudUpload size={13} />
                  Force Push Local
                </button>
              </div>
            </div>
          )}

          <div className="form-section-title">GitHub Repository Sync (Zero-Backend)</div>

          <div className="form-row">
            <label>
              Repository (<code>owner/repo</code>)
              <input
                type="text"
                value={form.ownerRepo}
                onChange={(e) =>
                  setForm({ ...form, ownerRepo: e.target.value })
                }
                placeholder="username/my-notes"
              />
            </label>
            <label style={{ maxWidth: 160 }}>
              Branch
              <input
                type="text"
                value={form.branch}
                onChange={(e) => setForm({ ...form, branch: e.target.value })}
                placeholder="main"
              />
            </label>
          </div>

          <label>
            GitHub Fine-grained PAT (single repo, Contents: Read &amp; Write — stored in IndexedDB)
            <input
              type="password"
              value={form.pat}
              onChange={(e) => setForm({ ...form, pat: e.target.value })}
              placeholder="github_pat_..."
            />
          </label>

          <div className="form-row">
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={form.autoSyncEnabled}
                onChange={(e) =>
                  setForm({ ...form, autoSyncEnabled: e.target.checked })
                }
              />
              Enable Auto-Sync
            </label>
            <label style={{ maxWidth: 140 }}>
              Debounce (sec)
              <input
                type="number"
                min={5}
                value={form.debounceSec}
                onChange={(e) =>
                  setForm({ ...form, debounceSec: Number(e.target.value) || 30 })
                }
              />
            </label>
            <label style={{ maxWidth: 140 }}>
              Interval (sec)
              <input
                type="number"
                min={30}
                value={form.intervalSec}
                onChange={(e) =>
                  setForm({ ...form, intervalSec: Number(e.target.value) || 300 })
                }
              />
            </label>
          </div>

          <div className="form-section-title">CORS / GitHub Proxy (For GitHub Pages Users)</div>
          <label>
            Image / Release CORS Proxy URL (used when downloading <code>.img</code> from GitHub Releases)
            <input
              type="url"
              value={form.imageProxyUrl}
              onChange={(e) =>
                setForm({ ...form, imageProxyUrl: e.target.value })
              }
              placeholder="https://your-worker.workers.dev/?url="
            />
          </label>
          <label>
            GitHub API Proxy URL (optional; leave blank to call <code>https://api.github.com</code> directly)
            <input
              type="url"
              value={form.apiProxyUrl}
              onChange={(e) =>
                setForm({ ...form, apiProxyUrl: e.target.value })
              }
              placeholder="https://your-worker.workers.dev"
            />
          </label>

          <div className="form-section-title">VM Runtime (unkernel)</div>
          <label style={{ maxWidth: 240 }}>
            Guest Memory (MiB — use 2048 MiB for Lean 4)
            <select
              value={mem}
              onChange={(e) => setMem(Number(e.target.value))}
            >
              <option value={512}>512 MiB</option>
              <option value={1024}>1024 MiB (Default)</option>
              <option value={2048}>2048 MiB (Recommended for Lean 4)</option>
            </select>
          </label>

          <div className="modal-footer">
            <div className="modal-footer-left">
              <button
                type="button"
                className="btn btn-sm"
                onClick={onPull}
                disabled={!form.ownerRepo || !form.pat}
              >
                <CloudDownload size={13} />
                Initial Pull
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onSyncNow(false)}
                disabled={!form.ownerRepo || !form.pat}
              >
                <CloudUpload size={13} />
                Sync Now
              </button>
            </div>
            <div className="modal-footer-right">
              <button type="button" className="btn btn-sm" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                Save Settings
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
