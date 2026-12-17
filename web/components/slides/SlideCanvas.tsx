'use client';

// Vẽ MỘT slide bằng DOM (div tuyệt đối theo EMU → px). Dùng chung cho slide lớn
// đang sửa, thumbnail bên trái, Slide Sorter, trình chiếu và ô xem trước layout.
//
// Slide được dựng ở kích thước "tự nhiên" (EMU / 9525 = px ở 96 dpi, vd 1280×720
// cho 16:9) rồi scale bằng transform: chữ, viền, khoảng cách co giãn đúng tỉ lệ
// như PowerPoint, và mọi chỗ dùng chung một phép tính.
//
// Sửa chữ: shape đang sửa được thay bằng một khối contentEditable cùng kiểu
// chữ. Khi rời (blur / Esc) đọc lại các đoạn: mỗi khối <div> là một đoạn, <br>
// trong đoạn là ngắt dòng ('\v'). Định dạng từng phần chữ không được giữ ở đây
// — định dạng áp cho cả shape qua ribbon.

import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { EMU_PER_PX, type ParaView, type RunView, type ShapeView, type SlideView } from '@/lib/pptx';

const PT = 96 / 72;

const fontStack = (f?: string) => (f ? `"${f}", "Segoe UI", Arial, sans-serif` : '"Segoe UI", Arial, sans-serif');

function runStyle(r: RunView): CSSProperties {
  return {
    fontSize: r.sz * PT,
    fontWeight: r.b ? 700 : undefined,
    fontStyle: r.i ? 'italic' : undefined,
    textDecoration: [r.u ? 'underline' : '', r.st ? 'line-through' : ''].filter(Boolean).join(' ') || undefined,
    color: r.color,
    fontFamily: fontStack(r.font),
  };
}

const ALIGN: Record<ParaView['align'], CSSProperties['textAlign']> = { l: 'left', ctr: 'center', r: 'right', just: 'justify' };

const hasText = (p: ParaView) => p.runs.some((r) => r.t.trim() && r.t !== '\v');

function paraStyle(p: ParaView): CSSProperties {
  const first = p.runs[0];
  const bullet = !!p.bullet && hasText(p);
  return {
    textAlign: ALIGN[p.align],
    paddingLeft: p.lvl * 40 + (bullet ? 28 : 0),
    textIndent: bullet ? -28 : 0,
    fontSize: (first?.sz ?? p.endSz) * PT,
    color: first?.color ?? p.end?.color,
    fontWeight: !first && p.end?.b ? 700 : undefined,
    fontStyle: !first && p.end?.i ? 'italic' : undefined,
    fontFamily: fontStack(first?.font ?? p.end?.font),
    minHeight: `${p.endSz * PT * 1.1}px`,
  };
}

/** Text body: paragraphs with runs, '\v' as line breaks. */
function Paras({ paras }: { paras: ParaView[] }) {
  return (
    <>
      {paras.map((p, i) => (
        <div key={i} className="pp-para" style={paraStyle(p)}>
          {p.bullet && hasText(p) && <span className="pp-bullet" contentEditable={false} style={{ width: 28 }}>{p.bullet === '1.' ? `${i + 1}.` : p.bullet}</span>}
          {p.runs.length === 0 ? '\u200b' : p.runs.map((r, j) => (r.t === '\v'
            ? <br key={j} />
            : <span key={j} style={runStyle(r)}>{r.t.split('\v').flatMap((piece, k) => (k ? [<br key={k} />, piece] : [piece]))}</span>))}
        </div>
      ))}
    </>
  );
}

const isEmpty = (s: ShapeView) => !s.paras || s.paras.every((p) => p.runs.every((r) => !r.t.trim()));

function shapeBox(s: ShapeView): CSSProperties {
  const transforms = [
    s.rot ? `rotate(${s.rot}deg)` : '',
    s.flipH ? 'scaleX(-1)' : '',
    s.flipV ? 'scaleY(-1)' : '',
  ].filter(Boolean).join(' ');
  return {
    left: s.x / EMU_PER_PX, top: s.y / EMU_PER_PX, width: Math.max(1, s.w / EMU_PER_PX), height: Math.max(1, s.h / EMU_PER_PX),
    transform: transforms || undefined,
  };
}

