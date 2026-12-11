// STT & TTS — phía server (app/api/speech/route.ts).
//
// ── STT (âm thanh → chữ): Whisper chạy NGAY TRÊN MÁY ─────────────────────────
// Dùng @huggingface/transformers (onnxruntime-node, CPU). Miễn phí, không cần
// key, âm thanh không rời máy. Model tải từ huggingface.co ở lần dùng đầu rồi
// nằm trong data/models/ (đã gitignore).
//
// Whisper KHÔNG chạy trong server này mà trong một TIẾN TRÌNH CON
// (scripts/stt-worker.cjs): onnxruntime-node suy luận đồng bộ trên luồng JS,
// chạy tại chỗ thì cả app đứng hình suốt lúc nhận dạng. File này chỉ giữ hàng
// đợi + trạng thái job và chuyển việc cho tiến trình con qua IPC.
//
// Âm thanh do RENDERER giải mã (WebAudio đọc được mp3/wav/m4a/webm… mà không
// cần ffmpeg) thành PCM 16 kHz mono 16-bit rồi gửi lên theo từng khúc nhỏ —
// body qua cầu apiFetch là chuỗi JSON, gửi một cục vài chục MB thì dễ nghẹn.
// Nhận dạng chạy lâu hơn hạn 120s của cầu nên làm kiểu job + poll (như trợ lý).
// Chạy song song bằng một NHÓM tiến trình con (mặc định 1 — như trước). Người dùng chọn số tiến trình ở
// Giọng nói › Import file (gửi kèm `workers` ở stt.start); mỗi tiến trình được chia `số nhân ÷ N` luồng
// onnxruntime (`STT_THREADS`) để N tiến trình không giành nhau cả CPU. Mỗi tiến trình nạp model riêng → RAM
// nhân N (model small ≈ 0,5–1 GB / tiến trình). Job xếp chung một hàng đợi, tiến trình nào rảnh thì lấy.
// Dừng = kill tiến trình đang chạy job đó (dừng ngay kể cả giữa một đoạn 30 giây, và trả RAM của model).
//
// ── NHÀ CUNG CẤP ─────────────────────────────────────────────────────────────
// Hai thứ trên là nhà cung cấp MẶC ĐỊNH. Người dùng có thể thêm nhà cung cấp
// tích hợp qua API (cấu hình động — lib/speechProviders.ts); khi một job / lượt
// đọc mang `provider` khác 'default' thì việc được chuyển cho
// lib/speechProviderServer.ts (gọi HTTP, không dùng Whisper / Google ở đây).
//
// ── TTS (chữ → âm thanh): Google translate_tts ───────────────────────────────
// Cùng nguồn với nút 🔊 của Dịch nhanh (lib/translateServer.ts): server tải về
// (thẻ <audio> gửi Referer localhost thì Google trả 404) rồi trả MP3 base64.
// Mỗi request Google đọc ~200 ký tự; ở đây một lượt gọi nhận tối đa TTS_PART
// ký tự, client tự cắt văn bản dài thành nhiều lượt và phát nối tiếp.
// LƯU Ý: chữ cần đọc được gửi tới Google.
//
// ── TTS trên máy (LOCAL_TTS_ENGINES — Piper tiếng Việt…) ─────────────────────
// Một tiến trình con scripts/tts-worker.cjs (sherpa-onnx), fork khi cần, tự thoát khi rảnh 10 phút. Model tải ở lần
// dùng đầu: client gọi `tts.prepare` (bắt đầu tải nền, báo %) cho tới khi ready rồi mới gọi `tts` — tải không nằm
// trong lượt gọi `tts` nên không vướng hạn 120 s. Trả WAV (client ghép các phần bằng mergeWav).

import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LOCAL_STT_ENGINES, localEngineOf, localTtsOf, STT_DEFAULT_MODEL, STT_LANGS, STT_LIMITS, STT_MODELS, TTS_PART,
  type LocalSttEngineId, type LocalTtsEngine, type ModelFile, type SttPoll, type SttStatus, type TtsPrep,
} from './speech';
import { DEFAULT_PROVIDER } from './speechProviders';
import { callStt, callTts, providerGet } from './speechProviderServer';

