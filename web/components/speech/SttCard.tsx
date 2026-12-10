'use client';

// Tab 🎙 STT của menu Giọng nói (components/SpeechPanel.tsx): thả / chọn file âm thanh hay video, hoặc ghi âm từ
// micro → chữ. Nhận dạng bằng Whisper / model chạy trên máy (lib/speechServer.ts — âm thanh không rời máy) hoặc nhà
// cung cấp API. Chữ hiện dần theo từng đoạn, dừng được. Mỗi tab một bản (state riêng); gỡ tab = tắt micro + dừng
// lượt đang chạy (useStt tự dọn).

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LOCAL_STT_ENGINES, STT_LANGS, STT_LIMITS, STT_MODELS, sttLangsFor, decodeToPcm16k, fmtDuration, pcmSampleBase64, sttStatus,
  type SttStatus,
} from '@/lib/speech';
import { DEFAULT_PROVIDER, DEFAULT_PROVIDER_NAME, type ProviderKind } from '@/lib/speechProviders';
import { speechProviders, useSpeechProviders } from '@/lib/useSpeechProviders';
import { useStt, useSttPrefs } from '@/lib/useStt';
import SpeechProviderManager from '../SpeechProviderManager';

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

export default function SttCard({ onToTts, onBusy }: {
  /** "→ Sang TTS": mở tab TTS mới với chữ này. */
  onToTts: (text: string) => void;
  /** Báo tab đang ghi âm / nhận dạng (chấm ● trên tab, đóng tab phải xác nhận). */
  onBusy: (busy: boolean) => void;
}) {
  const stt = useStt();
  const prefs = useSttPrefs();
  const providers = useSpeechProviders();
  /** Hộp thoại quản lý nhà cung cấp đang mở cho loại nào (null = đóng). */
  const [manage, setManage] = useState<ProviderKind | null>(null);
  const [models, setModels] = useState<SttStatus['models'] | null>(null);
  const [localInfo, setLocalInfo] = useState<SttStatus['local'] | null>(null);
  /** Model sherpa-onnx trên máy đang chọn (không phải API nên providers.stt là null). */
  const localEng = providers.stt ? null : providers.sttLocal;
  const sttProviderId = providers.stt?.id ?? localEng?.provider;
  const sttLangBase = sttLangsFor(localEng?.provider);
  const sttLangOk = sttLangBase.some((l) => l.id === prefs.language);
  const sttLangList = sttLangOk ? sttLangBase
    : [{ id: prefs.language, label: `${STT_LANGS.find((l) => l.id === prefs.language)?.label ?? prefs.language} — không hỗ trợ` }, ...sttLangBase];
  const [source, setSource] = useState<{ blob: Blob; name: string; url: string } | null>(null);
  const [text, setText] = useState('');
  const [sttNote, setSttNote] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dragDepth = useRef(0);

  const loadModels = useCallback(() => {
    sttStatus().then((s) => { setModels(s.models); setLocalInfo(s.local ?? null); }).catch(() => setModels(null));
  }, []);
  useEffect(() => { loadModels(); }, [loadModels]);

  // Chữ hiện dần trong lúc nhận dạng.
  useEffect(() => { if (stt.state.phase === 'working' && stt.state.partial) setText(stt.state.partial); }, [stt.state.phase, stt.state.partial]);

  useEffect(() => () => { if (source) URL.revokeObjectURL(source.url); }, [source]);

  const run = useCallback(async (blob: Blob, name: string, keepSource = false) => {
    setSttNote(null);
    setText('');
    if (!keepSource) setSource({ blob, name, url: URL.createObjectURL(blob) });
    if (localEng && !sttLangOk) {
      setSttNote(`${localEng.short} không hỗ trợ ngôn ngữ đang chọn — chọn ${localEng.langs.map((l) => l.label).join(' / ')}, hoặc đổi nhà cung cấp.`);
      return;
    }
    const done = await stt.transcribeBlob(blob, { model: prefs.model, language: prefs.language, provider: sttProviderId });
    if (done) {
      setText(done.text);
      if (!done.text) setSttNote('Không nghe ra chữ nào — âm thanh quá nhỏ, toàn nhạc/tiếng ồn, hoặc chọn sai ngôn ngữ.');
      loadModels(); // model vừa tải xong → đổi nhãn "đã tải"
    }
  }, [stt, prefs.model, prefs.language, sttProviderId, localEng, sttLangOk, loadModels]);

  const pickFiles = (files: File[]) => {
    const f = files[0];
    if (!f) return;
    if (files.length > 1) setSttNote(`Mỗi lượt một file — đang nhận dạng ${f.name}.`);
    void run(f, f.name);
  };

  const toggleRec = async () => {
    if (stt.state.phase === 'recording') {
      const blob = await stt.stopRec();
      if (blob && blob.size) void run(blob, `ghi-âm-${new Date().toLocaleTimeString('vi-VN').replace(/:/g, '-')}.webm`);
      return;
    }
    void stt.startRec();
  };

  const working = stt.state.phase === 'working';
  const recording = stt.state.phase === 'recording';
  const curModel = models?.find((m) => m.id === prefs.model);
  useEffect(() => { onBusy(working || recording); }, [working, recording, onBusy]);

  return (
    <>
    <section className="epoch-card sp-card">
      <div className="tools-pane-head">
        🎙 Âm thanh → Chữ{' '}
        <span className="tools-pane-hint">
          {providers.stt ? `STT · âm thanh được gửi tới ${providers.stt.name}`
            : `STT · ${localEng?.short ?? 'Whisper'} chạy trên máy, âm thanh không gửi đi đâu`}
        </span>
      </div>
      <div className="epoch-card-body">
        <div
          className={`sp-drop${dropping ? ' on' : ''}${recording ? ' rec' : ''}`}
          onDragEnter={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); dragDepth.current += 1; setDropping(true); } }}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } }}
          onDragLeave={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            dragDepth.current -= 1;
            if (dragDepth.current <= 0) { dragDepth.current = 0; setDropping(false); }
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault(); e.stopPropagation();
            dragDepth.current = 0; setDropping(false);
            if (!working && !recording) pickFiles([...e.dataTransfer.files]);
          }}
        >
          {recording ? (
            <>
              <p className="sp-drop-title"><span className="sp-recdot" aria-hidden /> Đang ghi âm · {fmtDuration(stt.state.recSeconds)}</p>
              <div className="sp-row">
                <button className="sp-cta" onClick={() => void toggleRec()}>■ Dừng &amp; nhận dạng</button>
                <button className="ghost sm" onClick={stt.cancel}>Huỷ</button>
              </div>
            </>
          ) : (
            <>
              <p className="sp-drop-title">Thả file âm thanh hoặc video vào đây</p>
              <p className="sp-drop-sub">mp3 · wav · m4a · ogg · webm · mp4… tối đa {Math.round(STT_LIMITS.maxSeconds / 60)} phút mỗi lượt</p>
              <div className="sp-row">
                <button className="sp-cta" onClick={() => fileRef.current?.click()} disabled={working}>Chọn file</button>
                <button className="ghost sm" onClick={() => void toggleRec()} disabled={working} title="Ghi âm từ micro rồi nhận dạng">
                  ● Ghi âm
                </button>
              </div>
            </>
          )}
          <input ref={fileRef} type="file" hidden accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.oga,.opus,.flac,.aac,.webm,.mp4,.mkv,.mov"
            onChange={(e) => { pickFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
        </div>

        <div className="sp-opts">
          <label className="sp-field sp-field-wide">
            <span>Nhà cung cấp</span>
            <select className="input" value={sttProviderId ?? DEFAULT_PROVIDER} disabled={working || recording}
              onChange={(e) => speechProviders.select('stt', e.target.value)}>
              <option value={DEFAULT_PROVIDER}>{DEFAULT_PROVIDER_NAME.stt}</option>
              {LOCAL_STT_ENGINES.map((e) => <option key={e.id} value={e.provider}>{e.name}</option>)}
              {providers.of('stt').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <button className="ghost sm" onClick={() => setManage('stt')} title="Thêm / sửa nhà cung cấp tích hợp qua API">⚙ Nhà cung cấp</button>
        </div>
        <div className="sp-opts">
          <label className="sp-field">
            <span>Ngôn ngữ nói</span>
            <select className="input" value={prefs.language} disabled={working || recording} onChange={(e) => prefs.setLanguage(e.target.value)}>
              {sttLangList.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </label>
          {!providers.stt && !localEng && (
          <label className="sp-field">
            <span>Model</span>
            <select className="input" value={prefs.model} disabled={working || recording} onChange={(e) => prefs.setModel(e.target.value)}>
              {(models ?? []).length
                ? models!.map((m) => <option key={m.id} value={m.id}>{m.label}{m.cached ? '' : ` — tải ${m.sizeMb} MB lần đầu`}</option>)
                : STT_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          )}
        </div>
        {providers.stt && (
          <p className="small epoch-note">
            Nhận dạng bằng API của {providers.stt.name} ({providers.stt.endpoint.replace(/^https?:\/\//, '').split(/[/?]/)[0]}) — âm thanh rời máy, không có tiến độ từng đoạn.
          </p>
        )}
        {localEng && (
          <p className="small epoch-note">
            {localEng.hint} · {localInfo?.[localEng.id]?.cached ? 'đã có sẵn trên máy' : `sẽ tải ${localEng.sizeMb} MB ở lần dùng đầu (cần mạng)`}.
          </p>
        )}
        {localEng && !sttLangOk && <p className="small sp-warn">{localEng.short} không hỗ trợ ngôn ngữ đang chọn — đổi ngôn ngữ hoặc nhà cung cấp.</p>}
        {!providers.stt && !localEng && curModel && (
          <p className="small epoch-note">
            {curModel.hint} · {curModel.cached ? 'đã có sẵn trên máy' : `sẽ tải ${curModel.sizeMb} MB ở lần dùng đầu (cần mạng)`}.
          </p>
        )}

        {source && (
          <div className="sp-source">
            <span className="sp-source-name" title={source.name}>📄 {source.name}</span>
            <audio className="sp-audio" src={source.url} controls preload="metadata" />
          </div>
        )}

        {working && (
          <div className="sp-progress" role="status">
            <div className="sp-progress-row">
              <span>{stt.state.status}</span>
              <button className="ghost sm" onClick={stt.cancel}>Dừng</button>
            </div>
            <div className={`sp-bar${stt.state.progress === null ? ' busy' : ''}`} aria-hidden>
              <i style={{ width: `${Math.round((stt.state.progress ?? 0.3) * 100)}%` }} />
            </div>
          </div>
        )}
        {!working && stt.state.status && !stt.state.error && <p className="small sp-done">{stt.state.status}</p>}
        {stt.state.error && (
          <div className="sp-error" role="alert">
            <span>{stt.state.error}</span>
            {source && <button className="ghost sm" onClick={() => void run(source.blob, source.name, true)}>Thử lại</button>}
          </div>
        )}
        {sttNote && <p className="small sp-warn" role="status">{sttNote}</p>}

        <textarea
          className="sp-text"
          value={text}
          readOnly={working}
          placeholder="Chữ nhận dạng được sẽ hiện ở đây — sửa trực tiếp được."
          aria-label="Chữ nhận dạng được"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="sp-row sp-actions">
          <span className="small sp-count">{text ? `${num(text.length)} ký tự` : 'Chưa có chữ'}</span>
          <span style={{ flex: 1 }} />
          {source && !working && (
            <button className="ghost sm" onClick={() => void run(source.blob, source.name, true)}
              title="Chạy lại với ngôn ngữ / model đang chọn">↻ Nhận dạng lại</button>
          )}
          <button className="ghost sm" disabled={!text}
            onClick={async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* ignore */ } }}>
            {copied ? '✓ Đã chép' : '⧉ Sao chép'}
          </button>
          <button className="ghost sm" disabled={!text}
            onClick={() => download(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${(source?.name ?? 'van-ban').replace(/\.[^.]+$/, '')}.txt`)}>
            ⬇ Tải .txt
          </button>
          <button className="ghost sm" disabled={!text} onClick={() => onToTts(text)}
            title="Mở một tab TTS mới với chữ này để đọc lại">→ Sang TTS</button>
        </div>
      </div>
    </section>
  {manage && (
    <SpeechProviderManager
      kind={manage}
      onClose={() => setManage(null)}
      // Mẫu để thử nhà cung cấp STT: chính file đang mở ở tab này.
      getSttSample={async () => (source ? pcmSampleBase64(await decodeToPcm16k(source.blob)) : null)}
    />
  )}
    </>
  );
}
