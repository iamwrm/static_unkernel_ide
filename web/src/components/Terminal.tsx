import React, { useEffect, useImperativeHandle, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { Pty } from "unkernel";
import type { UnkernelRuntime, VmStatus } from "../runtime/vm";
import { RotateCcw, Terminal as TerminalIcon } from "lucide-react";

export interface TerminalHandle {
  sendCommand: (cmd: string) => void;
  focus: () => void;
}

interface TerminalProps {
  runtime: UnkernelRuntime;
  vmStatus: VmStatus;
  onRestart: () => void;
}

export const Terminal = React.forwardRef<TerminalHandle, TerminalProps>(
  ({ runtime, vmStatus, onRestart }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const xtermRef = useRef<XTerm | null>(null);
    const fitRef = useRef<FitAddon | null>(null);
    const ptyRef = useRef<Pty | null>(null);

    useImperativeHandle(ref, () => ({
      sendCommand(cmd: string) {
        if (ptyRef.current) {
          void ptyRef.current.write(`${cmd}\n`);
        } else {
          const k = runtime.getKernel();
          if (k) k.write(`${cmd}\n`);
        }
        xtermRef.current?.focus();
      },
      focus() {
        xtermRef.current?.focus();
      },
    }));

    // Initialize xterm.js once
    useEffect(() => {
      if (!containerRef.current) return;

      const term = new XTerm({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
        theme: {
          background: "#0d1117",
          foreground: "#e6edf3",
          cursor: "#58a6ff",
          selectionBackground: "rgba(56, 139, 253, 0.35)",
        },
        scrollback: 5000,
      });

      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(containerRef.current);
      fit.fit();

      term.writeln(
        "\x1b[1;36mStatic Unkernel IDE\x1b[0m — Offline aarch64 Linux in WebAssembly (net=0)"
      );

      const onDataDisp = term.onData((data) => {
        if (ptyRef.current) {
          void ptyRef.current.write(data);
        } else {
          const k = runtime.getKernel();
          if (k) k.write(data);
        }
      });

      const ro = new ResizeObserver(() => {
        try {
          fit.fit();
          const cols = term.cols || 80;
          const rows = term.rows || 24;
          if (ptyRef.current) {
            ptyRef.current.resize(cols, rows);
          } else {
            runtime.getKernel()?.resize(cols, rows);
          }
        } catch {
          // ignore resize race
        }
      });
      ro.observe(containerRef.current);

      xtermRef.current = term;
      fitRef.current = fit;

      return () => {
        ro.disconnect();
        onDataDisp.dispose();
        term.dispose();
        xtermRef.current = null;
        fitRef.current = null;
      };
    }, [runtime]);

    // Attach PTY whenever kernel becomes ready
    useEffect(() => {
      if (vmStatus.state !== "ready") return;
      const term = xtermRef.current;
      if (!term) return;

      let cancelled = false;
      const decoder = new TextDecoder();

      (async () => {
        try {
          fitRef.current?.fit();
          const cols = term.cols || 80;
          const rows = term.rows || 24;
          const pty = await runtime.spawnShell(cols, rows);
          if (cancelled) {
            await pty.close().catch(() => {});
            return;
          }
          ptyRef.current = pty;

          const reader = pty.output.getReader();
          while (!cancelled) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              term.write(decoder.decode(value, { stream: true }));
            }
          }
        } catch (err) {
          if (!cancelled) {
            const msg = err instanceof Error ? err.message : String(err);
            term.writeln(`\r\n\x1b[33m[pty fallback] ${msg}\x1b[0m`);
            const k = runtime.getKernel();
            if (k) {
              k.onOutput((bytes) => {
                term.write(decoder.decode(bytes, { stream: true }));
              });
            }
          }
        }
      })();

      return () => {
        cancelled = true;
        if (ptyRef.current) {
          const old = ptyRef.current;
          ptyRef.current = null;
          void old.close().catch(() => {});
        }
      };
    }, [vmStatus.state, runtime]);

    return (
      <section className="terminal-pane">
        <div className="pane-header">
          <div className="terminal-title">
            <TerminalIcon size={14} />
            <span>Linux Terminal (unkernel PTY)</span>
            <span className={`pill ${vmStatus.state === "ready" ? "ok" : "warn"}`}>
              {vmStatus.state === "ready"
                ? `Ready in ${vmStatus.bootMs ?? "?"}ms · ${vmStatus.cpus} CPU · ${vmStatus.memoryMiB} MiB`
                : vmStatus.stage}
            </span>
          </div>
          <div className="pane-actions">
            <button
              className="btn btn-sm"
              onClick={onRestart}
              title="Reboot Linux VM"
            >
              <RotateCcw size={13} />
              Reboot VM
            </button>
          </div>
        </div>
        <div className="terminal-container" ref={containerRef} />
      </section>
    );
  }
);

Terminal.displayName = "Terminal";
