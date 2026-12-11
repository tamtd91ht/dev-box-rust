'use client';

// Tab 🔊 TTS của menu Giọng nói (components/SpeechPanel.tsx): dán chữ, nghe thử hoặc tải file. Giọng đọc của Google
// (cùng nguồn với nút 🔊 của Dịch nhanh — chữ được gửi tới Google), model chạy trên máy (LOCAL_TTS_ENGINES — chữ
// không rời máy, lần đầu tải model) hoặc nhà cung cấp API. Mỗi tab một bản (state +
// khoá phát riêng: tab này đang đọc không làm tab khác hiện "Dừng").

import { useEffect, useState, useSyncExternalStore } from 'react';
import { LOCAL_TTS_ENGINES, TTS_LANGS, TTS_MAX_CHARS, speaker, ttsToBlob } from '@/lib/speech';
import { DEFAULT_PROVIDER, DEFAULT_PROVIDER_NAME, extOfMime, type ProviderKind } from '@/lib/speechProviders';
import { speechProviders, useSpeechProviders } from '@/lib/useSpeechProviders';
import SpeechProviderManager from '../SpeechProviderManager';

const TTS_LANG_KEY = 'speech.ttsLang';
const num = (n: number) => n.toLocaleString('vi-VN');

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function TtsCard({ tabId, seed, onBusy }: {
  tabId: string;
  /** Chữ điền sẵn (mở từ "→ Sang TTS" của tab STT). */
  seed?: string;
  /** Báo tab đang đọc / tạo file. */
  onBusy: (busy: boolean) => void;
}) {
  const SPEAK_KEY = `tools-tts:${tabId}`;
  const providers = useSpeechProviders();
  /** Hộp thoại quản lý nhà cung cấp đang mở (null = đóng). */
  const [manage, setManage] = useState<ProviderKind | null>(null);
  const speak = useSyncExternalStore(speaker.subscribe, speaker.getSnapshot, speaker.getServerSnapshot);
  const [ttsText, setTtsText] = useState(seed ?? '');
  const [ttsLang, setTtsLang] = useState('auto');
  const [exporting, setExporting] = useState<{ done: number; total: number } | null>(null);
  /** Tạo file mà model trên máy đang tải (lần đầu): % hoặc null. undefined = không tải. */
  const [exportPrep, setExportPrep] = useState<number | null | undefined>(undefined);
  const [ttsErr, setTtsErr] = useState<string | null>(null);
  const [mp3, setMp3] = useState<{ url: string; name: string } | null>(null);

  useEffect(() => {
    try {
      const l = window.localStorage.getItem(TTS_LANG_KEY);
      if (l && TTS_LANGS.some((x) => x.id === l)) setTtsLang(l);
    } catch { /* nicety */ }
  }, []);
  useEffect(() => () => { if (mp3) URL.revokeObjectURL(mp3.url); }, [mp3]);
  // Đóng tab (gỡ khỏi màn hình) thì ngừng đọc.
  useEffect(() => () => { if (speaker.getSnapshot().key === SPEAK_KEY) speaker.stop(); }, [SPEAK_KEY]);

  const playing = speak.key === SPEAK_KEY;
  const tooLong = ttsText.length > TTS_MAX_CHARS;
  /** Nhà cung cấp đọc đang chọn (Google / model trên máy / API) + cỡ mỗi lần gọi của nó. */
  const choice = providers.ttsChoice;
  const ttsVia = choice.via;
  const canSpeak = ttsText.trim() !== '' && !tooLong;

  const exportMp3 = async () => {
    if (!canSpeak || exporting) return;
    setTtsErr(null);
    setExporting({ done: 0, total: 1 });
    try {
      const blob = await ttsToBlob(ttsText, ttsLang, (done, total) => { setExportPrep(undefined); setExporting({ done, total }); },
        { ...ttsVia, onPrep: setExportPrep });
      const ext = extOfMime(blob.type);
      const name = `doc-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;
      setMp3({ url: URL.createObjectURL(blob), name });
      download(blob, name);
    } catch (e) {
      setTtsErr((e as Error).message);
    } finally {
      setExporting(null);
      setExportPrep(undefined);
    }
  };
  useEffect(() => { onBusy(playing || exporting !== null); }, [playing, exporting, onBusy]);

  return (
    <>
    <section className="epoch-card sp-card">
      <div className="tools-pane-head">
        🔊 Chữ → Âm thanh{' '}
        <span className="tools-pane-hint">
          {choice.api ? `TTS · chữ được gửi tới ${choice.api.name}`
            : choice.local ? `TTS · ${choice.local.short} chạy trên máy, chữ không rời máy`
              : 'TTS · giọng đọc Google, chữ được gửi tới Google'}
        </span>
      </div>
      <div className="epoch-card-body">
        <textarea
          className="sp-text sp-text-tts"
          value={ttsText}
          placeholder="Dán hoặc gõ chữ cần đọc…"
          aria-label="Chữ cần đọc"
          onChange={(e) => { setTtsText(e.target.value); setTtsErr(null); }}
        />
        <div className="sp-opts">
          <label className="sp-field sp-field-wide">
            <span>Nhà cung cấp</span>
            <select className="input" value={choice.api?.id ?? choice.local?.provider ?? DEFAULT_PROVIDER}
              onChange={(e) => { speaker.stop(); speechProviders.select('tts', e.target.value); }}>
              <option value={DEFAULT_PROVIDER}>{DEFAULT_PROVIDER_NAME.tts}</option>
              {LOCAL_TTS_ENGINES.map((e) => <option key={e.id} value={e.provider}>{e.name}</option>)}
              {providers.of('tts').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <button className="ghost sm" onClick={() => setManage('tts')} title="Thêm / sửa nhà cung cấp tích hợp qua API">⚙ Nhà cung cấp</button>
        </div>
        <div className="sp-opts">
          <label className="sp-field">
            <span>Ngôn ngữ đọc</span>
            <select className="input" value={ttsLang}
              onChange={(e) => {
                setTtsLang(e.target.value);
                try { window.localStorage.setItem(TTS_LANG_KEY, e.target.value); } catch { /* nicety */ }
              }}>
              {TTS_LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </label>
          <span className={`small sp-count${tooLong ? ' over' : ''}`}>{num(ttsText.length)} / {num(TTS_MAX_CHARS)} ký tự</span>
        </div>
        {choice.local && (
          <p className="small epoch-note">
            {choice.local.hint}
            {choice.local.langs.includes(ttsLang === 'auto' ? 'vi' : ttsLang) ? '' : ` Ngôn ngữ đang chọn không phải tiếng Việt — ${choice.local.short} vẫn đọc bằng giọng tiếng Việt.`}
          </p>
        )}
        {tooLong && <p className="small sp-warn" role="alert">Dài quá {num(TTS_MAX_CHARS)} ký tự — cắt bớt hoặc chia làm nhiều lần.</p>}
        {(ttsErr || (speak.error && !playing)) && (
          <div className="sp-error" role="alert"><span>{ttsErr ?? speak.error}</span></div>
        )}
        <div className="sp-row sp-actions">
          <button className="sp-cta" disabled={!canSpeak && !playing}
            onClick={() => void speaker.speak(SPEAK_KEY, ttsText, ttsLang, ttsVia)}>
            {playing ? (speak.loading ? `… ${speak.note ?? 'Đang tải'}` : '■ Dừng') : '▶ Nghe'}
          </button>
          <button className="ghost sm" disabled={!canSpeak || exporting !== null} onClick={() => void exportMp3()}
            title="Ghép toàn bộ thành một file âm thanh (MP3 / WAV tuỳ nhà cung cấp) và tải về">
            {exportPrep !== undefined ? `Đang tải model giọng đọc${exportPrep === null ? '' : ` ${exportPrep}%`}…`
              : exporting ? `Đang tạo file… ${exporting.done}/${exporting.total}` : '⬇ Tải file'}
          </button>
          <span style={{ flex: 1 }} />
          <button className="ghost sm" disabled={!ttsText} onClick={() => { setTtsText(''); setTtsErr(null); }}>Xoá</button>
        </div>
        {mp3 && (
          <div className="sp-source">
            <span className="sp-source-name" title={mp3.name}>🎵 {mp3.name}</span>
            <audio className="sp-audio" src={mp3.url} controls preload="metadata" />
          </div>
        )}
        {!ttsText && !mp3 && <p className="small epoch-note">Chưa có chữ. Dán văn bản vào ô trên rồi bấm “Nghe”, hoặc bấm “→ Sang TTS” ở một tab STT.</p>}
      </div>
    </section>
      {manage && <SpeechProviderManager kind={manage} onClose={() => setManage(null)} getSttSample={async () => null} />}
    </>
  );
}