function geomStyle(s: ShapeView): CSSProperties {
  const st: CSSProperties = { background: s.fill };
  if (s.line) st.border = `${s.line.w}px solid ${s.line.color}`;
  switch (s.geom) {
    case 'ellipse': case 'flowChartConnector': st.borderRadius = '50%'; break;
    case 'roundRect': case 'flowChartAlternateProcess': st.borderRadius = Math.min(s.w, s.h) / EMU_PER_PX * 0.16; break;
    case 'snipRoundRect': case 'round2SameRect': st.borderRadius = Math.min(s.w, s.h) / EMU_PER_PX * 0.16; break;
    case 'triangle': st.clipPath = 'polygon(50% 0, 100% 100%, 0 100%)'; break;
    case 'rtTriangle': st.clipPath = 'polygon(0 0, 100% 100%, 0 100%)'; break;
    case 'diamond': case 'flowChartDecision': st.clipPath = 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)'; break;
    case 'parallelogram': st.clipPath = 'polygon(25% 0, 100% 0, 75% 100%, 0 100%)'; break;
    case 'hexagon': st.clipPath = 'polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)'; break;
    case 'rightArrow': st.clipPath = 'polygon(0 25%, 65% 25%, 65% 0, 100% 50%, 65% 100%, 65% 75%, 0 75%)'; break;
    case 'leftArrow': st.clipPath = 'polygon(100% 25%, 35% 25%, 35% 0, 0 50%, 35% 100%, 35% 75%, 100% 75%)'; break;
    case 'chevron': st.clipPath = 'polygon(0 0, 75% 0, 100% 50%, 75% 100%, 0 100%, 25% 50%)'; break;
    case 'homePlate': st.clipPath = 'polygon(0 0, 80% 0, 100% 50%, 80% 100%, 0 100%)'; break;
    default: break;
  }
  if (st.clipPath && s.line && !s.fill) st.background = s.line.color; // clip-path cắt mất viền: tô bằng màu viền
  return st;
}

const LINE_GEOMS = new Set(['line', 'straightConnector1', 'bentConnector2', 'bentConnector3', 'curvedConnector3']);

export interface EditHooks {
  selectedKey: string | null;
  editingKey: string | null;
  onSelect: (key: string | null) => void;
  onStartEdit: (key: string) => void;
  /** Paragraph texts after editing; '\v' = line break. */
  onCommit: (key: string, texts: string[]) => void;
  onEndEdit: () => void;
}

/** Read paragraphs back from the contentEditable DOM. */
function readEditable(root: HTMLElement): string[] {
  const paras: string[] = [];
  let cur: string | null = null;
  const flush = () => { if (cur !== null) paras.push(cur); cur = null; };
  const inline = (n: Node, out: { s: string }) => {
    if (n.nodeType === 3) out.s += (n.textContent ?? '').replace(/\u200b/g, '').replace(/\n/g, ' ');
    else if (n.nodeName === 'BR') out.s += '\v';
    else if ((n as HTMLElement).classList?.contains('pp-bullet')) { /* bullet glyph, not text */ }
    else n.childNodes.forEach((c) => inline(c, out));
  };
  root.childNodes.forEach((n) => {
    const block = n.nodeType === 1 && ['DIV', 'P'].includes(n.nodeName);
    if (block) {
      flush();
      const out = { s: '' };
      n.childNodes.forEach((c) => inline(c, out));
      paras.push(out.s.replace(/\v$/, '')); // trailing <br> of an empty/last line is the browser's placeholder
    } else {
      const out = { s: cur ?? '' };
      inline(n, out);
      cur = out.s;
    }
  });
  flush();
  return paras.length ? paras : [''];
}

