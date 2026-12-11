'use client';

// Giọng nói › Import file — chạy STT / TTS hàng loạt từ Excel / CSV.
//
// Luồng người dùng (thiết kế theo file thật: danh sách phiên gọi + link ghi âm):
//   1. Thả file → app TỰ nhận chế độ + cột đích theo NỘI DUNG ô (cột có link /
//      đường dẫn âm thanh → STT; không có → TTS với cột nhiều chữ nhất), tự chọn
//      cột ngôn ngữ và 3 cột "nhận diện" (Tên…) để bảng dễ đọc. Mọi thứ đổi được.
//   2. Thiết lập gọn một thẻ: cột đích (kèm mẫu + số ô có dữ liệu), ngôn ngữ,
//      nhà cung cấp, song song; TTS chọn nơi lưu (Máy này | MinIO). Tuỳ chọn ít
//      dùng (dòng tiêu đề, cột ngôn ngữ, thư mục gốc) gập trong "Nâng cao".
//   3. Bảng kết quả hiện ngay từ lúc nạp file; chạy thì từng dòng đổi trạng thái,
//      có thanh tiến độ + thời gian còn lại. Lọc theo trạng thái, tìm chữ, chọn
//      cột hiển thị, bấm dòng để mở chi tiết (đủ mọi cột gốc, sửa chữ STT), nghe
//      file nguồn (STT) / file đã đọc (TTS) ngay trong bảng.
//   4. Xuất Excel bất cứ lúc nào: giữ mọi cột gốc + cột kết quả + metadata.
//   5. STT: hỏi TRỢ LÝ AI về kết quả ("tìm các file ghi âm liên quan đến nhắc nợ",
//      "phân loại theo chủ đề"…) — lib/speechBatchAi.ts. Trợ lý trả lời + chỉ ra
//      dòng khớp kèm nhãn / lý do → bảng đánh dấu, lọc "AI chọn", file xuất có cột AI.
//
// Bộ chạy và dữ liệu nằm ở lib/speechBatchRun.ts (ngoài React) → chuyển công cụ
// khác vẫn chạy tiếp, quay lại vẫn thấy. Ở đây chỉ giữ tuỳ chọn (localStorage).

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import ConnectionForm from '../minio/ConnectionForm';
import FolderPicker from '../FolderPicker';
import { LOCAL_STT_ENGINES, LOCAL_TTS_ENGINES, STT_MODELS, TTS_LANGS, sttLangsFor } from '@/lib/speech';
import {
  STATUS_LABEL, TTS_EXPIRY_DAYS, TTS_PREFIX_ROOT, cellText, colLetter, columnStats, dedupeKey, exportBatchXlsx,
  sampleWorkbook, sourceName, type BatchKind, type RowResult, type RowStatus,
} from '@/lib/speechBatch';
import { fetchSource, type RunOptions, type SpeechBatchStore } from '@/lib/speechBatchRun';
import { parseAiAnswer } from '@/lib/speechBatchAi';
import { renderMarkdown } from '@/lib/md';
import { DEFAULT_PROVIDER, DEFAULT_PROVIDER_NAME } from '@/lib/speechProviders';
import { speechProviders, useSpeechProviders } from '@/lib/useSpeechProviders';
import { useSttPrefs } from '@/lib/useStt';
import { fetchMinioConnections, listMinioBuckets, minioDownloadUrl, type MinioConnectionsResponse } from '@/lib/minio';

const PREF_KEY = 'speech.batch.prefs';
const TTS_LANG_KEY = 'speech.ttsLang';
const DEFAULT_BUCKET = 'devbox-speech';

interface Prefs {
  sttLang: string;
  baseDir: string;
  store: 'local' | 'minio';
  localDir: string;
  connId: string;
  bucket: string;
  concurrency: number;
  /** Whisper trên máy: số tiến trình nhận dạng song song (1 = như trước). */
  sttWorkers: number;
  /** Cột hiển thị đã chọn tay, theo tên tiêu đề (để file cùng mẫu lần sau giữ nguyên). */
  cols: string[] | null;
}
const DEFAULT_PREFS: Prefs = { sttLang: 'auto', baseDir: '', store: 'local', localDir: '', connId: '', bucket: DEFAULT_BUCKET, concurrency: 3, sttWorkers: 1, cols: null };
/**
 * Trần số tiến trình Whisper chọn được: nửa số luồng CPU (≈ số nhân vật lý), tối đa 8 — khớp STT_MAX_WORKERS của
 * server (server cũng tự kẹp lại). WebView chạy trên chính máy chạy server nên hardwareConcurrency là CPU của nó.
 */
const MAX_STT_WORKERS = Math.max(1, Math.min(8, Math.floor((typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2) / 2)));

