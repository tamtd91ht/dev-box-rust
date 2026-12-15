'use client';

// Vẽ hộp thoại của lib/dialog.ts (confirmDialog / alertDialog / promptDialog).
// Gắn MỘT lần trong app/layout.tsx.
//
// • PORTAL ra document.body: không là con của pane nào, nên không bị kéo theo khi
//   pane bị đẩy ra -200vw (paneStyle trong app/page.tsx, useModalOverWebview).
// • useModalOverWebview + focusHost trong lúc hiện: guest <webview> vẽ ở tầng
//   native, đè lên mọi HTML — phải đẩy nó đi thì hộp thoại mới thấy và bấm được,
//   và kéo focus bàn phím về trang chính để Enter/Esc/gõ chữ ăn.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { currentDialog, finishDialog, subscribeDialogs, type DialogRequest } from '@/lib/dialog';
import { useModalOverWebview } from '@/lib/useOverWebview';

export default function DialogHost() {
  const req = useSyncExternalStore(subscribeDialogs, currentDialog, () => null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useModalOverWebview(!!req, { focusHost: true });
  if (!mounted || !req) return null;
  return createPortal(<Dialog key={req.id} req={req} />, document.body);
}

function Dialog({ req }: { req: DialogRequest }) {
  const [value, setValue] = useState(req.kind === 'prompt' ? req.defaultValue : '');
  const okRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  /** Phần tử giữ focus trước khi hỏi (ô nhập, nút…) — trả focus về đó khi đóng. */
  const prevFocus = useRef<HTMLElement | null>(null);

  const answer = (ok: boolean) => {
    if (done.current) return;
    done.current = true;
    finishDialog(req.id);
    // Trả focus TRƯỚC khi resolve: code của người gọi chạy tiếp sau await có thể
    // tự chuyển focus (mở trình soạn rồi focus ô tên…) — nó phải là bước cuối.
    const prev = prevFocus.current;
    if (prev && prev.isConnected && typeof prev.focus === 'function') prev.focus();
    if (req.kind === 'confirm') req.resolve(ok);
    else if (req.kind === 'alert') req.resolve();
    else req.resolve(ok ? value : null);
  };
  const answerRef = useRef(answer);
  answerRef.current = answer;

  useEffect(() => {
    prevFocus.current = document.activeElement as HTMLElement | null;
    // Giống hộp thoại gốc: hỏi/báo focus nút OK (Enter = đồng ý), nhập thì focus
    // ô nhập và bôi chọn sẵn giá trị mặc định.
    const t = setTimeout(() => {
      if (req.kind === 'prompt') {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else okRef.current?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [req.kind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        answerRef.current(req.kind === 'alert');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [req.kind]);

  const { title, okLabel, cancelLabel, danger } = req.opts;
  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 1000 }}
      onClick={() => answer(req.kind === 'alert')}
      // Phím gõ trong hộp thoại không được lọt ra phím tắt toàn cục của tab đang
      // mở (Enter/Delete của lưới Sheet…) — hộp thoại gốc cũng nuốt hết phím.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div
        className="modal"
        role={req.kind === 'alert' ? 'dialog' : 'alertdialog'}
        aria-modal="true"
        aria-labelledby={title ? 'dlg-host-title' : undefined}
        aria-describedby="dlg-host-msg"
        style={{ width: 460 }}
        onClick={(e) => e.stopPropagation()}
      >
        {title && (
          <h3 id="dlg-host-title" style={{ marginTop: 0 }}>
            {title}
          </h3>
        )}
        <p
          id="dlg-host-msg"
          style={{ marginTop: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.5 }}
        >
          {req.message}
        </p>
        {req.kind === 'prompt' && (
          <input
            ref={inputRef}
            value={value}
            spellCheck={false}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                answer(true);
              }
            }}
            style={{ width: '100%', marginBottom: 12 }}
          />
        )}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          {req.kind !== 'alert' && (
            <button className="ghost" onClick={() => answer(false)}>
              {cancelLabel ?? 'Huỷ'}
            </button>
          )}
          <button
            ref={okRef}
            style={danger ? { background: 'var(--err)', borderColor: 'var(--err)', color: '#fff' } : undefined}
            onClick={() => answer(true)}
          >
            {okLabel ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
}
