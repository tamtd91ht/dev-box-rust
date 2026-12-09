'use client';

// Giọng nói › Import file — chạy STT / TTS hàng loạt từ một file Excel / CSV.
//
//   1. Chọn file, sheet, dòng tiêu đề, CỘT ĐÍCH (STT: đường dẫn / URL file âm
//      thanh; TTS: chữ cần đọc) và — tuỳ chọn — cột ngôn ngữ theo từng dòng.
//   2. STT: file trên máy / URL được server đọc hộ (/api/speech/source), giải mã
//      + nhận dạng đi đúng đường của STT từng file. Chạy tuần tự từng dòng.
//      TTS: đọc từng dòng (2 dòng song song), âm thanh lưu vào MỘT trong hai nơi:
//        · LOCAL — thư mục chọn bằng FolderPicker, mỗi lượt một thư mục con
//          `devbox-tts-<ngày>-<giờ>/` (/api/speech/save). Không tự xoá.
//        · MINIO — cụm có sẵn hoặc thêm mới (form chuẩn của menu MinIO), dưới
//          `devbox-tts/<ngày>/<lượt>/`. Luật lifecycle tự xoá sau 7 ngày chỉ áp cho
//          prefix `devbox-tts/`, luật khác của bucket giữ nguyên. Link presigned 7 ngày.
//          Ghi MinIO tuân đủ khoá: MINIO_TOOL_ENABLED + MINIO_ALLOW_WRITE + cụm không Read-only.
//   3. Kết quả hiện dạng bảng (lọc theo trạng thái, STT sửa chữ được, TTS nghe
//      thử) và xuất Excel: giữ mọi cột gốc + thêm cột kết quả & metadata, cộng
//      sheet "Thông tin" ghi lại cấu hình của lượt chạy.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ConnectionForm from '../minio/ConnectionForm';
import FolderPicker from '../FolderPicker';
import {
  STT_LANGS, STT_MODELS, TTS_LANGS, TTS_MAX_CHARS, decodeToPcm16k, guessLang, sttStatusText, transcribe, ttsToBlob,
} from '@/lib/speech';
import {
  BATCH_MAX_ROWS, STATUS_LABEL, TTS_EXPIRY_DAYS, TTS_EXPIRY_RULE, TTS_PREFIX_ROOT, cellText, colLetter, exportBatchXlsx,
  guessLangCol, guessTargetCol, readWorkbook, tableOf, type BatchKind, type RowResult, type RowStatus, type SheetData,
} from '@/lib/speechBatch';
import { DEFAULT_PROVIDER, DEFAULT_PROVIDER_NAME, extOfMime } from '@/lib/speechProviders';
import { speechProviders, useSpeechProviders } from '@/lib/useSpeechProviders';
import { useSttPrefs } from '@/lib/useStt';
import {
  fetchMinioConnections, listMinioBuckets, minioDownloadUrl, minioEnsureExpiry, minioMakeBucket, minioPresign, uploadMinioFiles,
  type MinioConnectionsResponse,
} from '@/lib/minio';

const KIND_KEY = 'speech.batch.kind';
const BASEDIR_KEY = 'speech.batch.baseDir';
const MINIO_KEY = 'speech.batch.minio';
const STORE_KEY = 'speech.batch.store';
const LOCALDIR_KEY = 'speech.batch.localDir';
const TTS_LANG_KEY = 'speech.ttsLang';
const DEFAULT_BUCKET = 'devbox-speech';
const LINK_SEC = 7 * 24 * 3600;

const num = (n: number) => n.toLocaleString('vi-VN');
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const validBucket = (b: string) => /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(b);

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

/** Tên file an toàn từ đoạn đầu văn bản: bỏ dấu, chỉ chữ-số-gạch. */
function slug(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).toLowerCase() || 'audio';
}

function runPrefix(): string {
  const d = new Date();
  const rand = Math.random().toString(36).slice(2, 6);
  return `${TTS_PREFIX_ROOT}${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}/${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${rand}/`;
}

async function audioSeconds(blob: Blob): Promise<number | undefined> {
  const ctx = new AudioContext();
  try { return (await ctx.decodeAudioData(await blob.arrayBuffer())).duration; } catch { return undefined; } finally { void ctx.close().catch(() => {}); }
}

