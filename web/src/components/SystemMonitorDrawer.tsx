import React, { useEffect, useRef, useState } from "react";
import { Activity, Cpu, HardDrive, Layers, MemoryStick, X, Zap } from "lucide-react";
import type { InstanceStats } from "unkernel";
import type { UnkernelRuntime, VmStatus } from "../runtime/vm";

interface SystemMonitorDrawerProps {
  open: boolean;
  runtime: UnkernelRuntime;
  vmStatus: VmStatus;
  onClose: () => void;
}

interface GuestProcSnapshot {
  cpuPct: number;
  memTotalKb: number;
  memAvailableKb: number;
  memCachedKb: number;
  loadAvg: string;
  processes: Array<{ pid: string; mem: string; cmd: string }>;
}

interface StorageSnapshot {
  usage: number;
  quota: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

const Sparkline: React.FC<{ data: number[]; max?: number; color: string }> = ({
  data,
  max,
  color,
}) => {
  const width = 360;
  const height = 46;
  const peak = Math.max(max ?? 1, ...data, 1);
  if (data.length < 2) {
    return (
      <svg className="sparkline" viewBox={`0 0 ${width} ${height}`}>
        <line
          x1={0}
          y1={height - 2}
          x2={width}
          y2={height - 2}
          stroke={color}
          strokeOpacity={0.35}
          strokeWidth={1.5}
        />
      </svg>
    );
  }
  const step = width / Math.max(data.length - 1, 1);
  const points = data
    .map((v, i) => {
      const x = i * step;
      const y = height - 2 - (Math.min(v, peak) / peak) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const area = `0,${height} ${points} ${width},${height}`;

  return (
    <svg className="sparkline" viewBox={`0 0 ${width} ${height}`}>
      <polygon points={area} fill={color} fillOpacity={0.14} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
};

export const SystemMonitorDrawer: React.FC<SystemMonitorDrawerProps> = ({
  open,
  runtime,
  vmStatus,
  onClose,
}) => {
  const [stats, setStats] = useState<InstanceStats | null>(null);
  const [guest, setGuest] = useState<GuestProcSnapshot | null>(null);
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [switchHistory, setSwitchHistory] = useState<number[]>([]);
  const [ioRateBps, setIoRateBps] = useState<number>(0);

  const prevCpuRef = useRef<{ idle: number; total: number } | null>(null);
  const prevSwitchesRef = useRef<{ switches: number; bytes: number; ts: number } | null>(null);
  const busyProcRef = useRef(false);

  useEffect(() => {
    if (!open) return;

    const pollHostStats = () => {
      const k = runtime.getKernel();
      if (!k) {
        setStats(null);
        return;
      }
      const s = k.stats();
      setStats(s);

      const now = performance.now();
      const totalBytes =
        s.block.bytesRead +
        s.block.bytesWritten +
        (s.vsock?.bytesIn ?? 0) +
        (s.vsock?.bytesOut ?? 0);

      if (prevSwitchesRef.current) {
        const dt = Math.max(0.2, (now - prevSwitchesRef.current.ts) / 1000);
        const swRate = Math.max(0, Math.round((s.switches - prevSwitchesRef.current.switches) / dt));
        const bRate = Math.max(0, Math.round((totalBytes - prevSwitchesRef.current.bytes) / dt));
        setSwitchHistory((prev) => [...prev.slice(-39), swRate]);
        setIoRateBps(bRate);
      }
      prevSwitchesRef.current = { switches: s.switches, bytes: totalBytes, ts: now };

      if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
        void navigator.storage.estimate().then((est) => {
          setStorage({ usage: est.usage ?? 0, quota: est.quota ?? 0 });
        });
      }
    };

    const pollGuestProc = async () => {
      if (busyProcRef.current) return;
      const k = runtime.getKernel();
      if (!k) return;
      busyProcRef.current = true;
      try {
        const cmd = [
          `head -n 1 /proc/stat`,
          `echo "---MEM---"`,
          `grep -E '^(MemTotal|MemAvailable|Cached|Buffers):' /proc/meminfo`,
          `echo "---LOAD---"`,
          `cat /proc/loadavg`,
          `echo "---PS---"`,
          `ps -eo pid,rss,comm --sort=-rss 2>/dev/null | head -n 9 || ps | head -n 9`,
        ].join("; ");
        const res = await k.exec("/bin/sh", ["-c", cmd], {
          user: "root",
          timeout: 4000,
        });
        if (res.exitCode !== 0) return;

        const out = res.stdout;
        const [statPart, rest1 = ""] = out.split("---MEM---");
        const [memPart, rest2 = ""] = rest1.split("---LOAD---");
        const [loadPart, psPart = ""] = rest2.split("---PS---");

        // Parse /proc/stat cpu line
        let cpuPct = 0;
        const cpuCols = statPart
          .trim()
          .split(/\s+/)
          .slice(1)
          .map(Number)
          .filter((n) => !Number.isNaN(n));
        if (cpuCols.length >= 4) {
          const idle = cpuCols[3] + (cpuCols[4] ?? 0);
          const total = cpuCols.reduce((a, b) => a + b, 0);
          if (prevCpuRef.current) {
            const dTotal = total - prevCpuRef.current.total;
            const dIdle = idle - prevCpuRef.current.idle;
            if (dTotal > 0) {
              cpuPct = Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 100)));
            }
          }
          prevCpuRef.current = { idle, total };
        }

        // Parse /proc/meminfo
        let memTotalKb = 0;
        let memAvailableKb = 0;
        let memCachedKb = 0;
        for (const line of memPart.split(/\r?\n/)) {
          const m = /^(MemTotal|MemAvailable|Cached|Buffers):\s+(\d+)/.exec(line.trim());
          if (!m) continue;
          const val = Number(m[2]);
          if (m[1] === "MemTotal") memTotalKb = val;
          else if (m[1] === "MemAvailable") memAvailableKb = val;
          else memCachedKb += val;
        }

        const loadAvg = loadPart.trim().split(/\s+/).slice(0, 3).join(" ");

        const processes: Array<{ pid: string; mem: string; cmd: string }> = [];
        for (const line of psPart.trim().split(/\r?\n/).slice(1)) {
          const cols = line.trim().split(/\s+/);
          if (cols.length >= 3) {
            const rssKb = Number(cols[1]);
            const memStr = Number.isFinite(rssKb)
              ? `${(rssKb / 1024).toFixed(1)}M`
              : cols[1];
            processes.push({
              pid: cols[0],
              mem: memStr,
              cmd: cols.slice(2).join(" "),
            });
          }
        }

        setCpuHistory((prev) => [...prev.slice(-39), cpuPct]);
        setGuest({
          cpuPct,
          memTotalKb,
          memAvailableKb,
          memCachedKb,
          loadAvg,
          processes,
        });
      } catch {
        // Ignore transient exec errors during reboot
      } finally {
        busyProcRef.current = false;
      }
    };

    pollHostStats();
    void pollGuestProc();
    const tHost = setInterval(pollHostStats, 1000);
    const tGuest = setInterval(() => void pollGuestProc(), 1500);

    return () => {
      clearInterval(tHost);
      clearInterval(tGuest);
    };
  }, [open, runtime]);

