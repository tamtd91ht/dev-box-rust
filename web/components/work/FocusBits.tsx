'use client';

// Mảnh UI dùng chung cho Nhiệm vụ trọng tâm (thẻ Kanban, bảng, hộp sửa):
//   · ColorPicker  — chấm màu, bấm mở bảng 12 màu (+ "không màu").
//   · StatusPicker — nhãn trạng thái có màu, bấm mở menu 4 trạng thái.
//   · SubBar       — thanh tiến độ chia đoạn theo trạng thái việc con.
//   · SubList      — danh sách việc con đổi trạng thái / thêm nhanh ngay trên thẻ.
// Popover RENDER QUA PORTAL ra <body>, `position: fixed` theo toạ độ nút bấm. Không
// được để nó nằm trong cây DOM của hộp sửa / thẻ: `.modal` có backdrop-filter và thẻ
// có transform lúc hover — cả hai biến tổ tiên thành "containing block" của fixed,
// popover bị dời lệch rồi bị overflow của hộp / cột Kanban cắt mất (bấm chấm màu
// "không có gì xảy ra"). Sự kiện React vẫn nổi qua portal về cây cha, nên Pop tự
// chặn click/mousedown để không mở hộp sửa hay đóng modal.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  FOCUS_COLORS, FOCUS_COLOR_KEYS, FOCUS_STATUSES, subProgress,
  type FocusColor, type FocusStatus, type FocusSub,
} from '@/lib/workFocusCore';

export const STATUS_META: Record<FocusStatus, { label: string; icon: string }> = {
  todo: { label: 'Chưa làm', icon: '○' },
  doing: { label: 'Đang làm', icon: '◐' },
  done: { label: 'Hoàn thành', icon: '✓' },
  dropped: { label: 'Đã bỏ', icon: '✕' },
};

/** Mã hex của một khoá màu; '' → `fallback` (màu cha / accent của theme). */
export const colorHex = (c: FocusColor, fallback = 'var(--accent)'): string => (c ? FOCUS_COLORS[c].hex : fallback);

/** Style gắn biến CSS `--fc-c` để CSS tô viền / nền nhạt theo màu. */
export const colorVar = (hex: string): CSSProperties => ({ ['--fc-c' as string]: hex } as CSSProperties);

// ── Popover ─────────────────────────────────────────────────────────────────

function Pop({ anchor, onClose, children }: { anchor: HTMLElement; onClose: () => void; children: ReactNode }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const el = ref.current;
    const w = el?.offsetWidth ?? 180; const h = el?.offsetHeight ?? 120;
    let top = r.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    const left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
    setPos({ left, top });
  }, [anchor]);

  useEffect(() => {
    // onClose đọc qua ref: hàm cha tạo mới mỗi lần render, gắn trực tiếp vào deps là
    // gỡ/gắn listener liên tục.
    const close = () => closeRef.current();
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) close();
    };
    // Esc chỉ đóng popover, không đóng luôn hộp sửa phía sau.
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } };
    const scroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', close);
    };
  }, [anchor]);

  return createPortal(
    <div ref={ref} className="fc-pop" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}
      onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      {children}
    </div>,
    document.body,
  );
}

// ── Chọn màu ────────────────────────────────────────────────────────────────