const SAMPLE_RATE = 16_000;
const MODEL_DIR = path.join(process.cwd(), 'data', 'models');
/**
 * Engine chạy trên máy: Whisper (mặc định, scripts/stt-worker.cjs) hoặc một model sherpa-onnx (Zipformer tiếng Việt,
 * Qwen3-ASR, SenseVoice — scripts/sherpa-worker.cjs). Chung giao thức IPC.
 */
type Engine = 'whisper' | LocalSttEngineId;
const workerOf = (e: Engine) => path.join(process.cwd(), 'scripts', e === 'whisper' ? 'stt-worker.cjs' : 'sherpa-worker.cjs');
const KEEP_DONE_MS = 10 * 60_000;

interface Job {
  id: string;
  /** id nhà cung cấp API; null = chạy trên máy (engine ở `engine`). */
  provider: string | null;
  /** Engine trên máy khi `provider` null. */
  engine: Engine;
  /** Để huỷ lượt gọi API đang chờ. */
  abort: AbortController | null;
  model: string;
  language: string;
  /** Ngôn ngữ worker dò được khi language = 'auto'. */
  detected: string | null;
  chunks: Buffer[];
  bytes: number;
  status: SttPoll['status'];
  /** 0..1 — phần âm thanh đã nhận dạng xong. */
  progress: number;
  /** % tải model (chỉ có ở lần đầu dùng model đó). */
  loadPct: number | null;
  text: string;
  error: string | null;
  seconds: number;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
}

type WorkerMsg =
  | { type: 'status'; id: string; status: 'loading' | 'running'; loadPct: number | null }
  | { type: 'progress'; id: string; progress: number; text: string }
  | { type: 'done'; id: string; text: string; language?: string | null }
  | { type: 'error'; id: string; error: string };

/** Một tiến trình nhận dạng trong nhóm (Whisper hoặc SenseVoice). */
interface Slot {
  engine: Engine;
  child: ChildProcess | null;
  /** Số luồng onnxruntime tiến trình này được fork với (0 = để onnxruntime tự chọn — như trước khi có nhóm). */
  threads: number;
  /** Job đang nằm trong tiến trình này + hàm báo "xong" cho hàng đợi. */
  current: { job: Job; settle: () => void } | null;
}

interface Store {
  jobs: Map<string, Job>;
  /** Job Whisper đang chờ tiến trình rảnh. */
  queue: Job[];
  slots: Slot[];
  /** Số tiến trình được phép chạy cùng lúc (người dùng chọn). */
  size: number;
}

const g = globalThis as typeof globalThis & { __speechPool?: Store };
const store = (): Store => (g.__speechPool ??= { jobs: new Map(), queue: [], slots: [], size: 1 });

/** Số luồng CPU logic của máy. */
const CPUS = Math.max(1, typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length);
/** Trần số tiến trình Whisper — quá số nhân thì chỉ thêm RAM, không nhanh hơn. */
export const STT_MAX_WORKERS = Math.max(1, Math.min(8, Math.floor(CPUS / 2)));
/**
 * Luồng onnxruntime cho mỗi tiến trình khi nhóm có `size` tiến trình. size 1 → 0 (để onnxruntime tự chọn, đúng như
 * trước). size > 1 → chia đều số nhân VẬT LÝ (ước bằng nửa số luồng logic — onnxruntime mặc định cũng dùng số nhân
 * vật lý), tối thiểu 1.
 */
const threadsFor = (size: number): number => (size <= 1 ? 0 : Math.max(1, Math.floor(CPUS / 2 / size)));

/**
 * Đổi số tiến trình Whisper. Tiến trình đang RẢNH mà thừa (vượt `size`) hoặc sai số luồng thì tắt (lần dùng sau fork
 * lại đúng cấu hình); tiến trình đang chạy job thì để chạy xong.
 */
export function setSttWorkers(n: number): void {
  const s = store();
  const size = Math.max(1, Math.min(STT_MAX_WORKERS, Math.floor(n) || 1));
  s.size = size;
  const want = threadsFor(size);
  s.slots = s.slots.filter((slot, i) => {
    if (slot.current) return true;
    if (i < size && slot.threads === want) return true;
    killSlot(slot);
    return false;
  });
  dispatch();
}

