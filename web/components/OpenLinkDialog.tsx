'use client';

// Bấm link trong tin nhắn Zalo/Telegram → hỏi mở ở đâu.
//
// Zalo dựng link trong khung chat bằng handler JS rồi gọi window.open(), chứ
// không phải <a href> thường. Rust bắt đúng chỗ đó (guests.rs → route_popup →
// kênh `workspace:openRequest`) và gửi URL sang đây. Ba lựa chọn:
//
//   1 🌐 Mở trong Browser của app — trình duyệt đa tab ngay trong DevBox
//                                    (link Google cần đăng nhập có thêm lối tắt
//                                    "tab Links" — viewer có profile đăng nhập)
//   2 🧭 Mở bằng Chrome            — Chrome đang mở thì thành tab mới trong cửa sổ
//                                    đó, chưa mở thì bật Chrome; máy không có
//                                    Chrome thì trình duyệt mặc định
//   3 📋 Copy link
//
// VÌ SAO HỘP NÀY TỪNG "KHÔNG HOẠT ĐỘNG": webview của Zalo vẽ ở TẦNG NATIVE, đè lên
// mọi HTML của trang chính. Hộp thoại có mở nhưng nằm sau Zalo — bấm link thấy
// "không có gì xảy ra". Nay giữ cờ `popup` (lib/useOverWebview) trong lúc hộp mở:
// riêng webview bị đẩy đi, thanh công cụ / danh sách tài khoản vẫn nguyên chỗ;
// `focusHost` lấy lại bàn phím từ guest để phím tắt 1/2/3/Enter/Esc ăn.
//
// Cửa sổ Zalo KHÔNG bị đụng tới — vẫn chạy nguyên trong webview của nó.
// Lựa chọn lần trước được nhớ (localStorage) làm mặc định cho Enter, nhưng KHÔNG
// bao giờ tự bỏ qua hộp thoại.

import { useCallback, useEffect, useRef, useState } from 'react';
import { defaultTargetFor, emitOpenUrl, type OpenTarget } from '@/lib/openTarget';
import { usePopupOverWebview } from '@/lib/useOverWebview';

const LAST_KEY = 'devbox:open-link:last';

type Action = 'app' | 'chrome' | 'copy';

interface Choice {
  action: Action;
  key: string;
  icon: string;
  label: string;
  hint: string;
}

const CHOICES: Choice[] = [
  { action: 'app', key: '1', icon: '🌐', label: 'Mở trong Browser của app', hint: 'Tab mới trong trình duyệt của DevBox — xem nhanh, không rời app' },
  { action: 'chrome', key: '2', icon: '🧭', label: 'Mở bằng Chrome', hint: 'Mở tab mới trong Chrome đang chạy, chưa có thì bật Chrome' },
  { action: 'copy', key: '3', icon: '📋', label: 'Copy link', hint: 'Chép địa chỉ vào clipboard' },
];

const ACTIONS: Action[] = CHOICES.map((c) => c.action);

function splitUrl(u: string): { host: string; rest: string; secure: boolean } {
  try {
    const x = new URL(u);
    return { host: x.host.replace(/^www\./, ''), rest: `${x.pathname === '/' ? '' : x.pathname}${x.search}${x.hash}`, secure: x.protocol === 'https:' };
  } catch {
    return { host: u, rest: '', secure: false };
  }
}

async function copyText(t: string): Promise<boolean> {
  try {
    if (window.workspace?.copyText) return (await window.workspace.copyText(t)).ok;
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    return false;
  }
}

/** Đổi tab đang xem của DevBox — page.tsx truyền hàm này xuống. */
type GoTab = (tab: OpenTarget) => void;

type Flash = { kind: 'ok' | 'err'; text: string } | null;