function TextEditor({ shape, hooks }: { shape: ShapeView; hooks: EditHooks }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (sel) {
      // Con trỏ vào CUỐI đoạn cuối (trong khối <div> của đoạn), không phải sau nó: gõ chữ /
      // Enter khi đó mới nằm trong cấu trúc đoạn mà readEditable hiểu.
      const paras = el.querySelectorAll<HTMLElement>('.pp-para');
      const last = paras[paras.length - 1] ?? el;
      const r = document.createRange();
      r.selectNodeContents(last);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }, []);
  /** Chữ mới nhất (cập nhật theo từng phím) — để còn ghi lại được khi ô bị gỡ mà không có blur. */
  const latest = useRef<string[] | null>(null);
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const commit = () => {
    if (done.current || !ref.current) return;
    done.current = true;
    hooks.onCommit(shape.key, readEditable(ref.current));
    hooks.onEndEdit();
  };
  // Bấm ra nền / đổi slide gỡ ô này khỏi DOM — Chrome không bắn blur khi gỡ phần tử đang focus.
  useEffect(() => () => {
    if (!done.current && latest.current) { done.current = true; hooksRef.current.onCommit(shape.key, latest.current); }
  }, [shape.key]);
  return (
    <div
      ref={ref}
      className="pp-text pp-editing"
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      onBlur={commit}
      onInput={(e) => { latest.current = readEditable(e.currentTarget); }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); commit(); }
        // Định dạng từng phần chữ chưa lưu được: Ctrl+B/I/U do workspace áp cho cả shape.
        if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u'].includes(e.key.toLowerCase())) e.preventDefault();
        e.stopPropagation();
      }}
      onPaste={(e) => {
        // Dán chữ thuần: HTML từ web/Word mang theo style không lưu được vào slide.
        e.preventDefault();
        const t = e.clipboardData.getData('text/plain');
        document.execCommand('insertText', false, t);
      }}
      style={textBoxStyle(shape)}
    >
      <Paras paras={shape.paras ?? []} />
    </div>
  );
}

function textBoxStyle(s: ShapeView): CSSProperties {
  const [l, t, r, b] = (s.ins ?? [91440, 45720, 91440, 45720]).map((v) => v / EMU_PER_PX);
  return {
    padding: `${t}px ${r}px ${b}px ${l}px`,
    justifyContent: s.anchor === 'ctr' ? 'center' : s.anchor === 'b' ? 'flex-end' : 'flex-start',
    whiteSpace: s.wrap === false ? 'pre' : 'pre-wrap',
    writingMode: s.vert ? 'vertical-rl' : undefined,
  };
}