const localCached = (id: LocalSttEngineId) => {
  const e = LOCAL_STT_ENGINES.find((x) => x.id === id)!;
  const dir = path.join(MODEL_DIR, ...e.repo.split('/'));
  return e.files.every((f) => existsSync(path.join(dir, f)));
};
/** Model của job đã nằm trên máy chưa (chưa thì lần chạy này sẽ tải về). */
const jobModelCached = (job: Job) => (job.engine === 'whisper' ? modelCached(job.model) : localCached(job.engine));

const modelCached = (id: string) =>
  existsSync(path.join(MODEL_DIR, ...id.split('/'), 'onnx', 'decoder_model_merged_quantized.onnx'))
  && existsSync(path.join(MODEL_DIR, ...id.split('/'), 'onnx', 'encoder_model_quantized.onnx'));

function sweep(): void {
  const now = Date.now();
  for (const [id, j] of store().jobs) {
    const stale = j.endedAt ? now - j.endedAt > KEEP_DONE_MS : j.status === 'uploading' && now - j.createdAt > KEEP_DONE_MS;
    if (stale) store().jobs.delete(id);
  }
}

// ── API cho route ────────────────────────────────────────────────────────────

export function sttStatus(): SttStatus {
  return {
    models: STT_MODELS.map((m) => ({ ...m, cached: modelCached(m.id) })),
    local: Object.fromEntries(LOCAL_STT_ENGINES.map((e) => [e.id, { cached: localCached(e.id), sizeMb: e.sizeMb }])),
    busy: store().slots.some((x) => x.current !== null),
  };
}

