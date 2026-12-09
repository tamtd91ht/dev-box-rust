'use client';

// Khung nổi neo vào một nút (portal ra <body> nên không bị modal / vùng cuộn cắt mất) + nút hướng dẫn dạng tooltip.
//
// HelpTip: rê chuột vào nút thì hiện, rời ra thì ẩn (đi chuột từ nút sang khung vẫn giữ — để cuộn / bôi đen chữ
// được); BẤM để ghim lại (bấm lần nữa, Esc hoặc bấm ra ngoài để đóng). Hướng dẫn không chiếm chỗ mặc định nữa.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const GAP = 6;
const MARGIN = 8;

/** Khung nổi đặt dưới (hết chỗ thì trên) `anchor`, canh trái theo nút và kéo vào trong màn hình. */
export function AnchoredPop({ anchor, open, onClose, width = 420, children, className = '', onMouseEnter, onMouseLeave, label }: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  width?: number;
  children: ReactNode;
  className?: string;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  label?: string;
}) {
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number } | null>(null);

  const place = useCallback(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(width, vw - MARGIN * 2);
    const left = Math.max(MARGIN, Math.min(r.left, vw - w - MARGIN));
    const below = vh - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const h = popRef.current?.offsetHeight ?? 0;
    if (below >= Math.min(h, 260) || below >= above) setPos({ left, top: r.bottom + GAP, maxH: below });
    else setPos({ left, top: Math.max(MARGIN, r.top - GAP - Math.min(h, above)), maxH: above });
  }, [anchor, width]);

  useLayoutEffect(() => { if (open) place(); else setPos(null); }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || anchor?.contains(t)) return;
      // Bấm trong một khung nổi khác (vd. tooltip hướng dẫn mở từ trong khung này) không tính là bấm ra ngoài.
      if (t instanceof Element && t.closest('.apop')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const onMove = () => place();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, anchor, onClose, place]);

  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={label}
      className={`apop ${className}`}
      style={{ width: Math.min(width, window.innerWidth - MARGIN * 2), left: pos?.left ?? -9999, top: pos?.top ?? -9999, maxHeight: pos ? Math.max(160, pos.maxH) : undefined }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

/**
 * Nút hướng dẫn: `label` mặc định là dấu "?" tròn. Rê chuột = xem nhanh, bấm = ghim.
 */
export default function HelpTip({ children, label, title, width = 460, className = '' }: {
  children: ReactNode;
  /** Chữ trên nút (mặc định "?"). */
  label?: ReactNode;
  /** Tiêu đề trong khung. */
  title?: string;
  width?: number;
  className?: string;
}) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const enter = () => { clear(); timer.current = setTimeout(() => setHover(true), 220); };
  const leave = () => { clear(); timer.current = setTimeout(() => setHover(false), 180); };
  useEffect(() => clear, []);
  const close = useCallback(() => { clear(); setPinned(false); setHover(false); }, []);

  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className={`htip-btn${label ? ' has-label' : ''}${pinned ? ' on' : ''} ${className}`}
        aria-label={title ?? 'Hướng dẫn'}
        aria-expanded={hover || pinned}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onClick={(e) => { e.stopPropagation(); clear(); setPinned((p) => !p); setHover(false); }}
      >
        {label ?? '?'}
      </button>
      <AnchoredPop anchor={btn} open={hover || pinned} onClose={close} width={width} className="htip-pop"
        onMouseEnter={clear} onMouseLeave={pinned ? undefined : leave} label={title}>
        {(title || pinned) && (
          <div className="htip-head">
            <b>{title}</b>
            {pinned
              ? <button type="button" className="ghost sm" onClick={close} aria-label="Đóng">✕</button>
              : <span className="htip-pinhint">bấm nút để ghim</span>}
          </div>
        )}
        <div className="htip-body">{children}</div>
      </AnchoredPop>
    </>
  );
}