export function ColorPicker({ value, onChange, inheritHex, inheritLabel = 'Không màu', size = 'md', variant = 'dot', heading = 'Chọn màu', title }: {
  value: FocusColor;
  onChange: (c: FocusColor) => void;
  /** Màu hiển thị khi value = '' (vd màu nhiệm vụ cha). */
  inheritHex?: string;
  inheritLabel?: string;
  size?: 'sm' | 'md';
  /** 'dot' = chấm tròn nhỏ (thẻ, bảng); 'chip' = nút ô màu + ▾ (hộp sửa). */
  variant?: 'dot' | 'chip';
  heading?: string;
  title?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const shown = value ? FOCUS_COLORS[value].hex : inheritHex;
  const name = value ? FOCUS_COLORS[value].label : inheritLabel;
  const pick = (c: FocusColor) => { onChange(c); setAnchor(null); };
  return (
    <>
      <button type="button"
        className={variant === 'chip' ? `fc-color-chip${value ? '' : ' inherit'}${anchor ? ' open' : ''}` : `fc-dot-btn dot-${size}${value ? '' : ' inherit'}`}
        style={shown ? colorVar(shown) : undefined}
        title={title ?? `Màu: ${name} — bấm để đổi`}
        aria-label={`Màu: ${name}`} aria-haspopup="dialog" aria-expanded={!!anchor}
        draggable={false}
        onClick={(e) => { e.stopPropagation(); setAnchor(anchor ? null : e.currentTarget); }}
        onMouseDown={(e) => e.stopPropagation()}>
        {variant === 'chip' && <><i aria-hidden /><span aria-hidden>▾</span></>}
      </button>
      {anchor && (
        <Pop anchor={anchor} onClose={() => setAnchor(null)}>
          <div className="fc-cpop">
            <div className="fc-cpop-head">{heading}<span className="fc-cpop-cur">{name}</span></div>
            <div className="fc-swatches">
              {FOCUS_COLOR_KEYS.map((k) => (
                <button key={k} type="button" className={`fc-swatch${value === k ? ' on' : ''}`} title={FOCUS_COLORS[k].label}
                  aria-label={FOCUS_COLORS[k].label} aria-pressed={value === k}
                  style={colorVar(FOCUS_COLORS[k].hex)} onClick={() => pick(k)}>{value === k ? '✓' : ''}</button>
              ))}
            </div>
            <button type="button" className={`fc-cpop-inherit${value === '' ? ' on' : ''}`} onClick={() => pick('')}
              style={inheritHex ? colorVar(inheritHex) : undefined}>
              <i aria-hidden />{inheritLabel}{value === '' && <b aria-hidden>✓</b>}
            </button>
          </div>
        </Pop>
      )}
    </>
  );
}

/** Hàng ô màu bày sẵn (dùng trong hộp sửa nhiệm vụ — chọn một cú bấm). */
export function ColorRow({ value, onChange }: { value: FocusColor; onChange: (c: FocusColor) => void }) {
  return (
    <div className="fc-swatches row" role="radiogroup" aria-label="Màu nhiệm vụ">
      <button type="button" role="radio" aria-checked={value === ''} className={`fc-swatch none${value === '' ? ' on' : ''}`}
        title="Mặc định (màu theme)" onClick={() => onChange('')} />
      {FOCUS_COLOR_KEYS.map((k) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={`fc-swatch${value === k ? ' on' : ''}`}
          title={FOCUS_COLORS[k].label} style={colorVar(FOCUS_COLORS[k].hex)} onClick={() => onChange(k)}>{value === k ? '✓' : ''}</button>
      ))}
    </div>
  );
}

// ── Chọn trạng thái ─────────────────────────────────────────────────────────

export function StatusPicker({ value, onChange, compact = false, disabled = false }: {
  value: FocusStatus;
  onChange: (s: FocusStatus) => void;
  /** Chỉ hiện icon tròn (dùng trên thẻ) thay vì icon + chữ. */
  compact?: boolean;
  disabled?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button type="button" disabled={disabled}
        className={`fc-st ${compact ? 'compact ' : ''}st-${value}`}
        title={`${STATUS_META[value].label} — bấm để đổi trạng thái`}
        onClick={(e) => { e.stopPropagation(); setAnchor(anchor ? null : e.currentTarget); }}
        onMouseDown={(e) => e.stopPropagation()}>
        <i aria-hidden>{STATUS_META[value].icon}</i>{!compact && <span>{STATUS_META[value].label}</span>}
      </button>
      {anchor && (
        <Pop anchor={anchor} onClose={() => setAnchor(null)}>
          <div className="fc-menu" role="menu">
            {FOCUS_STATUSES.map((s) => (
              <button key={s} type="button" role="menuitemradio" aria-checked={s === value}
                className={`fc-menu-it st-${s}${s === value ? ' on' : ''}`}
                onClick={() => { onChange(s); setAnchor(null); }}>
                <i className={`fc-st compact st-${s}`} aria-hidden>{STATUS_META[s].icon}</i>
                {STATUS_META[s].label}
              </button>
            ))}
          </div>
        </Pop>
      )}
    </>
  );
}