export function sttStart(body: Record<string, unknown>): { id: string } {
  const local = localEngineOf(typeof body.provider === 'string' ? body.provider : null);
  const engine: Engine = local ? local.id : 'whisper';
  const provider = local || typeof body.provider !== 'string' || !body.provider || body.provider === DEFAULT_PROVIDER
    ? null : body.provider;
  // Model Whisper chỉ có nghĩa với Whisper trên máy (model sherpa-onnx mỗi loại chỉ có một bản).
  const model = provider || local ? STT_DEFAULT_MODEL : STT_MODELS.find((m) => m.id === body.model)?.id;
  if (!model) throw new Error(`model: ${STT_MODELS.map((m) => m.id).join(' | ')}`);
  const langs = local ? local.langs : STT_LANGS;
  const language = langs.find((l) => l.id === body.language)?.id;
  if (!language) {
    throw new Error(local
      ? `${local.short} không hỗ trợ ngôn ngữ "${String(body.language)}" — chỉ nhận: ${langs.map((l) => l.id).join(', ')}`
      : `language: ${langs.map((l) => l.id).join(' | ')}`);
  }
  if (!provider && typeof body.workers === 'number') setSttWorkers(body.workers);
  sweep();
  const job: Job = {
    id: `stt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    provider, engine, abort: null, model, language, detected: null, chunks: [], bytes: 0, status: 'uploading', progress: 0, loadPct: null,
    text: '', error: null, seconds: 0, createdAt: Date.now(), startedAt: null, endedAt: null,
  };
  store().jobs.set(job.id, job);
  return { id: job.id };
}

function need(id: unknown): Job {
  const job = typeof id === 'string' ? store().jobs.get(id) : undefined;
  if (!job) throw new Error('Không còn lượt nhận dạng này (server vừa khởi động lại?) — thử lại giúp.');
  return job;
}

/** Nhận thêm một khúc PCM 16-bit (base64). */
export function sttAppend(id: unknown, data: unknown): { bytes: number } {
  const job = need(id);
  if (job.status !== 'uploading') throw new Error('Lượt này đã bắt đầu chạy, không nhận thêm âm thanh.');
  if (typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('Dữ liệu âm thanh không hợp lệ.');
  const buf = Buffer.from(data, 'base64');
  if (buf.length % 2) throw new Error('Khúc PCM phải có số byte chẵn (16-bit).');
  const max = STT_LIMITS.maxSeconds * SAMPLE_RATE * 2;
  if (job.bytes + buf.length > max) {
    store().jobs.delete(job.id);
    throw new Error(`Âm thanh dài quá ${Math.round(STT_LIMITS.maxSeconds / 60)} phút — cắt bớt rồi thử lại.`);
  }
  job.chunks.push(buf);
  job.bytes += buf.length;
  return { bytes: job.bytes };
}

/** Đã gửi đủ âm thanh → xếp hàng chạy. */
export function sttRun(id: unknown): { ok: true } {
  const job = need(id);
  if (job.status !== 'uploading') return { ok: true };
  if (job.bytes < SAMPLE_RATE * 2 * 0.3) throw new Error('Âm thanh quá ngắn (dưới 0,3 giây).');
  job.seconds = job.bytes / 2 / SAMPLE_RATE;
  if (job.provider) {
    // Gọi API chỉ là chờ mạng → không cần xếp hàng sau Whisper.
    void runApiJob(job);
    return { ok: true };
  }
  job.status = 'queued';
  store().queue.push(job);
  dispatch();
  return { ok: true };
}

export function sttPoll(id: unknown): SttPoll {
  const j = need(id);
  return {
    status: j.status, progress: j.progress, loadPct: j.loadPct, text: j.text, error: j.error,
    seconds: j.seconds, elapsedMs: j.startedAt ? (j.endedAt ?? Date.now()) - j.startedAt : 0,
    language: j.detected ?? (j.language === 'auto' ? null : j.language),
  };
}

export function sttCancel(id: unknown): void {
  const s = store();
  const job = typeof id === 'string' ? s.jobs.get(id) : undefined;
  if (!job || job.endedAt) return;
  finish(job, 'cancelled', null);
  job.abort?.abort();
  s.queue = s.queue.filter((x) => x !== job);
  // Đang chạy trong tiến trình con → kill luôn: suy luận là đồng bộ, không có
  // cách nào chen ngang giữa một đoạn. Lần sau sẽ fork tiến trình mới.
  const slot = s.slots.find((x) => x.current?.job === job);
  if (slot) killSlot(slot);
}

// ── Job qua nhà cung cấp API ─────────────────────────────────────────────────

async function runApiJob(job: Job): Promise<void> {
  job.startedAt = Date.now();
  job.status = 'running';
  const pcm = Buffer.concat(job.chunks);
  job.chunks = [];
  job.abort = new AbortController();
  try {
    const p = await providerGet(job.provider, 'stt');
    const r = await callStt(p, pcm, job.language, job.abort.signal);
    job.text = r.text;
    job.progress = 1;
    finish(job, 'done', null);
  } catch (e) {
    finish(job, 'error', (e as Error).message); // đã bị huỷ thì finish() bỏ qua
  } finally {
    job.abort = null;
  }
}

// ── Tiến trình con ───────────────────────────────────────────────────────────

function finish(job: Job, status: Job['status'], error: string | null): void {
  if (job.endedAt) return;
  job.status = status;
  job.error = error;
  job.endedAt = Date.now();
  job.chunks = [];
}

function killSlot(slot: Slot): void {
  const child = slot.child;
  slot.child = null;
  if (child && child.exitCode === null) { try { child.kill(); } catch { /* đã thoát */ } }
  // 'exit' của child sẽ settle job đang chạy; phòng khi không bắn thì settle luôn.
  const cur = slot.current;
  if (cur) { slot.current = null; cur.settle(); }
}

/** Giao job đang chờ cho tiến trình rảnh (mở thêm tiến trình nếu nhóm chưa đủ `size`). */
function dispatch(): void {
  const s = store();
  for (;;) {
    s.queue = s.queue.filter((j) => !j.endedAt); // đã huỷ lúc còn xếp hàng
    if (!s.queue.length) return;
    // Model chưa có trên máy: chỉ MỘT tiến trình chạy (nó tải model về) — nhiều tiến trình cùng ghi một thư mục
    // cache là hỏng file. Tải xong (job đầu chạy xong) thì nhóm mới mở rộng.
    const next = s.queue[0];
    if (!jobModelCached(next) && s.slots.some((x) => x.current)) return;
    // Ưu tiên tiến trình rảnh CÙNG engine (model đã nạp sẵn); nhóm chưa đủ thì mở thêm; hết chỗ thì thay một tiến
    // trình rảnh khác engine (đổi nhà cung cấp giữa chừng: Whisper → SenseVoice).
    const live = s.slots.slice(0, s.size);
    let slot = live.find((x) => !x.current && x.engine === next.engine);
    if (!slot && s.slots.length < s.size) {
      slot = { engine: next.engine, child: null, threads: threadsFor(s.size), current: null };
      s.slots.push(slot);
    }
    if (!slot) {
      const other = live.find((x) => !x.current);
      if (other) {
        killSlot(other);
        other.engine = next.engine;
        other.threads = threadsFor(s.size);
        slot = other;
      }
    }
    if (!slot) return;
    runJob(s.queue.shift()!, slot);
  }
}

function onMessage(slot: Slot, m: WorkerMsg): void {
  const cur = slot.current;
  if (!cur || cur.job.id !== m.id || cur.job.endedAt) return;
  const job = cur.job;
  if (m.type === 'status') { job.status = m.status; job.loadPct = m.loadPct; return; }
  if (m.type === 'progress') { job.progress = m.progress; job.text = m.text; return; }
  if (m.type === 'done') { job.text = m.text; job.detected = m.language ?? null; job.progress = 1; finish(job, 'done', null); }
  else {
    finish(job, 'error', /fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|network/i.test(m.error)
      ? `Không tải được model nhận dạng (cần mạng ở lần đầu): ${m.error}`
      : `Nhận dạng lỗi: ${m.error}`);
  }
  slot.current = null;
  cur.settle();
}

function worker(slot: Slot): ChildProcess {
  if (slot.child && slot.child.connected && slot.child.exitCode === null) return slot.child;
  // Server của bản desktop chạy bằng Electron-làm-Node (process.execPath là
  // electron.exe) → tiến trình con cũng phải mang ELECTRON_RUN_AS_NODE, không
  // thì nó mở ra một cửa sổ app thay vì chạy script.
  const child = fork(workerOf(slot.engine), [], {
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', STT_THREADS: String(slot.threads) },
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString('utf8')).slice(-600); });
  child.on('message', (m) => onMessage(slot, m as WorkerMsg));
  const gone = (why: string) => {
    // Tiến trình đã bị tách khỏi slot (killSlot — dừng / thu nhỏ nhóm) thì killSlot đã tự settle; slot có thể đang
    // chạy job MỚI trong tiến trình khác, đừng đánh lỗi nhầm job đó.
    if (slot.child !== child) return;
    slot.child = null;
    const running = slot.current;
    if (!running) return;
    slot.current = null;
    finish(running.job, 'error', `Tiến trình nhận dạng dừng đột ngột (${why})${stderr.trim() ? `: ${stderr.trim().split('\n').pop()}` : ''}`);
    running.settle();
  };
  child.on('error', (e) => gone(e.message));
  child.on('exit', (code, signal) => gone(signal ? `tín hiệu ${signal}` : `mã ${code}`));
  slot.child = child;
  return child;
}

function runJob(job: Job, slot: Slot): void {
  job.startedAt = Date.now();
  job.status = 'loading';
  const pcm = Buffer.concat(job.chunks);
  job.chunks = [];
  // Xong (kể cả lỗi / bị huỷ) → tiến trình rảnh → lấy job kế. Tiến trình thừa sau khi nhóm thu nhỏ thì tắt.
  const settle = () => {
    const s = store();
    const at = s.slots.indexOf(slot);
    if (at >= s.size || (at >= 0 && slot.threads !== threadsFor(s.size))) { killSlot(slot); s.slots.splice(s.slots.indexOf(slot), 1); }
    dispatch();
  };
  slot.current = { job, settle };
  try {
    worker(slot).send({
      type: 'run', id: job.id, model: job.model, language: job.language, pcm,
      modelDir: MODEL_DIR, downloading: !jobModelCached(job),
      ...(job.engine !== 'whisper' ? (() => {
        const e = LOCAL_STT_ENGINES.find((x) => x.id === job.engine)!;
        return { engine: e.id, repo: e.repo, files: e.files };
      })() : {}),
    }, (err) => {
      if (!err || slot.current?.job !== job) return;
      slot.current = null;
      finish(job, 'error', `Không gửi được âm thanh cho tiến trình nhận dạng: ${err.message}`);
      settle();
    });
  } catch (e) {
    slot.current = null;
    finish(job, 'error', `Không khởi động được tiến trình nhận dạng: ${(e as Error).message}`);
    settle();
  }
}

// ── TTS ──────────────────────────────────────────────────────────────────────

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const TTS_CHUNK = 190;

/** Cắt theo câu → dấu phẩy → khoảng trắng để mỗi mẩu vừa một request Google. */
function ttsChunks(text: string): string[] {
  const out: string[] = [];
  let rest = text.replace(/\s+/g, ' ').trim();
  while (rest) {
    if (rest.length <= TTS_CHUNK) { out.push(rest); break; }
    const head = rest.slice(0, TTS_CHUNK);
    let cut = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.lastIndexOf('。'));
    if (cut < 60) cut = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(': '), head.lastIndexOf('，'));
    if (cut < 60) cut = head.lastIndexOf(' ');
    if (cut < 20) cut = TTS_CHUNK - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  return out.filter(Boolean);
}

async function ttsOne(part: string, lang: string, idx: number, total: number): Promise<string> {
  const url = `https://translate.googleapis.com/translate_tts?client=gtx&ie=UTF-8&tl=${encodeURIComponent(lang)}`
    + `&total=${total}&idx=${idx}&textlen=${part.length}&q=${encodeURIComponent(part)}`;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Google đọc lỗi HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer()).toString('base64');
    } catch (e) { lastErr = e; }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Một phần văn bản (≤ TTS_PART ký tự) → các mẩu MP3 base64, phát lần lượt. */
