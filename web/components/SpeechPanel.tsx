'use client';

// Menu "Giọng nói" — TAB CON, mỗi tab một việc (lib/speechTabs.ts):
//
//   · 🎙 STT     Âm thanh → Chữ, từng file / ghi âm (components/speech/SttCard.tsx)
//   · 🔊 TTS     Chữ → Âm thanh (components/speech/TtsCard.tsx)
//   · 📥 Import  chạy hàng loạt từ Excel / CSV (components/speech/SpeechBatch.tsx, kho riêng từng tab —
//                lib/speechBatchRun batchStore)
//
// Nút ＋ mở tab mới theo loại; tên tự đặt (STT 1, TTS 2…), bấm đúp để đổi. Các tab chạy ĐỘC LẬP, cùng lúc được
// (Whisper / model trên máy dùng chung nhóm tiến trình ở server nên xếp hàng chia CPU). Mọi tab luôn được giữ mounted
// (chỉ ẩn) để chuyển tab không mất nội dung / lượt đang chạy. Tab đang chạy có chấm ●; đóng nó phải bấm ✕ hai lần
// (việc của tab bị dừng).
//
// Tab + nội dung chỉ nằm trong bộ nhớ: sang menu khác rồi quay lại vẫn còn, THOÁT APP LÀ MẤT (người dùng yêu cầu).
//
// NHÀ CUNG CẤP: mỗi tab có ô chọn + nút "⚙ Nhà cung cấp" (components/SpeechProviderManager.tsx). Lựa chọn dùng chung
// giữa các tab và với nút micro / nút Đọc của trợ lý (lib/useSpeechProviders.ts); lượt Import đang chạy giữ cấu hình
// lúc bấm Bắt đầu nên đổi ở tab khác không ảnh hưởng.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { batchStore } from '@/lib/speechBatchRun';
import { SPEECH_TAB_KINDS, speechTabs, tabKindInfo, type SpeechTab, type SpeechTabKind } from '@/lib/speechTabs';
import SpeechBatch from './speech/SpeechBatch';
import SttCard from './speech/SttCard';
import TtsCard from './speech/TtsCard';

/** Tab Import file: kho riêng; báo "đang chạy" theo phase của kho. */
function BatchTab({ id, onBusy }: { id: string; onBusy: (busy: boolean) => void }) {
  const store = batchStore(id);
  const phase = useSyncExternalStore(store.subscribe, () => store.getSnapshot().phase, () => 'idle' as const);
  useEffect(() => { onBusy(phase !== 'idle'); }, [phase, onBusy]);
  return <SpeechBatch store={store} />;
}

/** Nội dung một tab — onBusy ổn định theo id để effect trong tab không chạy lại mỗi lần render. */
function TabBody({ tab, onBusy }: { tab: SpeechTab; onBusy: (id: string, busy: boolean) => void }) {
  const report = useCallback((b: boolean) => onBusy(tab.id, b), [onBusy, tab.id]);
  if (tab.kind === 'batch') return <BatchTab id={tab.id} onBusy={report} />;
  // Thẻ <section className="epoch-card sp-card"> nằm sẵn trong SttCard / TtsCard.
  if (tab.kind === 'tts') return <div className="sp-single"><TtsCard tabId={tab.id} seed={tab.seed} onBusy={report} /></div>;
  return <div className="sp-single"><SttCard onBusy={report} onToTts={(text) => speechTabs.open('tts', text)} /></div>;
}

export default function SpeechPanel() {
  const { tabs, active } = useSyncExternalStore(speechTabs.subscribe, speechTabs.getSnapshot, speechTabs.getServerSnapshot);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const onBusy = useCallback((id: string, b: boolean) => setBusy((cur) => (!!cur[id] === b ? cur : { ...cur, [id]: b })), []);
  /** Tab đang chạy chờ bấm ✕ lần hai để đóng. */
  const [confirmClose, setConfirmClose] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Hết 3 giây không bấm lần hai thì thôi.
  useEffect(() => {
    if (!confirmClose) return;
    const t = setTimeout(() => setConfirmClose(null), 3000);
    return () => clearTimeout(t);
  }, [confirmClose]);
  // Bấm ra ngoài menu ＋ thì đóng menu.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menu]);

  const close = (t: SpeechTab) => {
    if (busy[t.id] && confirmClose !== t.id) { setConfirmClose(t.id); return; }
    setConfirmClose(null);
    setBusy((cur) => { const { [t.id]: _gone, ...rest } = cur; void _gone; return rest; });
    speechTabs.close(t.id);
  };
  const open = (kind: SpeechTabKind) => { setMenu(false); speechTabs.open(kind); };
  const commitRename = () => {
    if (renaming) speechTabs.rename(renaming.id, renaming.value);
    setRenaming(null);
  };

  return (
    <div className="sp-wrap">
      <div className="qtabs sp-tabs" role="tablist" aria-label="Tab Giọng nói">
        {tabs.map((t) => {
          const info = tabKindInfo(t.kind);
          const on = t.id === active;
          return (
            <div key={t.id} role="tab" aria-selected={on} className={`qtab${on ? ' on' : ''}`}
              title={`${info.label}${busy[t.id] ? ' — đang chạy' : ''} · bấm đúp để đổi tên`}
              onClick={() => speechTabs.select(t.id)}
              onDoubleClick={() => setRenaming({ id: t.id, value: t.name })}>
              <span aria-hidden>{info.icon}</span>
              {renaming?.id === t.id ? (
                <input className="qtab-rename" autoFocus value={renaming.value}
                  onChange={(e) => setRenaming({ id: t.id, value: e.target.value })}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={commitRename}
                  onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenaming(null); }} />
              ) : <span className="qtab-label sp-tab-label">{t.name}</span>}
              {busy[t.id] && <span className="sp-tab-busy" aria-label="đang chạy">●</span>}
              <button className={`qtab-x${confirmClose === t.id ? ' sp-tab-confirm' : ''}`}
                aria-label={`Đóng ${t.name}`}
                title={busy[t.id] ? 'Tab đang chạy — bấm lần nữa để dừng và đóng' : 'Đóng tab (nội dung mất)'}
                onClick={(e) => { e.stopPropagation(); close(t); }}>
                {confirmClose === t.id ? 'Dừng & đóng?' : '✕'}
              </button>
            </div>
          );
        })}
        <div className="sp-tab-add" ref={menuRef}>
          <button className="qtab-add" aria-haspopup="menu" aria-expanded={menu} title="Mở tab mới" onClick={() => setMenu((v) => !v)}>＋</button>
          {menu && (
            <div className="sp-tab-menu" role="menu">
              {SPEECH_TAB_KINDS.map((k) => (
                <button key={k.kind} role="menuitem" onClick={() => open(k.kind)}>
                  <span aria-hidden>{k.icon}</span> {k.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {tabs.length === 0 && (
        <div className="sp-tabs-empty">
          <p>Chưa có tab nào. Mở một việc:</p>
          <div className="sp-row">
            {SPEECH_TAB_KINDS.map((k) => (
              <button key={k.kind} className="ghost sm" onClick={() => open(k.kind)}>{k.icon} {k.label}</button>
            ))}
          </div>
        </div>
      )}

      {tabs.map((t) => (
        <div key={t.id} role="tabpanel" hidden={t.id !== active}>
          <TabBody tab={t} onBusy={onBusy} />
        </div>
      ))}
    </div>
  );
}
