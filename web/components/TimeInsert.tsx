'use client';

// Drawer "🕘 Chèn thời gian" cho ô query Elastic / Mongo (logic ở lib/timeInsert.ts).
//
//   · useTimeInsert()                  → { open(req), node }: mở drawer từ bất kỳ đâu
//                                         (Monaco gọi qua action trong menu chuột phải).
//   · useTextareaTimeInsert(ref, opts) → gắn vào <textarea>: chuột phải ra menu riêng
//                                         (Chèn thời gian… · Cắt · Copy · Dán · Chọn hết),
//                                         Alt+T mở thẳng drawer.
//
// Đơn vị (giây / millis) nhớ theo `scope` (connection) + field; pattern và múi
// giờ nhớ chung.

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { fmtHuman, formatWithPattern, localZone, partsInZone, zoneList, type QuickRange } from '@/lib/epoch';
import {
  PATTERN_PRESETS, QUICK_RANGES, buildInsert, caretContext, defaultEdge, defaultMode, padInsert,
  parseTimeInput, periodBounds, type TimeDialect, type TimeEdge, type TimeMode, type TimeUnit,
} from '@/lib/timeInsert';
import { readLocal, writeLocal } from '@/lib/localKeys';

const UNITS_KEY = 'timeInsert.units';
const PATTERN_KEY = 'timeInsert.pattern';
const ZONE_KEY = 'timeInsert.zone';

export interface TimeInsertRequest {
  /** Toàn bộ nội dung ô và vị trí con trỏ — để đoán field / toán tử. */
  text: string;
  caret: number;
  dialect: TimeDialect;
  /** Nhớ đơn vị theo scope + field, vd `es:<connectionId>`. */
  scope: string;
  /** Ghi chữ vào chỗ con trỏ (thay vùng đang chọn). */
  apply: (s: string) => void;
}

function readUnits(): Record<string, TimeUnit> {
  try { return JSON.parse(readLocal(UNITS_KEY) ?? '{}') as Record<string, TimeUnit>; } catch { return {}; }
}

const fieldKey = (scope: string, field: string | null) => `${scope}|${field ?? '*'}`;