function Shape({ s, hooks, showPrompts }: { s: ShapeView; hooks?: EditHooks; showPrompts: boolean }) {
  const selected = !!hooks && hooks.selectedKey === s.key && !!s.key;
  const editing = !!hooks && hooks.editingKey === s.key && !!s.key && !!s.editable;
  const box = shapeBox(s);
  const interactive = !!hooks && !s.inherited && !!s.key;

  let inner: React.ReactNode = null;
  if (s.kind === 'pic') {
    inner = s.src
      // eslint-disable-next-line @next/next/no-img-element
      ? <img src={s.src} alt="" draggable={false} className="pp-img" />
      : <div className="pp-placeholder">{s.label ?? 'Picture'}</div>;
  } else if (s.kind === 'graphic') {
    inner = <div className="pp-placeholder">{s.label} <small>(xem trong PowerPoint)</small></div>;
  } else if (s.kind === 'table' && s.table) {
    const totalW = s.table.rows[0]?.cells.reduce((a, c) => a + c.w, 0) || 1;
    inner = (
      <table className="pp-table">
        <tbody>
          {s.table.rows.map((row, i) => (
            <tr key={i} style={{ height: row.h / EMU_PER_PX }}>
              {row.cells.map((c, j) => (
                <td key={j} style={{ width: `${(c.w / totalW) * 100}%`, background: c.fill }}>{c.text}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  } else if (LINE_GEOMS.has(s.geom ?? '') && !s.paras?.length) {
    const w = s.w / EMU_PER_PX, h = s.h / EMU_PER_PX;
    inner = (
      <svg className="pp-line" width={Math.max(w, 1)} height={Math.max(h, 1)} overflow="visible">
        <line x1={0} y1={0} x2={w} y2={h} stroke={s.line?.color ?? '#000'} strokeWidth={s.line?.w ?? 1} />
      </svg>
    );
  } else {
    const empty = isEmpty(s);
    inner = (
      <>
        <div className="pp-geom" style={geomStyle(s)} />
        {editing && hooks
          ? <TextEditor shape={s} hooks={hooks} />
          : s.paras && (
            <div className="pp-text" style={textBoxStyle(s)}>
              {empty && s.prompt && showPrompts
                ? <div className="pp-prompt" style={paraStyle(s.paras[0])}>{s.prompt}</div>
                : <Paras paras={s.paras} />}
            </div>
          )}
      </>
    );
  }

  const isLine = LINE_GEOMS.has(s.geom ?? '');
  return (
    <div
      className={`pp-shape${interactive ? ' hit' : ''}${selected ? ' sel' : ''}${editing ? ' editing' : ''}${s.ph && showPrompts && isEmpty(s) && s.kind === 'text' ? ' ph-empty' : ''}`}
      style={{ ...box, ...(isLine && s.kind === 'text' && !s.paras?.length ? { pointerEvents: 'none' } : {}) }}
      title={interactive && s.lockReason ? s.lockReason : undefined}
      onMouseDown={interactive ? (e) => {
        e.stopPropagation(); // nền slide bỏ chọn khi bấm ra ngoài — bấm trong ô thì không
        if (editing) return;
        if (selected && s.editable) { e.preventDefault(); hooks!.onStartEdit(s.key); return; }
        hooks!.onSelect(s.key);
      } : undefined}
      onDoubleClick={interactive && s.editable ? (e) => { e.stopPropagation(); hooks!.onStartEdit(s.key); } : undefined}
    >
      {inner}
      {selected && !editing && <Handles />}
    </div>
  );
}

/** 8 tay nắm quanh ô đang chọn, như PowerPoint (chỉ để nhìn — chưa kéo đổi kích thước). */
function Handles() {
  return (
    <>
      {['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => <span key={d} className={`pp-h ${d}`} />)}
    </>
  );
}

export interface SlideCanvasProps {
  slide: SlideView;
  /** Slide size in EMU. */
  w: number; h: number;
  /** Rendered width in CSS px. */
  width: number;
  hooks?: EditHooks;
  /** Show "Click to add title" in empty placeholders (editor only, not slide show / thumbnails). */
  showPrompts?: boolean;
  className?: string;
}

function SlideCanvasImpl({ slide, w, h, width, hooks, showPrompts = false, className }: SlideCanvasProps) {
  const nw = w / EMU_PER_PX, nh = h / EMU_PER_PX;
  const scale = width / nw;
  const bg: CSSProperties = slide.bg?.img
    ? { backgroundImage: `url(${slide.bg.img})`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : { background: slide.bg?.color ?? '#fff' };
  return (
    <div className={`pp-slide-outer${className ? ` ${className}` : ''}`} style={{ width, height: nh * scale }}
      onMouseDown={hooks ? () => hooks.onSelect(null) : undefined}>
      <div className="pp-slide" style={{ width: nw, height: nh, transform: `scale(${scale})`, ['--pp-inv' as string]: 1 / scale, ...bg }}>
        {slide.shapes.map((s, i) => <Shape key={`${s.key || 'i'}-${i}`} s={s} hooks={hooks} showPrompts={showPrompts} />)}
      </div>
    </div>
  );
}

export const SlideCanvas = memo(SlideCanvasImpl);

/** Width that fits a slide of ratio w:h inside a box. */
export function fitWidth(boxW: number, boxH: number, w: number, h: number): number {
  return Math.max(40, Math.floor(Math.min(boxW, boxH * (w / h))));
}

/** Observe an element's content size. Callback ref: follows the element even when it is re-mounted
 *  (Normal ↔ Slide Sorter swaps the stage out). */
export function useBoxSize<T extends HTMLElement>(): [(el: T | null) => void, { w: number; h: number }] {
  const [el, setEl] = useState<T | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [el]);
  return [setEl, size];
}
