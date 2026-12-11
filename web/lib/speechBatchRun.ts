// Giọng nói › Import file — BỘ CHẠY + trạng thái, nằm NGOÀI React (store module,
// useSyncExternalStore). Vì sao: SpeechPanel bị unmount khi chuyển sang công cụ
// khác trong tab Tools; để trạng thái trong component thì rời đi là mất bảng và
// lượt đang chạy bị huỷ. Ở đây lượt chạy cứ tiếp tục, quay lại là thấy tiến độ.
//
// TỐC ĐỘ:
//   · Gộp trùng: các dòng cùng nguồn (STT) / cùng chữ (TTS), cùng ngôn ngữ, cùng
//     nhà cung cấp + model chỉ chạy MỘT lần, dòng sau dùng lại kết quả. Kết quả
//     đã có trong phiên cũng được dùng lại khi chạy tiếp / chạy lại.
//   · Song song N việc (đổi được lúc đang chạy). STT bằng Whisper trên máy: server
//     chỉ nhận dạng một job mỗi lúc (CPU) nhưng có hàng đợi, nên N việc song song
//     = tải + giải mã + gửi âm thanh của file sau chồng lên lúc file trước đang
//     nhận dạng — Whisper không phải ngồi chờ mạng. STT qua API / TTS: song song thật.
//   · Lỗi mạng tạm thời (429, 5xx, timeout) tự thử lại 2 lần, giãn cách tăng dần.

import {
  localEngineOf, sttLangsFor, TTS_LANGS, TTS_MAX_CHARS, decodeToPcm16k, guessLang, sttStatusText, transcribe, ttsToBlob,
} from './speech';
import {
  DEFAULT_MAX_ROWS, TTS_EXPIRY_DAYS, TTS_EXPIRY_RULE, TTS_PREFIX_ROOT, cellText, dedupeKey, readWorkbook, suggest, tableOf,
  type BatchKind, type BatchSuggestion, type BatchTable, type RowResult, type SheetData,
} from './speechBatch';
import { extOfMime } from './speechProviders';
import { listMinioBuckets, minioEnsureExpiry, minioMakeBucket, minioPresign, uploadMinioFiles } from './minio';
import type { AiTurn } from './aiChat';
import { askAi, buildAiData, buildAiQuestion, parseAiAnswer, type AiTag } from './speechBatchAi';
import { readLocal, writeLocal } from './localKeys';

/** Số việc chạy cùng lúc tối đa (tải file + giải mã + gửi; nhà cung cấp API thì gọi song song thật). */
export const MAX_CONCURRENCY = 32;

/** Giới hạn dòng người dùng chọn lần trước (0 = không giới hạn) — nhớ cho file sau. */
const MAX_ROWS_KEY = 'speech.batchMaxRows';
function loadMaxRows(): number {
  const n = Number(readLocal(MAX_ROWS_KEY));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_ROWS;
}

const LINK_SEC = 7 * 24 * 3600;
const SAMPLE_RATE = 16_000;

export interface BatchInput {
  fileName: string;
  sheets: SheetData[];
  sheetIdx: number;
  headerRow: number;
  kind: BatchKind;
  targetCol: number;
  /** -1 = không dùng cột ngôn ngữ. */
  langCol: number;
  /** Cột hiện trong bảng kết quả (ngoài cột đích). */
  infoCols: number[];
  /** Chỉ nạp N dòng dữ liệu đầu của sheet; 0 = không giới hạn. */
  maxRows: number;
}

export type StorageRun =
  | { type: 'local'; dir: string; sub: string }
  | { type: 'minio'; connId: string; connName: string; bucket: string; prefix: string; expiryNote: string; expiryOk: boolean };

export type StorageChoice =
  | { type: 'local'; dir: string }
  | { type: 'minio'; connId: string; connName: string; bucket: string };