  if (!open) return null;

  const memUsedKb = guest ? Math.max(0, guest.memTotalKb - guest.memAvailableKb) : 0;
  const memPct =
    guest && guest.memTotalKb > 0
      ? Math.round((memUsedKb / guest.memTotalKb) * 100)
      : 0;
  const storagePct =
    storage && storage.quota > 0
      ? Math.min(100, (storage.usage / storage.quota) * 100)
      : 0;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer monitor-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div className="drawer-title">
            <Activity size={16} />
            <span>System Monitor (unkernel)</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="drawer-body">
          {/* Summary KPI Strip */}
          <div className="monitor-kpi-grid">
            <div className="monitor-kpi">
              <span className="kpi-label">State</span>
              <span className="kpi-val">{vmStatus.state}</span>
            </div>
            <div className="monitor-kpi">
              <span className="kpi-label">Uptime</span>
              <span className="kpi-val">
                {stats ? formatUptime(stats.uptimeMs) : "—"}
              </span>
            </div>
            <div className="monitor-kpi">
              <span className="kpi-label">CPUs</span>
              <span className="kpi-val">{stats?.cpus ?? vmStatus.cpus}</span>
            </div>
            <div className="monitor-kpi">
              <span className="kpi-label">Transport</span>
              <span className="kpi-val">{runtime.getKernel()?.transport ?? "—"}</span>
            </div>
          </div>

          {/* CPU Usage */}
          <div className="module-card">
            <div className="module-card-top">
              <div className="module-name">
                <Cpu size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                CPU Utilization
              </div>
              <span className="pill info">
                {guest ? `${guest.cpuPct}%` : "—"} · load {guest?.loadAvg || "—"}
              </span>
            </div>
            <Sparkline data={cpuHistory} max={100} color="#4fc1ff" />
          </div>

