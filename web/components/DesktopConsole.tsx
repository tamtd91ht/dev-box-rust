'use client';

// In-app console for the desktop shell. The Electron main process mirrors its
// own lifecycle log + the spawned `next dev` output into a ring buffer and
// streams it over the `desktopConsole` preload bridge (electron/preload.cjs).
// This renders a toggle button (lives in the app footer) and a bottom drawer,
// hidden by default. The button is ALWAYS shown: without the Electron bridge
// (v2 Tauri shell, plain web) the drawer polls the gateway's sidecar log
// (`/__devbox/logs`) while it is open.

import { useEffect, useRef, useState } from 'react';

type LogEntry = { id: number; ts: number; source: string; line: string };

type ConsoleBridge = {
  getAll: () => Promise<LogEntry[]>;
  onLine: (cb: (entry: LogEntry) => void) => () => void;
};

declare global {
  interface Window {
    desktopConsole?: ConsoleBridge;
  }
}

const CLIENT_LIMIT = 2000;
const POLL_MS = 2000;

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export default function DesktopConsole() {
  // Bridge only exists inside Electron; detected after mount.
  const [bridge, setBridge] = useState<ConsoleBridge | null>(null);
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [pollErr, setPollErr] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  // Không có cầu: "Xoá" chỉ ẩn các dòng đã thấy (gateway vẫn giữ log của nó).
  const clearedRef = useRef<string[]>([]);

  useEffect(() => {
    const b = window.desktopConsole;
    if (!b) return;
    setBridge(b);
    let off: (() => void) | undefined;
    let dead = false;
    // History first, then live lines; dedupe by id in case a line lands both
    // in the snapshot and on the stream during the handover.
    b.getAll().then((initial) => {
      if (dead) return;
      setLogs(initial);
      off = b.onLine((entry) =>
        setLogs((prev) => {
          if (prev.length && prev[prev.length - 1].id >= entry.id) return prev;
          const next = [...prev, entry];
          return next.length > CLIENT_LIMIT ? next.slice(next.length - CLIENT_LIMIT) : next;
        }),
      );
    });
    return () => {
      dead = true;
      off?.();
    };
  }, []);

  // Không có cầu Electron: đọc log sidecar từ gateway, chỉ khi drawer đang mở.
  useEffect(() => {
    if (bridge || !open) return;
    let dead = false;
    const pull = async () => {
      try {
        const r = await fetch('/__devbox/logs', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const lines = (await r.text()).split('\n').filter((l) => l.length > 0);
        // Bỏ phần đầu trùng với lúc bấm "Xoá" (log gateway là vòng đệm, cùng thứ tự).
        const cut = clearedRef.current;
        let start = 0;
        if (cut.length) {
          const last = cut[cut.length - 1];
          const i = lines.lastIndexOf(last);
          if (i >= 0) start = i + 1;
        }
        if (dead) return;
        setPollErr('');
        const next = lines.slice(start);
        // Không có dòng mới thì giữ nguyên state — tránh render + kéo cuộn mỗi 2 giây.
        setLogs((prev) =>
          prev.length === next.length && prev[prev.length - 1]?.line === next[next.length - 1]
            ? prev
            : next.map((line, i) => ({ id: start + i, ts: 0, source: 'next', line })),
        );
      } catch (e) {
        if (!dead) setPollErr(e instanceof Error ? e.message : String(e));
      }
    };
    pull();
    const t = setInterval(pull, POLL_MS);
    return () => {
      dead = true;
      clearInterval(t);
    };
  }, [bridge, open]);

  const clear = () => {
    if (!bridge && logs.length) clearedRef.current = [logs[logs.length - 1].line];
    setLogs([]);
  };

  // Keep the view pinned to the newest line while open.
  useEffect(() => {
    if (!open) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [open, logs]);

  return (
    <>
      <button
        type="button"
        className={`console-toggle${open ? ' on' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title={bridge ? 'Log của desktop shell + next dev' : 'Log của server giao diện (Next sidecar)'}
      >
        <span aria-hidden>⌨</span> Console
      </button>

      {open && (
        <div className="console-drawer" role="log" aria-label="Desktop console">
          <div className="console-head">
            <strong>Console</strong>
            <span className="console-hint">
              {bridge ? 'shell + next dev' : 'next sidecar'} · {logs.length} dòng
              {pollErr && ` · không đọc được log (${pollErr})`}
            </span>
            <span className="console-spacer" />
            <button type="button" onClick={clear}>Xoá</button>
            <button type="button" onClick={() => setOpen(false)}>Đóng</button>
          </div>
          <div className="console-body" ref={bodyRef}>
            {logs.length === 0 ? (
              <div className="console-empty">Chưa có log nào.</div>
            ) : (
              logs.map((e) => (
                <div key={e.id} className="console-line">
                  {e.ts > 0 && <span className="console-ts">{fmtTime(e.ts)}</span>}
                  <span className={`console-src src-${e.source}`}>{e.source}</span>
                  <span className="console-msg">{e.line}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </>
  );
}