export interface RunOptions {
  /** Ngôn ngữ cho ô ngôn ngữ trống / khi không dùng cột ngôn ngữ. */
  language: string;
  providerId?: string;
  providerName: string;
  /** STT Whisper trên máy. */
  model?: string;
  /** STT: thư mục gốc cho đường dẫn tương đối. */
  baseDir?: string;
  /** STT Whisper trên máy: số tiến trình nhận dạng song song (1 = như trước). */
  sttWorkers?: number;
  /** TTS: cỡ mỗi lần gọi của nhà cung cấp. */
  partChars?: number;
  storage?: StorageChoice;
}

export interface AiState {
  running: boolean;
  /** Câu hỏi đang / vừa hỏi. */
  question: string;
  /** Chữ trả lời thô (kể cả khối <dong_khop>). */
  raw: string;
  error: string | null;
  /** Dòng trợ lý chọn, theo CHỈ SỐ dòng trong bảng; null = câu trả lời không kèm danh sách dòng. */
  tags: Record<number, AiTag> | null;
  /** Câu hỏi đã gắn nhãn cho `tags` (cho tiêu đề cột AI khi xuất). */
  tagQuestion: string | null;
  history: AiTurn[];
}
const AI_EMPTY: AiState = { running: false, question: '', raw: '', error: null, tags: null, tagQuestion: null, history: [] };

export interface BatchState {
  input: BatchInput | null;
  table: BatchTable | null;
  /** Tổng số dòng dữ liệu của sheet (trước khi cắt theo `input.maxRows`). */
  totalRows: number;
  suggestion: BatchSuggestion | null;
  results: RowResult[];
  phase: 'idle' | 'running' | 'pausing';
  concurrency: number;
  /** Lượt đang / vừa chạy: số việc thật (sau gộp trùng) để tính tiến độ + thời gian còn lại. */
  run: { startedAt: number; jobs: number; finished: number; endedAt: number | null } | null;
  storage: StorageRun | null;
  /** Cấu hình lượt gần nhất (cho file xuất). */
  lastOptions: RunOptions | null;
  error: string | null;
  loading: boolean;
  ai: AiState;
}