export default function OpenLinkDialog({ onGoTab }: { onGoTab: GoTab }) {
  const [url, setUrl] = useState<string | null>(null);
  const [last, setLast] = useState<Action>('app');
  const [busy, setBusy] = useState<Action | null>(null);
  const [flash, setFlash] = useState<Flash>(null);
  const btnRefs = useRef<Partial<Record<Action, HTMLButtonElement | null>>>({});
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  usePopupOverWebview(!!url, { focusHost: true });

  useEffect(() => {
    try {
      const v = localStorage.getItem(LAST_KEY);
      if (v === 'app' || v === 'chrome' || v === 'copy') setLast(v);
    } catch {
      /* localStorage bị chặn — dùng mặc định */
    }
  }, []);

  // Rust gửi URL mỗi khi bắt được một link bấm từ workspace.
  useEffect(() => {
    const off = window.workspace?.onOpenRequest?.((u) => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
      setFlash(null);
      setBusy(null);
      setUrl(u);
    });
    return off;
  }, []);

  /** Mở URL vào một tab trong app: bật tab đích rồi phát yêu cầu (openTarget giữ yêu cầu tới khi tab mount xong). */
  const route = useCallback(
    (u: string, target: OpenTarget) => {
      onGoTab(target);
      emitOpenUrl({ url: u, target });
    },
    [onGoTab],
  );

  // window.open() từ chính UI DevBox (nút "mở trên browser" ở tab Google, link
  // trong Mail, bookmark…). KHÔNG hỏi gì — người dùng đã chủ động bấm.
  useEffect(() => {
    const off = window.workspace?.onOpenInApp?.((u) => route(u, defaultTargetFor(u)));
    return off;
  }, [route]);

  const close = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setUrl(null);
    setFlash(null);
    setBusy(null);
  }, []);

  const remember = (a: Action) => {
    setLast(a);
    try {
      localStorage.setItem(LAST_KEY, a);
    } catch {
      /* không nhớ được thì thôi */
    }
  };

  /** Hiện kết quả ngắn rồi tự đóng (copy / Chrome — người dùng vẫn đứng ở Zalo). */
  const flashThenClose = (f: Flash, ms: number) => {
    setFlash(f);
    closeTimer.current = setTimeout(close, ms);
  };

  const run = useCallback(
    async (a: Action, opts?: { links?: boolean }) => {
      const u = url;
      if (!u || busy) return;
      remember(a);
      if (a === 'app') {
        close();
        route(u, opts?.links ? 'links' : 'browser');
        return;
      }
      setBusy(a);
      if (a === 'copy') {
        const ok = await copyText(u);
        setBusy(null);
        flashThenClose(ok ? { kind: 'ok', text: '✓ Đã copy link vào clipboard' } : { kind: 'err', text: 'Không copy được — thử chọn chữ rồi Ctrl+C' }, ok ? 900 : 2500);
        return;
      }
      // chrome
      try {
        const api = window.workspace;
        if (!api?.openInChrome) {
          // Lõi Rust (exe) cũ chưa có lệnh ws_open_chrome: KHÔNG lặng lẽ mở trình duyệt
          // mặc định (thường là Edge) — nói rõ để người dùng mở lại app.
          setBusy(null);
          setFlash({ kind: 'err', text: 'Bản lõi app đang chạy chưa có tính năng mở Chrome — tắt hẳn app rồi mở lại để cập nhật.' });
          return;
        }
        const r = await api.openInChrome(u);
        setBusy(null);
        if (!r || !r.ok) {
          setFlash({ kind: 'err', text: r?.error || 'Không mở được trình duyệt ngoài.' });
          return;
        }
        const via = 'via' in r ? r.via : undefined;
        flashThenClose({ kind: 'ok', text: via === 'default' ? '↗ Không thấy Chrome — đã mở bằng trình duyệt mặc định' : '↗ Đã mở trong Chrome' }, via === 'default' ? 1800 : 900);
      } catch (e) {
        setBusy(null);
        setFlash({ kind: 'err', text: `Không mở được: ${(e as Error).message || e}` });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [url, busy, close, route],
  );

  // Phím: 1/2/3 chọn thẳng, ↑↓ di chuyển, Enter = mục đang focus (mặc định: lần trước), Esc đóng.
  useEffect(() => {
    if (!url) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      const c = CHOICES.find((x) => x.key === e.key);
      if (c) {
        e.preventDefault();
        void run(c.action);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const cur = ACTIONS.findIndex((a) => btnRefs.current[a] === document.activeElement);
        const base = cur < 0 ? ACTIONS.indexOf(last) : cur;
        const next = (base + (e.key === 'ArrowDown' ? 1 : ACTIONS.length - 1)) % ACTIONS.length;
        btnRefs.current[ACTIONS[next]]?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [url, last, close, run]);

  // Focus lựa chọn lần trước → Enter (hành vi mặc định của nút) chọn nó.
  useEffect(() => {
    if (url) requestAnimationFrame(() => btnRefs.current[last]?.focus());
  }, [url, last]);

  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);

  if (!url) return null;
  const { host, rest, secure } = splitUrl(url);
  const googleLogin = defaultTargetFor(url) === 'links';

  return (
    <div className="modal-backdrop open-dlg-backdrop" onClick={close}>
      <div className="modal open-dlg" role="dialog" aria-modal="true" aria-labelledby="open-dlg-title" onClick={(e) => e.stopPropagation()}>
        <div className="open-dlg-head">
          <span className="open-dlg-avatar" aria-hidden>{host.slice(0, 1).toUpperCase()}</span>
          <div className="open-dlg-urlbox" title={url}>
            <h3 id="open-dlg-title" className="open-dlg-title">Mở liên kết</h3>
            <div className="open-dlg-url">
              <span className={`open-dlg-lock${secure ? ' ok' : ''}`} title={secure ? 'HTTPS' : 'Không mã hoá (http)'}>{secure ? '🔒' : '⚠'}</span>
              <b className="open-dlg-host">{host}</b>
              <span className="open-dlg-path">{rest}</span>
            </div>
          </div>
          <button className="ghost sm open-dlg-x" onClick={close} title="Đóng (Esc)" aria-label="Đóng">✕</button>
        </div>

        <div className="open-dlg-opts" role="menu">
          {CHOICES.map((c) => (
            <button
              key={c.action}
              role="menuitem"
              ref={(el) => { btnRefs.current[c.action] = el; }}
              className={`open-dlg-opt a-${c.action}${c.action === last ? ' is-last' : ''}`}
              onClick={() => void run(c.action)}
              disabled={!!busy}
            >
              <span className="open-dlg-ico" aria-hidden>{busy === c.action ? <span className="spinner" /> : c.icon}</span>
              <span className="open-dlg-text">
                <b>{c.label}</b>
                <span className="open-dlg-hint">{c.hint}</span>
              </span>
              {c.action === last && <span className="open-dlg-badge" title="Lựa chọn lần trước — bấm Enter">Enter</span>}
              <kbd className="open-dlg-kbd">{c.key}</kbd>
            </button>
          ))}
        </div>

        {flash ? (
          <div className={`open-dlg-flash ${flash.kind}`} role="status">{flash.text}</div>
        ) : (
          <div className="open-dlg-foot">
            {googleLogin ? (
              <button className="open-dlg-alt" onClick={() => void run('app', { links: true })}
                title="Viewer có profile đăng nhập Google — Docs/Sheets/Drive cần đăng nhập mới xem được">
                📑 Link Google cần đăng nhập? Mở trong tab Links
              </button>
            ) : (
              <span className="open-dlg-tip"><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> chọn nhanh · <kbd>Esc</kbd> đóng</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