          {/* Guest Memory */}
          <div className="module-card">
            <div className="module-card-top">
              <div className="module-name">
                <MemoryStick
                  size={13}
                  style={{ verticalAlign: "-2px", marginRight: 6 }}
                />
                Guest Memory ({vmStatus.memoryMiB} MiB allocated)
              </div>
              <span className="pill ok">{memPct}% used</span>
            </div>
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${memPct}%` }} />
            </div>
            <div className="monitor-meta-row">
              <span>Used: {formatBytes(memUsedKb * 1024)}</span>
              <span>Cache: {formatBytes((guest?.memCachedKb ?? 0) * 1024)}</span>
              <span>Avail: {formatBytes((guest?.memAvailableKb ?? 0) * 1024)}</span>
            </div>
          </div>

          {/* Scheduler & Context Switches */}
          <div className="module-card">
            <div className="module-card-top">
              <div className="module-name">
                <Layers
                  size={13}
                  style={{ verticalAlign: "-2px", marginRight: 6 }}
                />
                Kernel Scheduler (switches/s)
              </div>
              <span className="pill">
                {switchHistory.length > 0
                  ? `${switchHistory[switchHistory.length - 1]}/s`
                  : "—"}
              </span>
            </div>
            <Sparkline data={switchHistory} color="#3fb950" />
            <div className="monitor-meta-row">
              <span>Switches: {stats?.switches.toLocaleString() ?? "—"}</span>
              <span>Yields: {stats?.yields.toLocaleString() ?? "—"}</span>
              <span>Idles: {stats?.idles.toLocaleString() ?? "—"}</span>
            </div>
          </div>

          {/* kwemu JIT Tier */}
          {stats?.jit && (
            <div className="module-card">
              <div className="module-card-top">
                <div className="module-name">
                  <Zap
                    size={13}
                    style={{ verticalAlign: "-2px", marginRight: 6 }}
                  />
                  kwemu aarch64 → Wasm JIT
                </div>
                <span className={`pill ${stats.jit.enabled ? "ok" : ""}`}>
                  {stats.jit.enabled ? "JIT Active" : "Interpreter"}
                </span>
              </div>
              <div className="monitor-meta-row">
                <span>Live blocks: {stats.jit.live} (peak {stats.jit.maxLive})</span>
                <span>Compiled: {stats.jit.compiled.toLocaleString()}</span>
              </div>
              <div className="monitor-meta-row">
                <span>Compile time: {stats.jit.compileMs.toFixed(1)} ms</span>
                <span>Max pause: {stats.jit.maxCompileMs.toFixed(1)} ms</span>
              </div>
            </div>
          )}

          {/* Block I/O, 9p/Vsock & OPFS Storage */}
          <div className="module-card">
            <div className="module-card-top">
              <div className="module-name">
                <HardDrive
                  size={13}
                  style={{ verticalAlign: "-2px", marginRight: 6 }}
                />
                I/O &amp; Browser OPFS Storage
              </div>
              <span className="pill">{formatBytes(ioRateBps)}/s</span>
            </div>
            <div className="monitor-meta-row">
              <span>
                Block R/W: {formatBytes(stats?.block.bytesRead ?? 0)} /{" "}
                {formatBytes(stats?.block.bytesWritten ?? 0)}
              </span>
            </div>
            <div className="monitor-meta-row">
              <span>
                9p/Vsock In/Out: {formatBytes(stats?.vsock?.bytesIn ?? 0)} /{" "}
                {formatBytes(stats?.vsock?.bytesOut ?? 0)} ({stats?.vsock?.open ?? 0}{" "}
                open)
              </span>
            </div>
            {storage && storage.quota > 0 && (
              <>
                <div className="progress-bar" style={{ marginTop: 4 }}>
                  <div
                    className="progress-fill"
                    style={{ width: `${Math.max(1, storagePct)}%` }}
                  />
                </div>
                <div className="monitor-meta-row">
                  <span>
                    OPFS Used: {formatBytes(storage.usage)} /{" "}
                    {formatBytes(storage.quota)} ({storagePct.toFixed(1)}%)
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Top Guest Processes */}
          <div className="module-card">
            <div className="module-name">Top Guest Processes</div>
            <div className="proc-table">
              <div className="proc-row proc-head">
                <span>PID</span>
                <span>RSS</span>
                <span>COMMAND</span>
              </div>
              {guest?.processes.length ? (
                guest.processes.map((p) => (
                  <div key={`${p.pid}-${p.cmd}`} className="proc-row">
                    <span>{p.pid}</span>
                    <span>{p.mem}</span>
                    <span className="proc-cmd">{p.cmd}</span>
                  </div>
                ))
              ) : (
                <div className="proc-empty">Waiting for guest telemetry...</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
