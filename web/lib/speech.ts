// STT & TTS — kiểu/hằng số dùng chung và phần chạy ở trình duyệt.
// Server: lib/speechServer.ts (Whisper trên máy + Google TTS). Route: /api/speech.
// Dùng ở: components/SpeechPanel.tsx (tab Tools › Giọng nói) và
// components/AiChat.tsx (nút micro + nút đọc câu trả lời).

import { apiFetch } from './apiFetch';
import { DEFAULT_PROVIDER, type SpeechProvider } from './speechProviders';

// ── Dùng chung client/server ─────────────────────────────────────────────────

export const STT_MODELS: { id: string; label: string; hint: string; sizeMb: number }[] = [
  { id: 'Xenova/whisper-small', label: 'Chính xác', hint: 'Whisper small — tiếng Việt khá, chậm hơn', sizeMb: 240 },
  { id: 'Xenova/whisper-base', label: 'Nhanh', hint: 'Whisper base — nhanh gấp ~3 lần, hay sai dấu và từ hiếm', sizeMb: 77 },
];
export const STT_DEFAULT_MODEL = STT_MODELS[0].id;

/** `id` là mã Whisper nhận; 'auto' = để model tự đoán (chậm hơn một chút, dễ nhầm với đoạn ngắn). */
export const STT_LANGS: { id: string; label: string }[] = [
  { id: 'vi', label: 'Tiếng Việt' },
  { id: 'en', label: 'English' },
  { id: 'auto', label: 'Tự nhận diện' },
  { id: 'zh', label: '中文' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
  { id: 'fr', label: 'Français' },
  { id: 'de', label: 'Deutsch' },
  { id: 'es', label: 'Español' },
  { id: 'th', label: 'ไทย' },
  { id: 'lo', label: 'ລາວ (Lào)' },
  { id: 'km', label: 'ខ្មែរ (Khmer)' },
  { id: 'my', label: 'မြန်မာ (Myanmar)' },
  { id: 'id', label: 'Bahasa Indonesia' },
  { id: 'ms', label: 'Bahasa Melayu' },
  { id: 'tl', label: 'Tagalog' },
  { id: 'ht', label: 'Kreyòl ayisyen (Haiti)' },
  { id: 'pt', label: 'Português' },
  { id: 'ru', label: 'Русский' },
  { id: 'hi', label: 'हिन्दी' },
  { id: 'ar', label: 'العربية' },
];

// ── Model STT chạy TRÊN MÁY bằng sherpa-onnx — các "nhà cung cấp" cạnh Whisper ─
// Chạy bằng thư viện `sherpa-onnx-node` trong tiến trình con scripts/sherpa-worker.cjs, dùng chung nhóm tiến trình
// song song với Whisper (lib/speechServer). Model tự tải từ Hugging Face ở lần dùng đầu vào data/models/<repo>/.
// Tên file phải khớp engineConfig() trong worker. Số RAM / tốc độ ghi trong `hint` là số đo thật 2026-12-10
// (máy 6 nhân, file giọng nói tiếng Việt mẫu).

export type LocalSttEngineId = 'zipformer-vi' | 'qwen3-asr' | 'sensevoice';
export interface LocalSttEngine {
  id: LocalSttEngineId;
  /** id "nhà cung cấp" — đứng cạnh DEFAULT_PROVIDER (Whisper) và id của nhà cung cấp API. */
  provider: string;
  name: string;
  short: string;
  /** Thư mục trong data/models/ (cùng tên repo trên Hugging Face). */
  repo: string;
  files: string[];
  sizeMb: number;
  langs: { id: string; label: string }[];
  hint: string;
}

const L = (ids: string[]) => ids.map((id) => ({ id, label: STT_LANGS.find((l) => l.id === id)?.label ?? id }));

export const LOCAL_STT_ENGINES: LocalSttEngine[] = [
  {
    id: 'zipformer-vi', provider: 'local:zipformer-vi', name: 'Zipformer tiếng Việt — chạy trên máy', short: 'Zipformer',
    repo: 'csukuangfj/sherpa-onnx-zipformer-vi-int8-2025-04-20',
    files: ['encoder-epoch-12-avg-8.int8.onnx', 'decoder-epoch-12-avg-8.onnx', 'joiner-epoch-12-avg-8.int8.onnx', 'tokens.txt'],
    sizeMb: 75,
    langs: L(['vi']),
    hint: 'Huấn luyện riêng cho tiếng Việt — rất nhanh (~0,1 s / câu), nhẹ (~200 MB RAM / tiến trình); không có dấu câu',
  },
  {
    id: 'qwen3-asr', provider: 'local:qwen3-asr', name: 'Qwen3-ASR 0.6B — chạy trên máy', short: 'Qwen3-ASR',
    repo: 'csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25',
    files: ['conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx',
      'tokenizer/merges.txt', 'tokenizer/tokenizer_config.json', 'tokenizer/vocab.json'],
    sizeMb: 940,
    // Qwen3-ASR tự nhận ngôn ngữ (không ép được) — danh sách chỉ để kiểm ngôn ngữ có nằm trong 30 thứ tiếng nó học.
    langs: [{ id: 'auto', label: 'Tự nhận diện' }, ...L(['vi', 'en', 'zh', 'ja', 'ko', 'fr', 'de', 'es', 'th', 'id', 'ms', 'tl', 'pt', 'ru', 'hi', 'ar'])],
    hint: 'Đa ngôn ngữ gồm tiếng Việt, có dấu câu, tự nhận ngôn ngữ — chậm hơn Zipformer (~0,4 × thời lượng), nặng (~1,4 GB RAM / tiến trình)',
  },
  {
    id: 'sensevoice', provider: 'local:sensevoice', name: 'SenseVoice Small — chạy trên máy', short: 'SenseVoice',
    repo: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17',
    files: ['model.int8.onnx', 'tokens.txt'],
    sizeMb: 240,
    langs: [{ id: 'auto', label: 'Tự nhận diện' }, ...L(['zh']), { id: 'yue', label: '粵語 (Quảng Đông)' }, ...L(['en', 'ja', 'ko'])],
    hint: 'Rất nhanh nhưng CHỈ tiếng Trung, Quảng Đông, Anh, Nhật, Hàn — KHÔNG có tiếng Việt',
  },
];

/** Model trên máy ứng với id nhà cung cấp (null = Whisper mặc định hoặc nhà cung cấp API). */
export const localEngineOf = (provider?: string | null): LocalSttEngine | null =>
  LOCAL_STT_ENGINES.find((e) => e.provider === provider) ?? null;

/** Danh sách ngôn ngữ STT theo nhà cung cấp (Whisper / API dùng danh sách của Whisper như trước). */
export const sttLangsFor = (provider?: string | null): { id: string; label: string }[] =>
  localEngineOf(provider)?.langs ?? STT_LANGS;

// ── Model TTS chạy TRÊN MÁY bằng sherpa-onnx — "nhà cung cấp" cạnh giọng Google ─
// Chạy trong tiến trình con scripts/tts-worker.cjs (lib/speechServer). Model tự tải ở lần dùng đầu vào
// data/models/<repo>/ (scripts/model-fetch.cjs). Tên file phải khớp engineConfig() trong worker. Số đo trong `hint`:
// 2026-12-11, máy 6 nhân, 2 luồng.

/**
 * Một file của model: chuỗi = file trong repo Hugging Face; object = tải từ `url` (có `archive` thì `url` là file nén,
 * giải nén vào thư mục model, `name` là file phải có sau khi giải nén).
 */
export type ModelFile = string | { name: string; url: string; archive?: 'tar.bz2' };

export type LocalTtsEngineId = 'piper-vi';
export interface LocalTtsEngine {
  id: LocalTtsEngineId;
  /** id "nhà cung cấp" — đứng cạnh DEFAULT_PROVIDER (Google) và id của nhà cung cấp API. */
  provider: string;
  name: string;
  short: string;
  repo: string;
  files: ModelFile[];
  sizeMb: number;
  /** Ngôn ngữ đọc được (mã TTS_LANGS). Chọn ngôn ngữ khác thì vẫn đọc bằng giọng này. */
  langs: string[];
  /** Ký tự mỗi lượt gọi — nhỏ để phần đầu ra tiếng sớm (đọc ~4 lần nhanh hơn thời gian thực). */
  partChars: number;
  hint: string;
}

const SHERPA_TTS_RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/';

export const LOCAL_TTS_ENGINES: LocalTtsEngine[] = [
  {
    id: 'piper-vi', provider: 'local:piper-vi', name: 'Piper tiếng Việt (giọng nữ vais1000) — chạy trên máy', short: 'Piper',
    repo: 'csukuangfj/vits-piper-vi_VN-vais1000-medium',
    files: [
      'vi_VN-vais1000-medium.onnx', 'tokens.txt',
      // sherpa-onnx 2.x bỏ espeak: chữ → âm vị qua từ điển (có thanh điệu) + luật đọc số / ngày tháng.
      { name: 'lexicon-vi.txt', url: `${SHERPA_TTS_RELEASE}lexicon-vi.txt` },
      { name: 'vietnamese-tn/vietnamese_tn.fst', url: `${SHERPA_TTS_RELEASE}vietnamese-tn.tar.bz2`, archive: 'tar.bz2' },
    ],
    sizeMb: 67,
    langs: ['vi'],
    partChars: 400,
    hint: 'Miễn phí, không cần mạng sau lần tải đầu (~67 MB), chữ không rời máy. Đọc nhanh ~4× thời gian thực, ~270 MB RAM. '
      + 'Chỉ tiếng Việt, giọng máy hơn dịch vụ đám mây; chữ cái / từ nước ngoài lẻ có thể bị bỏ qua.',
  },
];

/** Model TTS trên máy ứng với id nhà cung cấp (null = Google hoặc nhà cung cấp API). */
export const localTtsOf = (provider?: string | null): LocalTtsEngine | null =>
  LOCAL_TTS_ENGINES.find((e) => e.provider === provider) ?? null;

export const TTS_LANGS: { id: string; label: string }[] = [
  { id: 'auto', label: 'Tự nhận diện' },
  { id: 'vi', label: 'Tiếng Việt' },
  { id: 'en', label: 'English' },
  { id: 'zh-CN', label: '中文' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
  { id: 'fr', label: 'Français' },
  { id: 'de', label: 'Deutsch' },
  { id: 'es', label: 'Español' },
  { id: 'th', label: 'ไทย' },
];

export const STT_LIMITS = {
  /** Âm thanh dài nhất nhận dạng một lượt. */
  maxSeconds: 30 * 60,
  /** File lớn hơn mức này không mở (giải mã trong trình duyệt tốn RAM gấp nhiều lần). */
  maxFileBytes: 300 * 1024 * 1024,
};
/** Số ký tự một lượt gọi TTS; văn bản dài hơn thì client cắt thành nhiều lượt. */
export const TTS_PART = 1500;
/** Văn bản dài nhất đọc / xuất file một lần. */
export const TTS_MAX_CHARS = 30_000;

export interface SttStatus {
  models: { id: string; label: string; hint: string; sizeMb: number; cached: boolean }[];
  /** Model sherpa-onnx trên máy (theo LocalSttEngine.id): đã nằm trên máy chưa (chưa = lần dùng đầu tải ~sizeMb MB). */
  local?: Record<string, { cached: boolean; sizeMb: number }>;
  busy: boolean;
}

export interface SttPoll {
  status: 'uploading' | 'queued' | 'loading' | 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  /** % tải model (lần đầu dùng); null khi không tải. */
  loadPct: number | null;
  /** Chữ đã nhận dạng tới lúc này. */
  text: string;
  error: string | null;
  /** Độ dài âm thanh (giây). */
  seconds: number;
  elapsedMs: number;
  /** Ngôn ngữ đã dùng để nhận dạng (dò được khi chọn "Tự nhận diện"); null = không rõ (vd nhà cung cấp API). */
  language?: string | null;
}

// ── Gọi API ──────────────────────────────────────────────────────────────────

async function call<T>(action: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  const r = await apiFetch('/api/speech', { method: 'POST', body: JSON.stringify({ action, ...params }), timeoutMs });
  const data = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; result?: T };
  if (!r.ok || data.ok === false) throw new Error(data.error || `HTTP ${r.status}`);
  return data.result as T;
}

export const sttStatus = () => call<SttStatus>('stt.status');

// ── Nhà cung cấp (lib/speechProviders.ts) ────────────────────────────────────

/** Kết quả nút "Thử" — xem providerTest ở lib/speechProviderServer.ts. */
export interface ProviderTestResult {
  ok: boolean;
  error: string | null;
  debug: {
    method: string; url: string; status: number | null; contentType: string; body: string; bytes: number; ms: number;
    picked?: string; fetched?: string; format?: string;
  } | null;
  text?: string;
  audio?: { mime: string; chunks: string[] };
}

export const providersList = () => call<SpeechProvider[]>('providers.list');
export const providerSave = (provider: SpeechProvider) => call<SpeechProvider[]>('providers.save', { provider });
export const providerRemove = (id: string) => call<SpeechProvider[]>('providers.remove', { id });
export const providerTest = (provider: SpeechProvider, sample: { text?: string; pcm?: string; language?: string }) =>
  call<ProviderTestResult>('providers.test', { provider, ...sample }, 120_000);

/** PCM (tối đa `maxSeconds` giây đầu) → base64, cho nút "Thử" của nhà cung cấp STT. */
export function pcmSampleBase64(pcm: Int16Array, maxSeconds = 45): string {
  const cut = pcm.subarray(0, Math.min(pcm.length, maxSeconds * 16_000));
  return toBase64(new Uint8Array(cut.buffer, cut.byteOffset, cut.byteLength));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── STT: giải mã âm thanh trong trình duyệt ──────────────────────────────────

const SAMPLE_RATE = 16_000;

/**
 * File / bản ghi âm bất kỳ (mp3, wav, m4a, ogg, webm, mp4…) → PCM 16 kHz mono
 * 16-bit. AudioContext tạo ở 16 kHz nên decodeAudioData tự hạ tần số lấy mẫu —
 * đỡ phải giữ bản giải mã 44,1/48 kHz khổng lồ trong RAM.
 */
export async function decodeToPcm16k(blob: Blob): Promise<Int16Array> {
  if (blob.size > STT_LIMITS.maxFileBytes) {
    throw new Error(`File nặng ${(blob.size / 1048576).toFixed(0)} MB — quá ${Math.round(STT_LIMITS.maxFileBytes / 1048576)} MB.`);
  }
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  try {
    let buf: AudioBuffer;
    try {
      buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    } catch {
      throw new Error('Không đọc được âm thanh trong file này (định dạng không hỗ trợ hoặc file hỏng).');
    }
    if (buf.duration > STT_LIMITS.maxSeconds) {
      throw new Error(`Âm thanh dài ${Math.round(buf.duration / 60)} phút — tối đa ${Math.round(STT_LIMITS.maxSeconds / 60)} phút mỗi lượt.`);
    }
    const n = buf.length;
    const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (const ch of chans) v += ch[i];
      v /= chans.length;
      out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    }
    return out;
  } finally {
    void ctx.close().catch(() => {});
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) s += String.fromCharCode(...bytes.subarray(i, i + STEP));
  return btoa(s);
}

export interface TranscribeOptions {
  model: string;
  language: string;
  /** id nhà cung cấp API; bỏ trống / 'default' = Whisper trên máy. */
  provider?: string;
  /**
   * Whisper trên máy: số tiến trình nhận dạng chạy song song (server chia CPU cho từng tiến trình — lib/speechServer).
   * Bỏ trống = giữ nguyên cấu hình server đang có.
   */
  workers?: number;
  /** Gọi mỗi nhịp poll (và trong lúc gửi âm thanh lên, với status 'uploading'). */
  onUpdate?: (p: SttPoll) => void;
  signal?: AbortSignal;
}

/** PCM → chữ. Ném Error khi lỗi; huỷ qua `signal` thì ném Error('Đã dừng.'). */
export async function transcribe(pcm: Int16Array, opts: TranscribeOptions): Promise<SttPoll> {
  const seconds = pcm.length / SAMPLE_RATE;
  const { id } = await call<{ id: string }>('stt.start', {
    model: opts.model, language: opts.language, provider: opts.provider ?? DEFAULT_PROVIDER,
    ...(opts.workers ? { workers: opts.workers } : {}),
  });
  const cancel = () => { void call('stt.cancel', { id }).catch(() => {}); };
  const aborted = () => opts.signal?.aborted === true;
  try {
    // ~1,5 MB PCM mỗi khúc (≈ 2 MB base64) — nhỏ đủ để đi qua cầu IPC êm.
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const STEP = 1_500_000;
    for (let off = 0; off < bytes.length; off += STEP) {
      if (aborted()) throw new Error('Đã dừng.');
      await call('stt.append', { id, data: toBase64(bytes.subarray(off, off + STEP)) }, 60_000);
      opts.onUpdate?.({
        status: 'uploading', progress: Math.min(1, (off + STEP) / bytes.length), loadPct: null, language: null,
        text: '', error: null, seconds, elapsedMs: 0,
      });
    }
    await call('stt.run', { id });
    for (;;) {
      if (aborted()) throw new Error('Đã dừng.');
      const p = await call<SttPoll>('stt.poll', { id });
      opts.onUpdate?.(p);
      if (p.status === 'done') return p;
      if (p.status === 'error') throw new Error(p.error || 'Nhận dạng lỗi.');
      if (p.status === 'cancelled') throw new Error('Đã dừng.');
      await sleep(600);
    }
  } catch (e) {
    cancel();
    throw e;
  }
}

/** Dòng trạng thái ngắn cho một nhịp poll. */
export function sttStatusText(p: SttPoll): string {
  switch (p.status) {
    case 'uploading': return `Đang chuẩn bị âm thanh… ${Math.round(p.progress * 100)}%`;
    case 'queued': return 'Đang chờ lượt trước chạy xong…';
    case 'loading': return p.loadPct !== null ? `Đang tải model nhận dạng (lần đầu)… ${p.loadPct}%` : 'Đang nạp model nhận dạng…';
    // Âm thanh ngắn chỉ có một đoạn → không có mốc % nào trước khi xong.
    case 'running': return p.progress > 0 ? `Đang nhận dạng… ${Math.round(p.progress * 100)}%` : 'Đang nhận dạng…';
    case 'done': return `Xong — ${fmtDuration(p.seconds)} âm thanh trong ${(p.elapsedMs / 1000).toFixed(1)} giây`;
    case 'cancelled': return 'Đã dừng.';
    default: return p.error || 'Lỗi.';
  }
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return m ? `${m}:${String(s % 60).padStart(2, '0')}` : `${s} giây`;
}

// ── STT: ghi âm từ micro ─────────────────────────────────────────────────────

export interface Recording {
  /** Dừng và lấy bản ghi. */
  stop: () => Promise<Blob>;
  /** Bỏ bản ghi. */
  cancel: () => void;
}

export async function startRecording(): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Máy này không cho ghi âm (không có mediaDevices).');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    const name = (e as DOMException).name;
    throw new Error(
      name === 'NotFoundError' ? 'Không tìm thấy micro nào trên máy.'
        : name === 'NotAllowedError' ? 'Chưa được phép dùng micro — kiểm tra Cài đặt Windows › Quyền riêng tư › Micrô.'
          : `Không mở được micro: ${(e as Error).message}`,
    );
  }
  const rec = new MediaRecorder(stream);
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  rec.start(250);
  const release = () => stream.getTracks().forEach((t) => t.stop());
  return {
    stop: () => new Promise<Blob>((resolve) => {
      rec.onstop = () => { release(); resolve(new Blob(parts, { type: rec.mimeType || 'audio/webm' })); };
      if (rec.state !== 'inactive') rec.stop(); else { release(); resolve(new Blob(parts, { type: rec.mimeType || 'audio/webm' })); }
    }),
    cancel: () => { rec.onstop = null; if (rec.state !== 'inactive') rec.stop(); release(); },
  };
}

