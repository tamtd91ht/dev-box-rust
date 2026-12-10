// Tiến trình con chạy SenseVoice Small cho STT — được lib/speechServer.ts fork ra (cùng nhóm tiến trình với
// scripts/stt-worker.cjs của Whisper, cùng giao thức IPC).
//
// SenseVoice (Alibaba / FunAudioLLM) bản ONNX int8 của sherpa-onnx, chạy bằng thư viện `sherpa-onnx-node`. Không tự
// hồi quy nên nhanh hơn Whisper nhiều, nhưng chỉ tối ưu zh / yue / en / ja / ko (xem SENSEVOICE_LANGS ở lib/speech).
// Chạy trong tiến trình riêng vì suy luận đồng bộ — chạy trong server thì cả app đứng hình; dừng = cha kill tiến
// trình này (dừng ngay, trả RAM của model).
//
// Model (~240 MB) tải từ Hugging Face ở lần dùng đầu vào data/models/<repo>/ — tải ra file `.part` rồi mới đổi tên,
// nên tải dở (mất mạng, bị dừng) không để lại file hỏng bị tưởng là model.
//
// Giao thức (IPC, serialization 'advanced'):
//   cha → con  { type:'run', id, language, pcm: Buffer(PCM 16 kHz mono 16-bit LE), modelDir, repo, files }
//   con → cha  { type:'status', id, status:'loading'|'running', loadPct }
//              { type:'progress', id, progress: 0..1, text }
//              { type:'done', id, text, language } | { type:'error', id, error }
// Mỗi lúc một job (cha xếp hàng). Rảnh IDLE_EXIT_MS thì tự thoát để nhả RAM.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SAMPLE_RATE = 16000;
/** Đoạn dài nhất đưa cho model một lượt (giây) — SenseVoice làm tốt nhất với đoạn ngắn, cắt như Whisper. */
const SEG_MAX_S = 28;
/** Tìm chỗ lặng để cắt trong khoảng này trước mốc SEG_MAX_S (giây). */
const SEG_SEARCH_S = 8;
const IDLE_EXIT_MS = 10 * 60 * 1000;
/** Luồng CPU cha chia cho tiến trình này; 0 / thiếu = nửa số luồng logic (≈ số nhân vật lý). */
const CPUS = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
const THREADS = Math.floor(Number(process.env.STT_THREADS) || 0) || Math.max(1, Math.floor(CPUS / 2));

let rec = null;
let recKey = null;
let idle = null;

function armIdle() {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => process.exit(0), IDLE_EXIT_MS);
}

/** Nhường một nhịp cho IPC gửi tin đi (suy luận đồng bộ giữ luồng JS). */
const tick = () => new Promise((r) => setImmediate(r));

/** Tải các file model còn thiếu (báo % theo tổng dung lượng). Trả thư mục model. */
async function ensureModel(m) {
  const dir = path.join(m.modelDir, ...m.repo.split('/'));
  const missing = m.files.filter((f) => !fs.existsSync(path.join(dir, f)));
  if (!missing.length) return dir;
  fs.mkdirSync(dir, { recursive: true });
  process.send({ type: 'status', id: m.id, status: 'loading', loadPct: 0 });
  const heads = [];
  for (const f of missing) {
    const res = await fetch(`https://huggingface.co/${m.repo}/resolve/main/${f}`, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`tải ${f} lỗi HTTP ${res.status}`);
    heads.push({ f, res, size: Number(res.headers.get('content-length')) || 0 });
  }
  const total = heads.reduce((a, h) => a + h.size, 0);
  let loaded = 0;
  let lastPct = -1;
  for (const { f, res } of heads) {
    const part = path.join(dir, `${f}.part`);
    const out = fs.createWriteStream(part);
    try {
      for await (const chunk of res.body) {
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        loaded += chunk.length;
        const pct = total ? Math.min(99, Math.floor((loaded / total) * 100)) : null;
        if (pct !== lastPct) { lastPct = pct; process.send({ type: 'status', id: m.id, status: 'loading', loadPct: pct }); }
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
    fs.renameSync(part, path.join(dir, f));
  }
  return dir;
}

/** Recognizer theo ngôn ngữ (ngôn ngữ nằm trong cấu hình model — đổi ngôn ngữ thì dựng lại). */
function recognizer(dir, language) {
  const key = `${dir}|${language}`;
  if (rec && recKey === key) return rec;
  rec = null; // bản cũ được GC thu (handle native có finalizer)
  const sherpa = require('sherpa-onnx-node');
  rec = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: path.join(dir, 'model.int8.onnx'),
        language: language === 'auto' ? '' : language,
        // Chuẩn hoá chữ: có dấu câu, số viết bằng chữ số.
        useInverseTextNormalization: 1,
      },
      tokens: path.join(dir, 'tokens.txt'),
      numThreads: THREADS,
      provider: 'cpu',
      debug: 0,
    },
  });
  recKey = key;
  return rec;
}