function TimeInsertDrawer({ req, onClose }: { req: TimeInsertRequest; onClose: () => void }) {
  const ctx = useMemo(() => caretContext(req.text, req.caret), [req]);
  const zones = useMemo(() => {
    const local = localZone();
    return [local, ...['UTC', ...zoneList()].filter((z) => z !== local)];
  }, []);

  const [mode, setMode] = useState<TimeMode>(() => defaultMode(ctx));
  const [edge, setEdge] = useState<TimeEdge>(() => defaultEdge(ctx));
  const [unit, setUnit] = useState<TimeUnit>(() => {
    const u = readUnits();
    return u[fieldKey(req.scope, ctx.field)] ?? u[fieldKey(req.scope, null)] ?? 'ms';
  });
  const [zone, setZone] = useState(() => readLocal(ZONE_KEY) || localZone());
  const [pattern, setPattern] = useState(() => readLocal(PATTERN_KEY) || PATTERN_PRESETS[0]);
  const [quick, setQuick] = useState<QuickRange | null>(null);
  const [single, setSingle] = useState('');
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');
  const firstInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => { firstInput.current?.focus(); }, [mode]);

  const fmt = useCallback((ms: number) => formatWithPattern(partsInZone(ms, zone), pattern), [zone, pattern]);

  // Chọn gợi ý → điền luôn chữ vào ô (cho thấy và sửa tiếp được); giá trị thì lấy
  // đúng mốc của kỳ (giữ .999 ở cuối ngày dù pattern không có mili giây).
  const bounds = useMemo(() => (quick ? periodBounds(quick, zone) : null), [quick, zone]);
  useEffect(() => {
    if (!bounds) return;
    setSingle(fmt(edge === 'end' ? bounds.to : bounds.from));
    setFromText(fmt(bounds.from));
    setToText(fmt(bounds.to));
  }, [bounds, edge, fmt]);

  const singleMs = bounds ? (edge === 'end' ? bounds.to : bounds.from) : parseTimeInput(single, pattern, zone, edge);
  const fromMs = bounds ? bounds.from : parseTimeInput(fromText, pattern, zone, 'start');
  const toMs = bounds ? bounds.to : parseTimeInput(toText, pattern, zone, 'end');

  const out = buildInsert({ mode, dialect: req.dialect, unit, single: singleMs, from: fromMs, to: toMs });
  const reversed = mode === 'range' && fromMs != null && toMs != null && fromMs > toMs;

  const doInsert = () => {
    if (!out) return;
    const u = readUnits();
    u[fieldKey(req.scope, ctx.field)] = unit;
    u[fieldKey(req.scope, null)] = unit;
    writeLocal(UNITS_KEY, JSON.stringify(u));
    writeLocal(PATTERN_KEY, pattern);
    writeLocal(ZONE_KEY, zone);
    req.apply(padInsert(req.text, req.caret, out));
    onClose();
  };

  const manual = (set: (v: string) => void) => (v: string) => { setQuick(null); set(v); };

  const preview = (ms: number | null, raw: string) => {
    if (ms == null) return <span className="tins-bad">{raw.trim() ? `Không đọc được theo pattern "${pattern}"` : '—'}</span>;
    return <><code>{unit === 's' ? Math.floor(ms / 1000) : ms}</code><span className="tins-human">{fmtHuman(ms, zone)}</span></>;
  };

  return (
    // Portal vẫn nổi sự kiện React lên cây cha (ô query, modal…): chặn lại để phím / click trong drawer
    // không kích hoạt phím tắt hay đóng modal bên dưới.
    <div
      className="tins-backdrop"
      onMouseDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div
        className="tins-drawer"
        role="dialog"
        aria-label="Chèn thời gian"
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          else if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); doInsert(); }
        }}
      >
        <div className="tins-head">
          <h3>🕘 Chèn thời gian</h3>
          {ctx.field && <span className="tins-field mono">{ctx.field}{ctx.op ? ` › ${ctx.op}` : ''}</span>}
          <button className="ghost sm" style={{ marginLeft: 'auto' }} title="Đóng (Esc)" onClick={onClose}>✕</button>
        </div>

        <div className="tins-body">
          <div className="tins-row">
            <span className="tins-label">Chèn</span>
            <div className="tins-seg">
              <button className={mode === 'single' ? 'on' : ''} onClick={() => setMode('single')}>Một mốc</button>
              <button className={mode === 'range' ? 'on' : ''} onClick={() => setMode('range')}>
                Khoảng {req.dialect === 'mongo' ? '$gte–$lte' : 'gte–lte'}
              </button>
            </div>
          </div>
          <div className="tins-row">
            <span className="tins-label">Đơn vị</span>
            <div className="tins-seg">
              <button className={unit === 's' ? 'on' : ''} onClick={() => setUnit('s')}>giây (10 số)</button>
              <button className={unit === 'ms' ? 'on' : ''} onClick={() => setUnit('ms')}>millis (13 số)</button>
            </div>
          </div>
          <div className="tins-row">
            <span className="tins-label">Múi giờ</span>
            <select className="input" value={zone} onChange={(e) => setZone(e.target.value)}>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </div>

          <div className="tins-sec">Gợi ý nhanh</div>
          <div className="tins-chips">
            {QUICK_RANGES.map(([k, label]) => (
              <button key={k} className={`chip-btn${quick === k ? ' on' : ''}`} onClick={() => setQuick(quick === k ? null : k)}>
                {label}
              </button>
            ))}
          </div>
          {mode === 'single' && (
            <div className="tins-row">
              <span className="tins-label">Mốc</span>
              <div className="tins-seg">
                <button className={edge === 'start' ? 'on' : ''} onClick={() => setEdge('start')}>Đầu ngày 00:00:00</button>
                <button className={edge === 'end' ? 'on' : ''} onClick={() => setEdge('end')}>Cuối ngày 23:59:59</button>
              </div>
            </div>
          )}
          <p className="tins-hint">
            {mode === 'single'
              ? 'Kỳ nhiều ngày: đầu = 00:00 ngày đầu kỳ, cuối = 23:59:59.999 ngày cuối kỳ (tuần bắt đầu thứ Hai).'
              : 'Khoảng = trọn kỳ: từ 00:00 ngày đầu tới 23:59:59.999 ngày cuối (tuần bắt đầu thứ Hai).'}
          </p>

          <div className="tins-sec">Hoặc nhập tay</div>
          <div className="tins-row">
            <span className="tins-label">Pattern</span>
            <input className="input mono" list="tins-patterns" value={pattern} spellCheck={false}
              onChange={(e) => setPattern(e.target.value)} />
            <datalist id="tins-patterns">
              {PATTERN_PRESETS.map((p) => <option key={p} value={p} />)}
            </datalist>
          </div>
          {mode === 'single' ? (
            <>
              <div className="tins-row">
                <span className="tins-label">Thời gian</span>
                <input ref={firstInput} className="input mono" placeholder={pattern} value={single} spellCheck={false}
                  onChange={(e) => manual(setSingle)(e.target.value)} />
              </div>
              <div className="tins-prev">{preview(singleMs, single)}</div>
            </>
          ) : (
            <>
              <div className="tins-row">
                <span className="tins-label">Từ</span>
                <input ref={firstInput} className="input mono" placeholder={pattern} value={fromText} spellCheck={false}
                  onChange={(e) => manual(setFromText)(e.target.value)} />
              </div>
              <div className="tins-prev">{preview(fromMs, fromText)}</div>
              <div className="tins-row">
                <span className="tins-label">Đến</span>
                <input className="input mono" placeholder={pattern} value={toText} spellCheck={false}
                  onChange={(e) => manual(setToText)(e.target.value)} />
              </div>
              <div className="tins-prev">{preview(toMs, toText)}</div>
            </>
          )}
          <p className="tins-hint">
            Không khớp pattern vẫn đọc được 2026-11-20 10:00, 20/11/2026, ISO có offset, hoặc dán số epoch.
            Chỉ có ngày thì {mode === 'single' ? 'lấy theo ô "Mốc"' : '"Từ" = 00:00:00, "Đến" = 23:59:59.999'}.
          </p>
          {reversed && <p className="tins-bad">⚠ "Từ" đang sau "Đến".</p>}
        </div>

        <div className="tins-foot">
          <code className="tins-out">{out ?? '—'}</code>
          <div className="status-line" style={{ gap: 8 }}>
            <button className="sm" disabled={!out} onClick={doInsert}>Chèn (Enter)</button>
            <button className="ghost sm" disabled={!out} onClick={() => { if (out) void navigator.clipboard?.writeText(out); }}>⧉ Copy</button>
            <button className="ghost sm" onClick={onClose}>Huỷ</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Drawer dùng chung: `open(req)` để mở, render `node` ở đâu cũng được (portal ra body). */