// ── Thanh tiến độ chia đoạn ─────────────────────────────────────────────────

export function SubBar({ subs, className = '' }: { subs: FocusSub[]; className?: string }) {
  const p = subProgress(subs);
  if (!p.total) return null;
  const w = (n: number) => `${(n / p.total) * 100}%`;
  return (
    <div className={`fc-seg ${className}`} title={`${p.done} xong · ${p.doing} đang làm · ${p.todo} chưa làm${p.dropped ? ` · ${p.dropped} đã bỏ` : ''}`}>
      <i className="s-done" style={{ width: w(p.done) }} />
      <i className="s-doing" style={{ width: w(p.doing) }} />
    </div>
  );
}

// ── Danh sách việc con trên thẻ / dòng bảng ─────────────────────────────────

const SHOW_MAX = 6;

export function SubList({ subs, parentHex, onChange, onAdd, onOpen, limit = true }: {
  subs: FocusSub[];
  parentHex: string;
  onChange: (id: string, patch: Partial<FocusSub>) => void;
  /** Có thì hiện ô "＋ Việc con" để thêm nhanh. */
  onAdd?: (text: string) => void;
  /** Bấm "+n nữa" → mở hộp sửa đầy đủ. */
  onOpen?: () => void;
  limit?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  // Việc đang mở hiện trước, việc đã bỏ xuống cuối — giữ thứ tự gốc trong cùng nhóm.
  const rank: Record<FocusStatus, number> = { doing: 0, todo: 0, done: 1, dropped: 2 };
  const ordered = subs.map((s, i) => ({ s, i })).sort((a, b) => rank[a.s.status] - rank[b.s.status] || a.i - b.i).map((x) => x.s);
  const shown = limit ? ordered.slice(0, SHOW_MAX) : ordered;

  const commit = () => {
    const t = text.trim();
    if (t && onAdd) onAdd(t);
    setText('');
  };

  return (
    <div className="fc-sublist" onClick={(e) => e.stopPropagation()}>
      {shown.map((s) => (
        <div key={s.id} className={`fc-subit st-${s.status}`} style={colorVar(colorHex(s.color, parentHex))}>
          <StatusPicker compact value={s.status} onChange={(st) => onChange(s.id, { status: st, done: st === 'done' })} />
          <span className="fc-subit-text" title={s.note || s.text}>{s.text}</span>
          {s.note && <span className="fc-subit-note" title={s.note} aria-label="Có ghi chú">≡</span>}
          <span className="fc-subit-color">
            <ColorPicker size="sm" value={s.color} inheritHex={parentHex} inheritLabel="Theo màu nhiệm vụ" heading="Màu việc con"
              onChange={(color) => onChange(s.id, { color })} />
          </span>
        </div>
      ))}
      {limit && ordered.length > SHOW_MAX && (
        <button type="button" className="fc-more" onClick={onOpen}>+{ordered.length - SHOW_MAX} việc con nữa…</button>
      )}
      {onAdd && (adding ? (
        <input className="input fc-subadd" autoFocus placeholder="Tên việc con, Enter để thêm · Esc để đóng" value={text}
          draggable={false}
          onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); commit(); }
            else if (e.key === 'Escape') { setText(''); setAdding(false); }
          }}
          onBlur={() => { commit(); setAdding(false); }} />
      ) : (
        <button type="button" className="fc-more add" onClick={() => setAdding(true)}>＋ Việc con</button>
      ))}
    </div>
  );
}