const num = (n: number) => n.toLocaleString('vi-VN');
const pad2 = (n: number) => String(n).padStart(2, '0');
const validBucket = (b: string) => /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(b);

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} phút ${pad2(s % 60)} giây`;
  return `${Math.floor(m / 60)} giờ ${pad2(m % 60)} phút`;
}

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

/** Đồng hồ chạy lại mỗi giây khi `on` — cho dòng "còn khoảng x phút". */
function useTick(on: boolean): number {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setT(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return t;
}

/** Số hàng bảng kết quả vẽ mỗi trang. */
const TABLE_PAGE = 500;

/** `store`: kho của tab Import file này (lib/speechBatchRun batchStore) — mỗi tab chạy độc lập. */
export default function SpeechBatch({ store: speechBatch }: { store: SpeechBatchStore }) {
  const st = useSyncExternalStore(speechBatch.subscribe, speechBatch.getSnapshot, speechBatch.getServerSnapshot);
  const { input, table, results, phase, suggestion, run, ai } = st;
  const providers = useSpeechProviders();
  const sttPrefs = useSttPrefs();

  // ── Tuỳ chọn (nhớ trên máy) ────────────────────────────────────────────────
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [ttsLang, setTtsLang] = useState('auto');
  useEffect(() => {
    try {
      const p = JSON.parse(window.localStorage.getItem(PREF_KEY) ?? 'null') as Partial<Prefs> | null;
      if (p) setPrefs((cur) => ({ ...cur, ...p }));
      if (p?.concurrency && speechBatch.getSnapshot().phase === 'idle') speechBatch.setConcurrency(p.concurrency);
      const l = window.localStorage.getItem(TTS_LANG_KEY);
      if (l && TTS_LANGS.some((x) => x.id === l)) setTtsLang(l);
    } catch { /* nicety */ }
  }, []);
  const setPref = <K extends keyof Prefs>(k: K, v: Prefs[K]) => setPrefs((cur) => {
    const next = { ...cur, [k]: v };
    try { window.localStorage.setItem(PREF_KEY, JSON.stringify(next)); } catch { /* nicety */ }
    return next;
  });

  const kind: BatchKind = input?.kind ?? 'stt';
  const busy = phase !== 'idle';
  const [uiErr, setUiErr] = useState<string | null>(null);

  // ── MinIO (chỉ khi TTS + lưu MinIO) ────────────────────────────────────────
  const wantMinio = !!input && kind === 'tts' && prefs.store === 'minio';
  const [minio, setMinio] = useState<MinioConnectionsResponse | null>(null);
  const [buckets, setBuckets] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [minioErr, setMinioErr] = useState<string | null>(null);
  useEffect(() => {
    if (!wantMinio) return;
    const load = () => fetchMinioConnections().then((v) => {
      setMinio(v);
      setPrefs((cur) => (cur.connId && v.connections.some((c) => c.id === cur.connId) ? cur
        : { ...cur, connId: v.connections.find((c) => !c.readOnly)?.id ?? v.connections[0]?.id ?? '' }));
    });
    void load();
    window.addEventListener('devbox:minio-connections-changed', load);
    return () => window.removeEventListener('devbox:minio-connections-changed', load);
  }, [wantMinio]);
  useEffect(() => {
    if (!wantMinio || !prefs.connId || !minio?.enabled) { setBuckets(null); return; }
    let alive = true;
    setBuckets(null);
    setMinioErr(null);
    listMinioBuckets(prefs.connId)
      .then((l) => alive && setBuckets(l.map((b) => b.name)))
      .catch((e) => { if (alive) { setBuckets([]); setMinioErr(`Không liệt kê được bucket: ${(e as Error).message}`); } });
    return () => { alive = false; };
  }, [wantMinio, prefs.connId, minio?.enabled]);
  const conn = minio?.connections.find((c) => c.id === prefs.connId) ?? null;

  // ── Nạp file ───────────────────────────────────────────────────────────────
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [dropping, setDropping] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  const [showAdv, setShowAdv] = useState(false);
  // Thẻ thiết lập tự thu gọn khi bắt đầu chạy — nhường chỗ cho bảng kết quả.
  const [setupOpen, setSetupOpen] = useState(true);
  useEffect(() => { if (phase === 'running') setSetupOpen(false); }, [phase]);
  useEffect(() => { if (!input) setSetupOpen(true); }, [input]);
  const openFile = (f: File | undefined) => { if (f && !busy) void speechBatch.load(f); };
  const dropProps = {
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); },
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault(); e.stopPropagation(); setDropping(false);
      openFile(e.dataTransfer.files[0]);
    },
  };

  // Cột hiển thị: theo lựa chọn tay (tên tiêu đề) nếu khớp file này, không thì theo gợi ý.
  const visibleCols = useMemo(() => {
    if (!input || !table) return [];
    if (prefs.cols) {
      const hit = prefs.cols.map((h) => table.headers.indexOf(h)).filter((i) => i >= 0 && i !== input.targetCol);
      if (hit.length) return hit.sort((a, b) => a - b);
    }
    return input.infoCols.filter((i) => i !== input.targetCol);
  }, [input, table, prefs.cols]);

  // ── Ước lượng trước khi chạy ───────────────────────────────────────────────
  const language = kind === 'stt' ? prefs.sttLang : ttsLang;
  const targetStat = useMemo(() => (table && input ? columnStats(table)[input.targetCol] ?? null : null), [table, input]);
  const plan = useMemo(() => {
    if (!input || !table) return { todo: 0, jobs: 0, errors: 0 };
    const keys = new Set<string>();
    let todo = 0;
    results.forEach((r, i) => {
      if (r.status !== 'pending') return;
      const v = cellText(table.rows[i].cells[input.targetCol]).trim();
      if (!v) return;
      todo++;
      const l = input.langCol >= 0 ? cellText(table.rows[i].cells[input.langCol]).trim().toLowerCase() || language : language;
      keys.add(dedupeKey(kind, v, l));
    });
    return { todo, jobs: keys.size, errors: results.filter((r) => r.status === 'error').length };
  }, [input, table, results, kind, language]);

  const counts = useMemo(() => {
    const c: Record<RowStatus, number> = { pending: 0, running: 0, done: 0, error: 0, skipped: 0 };
    for (const r of results) c[r.status] += 1;
    return c;
  }, [results]);

  // ── Chặn chạy ──────────────────────────────────────────────────────────────
  const sttProvider = providers.stt;
  /** Nhà cung cấp đọc đang dùng: Google / model trên máy / API. */
  const ttsChoice = providers.ttsChoice;
  /** Model sherpa-onnx trên máy đang chọn (Zipformer / Qwen3-ASR / SenseVoice); null = Whisper hoặc API. */
  const localEng = sttProvider ? null : providers.sttLocal;
  /** Engine trên máy đang chọn cho STT: Whisper, model sherpa-onnx, hoặc null khi dùng API. */
  const sttLocal: 'whisper' | 'sherpa' | null = sttProvider ? null : localEng ? 'sherpa' : 'whisper';
  const blocker = ((): string | null => {
    if (!input || !table) return null;
    if (!table.rows.length) return 'Sheet không có dòng dữ liệu nào dưới dòng tiêu đề.';
    if (kind === 'stt' && localEng && !localEng.langs.some((l) => l.id === language)) {
      return `${localEng.short} không hỗ trợ ngôn ngữ đang chọn — chọn ${localEng.langs.map((l) => l.label).join(' / ')}, hoặc đổi nhà cung cấp${localEng.id === 'sensevoice' ? ' (tiếng Việt: Zipformer tiếng Việt / Qwen3-ASR / Whisper)' : ''}.`;
    }
    if (kind === 'tts') {
      if (prefs.store === 'local') return prefs.localDir.trim() ? null : 'Chọn thư mục lưu âm thanh.';
      if (!minio) return 'Đang tải danh sách MinIO…';
      if (!minio.enabled) return 'Tool MinIO đang tắt — đặt MINIO_TOOL_ENABLED=true trong .env.local, hoặc chọn lưu vào Máy này.';
      if (!minio.allowWrite) return 'Ghi MinIO đang khoá — đặt MINIO_ALLOW_WRITE=true trong .env.local, hoặc chọn lưu vào Máy này.';
      if (!conn) return 'Chọn hoặc thêm một cụm MinIO.';
      if (conn.readOnly) return `Cụm "${conn.name}" đang Read-only — sửa cụm ở menu MinIO, bỏ chọn Read-only.`;
      if (!validBucket(prefs.bucket.trim())) return 'Tên bucket không hợp lệ (3–63 ký tự: chữ thường, số, dấu chấm, gạch ngang).';
    }
    return null;
  })();

  const options = (): RunOptions => (kind === 'stt'
    ? {
      language,
      providerId: sttProvider?.id ?? localEng?.provider,
      providerName: sttProvider?.name ?? localEng?.name ?? DEFAULT_PROVIDER_NAME.stt,
      model: sttPrefs.model, baseDir: prefs.baseDir.trim(),
      sttWorkers: Math.min(MAX_STT_WORKERS, Math.max(1, prefs.sttWorkers || 1)),
    }
    : {
      language, providerId: ttsChoice.via.provider, providerName: ttsChoice.name, partChars: ttsChoice.via.partChars,
      storage: prefs.store === 'local'
        ? { type: 'local', dir: prefs.localDir.trim() }
        : { type: 'minio', connId: prefs.connId, connName: conn?.name ?? prefs.connId, bucket: prefs.bucket.trim() },
    });

  const exportXlsx = async () => {
    if (!input || !table) return;
    const sheet = input.sheets[input.sheetIdx];
    const o = st.lastOptions ?? options();
    const s = st.storage;
    try {
      const blob = await exportBatchXlsx(table, results, {
        kind,
        sourceFile: input.fileName,
        sheet: sheet?.name ?? '',
        headerRow: input.headerRow,
        targetHeader: `${table.headers[input.targetCol]} (cột ${colLetter(input.targetCol)})`,
        langHeader: input.langCol >= 0 ? `${table.headers[input.langCol]} (cột ${colLetter(input.langCol)})` : null,
        provider: o.providerName,
        language: o.language,
        model: o.model && kind === 'stt' && !o.providerId ? o.model : undefined,
        baseDir: kind === 'stt' ? o.baseDir || undefined : undefined,
        local: s?.type === 'local' ? { folder: `${s.dir.replace(/[\\/]+$/, '')}\\${s.sub}` } : undefined,
        ai: ai.tags && ai.tagQuestion ? { question: ai.tagQuestion, tags: ai.tags } : undefined,
        minio: s?.type === 'minio' ? { connection: s.connName, bucket: s.bucket, prefix: s.prefix, expiryDays: TTS_EXPIRY_DAYS, expiryNote: s.expiryNote } : undefined,
      });
      download(blob, `${input.fileName.replace(/\.[^.]+$/, '') || 'giong-noi'}-ket-qua.xlsx`);
    } catch (e) {
      setUiErr(`Xuất Excel lỗi: ${(e as Error).message}`);
    }
  };

  // ── Tiến độ ────────────────────────────────────────────────────────────────
  const now = useTick(phase === 'running');
  const progress = (() => {
    if (!run || !run.jobs) return null;
    const elapsed = ((run.endedAt ?? now) - run.startedAt) / 1000;
    const left = run.jobs - run.finished;
    const eta = run.finished > 0 && left > 0 ? (elapsed / run.finished) * left : null;
    return { elapsed, left, eta, pct: run.finished / run.jobs };
  })();
  const activeJobs = results.filter((r) => r.status === 'running' && !r.dupOf).length;

  // ── Bảng ───────────────────────────────────────────────────────────────────
  const [filter, setFilter] = useState<RowStatus | 'all' | 'ai'>('all');
  const [aiQ, setAiQ] = useState('');
  const aiCount = ai.tags ? Object.keys(ai.tags).length : 0;
  const aiView = useMemo(() => (ai.raw ? parseAiAnswer(ai.raw).answer : ''), [ai.raw]);
  useEffect(() => { if (filter === 'ai' && !ai.tags) setFilter('all'); }, [filter, ai.tags]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  // Bảng chỉ VẼ từng trang (file không giới hạn dòng có thể vài chục nghìn dòng — vẽ hết thì mỗi dòng chạy xong
  // là vẽ lại cả nghìn hàng, app giật). Chạy / xuất Excel vẫn làm trên MỌI dòng. Đổi bộ lọc → về trang đầu.
  const [shown, setShown] = useState(TABLE_PAGE);
  useEffect(() => { setShown(TABLE_PAGE); }, [filter, query, input?.fileName, input?.sheetIdx]);
  // Ô "Giới hạn dòng": sửa trên bản nháp, Enter / rời ô mới áp (mỗi lần áp là dựng lại bảng).
  const [maxDraft, setMaxDraft] = useState('');
  useEffect(() => { setMaxDraft(input?.maxRows ? String(input.maxRows) : ''); }, [input?.maxRows]);
  const commitMaxRows = () => speechBatch.setMaxRows(Number(maxDraft) || 0);
  const [colsMenu, setColsMenu] = useState(false);
  const rows = useMemo(() => {
    if (!table || !input) return [];
    const q = query.trim().toLowerCase();
    const out: number[] = [];
    results.forEach((r, i) => {
      if (filter === 'ai') { if (!ai.tags?.[i]) return; } else if (filter !== 'all' && r.status !== filter) return;
      if (q) {
        const tag = ai.tags?.[i];
        const hay = `${table.rows[i].cells.map(cellText).join(' ')} ${r.text ?? ''} ${r.error ?? ''} ${tag?.label ?? ''} ${tag?.reason ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return;
      }
      out.push(i);
    });
    return out;
  }, [table, input, results, filter, query, ai.tags]);

  // Nghe: nguồn (STT) hoặc file đã đọc (TTS) — một trình phát dùng chung.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const play = async (id: string, get: () => Promise<string>) => {
    const a = audioRef.current;
    if (!a) return;
    if (playing === id) { a.pause(); setPlaying(null); return; }
    if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src);
    try {
      setPlaying(id);
      a.src = await get();
      await a.play();
    } catch (e) {
      setPlaying(null);
      setUiErr(`Không phát được: ${(e as Error).message}`);
    }
  };
  const playSource = (i: number) => {
    if (!table || !input) return;
    const v = cellText(table.rows[i].cells[input.targetCol]).trim().replace(/^["']|["']$/g, '');
    void play(`src-${i}`, async () => (/^https?:\/\//i.test(v) ? v : URL.createObjectURL(await fetchSource(v, prefs.baseDir.trim()))));
  };
  const playOutput = (i: number, r: RowResult) => {
    void play(`out-${i}`, async () => {
      if (r.file) return URL.createObjectURL(await fetchSource(r.file, ''));
      if (r.object && r.connId && r.bucket) return minioDownloadUrl(r.connId, r.bucket, r.object, true);
      throw new Error('chưa có file');
    });
  };

  const fileInput = (
    <input ref={fileRef} type="file" hidden accept=".xlsx,.xlsm,.csv,.tsv"
      onChange={(e) => { openFile(e.target.files?.[0]); e.target.value = ''; }} />
  );

  // ════════════════════════════════════════════════════════════════════════════
  // Chưa có file: màn hình bắt đầu
  // ════════════════════════════════════════════════════════════════════════════
  if (!input || !table) {
    return (
      <section className={`epoch-card spb-empty${dropping ? ' on' : ''}`} {...dropProps}>
        <div className="spb-empty-body">
          <div className="spb-empty-ico" aria-hidden>📥</div>
          <h3>Chạy giọng nói hàng loạt từ file Excel</h3>
          <p className="spb-empty-sub">Mỗi dòng một lượt. Kết quả hiện thành bảng và xuất lại Excel kèm đủ cột gốc.</p>
          <ol className="spb-steps">
            <li><b>Thả file</b><span>.xlsx hoặc .csv, không giới hạn số dòng (đặt giới hạn được sau khi mở file)</span></li>
            <li><b>Kiểm tra cột</b><span>app tự nhận cột link ghi âm (STT) hoặc cột chữ (TTS)</span></li>
            <li><b>Chạy &amp; xuất</b><span>song song, gộp file trùng, xuất Excel kết quả</span></li>
          </ol>
          <div className="sp-row" style={{ justifyContent: 'center' }}>
            <button className="sp-cta" disabled={st.loading} onClick={() => fileRef.current?.click()}>
              {st.loading ? 'Đang đọc file…' : 'Chọn file'}
            </button>
          </div>
          <p className="small spb-empty-sub">
            Chưa có file? Tải mẫu{' '}
            <button className="spb-link" onClick={() => void sampleWorkbook('stt').then((b) => download(b, 'mau-stt.xlsx'))}>Âm thanh → Chữ</button>
            {' · '}
            <button className="spb-link" onClick={() => void sampleWorkbook('tts').then((b) => download(b, 'mau-tts.xlsx'))}>Chữ → Âm thanh</button>
          </p>
          {st.error && <div className="sp-error" role="alert"><span>{st.error}</span></div>}
        </div>
        {fileInput}
      </section>
    );
  }

  // ════════════════════════════════════════════════════════════════════════════
  // Đã có file
  // ════════════════════════════════════════════════════════════════════════════
  const headers = table.headers;
  const total = results.length;
  const finishedRows = counts.done + counts.error + counts.skipped;
  const autoKind = suggestion?.kind === kind;
  const langBase = kind === 'stt' ? sttLangsFor(localEng?.provider) : TTS_LANGS;
  // Ngôn ngữ đang chọn mà nhà cung cấp mới không có (vd tiếng Việt → SenseVoice): vẫn hiện để người dùng thấy, kèm
  // nhãn "không hỗ trợ" (ô chặn chạy báo cách sửa).
  const langList = langBase.some((l) => l.id === language) ? langBase
    : [{ id: language, label: `${(kind === 'stt' ? sttLangsFor(null) : TTS_LANGS).find((l) => l.id === language)?.label ?? language} — không hỗ trợ` }, ...langBase];
  const resumable = counts.pending > 0 && finishedRows > 0;
  const unit = kind === 'stt' ? 'file' : 'đoạn';

  return (
    <div className="spb" {...dropProps}>
      {/* ── Thẻ thiết lập ─────────────────────────────────────────────────── */}
      <section className={`epoch-card sp-card${dropping ? ' spb-dropping' : ''}`}>
        <div className="spb-file">
          <span className="spb-file-ico" aria-hidden>📄</span>
          <div className="spb-file-meta">
            <b title={input.fileName}>{input.fileName}</b>
            <span className="small">
              {num(st.totalRows)} dòng · {num(headers.length)} cột
              {st.totalRows > total && <> · <span className="sp-warn">chỉ chạy {num(total)} dòng đầu</span></>}
            </span>
          </div>
          <label className="spb-maxrows small" title="Chỉ nạp N dòng dữ liệu đầu của sheet. Để trống hoặc 0 = không giới hạn. Đổi số không làm mất kết quả các dòng đã chạy; app nhớ cho file sau.">
            Giới hạn
            <input className="input spb-mini" type="number" min={0} step={100} value={maxDraft} placeholder="không"
              disabled={busy} aria-label="Giới hạn số dòng (trống = không giới hạn)"
              onChange={(e) => setMaxDraft(e.target.value)}
              onBlur={commitMaxRows}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitMaxRows(); } }} />
            dòng
          </label>
          {input.sheets.length > 1 && (
            <select className="input spb-mini" value={input.sheetIdx} disabled={busy} aria-label="Sheet"
              onChange={(e) => speechBatch.update({ sheetIdx: Number(e.target.value) })}>
              {input.sheets.map((s, i) => <option key={i} value={i}>Sheet: {s.name}</option>)}
            </select>
          )}
          <button className="ghost sm" disabled={busy} onClick={() => fileRef.current?.click()}>Đổi file</button>
          <button className="ghost sm" disabled={busy} onClick={() => speechBatch.clear()} title="Đóng file, xoá bảng">✕</button>
          {fileInput}
        </div>

        <div className="epoch-card-body sp-card-body">
          {!setupOpen ? (
            <div className="spb-summary">
              <span>{kind === 'stt' ? '🎙 Âm thanh → Chữ' : '🔊 Chữ → Âm thanh'}</span>
              <span>cột {colLetter(input.targetCol)} · {headers[input.targetCol]}</span>
              <span>{langList.find((l) => l.id === language)?.label ?? language}</span>
              <span>{kind === 'stt' && localEng ? localEng.name : (kind === 'stt' ? sttProvider?.name ?? DEFAULT_PROVIDER_NAME.stt : ttsChoice.name)}{kind === 'stt' && sttLocal === 'whisper' ? ` · ${STT_MODELS.find((m) => m.id === sttPrefs.model)?.label ?? ''}` : ''}</span>
              {kind === 'tts' && <span>lưu {prefs.store === 'local' ? 'máy này' : `MinIO ${prefs.bucket}`}</span>}
              <span>{st.concurrency} song song</span>
              <button className="spb-link" onClick={() => setSetupOpen(true)}>⚙ {busy ? 'Xem thiết lập' : 'Sửa thiết lập'}</button>
            </div>
          ) : (<>
          <div className="spb-kindrow">
            <div className="spb-seg" role="tablist" aria-label="Chế độ">
              <button role="tab" aria-selected={kind === 'stt'} className={kind === 'stt' ? 'on' : ''} disabled={busy}
                onClick={() => speechBatch.update({ kind: 'stt' })}>🎙 Âm thanh → Chữ</button>
              <button role="tab" aria-selected={kind === 'tts'} className={kind === 'tts' ? 'on' : ''} disabled={busy}
                onClick={() => speechBatch.update({ kind: 'tts' })}>🔊 Chữ → Âm thanh</button>
            </div>
            {autoKind && suggestion && <span className="small spb-hint">✨ Tự chọn vì {suggestion.why}</span>}
          </div>

          <div className="spb-grid">
            <label className="sp-field spb-span2">
              <span>{kind === 'stt' ? 'Cột chứa link / đường dẫn file âm thanh' : 'Cột chứa chữ cần đọc'}</span>
              <select className="input" value={input.targetCol} disabled={busy} onChange={(e) => speechBatch.update({ targetCol: Number(e.target.value) })}>
                {headers.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h}</option>)}
              </select>
              {targetStat && (
                <span className="spb-preview">
                  {targetStat.samples[0]
                    ? <>vd: <code title={targetStat.samples[0]}>{kind === 'stt' ? sourceName(targetStat.samples[0]) : targetStat.samples[0].slice(0, 80)}</code></>
                    : <span className="sp-warn">cột này trống</span>}
                  {' · '}{num(targetStat.filled)}/{num(total)} ô có dữ liệu
                  {kind === 'stt' && targetStat.filled > 0 && targetStat.audio < 0.5 && <span className="sp-warn"> · ít ô trông như file âm thanh</span>}
                </span>
              )}
            </label>
            <label className="sp-field">
              <span>Ngôn ngữ{input.langCol >= 0 ? ' (cho ô trống)' : ''}</span>
              <select className="input" value={language} disabled={busy}
                onChange={(e) => {
                  if (kind === 'stt') setPref('sttLang', e.target.value);
                  else { setTtsLang(e.target.value); try { window.localStorage.setItem(TTS_LANG_KEY, e.target.value); } catch { /* nicety */ } }
                }}>
                {langList.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
            </label>
            <label className="sp-field">
              <span>Nhà cung cấp</span>
              <select className="input" value={kind === 'stt'
                ? sttProvider?.id ?? localEng?.provider ?? DEFAULT_PROVIDER
                : ttsChoice.api?.id ?? ttsChoice.local?.provider ?? DEFAULT_PROVIDER} disabled={busy}
                onChange={(e) => speechProviders.select(kind, e.target.value)}>
                <option value={DEFAULT_PROVIDER}>{DEFAULT_PROVIDER_NAME[kind]}</option>
                {kind === 'stt' && LOCAL_STT_ENGINES.map((e) => <option key={e.id} value={e.provider}>{e.name}</option>)}
                {kind === 'tts' && LOCAL_TTS_ENGINES.map((e) => <option key={e.id} value={e.provider}>{e.name}</option>)}
                {providers.of(kind).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {kind === 'stt' && sttLocal === 'whisper' && (
              <label className="sp-field">
                <span>Model</span>
                <select className="input" value={sttPrefs.model} disabled={busy} onChange={(e) => sttPrefs.setModel(e.target.value)}>
                  {STT_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
            )}
            <label className="sp-field">
              <span>Song song</span>
              <select className="input" value={st.concurrency}
                onChange={(e) => { const n = Number(e.target.value); speechBatch.setConcurrency(n); setPref('concurrency', n); }}>
                {[1, 2, 3, 4, 6, 8, 12, 16, 24, 32].map((n) => <option key={n} value={n}>{n} việc cùng lúc</option>)}
              </select>
            </label>
            {kind === 'stt' && sttLocal && (
              <label className="sp-field" title="Số tiến trình nhận dạng trên máy chạy CÙNG LÚC. Mỗi tiến trình nạp model riêng (≈ 0,5–1 GB RAM / tiến trình) và được chia đều số nhân CPU. Áp dụng ở lượt chạy kế tiếp.">
                <span>{localEng?.short ?? 'Whisper'} song song</span>
                <select className="input" value={Math.min(MAX_STT_WORKERS, prefs.sttWorkers || 1)} disabled={busy}
                  onChange={(e) => setPref('sttWorkers', Number(e.target.value))}>
                  {Array.from({ length: MAX_STT_WORKERS }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>{n} tiến trình{n === 1 ? ' (như cũ)' : ''}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {kind === 'stt' && localEng && (
            <p className="small epoch-note">
              {localEng.name} (âm thanh không gửi đi đâu): {localEng.hint}. Lần dùng đầu tải model ~{localEng.sizeMb} MB
              (cần mạng; đứt mạng thì lần sau tải tiếp).
            </p>
          )}
          {kind === 'stt' && (
            <p className="small epoch-note">
              Đổi nhà cung cấp giữa chừng: <b>⏸ Tạm dừng</b> → chọn nhà cung cấp khác (Whisper, Zipformer, Qwen3-ASR, SenseVoice hoặc API) →
              <b> ▶ Tiếp tục</b> — các dòng còn lại chạy bằng nguồn mới; Excel xuất ghi rõ nguồn từng lượt.
            </p>
          )}
          {kind === 'stt' && sttLocal === 'whisper' && (
            <p className="small epoch-note">
              Whisper trên máy: <b>Whisper song song</b> = số file nhận dạng cùng lúc (mỗi tiến trình được chia CPU và tốn
              thêm RAM cho một bản model). <b>Song song</b> = số file được tải + giải mã sẵn — nên ≥ số tiến trình Whisper.
              Cần nhanh hơn nữa: chọn model <b>Nhanh</b> hoặc một nhà cung cấp API (song song thật).
            </p>
          )}

          {kind === 'tts' && (
            <div className="spb-minio">
              <div className="sp-row">
                <span className="small" style={{ fontWeight: 600 }}>Lưu âm thanh vào</span>
                <div className="spb-seg" role="tablist" aria-label="Nơi lưu âm thanh">
                  <button role="tab" aria-selected={prefs.store === 'local'} className={prefs.store === 'local' ? 'on' : ''} disabled={busy} onClick={() => setPref('store', 'local')}>💻 Máy này</button>
                  <button role="tab" aria-selected={prefs.store === 'minio'} className={prefs.store === 'minio' ? 'on' : ''} disabled={busy} onClick={() => setPref('store', 'minio')}>🪣 MinIO</button>
                </div>
              </div>
              {prefs.store === 'local' ? (
                <>
                  <div className="sp-opts">
                    <label className="sp-field sp-field-wide">
                      <span>Thư mục lưu</span>
                      <input className="input mono" value={prefs.localDir} readOnly placeholder="Chưa chọn — bấm để chọn" onClick={() => !busy && setPickingDir(true)} />
                    </label>
                    <button className="ghost sm" disabled={busy} onClick={() => setPickingDir(true)}>📂 Chọn thư mục</button>
                  </div>
                  <p className="small epoch-note">Mỗi lượt tạo thư mục con <code>devbox-tts-&lt;ngày&gt;-&lt;giờ&gt;</code>. File trên máy không tự xoá.</p>
                </>
              ) : (
                <>
                  <div className="sp-opts">
                    <label className="sp-field sp-field-wide">
                      <span>Cụm MinIO</span>
                      <select className="input" value={prefs.connId} disabled={busy || !minio?.enabled} onChange={(e) => setPref('connId', e.target.value)}>
                        {!minio && <option value="">Đang tải…</option>}
                        {minio && minio.connections.length === 0 && <option value="">— chưa có cụm nào —</option>}
                        {minio?.connections.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}{c.project ? ` (${c.project})` : ''} — {c.host}:{c.port}{c.readOnly ? ' · Read-only' : ''}</option>
                        ))}
                      </select>
                    </label>
                    <button className="ghost sm" disabled={busy || !minio?.enabled} onClick={() => setAdding((v) => !v)}>{adding ? 'Đóng form' : '＋ Cụm mới'}</button>
                    <label className="sp-field">
                      <span>Bucket {prefs.connId && buckets === null && minio?.enabled && <span className="spinner" aria-hidden />}</span>
                      <input className="input mono" list="spb-buckets" value={prefs.bucket} disabled={busy}
                        onChange={(e) => setPref('bucket', e.target.value.toLowerCase())} placeholder={DEFAULT_BUCKET} />
                      <datalist id="spb-buckets">{(buckets ?? []).map((b) => <option key={b} value={b} />)}</datalist>
                    </label>
                  </div>
                  {adding && (
                    <div className="wk-newconn">
                      {/* Form chuẩn của menu MinIO — cụm mới hiện luôn bên menu MinIO. */}
                      <ConnectionForm
                        initial={null}
                        onCancel={() => setAdding(false)}
                        onError={(m) => setMinioErr(m)}
                        onSaved={({ list, activeId }) => {
                          setMinio((v) => (v ? { ...v, connections: list } : v));
                          setPref('connId', activeId);
                          setAdding(false);
                          setMinioErr(null);
                          window.dispatchEvent(new Event('devbox:minio-connections-changed'));
                        }}
                      />
                    </div>
                  )}
                  <p className="small epoch-note">
                    File nằm dưới <code>{TTS_PREFIX_ROOT}</code>, tự xoá sau {TTS_EXPIRY_DAYS} ngày (luật chỉ áp cho thư mục này). Link trong Excel hết hạn sau {TTS_EXPIRY_DAYS} ngày.
                    {buckets && validBucket(prefs.bucket.trim()) && !buckets.includes(prefs.bucket.trim()) && <> Bucket <b>{prefs.bucket.trim()}</b> chưa có — sẽ được tạo.</>}
                  </p>
                  {minioErr && <p className="small sp-warn" role="alert">{minioErr}</p>}
                </>
              )}
            </div>
          )}

          <button className="spb-link spb-advtoggle" onClick={() => setShowAdv((v) => !v)} aria-expanded={showAdv}>
            {showAdv ? '▾' : '▸'} Nâng cao
            <span className="small"> — dòng tiêu đề {input.headerRow}{input.langCol >= 0 ? `, ngôn ngữ theo cột ${colLetter(input.langCol)}` : ''}{kind === 'stt' && prefs.baseDir ? ', có thư mục gốc' : ''}</span>
          </button>
          {showAdv && (
            <div className="spb-grid">
              <label className="sp-field">
                <span>Dòng tiêu đề</span>
                <input className="input" type="number" min={1} max={50} value={input.headerRow} disabled={busy}
                  onChange={(e) => speechBatch.update({ headerRow: Math.min(50, Math.max(1, Number(e.target.value) || 1)) })} />
              </label>
              <label className="sp-field spb-span2">
                <span>Ngôn ngữ theo từng dòng (ô ghi mã như vi, en, lo)</span>
                <select className="input" value={input.langCol} disabled={busy} onChange={(e) => speechBatch.update({ langCol: Number(e.target.value) })}>
                  <option value={-1}>— không, dùng một ngôn ngữ cho cả file —</option>
                  {headers.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h}</option>)}
                </select>
              </label>
              {kind === 'stt' && (
                <label className="sp-field spb-span3">
                  <span>Thư mục gốc — chỉ cần khi cột đích là đường dẫn tương đối (vd <code>2026-12\a.mp3</code>)</span>
                  <input className="input mono" value={prefs.baseDir} disabled={busy} placeholder="D:\ghi-am" onChange={(e) => setPref('baseDir', e.target.value)} />
                </label>
              )}
            </div>
          )}

          {run && <button className="spb-link spb-advtoggle" onClick={() => setSetupOpen(false)}>▴ Thu gọn thiết lập</button>}
          </>)}

          {/* ── Nút chính ─────────────────────────────────────────────────── */}
          <div className="spb-actions">
            {phase === 'running' ? (
              <button className="sp-cta" onClick={() => speechBatch.pause()}>⏸ Tạm dừng</button>
            ) : phase === 'pausing' ? (
              <button className="sp-cta" disabled>Đang dừng…</button>
            ) : (
              <button className="sp-cta spb-go" disabled={!!blocker || plan.todo === 0}
                onClick={() => void speechBatch.start('pending', options())}>
                {plan.todo === 0 && finishedRows > 0 ? '✓ Đã chạy hết' : <>▶ {resumable ? 'Tiếp tục' : 'Bắt đầu'}</>}
                {plan.todo > 0 && <span className="spb-go-sub">{num(plan.jobs)} {unit}{plan.jobs < plan.todo ? ` cho ${num(plan.todo)} dòng` : ''}</span>}
              </button>
            )}
            {!busy && plan.errors > 0 && (
              <button className="ghost sm" disabled={!!blocker} onClick={() => void speechBatch.start('errors', options())}>↻ Chạy lại {num(plan.errors)} dòng lỗi</button>
            )}
            <span style={{ flex: 1 }} />
            <button className="ghost sm" disabled={counts.done + counts.error === 0} onClick={() => void exportXlsx()}
              title="Giữ mọi cột gốc, thêm cột kết quả + metadata, kèm sheet Thông tin">⬇ Xuất Excel</button>
          </div>
          {plan.todo > 0 && plan.jobs < plan.todo && !busy && (
            <p className="small epoch-note">♻ {num(plan.todo - plan.jobs)} dòng trùng {kind === 'stt' ? 'file' : 'nội dung'} với dòng khác — chỉ chạy một lần rồi dùng lại kết quả.</p>
          )}
          {blocker && <p className="small sp-warn">{blocker}</p>}
          {(st.error || uiErr) && (
            <div className="sp-error" role="alert">
              <span>{st.error ?? uiErr}</span>
              {!st.error && <button className="ghost sm" onClick={() => setUiErr(null)}>✕</button>}
            </div>
          )}
          {st.storage?.type === 'minio' && !st.storage.expiryOk && <p className="small sp-warn" role="alert">⚠ {st.storage.expiryNote}</p>}
        </div>
      </section>

      {/* ── Kết quả ───────────────────────────────────────────────────────── */}
      <section className="epoch-card sp-card spb-results">
        {progress && run && (
          <div className="spb-progress" role="status">
            <div className="spb-progress-row">
              <b>
                {phase === 'running' ? 'Đang chạy' : phase === 'pausing' ? 'Đang dừng' : progress.left === 0 ? '✓ Hoàn tất' : '⏸ Đã tạm dừng'}
                {' '}{num(run.finished)}/{num(run.jobs)} {unit}
              </b>
              <span className="small">
                {phase === 'running' && progress.eta !== null && <>còn khoảng {fmtSec(progress.eta)} · </>}
                {phase === 'running' && activeJobs > 0 && <>{num(activeJobs)} đang chạy · </>}
                {progress.left === 0 ? 'trong' : 'đã'} {fmtSec(progress.elapsed)}
              </span>
            </div>
            <div className="sp-bar" aria-hidden><i style={{ width: `${Math.round(progress.pct * 100)}%` }} /></div>
          </div>
        )}

        {kind === 'stt' && (counts.done > 0 || ai.raw || ai.running) && (
          <div className="spb-ai">
            <div className="spb-ai-head">
              <b>🤖 Hỏi trợ lý AI về kết quả</b>
              <span className="small">trợ lý đọc chữ nhận dạng + các cột hiển thị, trả lời và chỉ ra dòng khớp</span>
              <span style={{ flex: 1 }} />
              {ai.history.length > 0 && !ai.running && (
                <button className="ghost sm" onClick={() => { speechBatch.clearAi(true); setAiQ(''); }} title="Xoá hội thoại và đánh dấu">Hỏi lại từ đầu</button>
              )}
            </div>
            {!ai.history.length && !ai.running && (
              <div className="spb-ai-chips">
                {[
                  'Tìm các file ghi âm liên quan đến nhắc nợ / thu hồi công nợ',
                  'Phân loại các file ghi âm theo chủ đề nội dung',
                  'Tóm tắt nội dung chính của từng file ghi âm',
                  'Dòng nào nhận dạng kém hoặc vô nghĩa, nên nghe lại?',
                ].map((q) => (
                  <button key={q} className="spb-chip" onClick={() => setAiQ(q)}>{q}</button>
                ))}
              </div>
            )}
            <div className="spb-ai-ask">
              <textarea className="input" rows={2} value={aiQ} disabled={ai.running}
                placeholder={ai.history.length ? 'Hỏi tiếp… (trợ lý nhớ câu trước)' : 'Vd: tìm các file ghi âm liên quan đến nhắc nợ'}
                onChange={(e) => setAiQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && aiQ.trim() && !ai.running) { e.preventDefault(); void speechBatch.askAi(aiQ).then(() => setAiQ('')); }
                }} />
              {ai.running
                ? <button className="sp-cta" onClick={() => speechBatch.stopAi()}>■ Dừng</button>
                : <button className="sp-cta" disabled={!aiQ.trim()} onClick={() => void speechBatch.askAi(aiQ).then(() => setAiQ(''))}>Hỏi</button>}
            </div>
            {counts.pending + counts.running > 0 && !ai.running && (
              <p className="small sp-warn">Còn {num(counts.pending + counts.running)} dòng chưa nhận dạng — trợ lý chỉ thấy các dòng đã xong.</p>
            )}
            {(ai.running || aiView || ai.error) && (
              <div className="spb-ai-answer">
                {ai.question && <div className="spb-ai-q">❓ {ai.question}</div>}
                {aiView
                  ? <div className="md-preview spb-ai-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(aiView) }} />
                  : ai.running && <p className="small"><span className="spinner" aria-hidden /> Trợ lý đang đọc {num(counts.done)} kết quả…</p>}
                {ai.error && <p className="small spb-err">{ai.error}</p>}
              </div>
            )}
            {ai.tags && !ai.running && (
              <div className="spb-ai-tags">
                <span>🏷 AI chọn <b>{num(aiCount)}</b> dòng</span>
                {aiCount > 0 && <button className="ghost sm" onClick={() => setFilter(filter === 'ai' ? 'all' : 'ai')}>{filter === 'ai' ? 'Hiện tất cả' : 'Chỉ hiện các dòng này'}</button>}
                <button className="ghost sm" onClick={() => speechBatch.clearAi()}>Bỏ đánh dấu</button>
                <span className="small epoch-note">Xuất Excel sẽ có thêm cột "AI chọn" + lý do.</span>
              </div>
            )}
          </div>
        )}

        <div className="spb-toolbar">
          <div className="spb-chips" role="tablist" aria-label="Lọc theo trạng thái">
            {(['all', 'pending', 'running', 'done', 'error', 'skipped'] as const).map((k) => {
              const n = k === 'all' ? total : counts[k];
              if (k !== 'all' && n === 0) return null;
              return (
                <button key={k} role="tab" aria-selected={filter === k} className={`spb-chip ${k}${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)}>
                  {k === 'all' ? 'Tất cả' : STATUS_LABEL[k]} <b>{num(n)}</b>
                </button>
              );
            })}
          </div>
          {ai.tags && (
            <button className={`spb-chip ai${filter === 'ai' ? ' on' : ''}`} onClick={() => setFilter(filter === 'ai' ? 'all' : 'ai')}>🤖 AI chọn <b>{num(aiCount)}</b></button>
          )}
          <span style={{ flex: 1 }} />
          <input className="input spb-search" type="search" value={query} placeholder="Tìm trong bảng…" aria-label="Tìm trong bảng" onChange={(e) => setQuery(e.target.value)} />
          <div className="spb-colsmenu">
            <button className="ghost sm" onClick={() => setColsMenu((v) => !v)} aria-expanded={colsMenu}>☰ Cột hiển thị ({visibleCols.length})</button>
            {colsMenu && (
              <div className="spb-colsmenu-pop" onMouseLeave={() => setColsMenu(false)}>
                <p className="small epoch-note">Chỉ đổi cột hiện trong bảng. File xuất luôn có đủ mọi cột.</p>
                {headers.map((h, i) => (i === input.targetCol ? null : (
                  <label key={i} className="spb-colsmenu-item">
                    <input type="checkbox" checked={visibleCols.includes(i)}
                      onChange={(e) => {
                        const next = e.target.checked ? [...visibleCols, i] : visibleCols.filter((c) => c !== i);
                        setPref('cols', next.sort((a, b) => a - b).map((c) => headers[c]));
                      }} />
                    <span>{colLetter(i)} · {h}</span>
                  </label>
                )))}
                <button className="spb-link" onClick={() => setPref('cols', null)}>↺ Về mặc định</button>
              </div>
            )}
          </div>
        </div>

        <div className="spb-table-wrap">
          <table className="spb-table">
            <thead>
              <tr>
                <th className="spb-rowno">Dòng</th>
                {visibleCols.map((c) => <th key={c} title={`Cột ${colLetter(c)}`}>{headers[c]}</th>)}
                <th className="spb-target">{kind === 'stt' ? 'File âm thanh' : 'Chữ cần đọc'}</th>
                <th className="spb-out">{kind === 'stt' ? 'Kết quả nhận dạng' : 'Âm thanh'}</th>
                {ai.tags && <th className="spb-out spb-aicol">🤖 AI</th>}
                <th className="spb-out">Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((i) => {
                const row = table.rows[i];
                const r = results[i];
                const target = cellText(row.cells[input.targetCol]).trim();
                const isOpen = open === i;
                return [
                  <tr key={row.rowNo} className={`st-${r.status}${isOpen ? ' open' : ''}${ai.tags?.[i] ? ' ai-hit' : ''}`} onClick={() => setOpen(isOpen ? null : i)} title="Bấm để xem chi tiết">
                    <td className="spb-rowno">{isOpen ? '▾' : '▸'} {row.rowNo}</td>
                    {visibleCols.map((c) => { const t = cellText(row.cells[c]); return <td key={c} title={t}>{t}</td>; })}
                    <td className="spb-target" title={target}>
                      {kind === 'stt' && target ? (
                        <span className="spb-src">
                          <button className="spb-play" onClick={(e) => { e.stopPropagation(); playSource(i); }} aria-label="Nghe file nguồn" title="Nghe file nguồn">
                            {playing === `src-${i}` ? '■' : '▶'}
                          </button>
                          <span className="spb-ellip">{sourceName(target)}</span>
                        </span>
                      ) : <span className="spb-ellip">{target || <i className="small">trống</i>}</span>}
                    </td>
                    <td className="spb-out spb-result">
                      {kind === 'stt'
                        ? (r.text ? <span className="spb-clamp">{r.text}</span> : null)
                        : (r.file || r.object) ? (
                          <span className="spb-src">
                            <button className="spb-play" onClick={(e) => { e.stopPropagation(); playOutput(i, r); }} aria-label="Nghe" title="Nghe">
                              {playing === `out-${i}` ? '■' : '▶'}
                            </button>
                            <span className="small">{r.seconds !== undefined ? `${r.seconds.toFixed(1)} giây` : 'đã lưu'}</span>
                          </span>
                        ) : null}
                      {r.status === 'running' && r.step && <span className="small spb-step">{r.step}</span>}
                    </td>
                    {ai.tags && (
                      <td className="spb-out spb-aicol">
                        {ai.tags[i] && (
                          <>
                            <span className="spb-aitag">{ai.tags[i].label || 'Có'}</span>
                            {ai.tags[i].reason && <span className="small spb-clamp">{ai.tags[i].reason}</span>}
                          </>
                        )}
                      </td>
                    )}
                    <td className="spb-out spb-status">
                      <span className={`spb-badge ${r.status}`}>{r.status === 'running' && <span className="spinner" aria-hidden />}{STATUS_LABEL[r.status]}</span>
                      {r.dupOf && <span className="small spb-dup" title={`Cùng nguồn với dòng ${r.dupOf} — dùng lại kết quả`}>♻ như dòng {r.dupOf}</span>}
                      {r.error && <span className={`small spb-errline${r.status === 'done' ? ' warn' : ''}`} title={r.error}>{r.error}</span>}
                    </td>
                  </tr>,
                  isOpen && (
                    <tr key={`${row.rowNo}-d`} className="spb-detail-row">
                      <td colSpan={visibleCols.length + 4 + (ai.tags ? 1 : 0)}>
                        <div className="spb-detail">
                          <div className="spb-detail-main">
                            {kind === 'stt' ? (
                              <>
                                <div className="spb-detail-label">Kết quả nhận dạng {r.status === 'done' && <span className="small">— sửa trực tiếp, file xuất lấy bản đã sửa</span>}</div>
                                <textarea className="spb-edit" value={r.text ?? ''} disabled={r.status !== 'done'} rows={5}
                                  placeholder={r.status === 'done' ? '' : 'Chưa có kết quả'} onChange={(e) => speechBatch.editText(i, e.target.value)} />
                              </>
                            ) : (
                              <>
                                <div className="spb-detail-label">Chữ cần đọc</div>
                                <p className="spb-detail-text">{target}</p>
                                {r.file && <p className="small">File: <code>{r.file}</code></p>}
                                {r.url && <p className="small">Link: <a href={r.url} target="_blank" rel="noreferrer">mở (hết hạn sau {TTS_EXPIRY_DAYS} ngày)</a></p>}
                              </>
                            )}
                            {r.error && <p className={`small ${r.status === 'done' ? 'sp-warn' : 'spb-err'}`}>{r.error}</p>}
                            <p className="small epoch-note">
                              {[r.language && `Ngôn ngữ: ${r.language}`, r.provider, r.model, r.seconds !== undefined && `${r.seconds.toFixed(1)} giây âm thanh`,
                                r.elapsedMs !== undefined && `xử lý ${(r.elapsedMs / 1000).toFixed(1)} giây`].filter(Boolean).join(' · ')}
                            </p>
                          </div>
                          <dl className="spb-detail-fields">
                            {headers.map((h, c) => (
                              <div key={c} className={c === input.targetCol ? 'is-target' : undefined}>
                                <dt>{colLetter(c)} · {h}</dt>
                                <dd>{cellText(row.cells[c]) || <i className="small">—</i>}</dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
          {rows.length === 0 && <p className="small epoch-note" style={{ padding: 16 }}>Không có dòng nào khớp bộ lọc.</p>}
          {rows.length > shown && (
            <div className="spb-more">
              <span className="small">Đang hiện {num(shown)} / {num(rows.length)} dòng (chạy và xuất Excel vẫn đủ mọi dòng)</span>
              <button className="ghost sm" onClick={() => setShown((n) => n + TABLE_PAGE)}>Hiện thêm {num(Math.min(TABLE_PAGE, rows.length - shown))}</button>
              <button className="ghost sm" onClick={() => setShown(rows.length)} title="Vẽ hết mọi dòng — file lớn có thể chậm">Hiện hết</button>
            </div>
          )}
        </div>
        <audio ref={audioRef} hidden onEnded={() => setPlaying(null)} onError={() => setPlaying(null)} />
      </section>

      {pickingDir && (
        <FolderPicker
          initial={prefs.localDir || undefined}
          title="Chọn thư mục lưu âm thanh TTS"
          onPick={(p) => { setPref('localDir', p); setPickingDir(false); }}
          onClose={() => setPickingDir(false)}
        />
      )}
    </div>
  );
}