// ── TTS ──────────────────────────────────────────────────────────────────────

/** Markdown → chữ đọc được: bỏ ký hiệu, khối code thay bằng một câu ngắn. */
export function mdToSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' (đoạn mã) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/gm, '')
    .replace(/\|/g, ', ')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/https?:\/\/\S+/g, ' (đường dẫn) ')
    .replace(/\n{2,}/g, '. ')
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

const VI_RE = /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/i;

/** Đoán ngôn ngữ đọc cho chế độ "Tự nhận diện" — đủ phân biệt mấy thứ tiếng hay gặp. */
export function guessLang(text: string): string {
  if (VI_RE.test(text)) return 'vi';
  if (/[぀-ヿ]/.test(text)) return 'ja';
  if (/[가-힯]/.test(text)) return 'ko';
  if (/[一-鿿]/.test(text)) return 'zh-CN';
  if (/[฀-๿]/.test(text)) return 'th';
  return 'en';
}

/**
 * Nhà cung cấp đọc + cỡ mỗi lần gọi. Mặc định: Google, TTS_PART ký tự. `provider` là id nhà cung cấp API hoặc model
 * trên máy (LOCAL_TTS_ENGINES). `onPrep`: model trên máy đang tải ở lần dùng đầu (% hoặc null).
 */
