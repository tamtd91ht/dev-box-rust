'use client';

// Lớp phủ của hộp thoại CHỈ phủ vùng màn đang xem (`.workspace`), không phủ cả cửa sổ: menu bên trái vẫn bấm
// được, sang menu khác rồi quay lại thì hộp thoại (và mọi thứ đang khai dở) vẫn còn nguyên — các màn được giữ
// mount khi ẩn (app/page.tsx). Cùng cách với hộp Xuất Excel (export/ExportDialog).
//
// Lớp phủ được PORTAL thẳng vào `.workspace`: nơi mở hộp thường nằm sâu trong khung có position / overflow riêng,
// để nguyên chỗ đó thì lớp phủ absolute bám vào khung con và bị cắt. Màn đang cuộn → ghim lớp phủ vào đúng khung
// nhìn và khoá cuộn màn trong lúc hộp mở. Không tìm thấy `.workspace` (cửa sổ rời…) thì phủ cả cửa sổ như modal thường.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export default function PaneOverlay({ children, onBackdropClick }: {
  children: ReactNode;
  /** Bấm ra ngoài hộp (trên lớp phủ). */
  onBackdropClick?: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const host = useMemo(() => (anchor?.closest('.workspace') as HTMLElement | null) ?? null, [anchor]);
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const ws = host;
    if (!overlayEl || !ws) return;
    const prev = ws.style.overflowY;
    const place = () => {
      overlayEl.style.top = `${ws.scrollTop}px`;
      overlayEl.style.height = `${ws.clientHeight}px`;
      overlayEl.style.bottom = 'auto';
    };
    place();
    ws.style.overflowY = 'hidden';
    const ro = new ResizeObserver(place);
    ro.observe(ws);
    return () => { ro.disconnect(); ws.style.overflowY = prev; };
  }, [overlayEl, host]);

  if (!anchor) return <span ref={setAnchor} hidden />;
  return (
    <>
      <span ref={setAnchor} hidden />
      {createPortal(
        <div className={`modal-backdrop${host ? ' pane-backdrop' : ''}`} ref={setOverlayEl}
          onClick={(e) => { if (e.target === e.currentTarget) onBackdropClick?.(); }}>
          {children}
        </div>,
        host ?? document.body,
      )}
    </>
  );
}