export function useTimeInsert() {
  const [req, setReq] = useState<TimeInsertRequest | null>(null);
  const close = useCallback(() => setReq(null), []);
  const node = req && typeof document !== 'undefined'
    ? createPortal(<TimeInsertDrawer key={`${req.caret}:${req.text.length}`} req={req} onClose={close} />, document.body)
    : null;
  return { open: setReq, node };
}

/** Ghi chữ vào textarea như người gõ: giữ Ctrl+Z, và React (ô controlled) nhận onChange. */
function typeInto(el: HTMLTextAreaElement, start: number, end: number, s: string) {
  el.focus();
  el.setSelectionRange(start, end);
  // execCommand cũ nhưng là cách duy nhất giữ lịch sử undo của textarea.
  if (document.execCommand('insertText', false, s)) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, el.value.slice(0, start) + s + el.value.slice(end));
  el.setSelectionRange(start + s.length, start + s.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

interface MenuState { x: number; y: number; start: number; end: number }

/**
 * Gắn vào một <textarea> query: chuột phải ra menu riêng có "🕘 Chèn thời gian…",
 * Alt+T mở thẳng drawer. Render giá trị trả về ở cạnh textarea.
 */
export function useTextareaTimeInsert(ref: RefObject<HTMLTextAreaElement | null>, opts: { dialect: TimeDialect; scope: string }) {
  const { open, node } = useTimeInsert();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const openAt = useCallback((start: number, end: number) => {
    const el = ref.current;
    if (!el) return;
    open({
      text: el.value, caret: start, dialect: optsRef.current.dialect, scope: optsRef.current.scope,
      apply: (s) => typeInto(el, start, end, s),
    });
  }, [open, ref]);

  const openAtRef = useRef(openAt);
  openAtRef.current = openAt;
  // ref.current chỉ có sau commit, và textarea có thể mount/unmount theo tab → gắn lại mỗi lần nó đổi.
  const attached = useRef<{ el: HTMLTextAreaElement; off: () => void } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (attached.current?.el === el) return;
    attached.current?.off();
    attached.current = null;
    if (!el) return;
    const onMenu = (e: MouseEvent) => {
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY, start: el.selectionStart, end: el.selectionEnd });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyT') {
        e.preventDefault();
        openAtRef.current(el.selectionStart, el.selectionEnd);
      }
    };
    el.addEventListener('contextmenu', onMenu);
    el.addEventListener('keydown', onKey);
    attached.current = {
      el,
      off: () => { el.removeEventListener('contextmenu', onMenu); el.removeEventListener('keydown', onKey); },
    };
  });
  useEffect(() => () => { attached.current?.off(); attached.current = null; }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', close, { passive: true });
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', close);
    };
  }, [menu]);

  const act = (fn: (m: MenuState, ta: HTMLTextAreaElement) => void | Promise<void>) => (e: React.MouseEvent) => {
    e.preventDefault();
    const m = menu;
    const ta = ref.current;
    setMenu(null);
    if (m && ta) void fn(m, ta);
  };

  const menuNode = menu && typeof document !== 'undefined' ? createPortal(
    <div
      className="tins-menu"
      style={{ left: Math.min(menu.x, window.innerWidth - 220), top: Math.min(menu.y, window.innerHeight - 190) }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button onClick={act((m) => openAt(m.start, m.end))}>🕘 Chèn thời gian…<span>Alt+T</span></button>
      <hr />
      <button disabled={menu.start === menu.end} onClick={act(async (m, ta) => {
        await navigator.clipboard?.writeText(ta.value.slice(m.start, m.end));
        typeInto(ta, m.start, m.end, '');
      })}>Cắt<span>Ctrl+X</span></button>
      <button disabled={menu.start === menu.end} onClick={act(async (m, ta) => {
        await navigator.clipboard?.writeText(ta.value.slice(m.start, m.end));
        ta.focus();
      })}>Copy<span>Ctrl+C</span></button>
      <button onClick={act(async (m, ta) => {
        try {
          const s = await navigator.clipboard.readText();
          if (s) typeInto(ta, m.start, m.end, s);
        } catch { ta.focus(); }
      })}>Dán<span>Ctrl+V</span></button>
      <button onClick={act((_m, ta) => { ta.focus(); ta.select(); })}>Chọn hết<span>Ctrl+A</span></button>
    </div>,
    document.body,
  ) : null;

  return <>{menuNode}{node}</>;
}

/**
 * Thêm "🕘 Chèn thời gian…" vào menu chuột phải của một editor Monaco (đầu menu) +
 * phím Alt+T. `open` lấy từ useTimeInsert().
 */
export function addMonacoTimeInsert(
  editor: import('monaco-editor').editor.IStandaloneCodeEditor,
  monaco: typeof import('monaco-editor'),
  open: (req: TimeInsertRequest) => void,
  opts: () => { dialect: TimeDialect; scope: string },
) {
  editor.addAction({
    id: 'devbox-insert-time',
    label: '🕘 Chèn thời gian…',
    keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyT],
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 0,
    run: (ed) => {
      const model = ed.getModel();
      const sel = ed.getSelection();
      if (!model || !sel) return;
      const { dialect, scope } = opts();
      open({
        text: model.getValue(),
        caret: model.getOffsetAt(sel.getStartPosition()),
        dialect,
        scope,
        apply: (s) => {
          ed.focus();
          ed.executeEdits('devbox-insert-time', [{ range: sel, text: s, forceMoveMarkers: true }]);
          ed.pushUndoStop();
        },
      });
    },
  });
}