export async function tts(textRaw: unknown, langRaw: unknown, providerRaw?: unknown): Promise<{ mime: string; chunks: string[] }> {
  const text = String(textRaw ?? '').trim();
  if (!text) throw new Error('Không có gì để đọc.');
  const local = localTtsOf(typeof providerRaw === 'string' ? providerRaw : null);
  if (local) {
    if (text.length > local.partChars + 200) throw new Error(`Mỗi lượt đọc của ${local.short} tối đa ${local.partChars} ký tự.`);
    const wav = await ttsWorkerCall(local, { type: 'run', text });
    return { mime: 'audio/wav', chunks: [wav.toString('base64')] };
  }
  if (typeof providerRaw === 'string' && providerRaw && providerRaw !== DEFAULT_PROVIDER) {
    const p = await providerGet(providerRaw, 'tts');
    if (text.length > (p.maxChars ?? 2000) + 200) throw new Error(`Mỗi lượt đọc của ${p.name} tối đa ${p.maxChars ?? 2000} ký tự.`);
    const r = await callTts(p, text, String(langRaw ?? 'vi'));
    return { mime: r.mime, chunks: r.chunks };
  }
  if (text.length > TTS_PART + 200) throw new Error(`Mỗi lượt đọc tối đa ${TTS_PART} ký tự.`);
  const lang = String(langRaw ?? '');
  if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(lang)) throw new Error(`Mã ngôn ngữ đọc không hợp lệ: "${lang}"`);
  const parts = ttsChunks(text);
  const chunks: string[] = new Array(parts.length);
  // 4 request song song — đủ nhanh mà không dội Google.
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, parts.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= parts.length) return;
      chunks[i] = await ttsOne(parts[i], lang, i, parts.length);
    }
  }));
  return { mime: 'audio/mpeg', chunks };
}