const EMPTY: BatchState = {
  input: null, table: null, totalRows: 0, suggestion: null, results: [], phase: 'idle', concurrency: 3,
  run: null, storage: null, lastOptions: null, error: null, loading: false, ai: AI_EMPTY,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function rebuild(input: BatchInput): Pick<BatchState, 'table' | 'totalRows' | 'results'> {
  const sheet = input.sheets[input.sheetIdx];
  const full = sheet ? tableOf(sheet, input.headerRow) : { headers: [], rows: [] };
  const cap = input.maxRows > 0 ? input.maxRows : Infinity;
  const table = full.rows.length > cap ? { ...full, rows: full.rows.slice(0, cap) } : full;
  return { table, totalRows: full.rows.length, results: table.rows.map(() => ({ status: 'pending' as const })) };
}

// ── Nguồn / lưu ─────────────────────────────────────────────────────────────

export async function fetchSource(source: string, baseDir: string, signal?: AbortSignal): Promise<Blob> {
  const r = await fetch('/api/speech/source', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, baseDir }), signal,
  });
  if (!r.ok) {
    const data = (await r.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${r.status}`);
  }
  return r.blob();
}

async function saveLocal(run: { dir: string; sub: string }, name: string, blob: Blob): Promise<string> {
  const form = new FormData();
  form.set('dir', run.dir);
  form.set('sub', run.sub);
  form.set('name', name);
  form.set('file', blob, name);
  const r = await fetch('/api/speech/save', { method: 'POST', headers: { 'x-devbox-save': '1' }, body: form });
  const data = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; result?: { path: string } };
  if (!r.ok || !data.ok || !data.result) throw new Error(data.error || `HTTP ${r.status}`);
  return data.result.path;
}

async function audioSeconds(blob: Blob): Promise<number | undefined> {
  const ctx = new AudioContext();
  try { return (await ctx.decodeAudioData(await blob.arrayBuffer())).duration; } catch { return undefined; } finally { void ctx.close().catch(() => {}); }
}

function slug(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).toLowerCase() || 'audio';
}

// ── Một việc ────────────────────────────────────────────────────────────────

interface Job { lead: number; followers: number[]; value: string; lang: string; key: string }

const transient = (m: string) => /HTTP (408|425|429|5\d\d)|fetch failed|network|timeout|timed out|ECONN|ETIMEDOUT|ENOTFOUND|socket/i.test(m);

// ── Kho theo tab ────────────────────────────────────────────────────────────
// Mỗi tab "Import file" của menu Giọng nói có một kho riêng (createSpeechBatch) — các tab chạy song song độc lập;
// Whisper / model trên máy dùng chung nhóm tiến trình ở server nên các tab xếp hàng chia CPU. Kho chỉ nằm trong bộ
// nhớ: chuyển màn hình vẫn còn, thoát app là mất.

export function createSpeechBatch() {
  let state: BatchState = EMPTY;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<BatchState>) => { state = { ...state, ...patch }; listeners.forEach((fn) => fn()); };
  /** Kết quả đã xong trong phiên, theo khoá gộp trùng (+ nhà cung cấp / model). */
  let cache = new Map<string, RowResult>();
  let abort: AbortController | null = null;
  let pump: (() => void) | null = null;
  let aiAbort: AbortController | null = null;

  function patchRow(i: number, p: Partial<RowResult>): void {
    const results = state.results.slice();
    results[i] = { ...results[i], ...p };
    set({ results });
  }

  function patchRows(idx: number[], p: (r: RowResult) => RowResult): void {
    if (!idx.length) return;
    const results = state.results.slice();
    for (const i of idx) results[i] = p(results[i]);
    set({ results });
  }

  async function prepareStorage(choice: StorageChoice): Promise<StorageRun> {
    const prev = state.storage;
    if (choice.type === 'local') {
      if (prev?.type === 'local' && prev.dir === choice.dir) return prev;
      const d = new Date();
      const sub = `devbox-tts-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      return { type: 'local', dir: choice.dir, sub };
    }
    if (prev?.type === 'minio' && prev.connId === choice.connId && prev.bucket === choice.bucket) return prev;
    const have = (await listMinioBuckets(choice.connId)).map((b) => b.name);
    if (!have.includes(choice.bucket)) await minioMakeBucket(choice.connId, choice.bucket);
    let expiryNote: string;
    let expiryOk = true;
    try {
      const r = await minioEnsureExpiry(choice.connId, choice.bucket, TTS_PREFIX_ROOT, TTS_EXPIRY_DAYS, TTS_EXPIRY_RULE);
      expiryNote = r.changed ? `đã đặt luật tự xoá cho ${TTS_PREFIX_ROOT}` : `luật tự xoá cho ${TTS_PREFIX_ROOT} đã có sẵn`;
    } catch (e) {
      expiryOk = false;
      expiryNote = `KHÔNG đặt được luật tự xoá (${(e as Error).message}) — file sẽ không tự xoá`;
    }
    const d = new Date();
    const prefix = `${TTS_PREFIX_ROOT}${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}/${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}/`;
    return { type: 'minio', connId: choice.connId, connName: choice.connName, bucket: choice.bucket, prefix, expiryNote, expiryOk };
  }

  async function runStt(job: Job, opts: RunOptions, signal: AbortSignal): Promise<Partial<RowResult>> {
    const t0 = performance.now();
    patchRow(job.lead, { step: 'Đang tải file…' });
    const blob = await fetchSource(job.value, opts.baseDir ?? '', signal);
    patchRow(job.lead, { step: 'Đang giải mã…' });
    const pcm = await decodeToPcm16k(blob);
    if (signal.aborted) throw new Error('Đã dừng.');
    const p = await transcribe(pcm, {
      model: opts.model ?? '', language: job.lang, provider: opts.providerId, signal,
      // Engine trên máy (Whisper, SenseVoice) mới có nhóm tiến trình; nhà cung cấp API thì không.
      workers: opts.providerId && !localEngineOf(opts.providerId) ? undefined : opts.sttWorkers,
      onUpdate: (u) => patchRow(job.lead, { step: u.status === 'queued' ? 'Chờ lượt nhận dạng…' : sttStatusText(u) }),
    });
    const text = p.text.trim();
    return {
      status: 'done', text, chars: text.length, seconds: pcm.length / SAMPLE_RATE, elapsedMs: performance.now() - t0,
      language: p.language ? (job.lang === 'auto' ? `${p.language} (tự nhận)` : p.language) : job.lang,
      provider: opts.providerName, model: opts.providerId ? undefined : opts.model,
      error: text ? undefined : 'không nghe ra chữ nào',
    };
  }

  async function runTts(job: Job, opts: RunOptions, storage: StorageRun, signal: AbortSignal): Promise<Partial<RowResult>> {
    const t0 = performance.now();
    if (job.value.length > TTS_MAX_CHARS) throw new Error(`dài ${job.value.length} ký tự — tối đa ${TTS_MAX_CHARS}`);
    const language = job.lang === 'auto' ? guessLang(job.value) : job.lang;
    patchRow(job.lead, { step: 'Đang đọc…' });
    const via = opts.providerId ? {
      provider: opts.providerId, partChars: opts.partChars,
      // Model đọc trên máy tải ở lần dùng đầu.
      onPrep: (pct: number | null) => patchRow(job.lead, { step: `Đang tải model giọng đọc${pct === null ? '' : ` ${pct}%`}…` }),
    } : {};
    const blob = await ttsToBlob(job.value, language, (d, t) => patchRow(job.lead, { step: t > 1 ? `Đang đọc… ${d}/${t}` : 'Đang đọc…' }), via);
    if (signal.aborted) throw new Error('Đã dừng.');
    const seconds = await audioSeconds(blob);
    const mime = blob.type || 'audio/mpeg';
    const rowNo = state.table?.rows[job.lead]?.rowNo ?? job.lead + 1;
    const name = `${pad(rowNo, 4)}-${slug(job.value)}.${extOfMime(mime)}`;
    const meta = { status: 'done' as const, mime, bytes: blob.size, seconds, chars: job.value.length, language, provider: opts.providerName };
    if (storage.type === 'local') {
      patchRow(job.lead, { step: 'Đang lưu vào máy…' });
      const file = await saveLocal(storage, name, blob);
      return { ...meta, file, elapsedMs: performance.now() - t0 };
    }
    patchRow(job.lead, { step: 'Đang lưu lên MinIO…' });
    const up = await uploadMinioFiles(storage.connId, storage.bucket, storage.prefix, [new File([blob], name, { type: mime })]);
    const object = up.uploaded[0]?.name ?? `${storage.prefix}${name}`;
    const { url } = await minioPresign(storage.connId, storage.bucket, object, LINK_SEC);
    return {
      ...meta, connId: storage.connId, bucket: storage.bucket, object, url,
      urlExpires: new Date(Date.now() + LINK_SEC * 1000).toISOString(), elapsedMs: performance.now() - t0,
    };
  }

  /** Ghi kết quả của việc cho dòng chính + các dòng trùng. */
  function settle(job: Job, r: Partial<RowResult>): void {
    const at = new Date().toISOString();
    const leadNo = state.table?.rows[job.lead]?.rowNo;
    const results = state.results.slice();
    results[job.lead] = { ...results[job.lead], ...r, step: undefined, at, dupOf: undefined };
    for (const f of job.followers) results[f] = { ...results[job.lead], dupOf: leadNo };
    set({ results });
  }

  const api = {
    subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
    getSnapshot(): BatchState { return state; },
    getServerSnapshot(): BatchState { return EMPTY; },

    async load(file: File): Promise<void> {
      if (state.phase !== 'idle') return;
      set({ loading: true, error: null });
      try {
        const sheets = await readWorkbook(file);
        // Sheet đầu có dữ liệu.
        const sheetIdx = Math.max(0, sheets.findIndex((s) => s.rows.length > 1));
        const base: BatchInput = { fileName: file.name, sheets, sheetIdx, headerRow: 1, kind: 'stt', targetCol: 0, langCol: -1, infoCols: [], maxRows: loadMaxRows() };
        const built = rebuild(base);
        const sg = suggest(built.table!);
        cache = new Map();
        set({
          ...built, loading: false, suggestion: sg, run: null, storage: null, ai: AI_EMPTY,
          input: { ...base, kind: sg.kind, targetCol: sg.kind === 'stt' ? sg.stt : sg.tts, langCol: sg.lang, infoCols: sg.info },
        });
      } catch (e) {
        set({ loading: false, error: (e as Error).message });
      }
    },

    /**
     * Đổi giới hạn dòng (0 = không giới hạn). Chỉ cắt / nối thêm phần ĐUÔI của bảng: dòng đã chạy vẫn giữ kết quả
     * (chỉ số dòng không đổi vì luôn lấy N dòng ĐẦU). Nhớ cho file sau.
     */
    setMaxRows(n: number): void {
      if (!state.input || state.phase !== 'idle') return;
      const maxRows = Math.max(0, Math.floor(n) || 0);
      writeLocal(MAX_ROWS_KEY, String(maxRows));
      if (maxRows === state.input.maxRows) return;
      const input = { ...state.input, maxRows };
      const built = rebuild(input);
      const results = built.table!.rows.map((_, i) => state.results[i] ?? { status: 'pending' as const });
      // AI đã gắn nhãn theo chỉ số dòng — dòng bị cắt đi thì bỏ nhãn của nó.
      const tags = state.ai.tags
        ? Object.fromEntries(Object.entries(state.ai.tags).filter(([k]) => Number(k) < results.length))
        : null;
      set({ input, table: built.table, totalRows: built.totalRows, results, ai: { ...state.ai, tags } });
    },

    /** Đổi đầu vào. Đổi sheet / dòng tiêu đề / chế độ / cột → bảng kết quả làm lại từ đầu. */
    update(patch: Partial<BatchInput>): void {
      if (!state.input || state.phase !== 'idle') return;
      const input = { ...state.input, ...patch };
      const reshape = patch.sheetIdx !== undefined || patch.headerRow !== undefined;
      const resetResults = reshape || patch.kind !== undefined || patch.targetCol !== undefined || patch.langCol !== undefined;
      if (reshape) {
        const built = rebuild(input);
        const sg = suggest(built.table!);
        Object.assign(input, { targetCol: input.kind === 'stt' ? sg.stt : sg.tts, langCol: sg.lang, infoCols: sg.info });
        cache = new Map();
        set({ input, ...built, suggestion: sg, run: null, ai: AI_EMPTY });
        return;
      }
      if (patch.kind !== undefined && patch.targetCol === undefined && state.suggestion) {
        input.targetCol = patch.kind === 'stt' ? state.suggestion.stt : state.suggestion.tts;
      }
      if (resetResults) {
        cache = new Map();
        set({ input, results: state.results.map(() => ({ status: 'pending' as const })), run: null, storage: patch.kind ? null : state.storage, ai: AI_EMPTY });
      } else set({ input });
    },

    clear(): void {
      if (state.phase !== 'idle') return;
      aiAbort?.abort();
      cache = new Map();
      set({ ...EMPTY, concurrency: state.concurrency });
    },

    setConcurrency(n: number): void {
      set({ concurrency: Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(n) || 1)) });
      pump?.();
    },

    editText(i: number, text: string): void { patchRow(i, { text, chars: text.length }); },

    /** Chạy các dòng `which`: 'pending' (chưa chạy) hoặc 'errors' (lỗi + chưa chạy). */
    async start(which: 'pending' | 'errors', opts: RunOptions): Promise<void> {
      const { input, table } = state;
      if (!input || !table || state.phase !== 'idle') return;
      const kind = input.kind;
      // Model trên máy nhận ít ngôn ngữ hơn (Zipformer chỉ vi, SenseVoice không có vi): dòng có cột ngôn ngữ ngoài danh
      // sách thành lỗi rõ ràng, đổi nhà cung cấp rồi "Chạy lại dòng lỗi" được.
      const langs = kind === 'stt' ? sttLangsFor(opts.providerId) : TTS_LANGS;
      const picked = state.results.map((r, i) => (r.status === 'pending' || (which === 'errors' && r.status === 'error') ? i : -1)).filter((i) => i >= 0);
      if (!picked.length) return;

      // Dựng việc: bỏ ô trống, kiểm ngôn ngữ, gộp trùng, dùng lại kết quả cũ.
      const sig = `${opts.providerId ?? ''}|${opts.model ?? ''}|${kind === 'tts' && opts.storage ? JSON.stringify(opts.storage) : ''}`;
      const jobs = new Map<string, Job>();
      const results = state.results.slice();
      for (const i of picked) {
        const row = table.rows[i];
        const value = cellText(row.cells[input.targetCol]).trim();
        if (!value) { results[i] = { status: 'skipped', error: kind === 'stt' ? 'ô đường dẫn trống' : 'ô văn bản trống' }; continue; }
        let lang = opts.language;
        if (input.langCol >= 0) {
          const v = cellText(row.cells[input.langCol]).trim();
          if (v) {
            const hit = langs.find((l) => l.id.toLowerCase() === v.toLowerCase());
            if (!hit) { results[i] = { status: 'error', error: `ngôn ngữ "${v}" không hỗ trợ (dùng: ${langs.map((l) => l.id).join(', ')})` }; continue; }
            lang = hit.id;
          }
        }
        const key = `${dedupeKey(kind, value, lang)}|${sig}`;
        const hit = cache.get(key);
        if (hit) { results[i] = { ...hit, dupOf: hit.dupOf === row.rowNo ? undefined : hit.dupOf }; continue; }
        const job = jobs.get(key);
        if (job) { job.followers.push(i); results[i] = { status: 'pending', dupOf: row.rowNo }; continue; }
        jobs.set(key, { lead: i, followers: [], value, lang, key });
        results[i] = { status: 'pending' };
      }
      for (const j of jobs.values()) for (const f of j.followers) results[f] = { status: 'pending', dupOf: table.rows[j.lead].rowNo };
      const ac = new AbortController();
      abort = ac;
      set({ results, phase: 'running', error: null, lastOptions: opts, run: { startedAt: Date.now(), jobs: jobs.size, finished: 0, endedAt: null } });

      try {
        const storage = kind === 'tts' ? await prepareStorage(opts.storage!) : null;
        if (storage) set({ storage });
        const queue = [...jobs.values()];
        let active = 0;
        await new Promise<void>((resolve) => {
          const one = async (job: Job) => {
            patchRows([job.lead, ...job.followers], (r) => ({ ...r, status: 'running', error: undefined }));
            for (let attempt = 0; ; attempt++) {
              try {
                const r = kind === 'stt' ? await runStt(job, opts, ac.signal) : await runTts(job, opts, storage!, ac.signal);
                settle(job, r);
                cache.set(job.key, { ...state.results[job.lead], dupOf: state.table?.rows[job.lead]?.rowNo });
                break;
              } catch (e) {
                const msg = (e as Error).message;
                if (ac.signal.aborted) { patchRows([job.lead, ...job.followers], (r) => ({ ...r, status: 'pending', step: undefined })); return; }
                if (attempt < 2 && transient(msg)) {
                  patchRow(job.lead, { step: `Lỗi mạng, thử lại (${attempt + 1}/2)…` });
                  await sleep(1500 * (attempt + 1));
                  continue;
                }
                settle(job, { status: 'error', error: msg });
                break;
              }
            }
            const run = state.run;
            if (run) set({ run: { ...run, finished: run.finished + 1 } });
          };
          pump = () => {
            if (ac.signal.aborted) { if (active === 0) resolve(); return; }
            while (active < state.concurrency && queue.length) {
              const job = queue.shift()!;
              active++;
              void one(job).finally(() => { active--; pump?.(); });
            }
            if (active === 0 && !queue.length) resolve();
          };
          pump();
        });
      } catch (e) {
        set({ error: (e as Error).message });
        patchRows(state.results.map((r, i) => (r.status === 'running' ? i : -1)).filter((i) => i >= 0), (r) => ({ ...r, status: 'pending', step: undefined }));
      } finally {
        pump = null;
        abort = null;
        const run = state.run;
        set({ phase: 'idle', run: run ? { ...run, endedAt: Date.now() } : null });
      }
    },

    /** Hỏi trợ lý AI về kết quả STT hiện có. Câu hỏi tiếp nối giữ hội thoại trước. */
    async askAi(question: string, model?: string): Promise<void> {
      const { input, table } = state;
      const q = question.trim();
      if (!input || !table || !q || state.ai.running) return;
      const cols = input.infoCols.length ? input.infoCols : table.headers.map((_, i) => i).filter((i) => i !== input.targetCol).slice(0, 4);
      const data = buildAiData(table, state.results, input.targetCol, cols);
      const ac = new AbortController();
      aiAbort = ac;
      const prev = state.ai;
      set({ ai: { ...prev, running: true, question: q, raw: '', error: null } });
      try {
        const raw = await askAi(buildAiQuestion(q, input.fileName, data.rows, data.truncated), data.text, prev.history, model,
          (t) => set({ ai: { ...state.ai, raw: t } }), ac.signal);
        const { answer, matches } = parseAiAnswer(raw);
        let tags = state.ai.tags;
        let tagQuestion = state.ai.tagQuestion;
        if (matches) {
          // Số dòng gốc → chỉ số; dòng trùng file của một dòng khớp cũng khớp theo.
          tags = {};
          const byNo = new Map(table.rows.map((r, i) => [r.rowNo, i]));
          for (const [no, tag] of matches) { const i = byNo.get(no); if (i !== undefined) tags[i] = tag; }
          state.results.forEach((r, i) => {
            if (tags![i] || !r.dupOf) return;
            const lead = matches.get(r.dupOf);
            if (lead) tags![i] = lead;
          });
          tagQuestion = q;
        }
        const history: AiTurn[] = [...prev.history, { role: 'user' as const, content: q }, { role: 'assistant' as const, content: answer.slice(0, 6000) }].slice(-8);
        set({ ai: { ...state.ai, running: false, raw, tags, tagQuestion, history } });
      } catch (e) {
        set({ ai: { ...state.ai, running: false, error: (e as Error).message } });
      } finally {
        aiAbort = null;
      }
    },

    stopAi(): void { aiAbort?.abort(); },

    /** Bỏ đánh dấu của AI (giữ câu trả lời). `all` = xoá cả hội thoại. */
    clearAi(all = false): void {
      if (state.ai.running) return;
      set({ ai: all ? AI_EMPTY : { ...state.ai, tags: null, tagQuestion: null } });
    },

    /** Tạm dừng: huỷ việc đang chạy (chúng về "Chờ"), bấm Tiếp tục để chạy nốt. */
    pause(): void {
      if (state.phase !== 'running' || !abort) return;
      set({ phase: 'pausing' });
      abort.abort();
      pump?.();
    },

    /** Đóng tab: dừng lượt đang chạy + câu hỏi AI (kho bị bỏ sau đó). */
    dispose(): void {
      aiAbort?.abort();
      if (abort) { set({ phase: 'pausing' }); abort.abort(); pump?.(); }
    },
  };
  return api;
}

export type SpeechBatchStore = ReturnType<typeof createSpeechBatch>;

const stores = new Map<string, SpeechBatchStore>();
/** Kho của tab `id` (tạo khi cần). */
export function batchStore(id: string): SpeechBatchStore {
  let st = stores.get(id);
  if (!st) { st = createSpeechBatch(); stores.set(id, st); }
  return st;
}
/** Đóng tab: dừng mọi việc của kho rồi bỏ nó. */
export function dropBatchStore(id: string): void {
  stores.get(id)?.dispose();
  stores.delete(id);
}