/** Điểm cắt các đoạn ≤ SEG_MAX_S, đặt tại chỗ lặng nhất trong SEG_SEARCH_S giây cuối mỗi đoạn (như stt-worker). */
function segmentBounds(pcm) {
  const max = SEG_MAX_S * SAMPLE_RATE;
  const search = SEG_SEARCH_S * SAMPLE_RATE;
  const win = Math.round(0.2 * SAMPLE_RATE);
  const hop = Math.round(0.05 * SAMPLE_RATE);
  const bounds = [0];
  let start = 0;
  while (pcm.length - start > max) {
    const from = start + max - search;
    const to = start + max - win;
    let best = to;
    let bestE = Infinity;
    for (let i = from; i <= to; i += hop) {
      let e = 0;
      for (let k = i; k < i + win; k += 4) e += pcm[k] * pcm[k];
      if (e < bestE) { bestE = e; best = i + (win >> 1); }
    }
    bounds.push(best);
    start = best;
  }
  bounds.push(pcm.length);
  return bounds;
}

/** Đoạn gần như không có tiếng — bỏ qua (model hay "nghe ra" chữ rác ở đoạn im lặng). */
function isSilent(seg) {
  let e = 0;
  for (let i = 0; i < seg.length; i += 8) e += seg[i] * seg[i];
  return Math.sqrt(e / Math.max(1, seg.length / 8)) < 0.0015;
}

/** `<|en|>` → `en`. */
const langTag = (s) => (typeof s === 'string' ? s.replace(/^<\|/, '').replace(/\|>$/, '') : '') || null;

async function run(m) {
  if (idle) { clearTimeout(idle); idle = null; }
  try {
    const raw = Buffer.from(m.pcm.buffer, m.pcm.byteOffset, m.pcm.byteLength);
    const n = raw.length >> 1;
    const pcm = new Float32Array(n);
    for (let i = 0; i < n; i++) pcm[i] = raw.readInt16LE(i * 2) / 32768;

    const dir = await ensureModel(m);
    process.send({ type: 'status', id: m.id, status: 'loading', loadPct: null });
    await tick();
    const r = recognizer(dir, m.language);
    process.send({ type: 'status', id: m.id, status: 'running', loadPct: null });

    const bounds = segmentBounds(pcm);
    const parts = [];
    let language = m.language === 'auto' ? null : m.language;
    for (let i = 0; i < bounds.length - 1; i++) {
      const seg = pcm.subarray(bounds[i], bounds[i + 1]);
      if (!isSilent(seg)) {
        await tick();
        const stream = r.createStream();
        stream.acceptWaveform({ samples: seg, sampleRate: SAMPLE_RATE });
        r.decode(stream);
        const out = r.getResult(stream);
        const text = (out && out.text ? String(out.text) : '').trim();
        if (text) parts.push(text);
        if (!language) language = langTag(out && out.lang);
      }
      process.send({ type: 'progress', id: m.id, progress: (i + 1) / (bounds.length - 1), text: parts.join(' ') });
    }
    process.send({ type: 'done', id: m.id, text: parts.join(' '), language });
  } catch (e) {
    process.send({ type: 'error', id: m.id, error: (e && e.message) || String(e) });
    rec = null; recKey = null; // lần sau dựng lại sạch
  } finally {
    armIdle();
  }
}

process.on('message', (m) => { if (m && m.type === 'run') void run(m); });
// Cha chết / ngắt kênh → không để tiến trình mồ côi giữ RAM.
process.on('disconnect', () => process.exit(0));
armIdle();