// ── TTS trên máy ─────────────────────────────────────────────────────────────

type TtsWorkerMsg =
  | { type: 'status'; id: string; loadPct: number | null }
  | { type: 'ready'; id: string }
  | { type: 'done'; id: string; wav: Uint8Array }
  | { type: 'error'; id: string; error: string };

interface TtsStore {
  child: ChildProcess | null;
  seq: number;
  /** Việc đang chờ tiến trình con trả lời, theo id. */
  pending: Map<string, { resolve: (wav: Buffer | null) => void; reject: (e: Error) => void }>;
  /** Tải model đang chạy / vừa lỗi, theo engine id. */
  prep: Map<string, { loadPct: number | null; error: string | null; running: boolean }>;
}

const gt = globalThis as typeof globalThis & { __ttsLocal?: TtsStore };
const ttsStore = (): TtsStore => (gt.__ttsLocal ??= { child: null, seq: 0, pending: new Map(), prep: new Map() });

const fileCheck = (f: ModelFile) => (typeof f === 'string' ? f : f.name);
const ttsCached = (e: LocalTtsEngine) => {
  const dir = path.join(MODEL_DIR, ...e.repo.split('/'));
  return e.files.every((f) => existsSync(path.join(dir, ...fileCheck(f).split('/'))));
};