export interface TtsVia { provider?: string; partChars?: number; onPrep?: (loadPct: number | null) => void }

/** Cắt văn bản dài thành các phần ≤ `size` ký tự, ưu tiên cuối câu. */
export function ttsParts(text: string, size = TTS_PART): string[] {
  const out: string[] = [];
  let rest = text.replace(/\s+/g, ' ').trim().slice(0, TTS_MAX_CHARS);
  while (rest) {
    if (rest.length <= size) { out.push(rest); break; }
    const head = rest.slice(0, size);
    let cut = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.lastIndexOf('。'));
    if (cut < size * 0.5) cut = head.lastIndexOf(' ');
    if (cut < size * 0.3) cut = size - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  return out.filter(Boolean);
}

const ttsPart = (text: string, lang: string, provider?: string) =>
  call<{ mime: string; chunks: string[] }>('tts', { text, lang, provider: provider ?? DEFAULT_PROVIDER }, 120_000);

/** Trạng thái model TTS trên máy (xem ttsPrepare ở lib/speechServer.ts). */
export interface TtsPrep { ready: boolean; loadPct: number | null; error: string | null }
/** Model TTS trên máy: đã có thì ready; chưa thì bắt đầu tải (chạy nền ở server) và báo %. */
export const ttsPrepare = (provider: string) => call<TtsPrep>('tts.prepare', { provider });