async function fetchSource(source: string, baseDir: string, signal: AbortSignal): Promise<Blob> {
  const r = await fetch('/api/speech/source', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, baseDir }), signal,
  });
  if (!r.ok) {
    const data = (await r.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${r.status}`);
  }
  return r.blob();
}

type Store = 'local' | 'minio';
interface MinioRun { connId: string; connName: string; bucket: string; prefix: string; expiryNote: string; expiryOk: boolean }
interface LocalRun { dir: string; sub: string }

async function saveLocal(run: LocalRun, name: string, blob: Blob): Promise<string> {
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

function localSub(): string {
  const d = new Date();
  return `devbox-tts-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export default function SpeechBatch() {
  const [kind, setKindState] = useState<BatchKind>('stt');
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<SheetData[] | null>(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [headerRow, setHeaderRow] = useState(1);
  const [targetCol, setTargetCol] = useState(0);
  const [langCol, setLangCol] = useState(-1);
  const [baseDir, setBaseDir] = useState('');
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dropping, setDropping] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [results, setResults] = useState<RowResult[]>([]);
  const [running, setRunning] = useState(false);
  const [runErr, setRunErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<RowStatus | 'all'>('all');
  const abortRef = useRef<AbortController | null>(null);
  const [minioRun, setMinioRun] = useState<MinioRun | null>(null);
  const [localRun, setLocalRun] = useState<LocalRun | null>(null);
  const [store, setStoreState] = useState<Store>('local');
  const [localDir, setLocalDir] = useState('');
  const [pickingDir, setPickingDir] = useState(false);

  // Nhà cung cấp + ngôn ngữ dùng chung với chế độ từng file.
  const providers = useSpeechProviders();
  const prefs = useSttPrefs();
  const [ttsLang, setTtsLang] = useState('auto');

  // MinIO (TTS)
  const [minio, setMinio] = useState<MinioConnectionsResponse | null>(null);
  const [connId, setConnId] = useState('');
  const [bucket, setBucket] = useState(DEFAULT_BUCKET);
  const [buckets, setBuckets] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [minioErr, setMinioErr] = useState<string | null>(null);

  // Nghe thử (TTS)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);

  useEffect(() => {
    try {
      const k = window.localStorage.getItem(KIND_KEY);
      if (k === 'stt' || k === 'tts') setKindState(k);
      setBaseDir(window.localStorage.getItem(BASEDIR_KEY) ?? '');
      const l = window.localStorage.getItem(TTS_LANG_KEY);
      if (l && TTS_LANGS.some((x) => x.id === l)) setTtsLang(l);
      const st = window.localStorage.getItem(STORE_KEY);
      if (st === 'local' || st === 'minio') setStoreState(st);
      setLocalDir(window.localStorage.getItem(LOCALDIR_KEY) ?? '');
      const m = JSON.parse(window.localStorage.getItem(MINIO_KEY) ?? 'null') as { connId?: string; bucket?: string } | null;
      if (m?.connId) setConnId(m.connId);
      if (m?.bucket) setBucket(m.bucket);
    } catch { /* nicety */ }
  }, []);

  const loadMinio = useCallback(() => {
    fetchMinioConnections().then((v) => {
      setMinio(v);
      setConnId((cur) => (cur && v.connections.some((c) => c.id === cur) ? cur : v.connections.find((c) => !c.readOnly)?.id ?? v.connections[0]?.id ?? ''));
    });
  }, []);
  useEffect(() => {
    if (kind !== 'tts' || store !== 'minio') return;
    loadMinio();
    window.addEventListener('devbox:minio-connections-changed', loadMinio);
    return () => window.removeEventListener('devbox:minio-connections-changed', loadMinio);
  }, [kind, store, loadMinio]);

  useEffect(() => {
    if (kind !== 'tts' || store !== 'minio' || !connId || !minio?.enabled) { setBuckets(null); return; }
    let alive = true;
    setBuckets(null);
    setMinioErr(null);
    listMinioBuckets(connId)
      .then((l) => alive && setBuckets(l.map((b) => b.name)))
      .catch((e) => { if (alive) { setBuckets([]); setMinioErr(`Không liệt kê được bucket: ${(e as Error).message}`); } });
    return () => { alive = false; };
  }, [kind, store, connId, minio?.enabled]);

  useEffect(() => {
    try { window.localStorage.setItem(MINIO_KEY, JSON.stringify({ connId, bucket })); } catch { /* nicety */ }
  }, [connId, bucket]);

  // Rời tab thì dừng lượt đang chạy.
  useEffect(() => () => abortRef.current?.abort(), []);

  const sheet = sheets?.[sheetIdx] ?? null;
  const fullTable = useMemo(() => (sheet ? tableOf(sheet, headerRow) : null), [sheet, headerRow]);
  const table = useMemo(
    () => (fullTable && fullTable.rows.length > BATCH_MAX_ROWS ? { ...fullTable, rows: fullTable.rows.slice(0, BATCH_MAX_ROWS) } : fullTable),
    [fullTable],
  );
  const truncated = (fullTable?.rows.length ?? 0) > BATCH_MAX_ROWS;

  // Đổi đầu vào → kết quả cũ không còn khớp dòng nào nữa.
  useEffect(() => {
    setResults(table ? table.rows.map(() => ({ status: 'pending' as const })) : []);
    setMinioRun(null);
    setLocalRun(null);
    setRunErr(null);
    setFilter('all');
  }, [table, targetCol, kind]);

  const setStore = (v: Store) => {
    setStoreState(v);
    try { window.localStorage.setItem(STORE_KEY, v); } catch { /* nicety */ }
  };
  const pickLocalDir = (p: string) => {
    setLocalDir(p);
    setPickingDir(false);
    try { window.localStorage.setItem(LOCALDIR_KEY, p); } catch { /* nicety */ }
  };

  const setKind = (k: BatchKind) => {
    setKindState(k);
    try { window.localStorage.setItem(KIND_KEY, k); } catch { /* nicety */ }
    if (fullTable) {
      setTargetCol(guessTargetCol(fullTable.headers, k));
    }
  };

  const openFile = async (f: File | undefined) => {
    if (!f || running) return;
    setLoadErr(null);
    setLoading(true);
    try {
      const s = await readWorkbook(f);
      setFileName(f.name);
      setSheets(s);
      setSheetIdx(0);
      setHeaderRow(1);
      const t = tableOf(s[0], 1);
      setTargetCol(guessTargetCol(t.headers, kind));
      setLangCol(guessLangCol(t.headers));
    } catch (e) {
      setLoadErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const patch = (i: number, p: Partial<RowResult>) => setResults((prev) => {
    const n = prev.slice();
    n[i] = { ...n[i], ...p };
    return n;
  });

  const conn = minio?.connections.find((c) => c.id === connId) ?? null;
  const sttProvider = providers.stt;
  const ttsProvider = providers.tts;

  /** Lý do chưa chạy được (null = chạy được). */
  const blocker = ((): string | null => {
    if (!table) return 'Chọn file trước.';
    if (!table.rows.length) return 'Sheet không có dòng dữ liệu nào dưới dòng tiêu đề.';
    if (kind === 'tts' && store === 'local') {
      if (!localDir.trim()) return 'Chọn thư mục lưu âm thanh.';
    } else if (kind === 'tts') {
      if (!minio) return 'Đang tải danh sách MinIO…';
      if (!minio.enabled) return 'Tool MinIO đang tắt — đặt MINIO_TOOL_ENABLED=true trong .env.local.';
      if (!minio.allowWrite) return 'Ghi MinIO đang khoá — đặt MINIO_ALLOW_WRITE=true trong .env.local.';
      if (!conn) return 'Chọn hoặc thêm một cụm MinIO.';
      if (conn.readOnly) return `Cụm "${conn.name}" đang Read-only — sửa cụm ở menu MinIO, bỏ chọn Read-only.`;
      if (!validBucket(bucket.trim())) return 'Tên bucket không hợp lệ (3–63 ký tự: chữ thường, số, dấu chấm, gạch ngang).';
    }
    return null;
  })();

  /** Chuẩn bị MinIO một lần mỗi lượt: bucket có chưa, luật tự xoá. Chạy lại dòng lỗi dùng lại prefix cũ. */
  const prepareMinio = async (): Promise<MinioRun> => {
    if (minioRun && minioRun.connId === connId && minioRun.bucket === bucket.trim()) return minioRun;
    const b = bucket.trim();
    const have = buckets ?? (await listMinioBuckets(connId)).map((x) => x.name);
    if (!have.includes(b)) {
      await minioMakeBucket(connId, b);
      setBuckets([...have, b]);
    }
    let expiryNote: string;
    let expiryOk = true;
    try {
      const r = await minioEnsureExpiry(connId, b, TTS_PREFIX_ROOT, TTS_EXPIRY_DAYS, TTS_EXPIRY_RULE);
      expiryNote = r.changed ? `đã đặt luật tự xoá cho ${TTS_PREFIX_ROOT}` : `luật tự xoá cho ${TTS_PREFIX_ROOT} đã có sẵn`;
    } catch (e) {
      expiryOk = false;
      expiryNote = `KHÔNG đặt được luật tự xoá (${(e as Error).message}) — file sẽ không tự xoá`;
    }
    const run: MinioRun = { connId, connName: conn?.name ?? connId, bucket: b, prefix: runPrefix(), expiryNote, expiryOk };
    setMinioRun(run);
    return run;
  };

  const rowLang = (i: number, fallback: string, list: { id: string }[]): string => {
    if (langCol < 0 || !table) return fallback;
    const v = cellText(table.rows[i].cells[langCol]).trim();
    if (!v) return fallback;
    const hit = list.find((l) => l.id.toLowerCase() === v.toLowerCase());
    if (!hit) throw new Error(`ngôn ngữ "${v}" không hỗ trợ (dùng: ${list.map((l) => l.id).join(', ')})`);
    return hit.id;
  };

  const runStt = async (i: number, signal: AbortSignal) => {
    const t0 = performance.now();
    const src = cellText(table!.rows[i].cells[targetCol]).trim();
    if (!src) { patch(i, { status: 'skipped', error: 'ô đường dẫn trống' }); return; }
    const language = rowLang(i, prefs.language, STT_LANGS);
    patch(i, { status: 'running', step: 'Đang đọc file…', error: undefined, text: undefined });
    const blob = await fetchSource(src, baseDir, signal);
    patch(i, { step: 'Đang giải mã âm thanh…' });
    const pcm = await decodeToPcm16k(blob);
    const p = await transcribe(pcm, {
      model: prefs.model, language, provider: sttProvider?.id, signal,
      onUpdate: (u) => patch(i, { step: sttStatusText(u) }),
    });
    const text = p.text.trim();
    patch(i, {
      status: 'done', step: undefined, text, chars: text.length, seconds: pcm.length / 16_000,
      elapsedMs: performance.now() - t0, at: new Date().toISOString(), language,
      provider: sttProvider?.name ?? DEFAULT_PROVIDER_NAME.stt,
      model: sttProvider ? undefined : prefs.model,
      error: text ? undefined : 'không nghe ra chữ nào',
    });
  };

  const runTts = async (i: number, signal: AbortSignal, run: MinioRun | LocalRun) => {
    const t0 = performance.now();
    const row = table!.rows[i];
    const text = cellText(row.cells[targetCol]).trim();
    if (!text) { patch(i, { status: 'skipped', error: 'ô văn bản trống' }); return; }
    if (text.length > TTS_MAX_CHARS) throw new Error(`dài ${num(text.length)} ký tự — tối đa ${num(TTS_MAX_CHARS)}`);
    const picked = rowLang(i, ttsLang, TTS_LANGS);
    const language = picked === 'auto' ? guessLang(text) : picked;
    patch(i, { status: 'running', step: 'Đang đọc…', error: undefined, url: undefined, object: undefined, file: undefined });
    const via = ttsProvider ? { provider: ttsProvider.id, partChars: ttsProvider.maxChars } : {};
    const blob = await ttsToBlob(text, language, (d, t) => patch(i, { step: t > 1 ? `Đang đọc… ${d}/${t}` : 'Đang đọc…' }), via);
    if (signal.aborted) throw new Error('Đã dừng.');
    const seconds = await audioSeconds(blob);
    const mime = blob.type || 'audio/mpeg';
    const name = `${pad(row.rowNo, 4)}-${slug(text)}.${extOfMime(mime)}`;
    const meta = {
      mime, bytes: blob.size, seconds, chars: text.length, language, provider: ttsProvider?.name ?? DEFAULT_PROVIDER_NAME.tts,
    };
    if (!('connId' in run)) {
      patch(i, { step: 'Đang lưu vào máy…' });
      const file = await saveLocal(run, name, blob);
      patch(i, { status: 'done', step: undefined, file, ...meta, elapsedMs: performance.now() - t0, at: new Date().toISOString() });
      return;
    }
    patch(i, { step: 'Đang lưu lên MinIO…' });
    const up = await uploadMinioFiles(run.connId, run.bucket, run.prefix, [new File([blob], name, { type: mime })]);
    const object = up.uploaded[0]?.name ?? `${run.prefix}${name}`;
    const { url } = await minioPresign(run.connId, run.bucket, object, LINK_SEC);
    patch(i, {
      status: 'done', step: undefined, connId: run.connId, bucket: run.bucket, object, url, urlExpires: new Date(Date.now() + LINK_SEC * 1000).toISOString(),
      mime, bytes: blob.size, seconds, chars: text.length, elapsedMs: performance.now() - t0,
      at: new Date().toISOString(), language, provider: ttsProvider?.name ?? DEFAULT_PROVIDER_NAME.tts,
    });
  };

  const start = async (indices: number[]) => {
    if (!table || running || blocker || !indices.length) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    setRunErr(null);
    setResults((prev) => prev.map((r, i) => (indices.includes(i) ? { status: 'pending' } : r)));
    try {
      let run: MinioRun | LocalRun | null = null;
      if (kind === 'tts' && store === 'minio') run = await prepareMinio();
      else if (kind === 'tts') {
        run = localRun && localRun.dir === localDir.trim() ? localRun : { dir: localDir.trim(), sub: localSub() };
        setLocalRun(run);
      }
      let next = 0;
      const worker = async () => {
        while (!ac.signal.aborted) {
          const k = next++;
          if (k >= indices.length) return;
          const i = indices[k];
          try {
            if (run) await runTts(i, ac.signal, run);
            else await runStt(i, ac.signal);
          } catch (e) {
            if (ac.signal.aborted) patch(i, { status: 'stopped', step: undefined });
            else patch(i, { status: 'error', step: undefined, error: (e as Error).message, at: new Date().toISOString() });
          }
        }
      };
      await Promise.all(Array.from({ length: kind === 'tts' ? 2 : 1 }, worker));
    } catch (e) {
      setRunErr((e as Error).message);
    } finally {
      if (ac.signal.aborted) {
        setResults((prev) => prev.map((r, i) => (indices.includes(i) && (r.status === 'pending' || r.status === 'running') ? { status: 'stopped' } : r)));
      }
      abortRef.current = null;
      setRunning(false);
    }
  };

  const counts = useMemo(() => {
    const c: Record<RowStatus, number> = { pending: 0, running: 0, done: 0, error: 0, skipped: 0, stopped: 0 };
    for (const r of results) c[r.status] += 1;
    return c;
  }, [results]);
  const total = results.length;
  const finished = counts.done + counts.error + counts.skipped;
  const redo = results.map((r, i) => (r.status === 'error' || r.status === 'stopped' ? i : -1)).filter((i) => i >= 0);
  const anyResult = counts.done + counts.error > 0;

  const exportXlsx = async () => {
    if (!table || !sheet) return;
    try {
      const blob = await exportBatchXlsx(table, results, {
        kind,
        sourceFile: fileName,
        sheet: sheet.name,
        headerRow,
        targetHeader: `${table.headers[targetCol]} (cột ${colLetter(targetCol)})`,
        langHeader: langCol >= 0 ? `${table.headers[langCol]} (cột ${colLetter(langCol)})` : null,
        provider: kind === 'stt' ? sttProvider?.name ?? DEFAULT_PROVIDER_NAME.stt : ttsProvider?.name ?? DEFAULT_PROVIDER_NAME.tts,
        language: kind === 'stt' ? prefs.language : ttsLang,
        model: kind === 'stt' && !sttProvider ? prefs.model : undefined,
        baseDir: kind === 'stt' ? baseDir || undefined : undefined,
        local: kind === 'tts' && store === 'local' && localRun ? { folder: `${localRun.dir.replace(/[\\/]+$/, '')}\\${localRun.sub}` } : undefined,
        minio: kind === 'tts' && store === 'minio' && minioRun ? {
          connection: minioRun.connName, bucket: minioRun.bucket, prefix: minioRun.prefix,
          expiryDays: TTS_EXPIRY_DAYS, expiryNote: minioRun.expiryNote,
        } : undefined,
      });
      download(blob, `${fileName.replace(/\.[^.]+$/, '') || 'giong-noi'}-ket-qua-${kind}.xlsx`);
    } catch (e) {
      setRunErr(`Xuất Excel lỗi: ${(e as Error).message}`);
    }
  };

  const play = async (i: number) => {
    const r = results[i];
    const a = audioRef.current;
    if (!a || !r) return;
    if (playing === i) { a.pause(); setPlaying(null); return; }
    if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src);
    if (r.file) {
      // File trên máy: đọc lại qua route nguồn của STT (chỉ nhận đuôi âm thanh).
      try { a.src = URL.createObjectURL(await fetchSource(r.file, '', new AbortController().signal)); } catch (e) { patch(i, { error: (e as Error).message }); return; }
    } else if (r.object && r.connId && r.bucket) {
      a.src = minioDownloadUrl(r.connId, r.bucket, r.object, true);
    } else return;
    void a.play().then(() => setPlaying(i)).catch(() => setPlaying(null));
  };

  const shown = (results.map((r, i) => [r, i] as const)).filter(([r]) => filter === 'all' || r.status === filter);
  const locked = running;

  return (
    <div className="spb">
      {/* ── 1. Đầu vào ────────────────────────────────────────────────────── */}
      <section className="epoch-card sp-card">
        <div className="tools-pane-head">
          📥 Import file{' '}
          <span className="tools-pane-hint">Excel / CSV · mỗi dòng một lượt {kind === 'stt' ? 'nhận dạng' : 'đọc'}, tối đa {num(BATCH_MAX_ROWS)} dòng</span>
        </div>
        <div className="epoch-card-body sp-card-body">
          <div className="spb-seg" role="tablist" aria-label="Chế độ">
            <button role="tab" aria-selected={kind === 'stt'} className={kind === 'stt' ? 'on' : ''} disabled={locked} onClick={() => setKind('stt')}>
              🎙 STT · Âm thanh → Chữ
            </button>
            <button role="tab" aria-selected={kind === 'tts'} className={kind === 'tts' ? 'on' : ''} disabled={locked} onClick={() => setKind('tts')}>
              🔊 TTS · Chữ → Âm thanh
            </button>
          </div>

          <div
            className={`sp-drop spb-drop${dropping ? ' on' : ''}`}
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
            onDragLeave={() => setDropping(false)}
            onDrop={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return;
              e.preventDefault(); e.stopPropagation(); setDropping(false);
              void openFile(e.dataTransfer.files[0]);
            }}
          >
            <p className="sp-drop-title">{fileName ? `📄 ${fileName}` : 'Thả file Excel / CSV vào đây'}</p>
            <p className="sp-drop-sub">
              {kind === 'stt'
                ? 'Một cột chứa đường dẫn file âm thanh trên máy (D:\\rec\\a.mp3) hoặc URL http(s).'
                : 'Một cột chứa đoạn chữ cần đọc. Âm thanh lưu vào thư mục trên máy hoặc MinIO (tự xoá sau 7 ngày).'}
            </p>
            <div className="sp-row">
              <button className="sp-cta" disabled={locked || loading} onClick={() => fileRef.current?.click()}>
                {loading ? 'Đang đọc…' : fileName ? 'Đổi file' : 'Chọn file'}
              </button>
            </div>
            <input ref={fileRef} type="file" hidden accept=".xlsx,.xlsm,.csv,.tsv"
              onChange={(e) => { void openFile(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
          {loadErr && <div className="sp-error" role="alert"><span>{loadErr}</span></div>}

          {sheets && fullTable && (
            <>
              <div className="sp-opts">
                {sheets.length > 1 && (
                  <label className="sp-field">
                    <span>Sheet</span>
                    <select className="input" value={sheetIdx} disabled={locked} onChange={(e) => setSheetIdx(Number(e.target.value))}>
                      {sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
                    </select>
                  </label>
                )}
                <label className="sp-field spb-narrow">
                  <span>Dòng tiêu đề</span>
                  <input className="input" type="number" min={1} max={50} value={headerRow} disabled={locked}
                    onChange={(e) => setHeaderRow(Math.min(50, Math.max(1, Number(e.target.value) || 1)))} />
                </label>
                <label className="sp-field sp-field-wide">
                  <span>Cột đích — {kind === 'stt' ? 'đường dẫn / URL file âm thanh' : 'chữ cần đọc'}</span>
                  <select className="input" value={targetCol} disabled={locked} onChange={(e) => setTargetCol(Number(e.target.value))}>
                    {fullTable.headers.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h}</option>)}
                  </select>
                </label>
                <label className="sp-field">
                  <span>Cột ngôn ngữ (tuỳ chọn)</span>
                  <select className="input" value={langCol} disabled={locked} onChange={(e) => setLangCol(Number(e.target.value))}>
                    <option value={-1}>— dùng ngôn ngữ chung —</option>
                    {fullTable.headers.map((h, i) => <option key={i} value={i}>{colLetter(i)} · {h}</option>)}
                  </select>
                </label>
              </div>
              <p className="small epoch-note">
                {num(fullTable.rows.length)} dòng dữ liệu
                {truncated && <> — <b>chỉ chạy {num(BATCH_MAX_ROWS)} dòng đầu</b>, chia file nếu cần chạy hết</>}.
                {langCol >= 0 && <> Ô ngôn ngữ ghi mã như <code>vi</code>, <code>en</code>; ô trống dùng ngôn ngữ chung.</>}
              </p>
            </>
          )}

          {/* ── 2. Cấu hình chạy ──────────────────────────────────────────── */}
          {kind === 'stt' ? (
            <>
              <div className="sp-opts">
                <label className="sp-field sp-field-wide">
                  <span>Nhà cung cấp</span>
                  <select className="input" value={sttProvider?.id ?? DEFAULT_PROVIDER} disabled={locked}
                    onChange={(e) => speechProviders.select('stt', e.target.value)}>
                    <option value={DEFAULT_PROVIDER}>{DEFAULT_PROVIDER_NAME.stt}</option>
                    {providers.of('stt').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <label className="sp-field">
                  <span>Ngôn ngữ nói</span>
                  <select className="input" value={prefs.language} disabled={locked} onChange={(e) => prefs.setLanguage(e.target.value)}>
                    {STT_LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                  </select>
                </label>
                {!sttProvider && (
                  <label className="sp-field">
                    <span>Model</span>
                    <select className="input" value={prefs.model} disabled={locked} onChange={(e) => prefs.setModel(e.target.value)}>
                      {STT_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </select>
                  </label>
                )}
              </div>
              <label className="sp-field">
                <span>Thư mục gốc — cho đường dẫn tương đối (bỏ trống nếu cột đích là đường dẫn tuyệt đối / URL)</span>
                <input className="input mono" value={baseDir} disabled={locked} placeholder="D:\ghi-am\2026-12"
                  onChange={(e) => { setBaseDir(e.target.value); try { window.localStorage.setItem(BASEDIR_KEY, e.target.value); } catch { /* nicety */ } }} />
              </label>
            </>
          ) : (
            <>
              <div className="sp-opts">
                <label className="sp-field sp-field-wide">
                  <span>Nhà cung cấp</span>
                  <select className="input" value={ttsProvider?.id ?? DEFAULT_PROVIDER} disabled={locked}
                    onChange={(e) => speechProviders.select('tts', e.target.value)}>
                    <option value={DEFAULT_PROVIDER}>{DEFAULT_PROVIDER_NAME.tts}</option>
                    {providers.of('tts').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <label className="sp-field">
                  <span>Ngôn ngữ đọc</span>
                  <select className="input" value={ttsLang} disabled={locked}
                    onChange={(e) => { setTtsLang(e.target.value); try { window.localStorage.setItem(TTS_LANG_KEY, e.target.value); } catch { /* nicety */ } }}>
                    {TTS_LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                  </select>
                </label>
              </div>

              <div className="spb-minio">
                <div className="sp-row">
                  <span className="small" style={{ fontWeight: 600 }}>Lưu âm thanh vào</span>
                  <div className="spb-seg" role="tablist" aria-label="Nơi lưu âm thanh">
                    <button role="tab" aria-selected={store === 'local'} className={store === 'local' ? 'on' : ''} disabled={locked} onClick={() => setStore('local')}>💻 Máy này</button>
                    <button role="tab" aria-selected={store === 'minio'} className={store === 'minio' ? 'on' : ''} disabled={locked} onClick={() => setStore('minio')}>🪣 MinIO</button>
                  </div>
                </div>
                {store === 'local' ? (
                  <>
                    <div className="sp-opts">
                      <label className="sp-field sp-field-wide">
                        <span>Thư mục lưu</span>
                        <input className="input mono" value={localDir} readOnly placeholder="Chưa chọn thư mục" onClick={() => !locked && setPickingDir(true)} />
                      </label>
                      <button className="ghost sm" disabled={locked} onClick={() => setPickingDir(true)}>📂 Chọn thư mục</button>
                    </div>
                    <p className="small epoch-note">
                      Mỗi lượt chạy tạo một thư mục con <code>devbox-tts-&lt;ngày&gt;-&lt;giờ&gt;</code>, mỗi dòng một file. File local không tự xoá;
                      cột kết quả trong Excel là đường dẫn file (bấm để mở trên máy này).
                      {localRun && <> Lượt này: <code>{`${localRun.dir.replace(/[\\/]+$/, '')}\\${localRun.sub}`}</code></>}
                    </p>
                  </>
                ) : (
                <>
                <div className="sp-opts">
                  <label className="sp-field sp-field-wide">
                    <span>MinIO lưu âm thanh</span>
                    <select className="input" value={connId} disabled={locked || !minio?.enabled} onChange={(e) => setConnId(e.target.value)}>
                      {!minio && <option value="">Đang tải…</option>}
                      {minio && minio.connections.length === 0 && <option value="">— chưa có cụm nào —</option>}
                      {minio?.connections.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}{c.project ? ` (${c.project})` : ''} — {c.host}:{c.port}{c.readOnly ? ' · Read-only' : ''}</option>
                      ))}
                    </select>
                  </label>
                  <button className="ghost sm" disabled={locked || !minio?.enabled} onClick={() => setAdding((v) => !v)}>
                    {adding ? 'Đóng form' : '＋ Cụm mới'}
                  </button>
                  <label className="sp-field">
                    <span>Bucket {connId && buckets === null && minio?.enabled && <span className="spinner" aria-hidden />}</span>
                    <input className="input mono" list="spb-buckets" value={bucket} disabled={locked}
                      onChange={(e) => setBucket(e.target.value.toLowerCase())} placeholder={DEFAULT_BUCKET} />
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
                        setConnId(activeId);
                        setAdding(false);
                        setMinioErr(null);
                        window.dispatchEvent(new Event('devbox:minio-connections-changed'));
                      }}
                    />
                  </div>
                )}
                <p className="small epoch-note">
                  Âm thanh nằm dưới <code>{bucket.trim() || DEFAULT_BUCKET}/{TTS_PREFIX_ROOT}&lt;ngày&gt;/&lt;lượt&gt;/</code> và tự xoá sau {TTS_EXPIRY_DAYS} ngày
                  (luật lifecycle chỉ áp cho <code>{TTS_PREFIX_ROOT}</code>, không đụng object khác của bucket). Link trong kết quả hết hạn sau {TTS_EXPIRY_DAYS} ngày
                  và chỉ mở được từ mạng nhìn thấy MinIO này.
                  {buckets && validBucket(bucket.trim()) && !buckets.includes(bucket.trim()) && <> Bucket <b>{bucket.trim()}</b> chưa có — sẽ được tạo khi chạy.</>}
                </p>
                {minioErr && <p className="small sp-warn" role="alert">{minioErr}</p>}
                </>
                )}
              </div>
              {pickingDir && (
                <FolderPicker
                  initial={localDir || undefined}
                  title="Chọn thư mục lưu âm thanh TTS"
                  onPick={pickLocalDir}
                  onClose={() => setPickingDir(false)}
                />
              )}
            </>
          )}

          {/* ── Nút chạy ─────────────────────────────────────────────────── */}
          <div className="sp-row sp-actions">
            {running ? (
              <button className="sp-cta" onClick={() => abortRef.current?.abort()}>■ Dừng</button>
            ) : (
              <button className="sp-cta" disabled={!!blocker} onClick={() => void start(results.map((_, i) => i))}
                title={blocker ?? undefined}>
                ▶ Chạy {total ? `${num(total)} dòng` : ''}
              </button>
            )}
            {!running && redo.length > 0 && (
              <button className="ghost sm" disabled={!!blocker} onClick={() => void start(redo)}>↻ Chạy lại {num(redo.length)} dòng lỗi / dừng</button>
            )}
            <span style={{ flex: 1 }} />
            <button className="ghost sm" disabled={!anyResult || running} onClick={() => void exportXlsx()}
              title="Giữ mọi cột gốc, thêm cột kết quả + metadata, kèm sheet Thông tin">
              ⬇ Xuất Excel
            </button>
          </div>
          {blocker && table && !running && <p className="small sp-warn">{blocker}</p>}
          {runErr && <div className="sp-error" role="alert"><span>{runErr}</span></div>}
          {store === 'minio' && minioRun && !minioRun.expiryOk && <p className="small sp-warn" role="alert">⚠ {minioRun.expiryNote}</p>}
          {(running || finished > 0) && total > 0 && (
            <div className="sp-progress" role="status">
              <div className="sp-progress-row">
                <span>
                  {running ? 'Đang chạy' : 'Đã chạy'} {num(finished)}/{num(total)} · ✓ {num(counts.done)}
                  {counts.error > 0 && <> · ✗ {num(counts.error)} lỗi</>}
                  {counts.skipped > 0 && <> · {num(counts.skipped)} bỏ qua</>}
                  {counts.stopped > 0 && <> · {num(counts.stopped)} đã dừng</>}
                </span>
              </div>
              <div className="sp-bar" aria-hidden><i style={{ width: `${Math.round((finished / total) * 100)}%` }} /></div>
            </div>
          )}
        </div>
      </section>

      {/* ── 3. Bảng kết quả ─────────────────────────────────────────────── */}
      {table && table.rows.length > 0 && (
        <section className="epoch-card sp-card spb-results">
          <div className="tools-pane-head spb-results-head">
            📋 Kết quả{' '}
            <span className="tools-pane-hint">cột đích: {colLetter(targetCol)} · {table.headers[targetCol]}</span>
            <span style={{ flex: 1 }} />
            <select className="input spb-filter" value={filter} onChange={(e) => setFilter(e.target.value as RowStatus | 'all')} aria-label="Lọc theo trạng thái">
              <option value="all">Tất cả ({num(total)})</option>
              {(Object.keys(STATUS_LABEL) as RowStatus[]).filter((s) => counts[s] > 0).map((s) => (
                <option key={s} value={s}>{STATUS_LABEL[s]} ({num(counts[s])})</option>
              ))}
            </select>
          </div>
          <div className="spb-table-wrap">
            <table className="spb-table">
              <thead>
                <tr>
                  <th className="spb-rowno">Dòng</th>
                  {table.headers.map((h, c) => (
                    <th key={c} className={c === targetCol ? 'spb-target' : undefined} title={`Cột ${colLetter(c)}`}>{h}</th>
                  ))}
                  <th className="spb-out">{kind === 'stt' ? 'Kết quả (văn bản)' : 'Âm thanh'}</th>
                  <th className="spb-out">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(([r, i]) => {
                  const row = table.rows[i];
                  return (
                    <tr key={row.rowNo} className={`st-${r.status}`}>
                      <td className="spb-rowno">{row.rowNo}</td>
                      {row.cells.map((c, ci) => {
                        const t = cellText(c);
                        return <td key={ci} className={ci === targetCol ? 'spb-target' : undefined} title={t.length > 60 ? t : undefined}>{t}</td>;
                      })}
                      <td className="spb-out spb-result">
                        {kind === 'stt' ? (
                          r.status === 'done' ? (
                            <textarea className="spb-edit" value={r.text ?? ''} rows={2} aria-label={`Chữ nhận dạng dòng ${row.rowNo}`}
                              onChange={(e) => patch(i, { text: e.target.value, chars: e.target.value.length })} />
                          ) : null
                        ) : r.object || r.file ? (
                          <span className="spb-audio">
                            <button className="ghost sm" onClick={() => void play(i)} title={r.file ?? r.object}>{playing === i ? '■' : '▶'}</button>
                            {r.url && <a href={r.url} target="_blank" rel="noreferrer" title="Link presigned 7 ngày">link</a>}
                            {r.file && <span className="small spb-path" title={r.file}>{r.file.split(/[\\/]/).pop()}</span>}
                            {r.seconds !== undefined && <span className="small">{r.seconds.toFixed(1)}s</span>}
                          </span>
                        ) : null}
                      </td>
                      <td className="spb-out spb-status">
                        <span className={`spb-badge ${r.status}`}>{STATUS_LABEL[r.status]}</span>
                        {r.step && <div className="small">{r.step}</div>}
                        {r.error && <div className={`small ${r.status === 'done' ? 'sp-warn' : 'spb-err'}`}>{r.error}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {shown.length === 0 && <p className="small epoch-note" style={{ padding: 12 }}>Không có dòng nào ở trạng thái này.</p>}
          </div>
          <audio ref={audioRef} hidden onEnded={() => setPlaying(null)} onError={() => setPlaying(null)} />
        </section>
      )}
    </div>
  );
}