function ttsChild(): ChildProcess {
  const st = ttsStore();
  if (st.child && st.child.connected && st.child.exitCode === null) return st.child;
  // Như worker() của STT: bản desktop chạy server bằng Electron-làm-Node → con cũng phải ELECTRON_RUN_AS_NODE.
  const child = fork(path.join(process.cwd(), 'scripts', 'tts-worker.cjs'), [], {
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  // sherpa-onnx ghi cảnh báo (từ không có trong từ điển…) ra stderr — chỉ giữ đuôi để báo khi tiến trình chết.
  child.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString('utf8')).slice(-600); });
  child.on('message', (raw) => {
    const m = raw as TtsWorkerMsg;
    const p = st.pending.get(m.id);
    if (m.type === 'status') {
      for (const [k, v] of st.prep) if (m.id.startsWith(`prep:${k}:`)) v.loadPct = m.loadPct;
      return;
    }
    if (!p) return;
    st.pending.delete(m.id);
    if (m.type === 'error') p.reject(new Error(m.error));
    else p.resolve(m.type === 'done' ? Buffer.from(m.wav) : null);
  });
  const gone = (why: string) => {
    if (st.child !== child) return;
    st.child = null;
    const tail = stderr.trim().split('\n').pop();
    const err = new Error(`Tiến trình đọc giọng nói dừng đột ngột (${why})${tail ? `: ${tail}` : ''}`);
    for (const p of st.pending.values()) p.reject(err);
    st.pending.clear();
  };
  child.on('error', (e) => gone(e.message));
  child.on('exit', (code, signal) => gone(signal ? `tín hiệu ${signal}` : `mã ${code}`));
  st.child = child;
  return child;
}

/** Gửi một việc cho tiến trình con; `run` trả WAV, `prepare` trả null. */
function ttsWorkerCall(e: LocalTtsEngine, msg: { type: 'run'; text: string } | { type: 'prepare' }, id?: string): Promise<Buffer> {
  const st = ttsStore();
  const rid = id ?? `tts:${++st.seq}`;
  return new Promise<Buffer>((resolve, reject) => {
    st.pending.set(rid, { resolve: (b) => resolve(b ?? Buffer.alloc(0)), reject });
    ttsChild().send({ ...msg, id: rid, engine: e.id, modelDir: MODEL_DIR, repo: e.repo, files: e.files });
  });
}

/** Model TTS trên máy: có rồi → ready; chưa → bắt đầu tải nền (một lần) và báo %. */
export function ttsPrepare(providerRaw: unknown): TtsPrep {
  const e = localTtsOf(typeof providerRaw === 'string' ? providerRaw : null);
  if (!e) throw new Error(`Không phải model đọc chạy trên máy: "${String(providerRaw)}"`);
  if (ttsCached(e)) return { ready: true, loadPct: null, error: null };
  const st = ttsStore();
  const cur = st.prep.get(e.id);
  if (cur?.running) return { ready: false, loadPct: cur.loadPct, error: null };
  // Lỗi lần trước: báo một lần rồi cho thử lại ở lần hỏi sau.
  if (cur?.error) { st.prep.delete(e.id); return { ready: false, loadPct: null, error: cur.error }; }
  const state = { loadPct: 0 as number | null, error: null as string | null, running: true };
  st.prep.set(e.id, state);
  ttsWorkerCall(e, { type: 'prepare' }, `prep:${e.id}:${++st.seq}`)
    .then(() => { st.prep.delete(e.id); })
    .catch((err: Error) => { state.running = false; state.error = err.message; });
  return { ready: false, loadPct: 0, error: null };
}