/**
 * Nhà cung cấp là model trên máy thì chờ nó tải xong (lần đầu ~67 MB) trước khi đọc — tải nằm ngoài lượt gọi `tts`
 * nên không vướng hạn 120 s của lượt gọi. `alive()` false (người dùng bấm Dừng) thì thôi chờ.
 */
async function ensureTtsModel(via: TtsVia, alive: () => boolean = () => true): Promise<void> {
  if (!via.provider || !localTtsOf(via.provider)) return;
  for (;;) {
    const s = await ttsPrepare(via.provider);
    if (s.ready) return;
    if (s.error) throw new Error(`Tải model giọng đọc lỗi: ${s.error}`);
    via.onPrep?.(s.loadPct);
    if (!alive()) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Ghép nhiều file WAV thành một: giữ header `fmt ` của file đầu, nối dữ liệu
 * âm thanh, viết lại kích thước. null nếu có file không phải WAV hoặc khác
 * định dạng mẫu (sample rate, số kênh…) — khi đó không ghép được đúng.
 */
function mergeWav(files: Uint8Array[]): Uint8Array | null {
  const tag = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
  let fmt: Uint8Array | null = null;
  const datas: Uint8Array[] = [];
  for (const b of files) {
    if (b.length < 12 || tag(b, 0) !== 'RIFF' || tag(b, 8) !== 'WAVE') return null;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let f: Uint8Array | null = null;
    let d: Uint8Array | null = null;
    for (let i = 12; i + 8 <= b.length;) {
      const id = tag(b, i);
      let size = dv.getUint32(i + 4, true);
      // Một số máy chủ phát dạng stream để size = 0 / 0xFFFFFFFF → lấy tới hết file.
      if (id === 'data' && (size === 0 || i + 8 + size > b.length)) size = b.length - i - 8;
      if (id === 'fmt ') f = b.subarray(i, i + 8 + size);
      else if (id === 'data') { d = b.subarray(i + 8, i + 8 + size); break; }
      i += 8 + size + (size & 1);
    }
    if (!f || !d) return null;
    if (!fmt) fmt = f;
    else if (fmt.length !== f.length || fmt.some((x, j) => x !== f![j])) return null;
    datas.push(d);
  }
  if (!fmt) return null;
  const dataLen = datas.reduce((n, d) => n + d.length, 0);
  const out = new Uint8Array(12 + fmt.length + 8 + dataLen);
  const dv = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  dv.setUint32(4, out.length - 8, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  out.set(fmt, 12);
  let o = 12 + fmt.length;
  out.set([0x64, 0x61, 0x74, 0x61], o); // data
  dv.setUint32(o + 4, dataLen, true);
  o += 8;
  for (const d of datas) { out.set(d, o); o += d.length; }
  return out;
}

/** Cả văn bản → một file audio (định dạng theo nhà cung cấp; Google = MP3). */
export async function ttsToBlob(text: string, lang: string, onProgress?: (done: number, total: number) => void, via: TtsVia = {}): Promise<Blob> {
  const parts = ttsParts(text, via.partChars);
  if (!parts.length) throw new Error('Không có gì để đọc.');
  const real = lang === 'auto' ? guessLang(text) : lang;
  await ensureTtsModel(via);
  const bytes: Uint8Array[] = [];
  let mime = '';
  for (let i = 0; i < parts.length; i++) {
    const r = await ttsPart(parts[i], real, via.provider);
    mime ||= r.mime;
    for (const c of r.chunks) bytes.push(b64ToBytes(c));
    onProgress?.(i + 1, parts.length);
  }
  mime ||= 'audio/mpeg';
  // WAV có header → phải ghép dữ liệu rồi viết lại header, nối thẳng thì trình
  // phát chỉ đọc phần đầu. MP3 / AAC ADTS là chuỗi khung độc lập → nối thẳng.
  if (bytes.length > 1 && /wav/i.test(mime)) {
    const merged = mergeWav(bytes);
    if (merged) return new Blob([merged as BlobPart], { type: mime });
  }
  return new Blob(bytes as BlobPart[], { type: mime });
}

// ── TTS: trình phát dùng chung (mỗi lúc chỉ một nguồn phát) ──────────────────

export interface SpeakState {
  /** Khoá của thứ đang đọc (id tin nhắn, 'tools'…); null = im lặng. */
  key: string | null;
  /** Đang tải phần đầu, chưa ra tiếng. */
  loading: boolean;
  error: string | null;
  /** Đang chuẩn bị (vd "Đang tải model giọng đọc 40%") — chỉ có lúc loading. */
  note?: string | null;
}

let state: SpeakState = { key: null, loading: false, error: null };
const listeners = new Set<() => void>();
let audio: HTMLAudioElement | null = null;
/** Tăng mỗi lần bắt đầu/dừng — vòng phát cũ thấy khác số thì tự thoát. */
let token = 0;

function set(next: SpeakState): void { state = next; listeners.forEach((fn) => fn()); }

export const speaker = {
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  getSnapshot(): SpeakState { return state; },
  getServerSnapshot(): SpeakState { return state; },

  stop(): void {
    token += 1;
    if (audio) { audio.pause(); audio.src = ''; audio = null; }
    if (state.key !== null || state.loading) set({ key: null, loading: false, error: null });
  },

  /** Đọc `text`. Gọi lại với cùng `key` khi đang đọc = dừng. */
  async speak(key: string, text: string, lang = 'auto', via: TtsVia = {}): Promise<void> {
    if (state.key === key) { speaker.stop(); return; }
    speaker.stop();
    const parts = ttsParts(text, via.partChars);
    if (!parts.length) return;
    const my = ++token;
    const real = lang === 'auto' ? guessLang(text) : lang;
    set({ key, loading: true, error: null });
    try {
      await ensureTtsModel({
        ...via,
        onPrep: (pct) => {
          if (my === token) set({ key, loading: true, error: null, note: `Đang tải model giọng đọc${pct === null ? '' : ` ${pct}%`}…` });
          via.onPrep?.(pct);
        },
      }, () => my === token);
      if (my !== token) return;
      // Tải trước phần kế tiếp trong lúc đang phát phần hiện tại → không hẫng giữa chừng.
      let pending = ttsPart(parts[0], real, via.provider);
      for (let i = 0; i < parts.length; i++) {
        const cur = await pending;
        if (my !== token) return;
        if (i + 1 < parts.length) {
          pending = ttsPart(parts[i + 1], real, via.provider);
          pending.catch(() => {}); // lỗi sẽ được bắt ở vòng sau
        }
        set({ key, loading: false, error: null });
        for (const chunk of cur.chunks) {
          if (my !== token) return;
          await playOne(`data:${cur.mime};base64,${chunk}`, my);
        }
      }
      if (my === token) set({ key: null, loading: false, error: null });
    } catch (e) {
      if (my === token) set({ key: null, loading: false, error: (e as Error).message });
    }
  },
};

function playOne(src: string, my: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (my !== token) { resolve(); return; }
    const a = new Audio(src);
    audio = a;
    a.onended = () => resolve();
    a.onpause = () => { if (my !== token) resolve(); };
    a.onerror = () => reject(new Error('Không phát được âm thanh.'));
    a.play().catch((e) => reject(e instanceof Error ? e : new Error(String(e))));
  });
}
