// Tiến trình con chạy các model STT của sherpa-onnx — được lib/speechServer.ts fork ra (cùng nhóm tiến trình với
// scripts/stt-worker.cjs của Whisper, cùng giao thức IPC). Mỗi job nói rõ `engine`:
//   · sensevoice    SenseVoice Small (Alibaba) — zh / yue / en / ja / ko, không tự hồi quy, rất nhanh.
//   · zipformer-vi  Zipformer transducer huấn luyện riêng cho TIẾNG VIỆT (k2-fsa), nhỏ + nhanh.
//   · qwen3-asr     Qwen3-ASR 0.6B (Alibaba Qwen) — 30 ngôn ngữ gồm tiếng Việt, tự nhận ngôn ngữ, chậm hơn (LLM).
// Danh sách engine + file model + ngôn ngữ ở LOCAL_STT_ENGINES (lib/speech.ts). Chạy bằng thư viện
// `sherpa-onnx-node` trong tiến trình riêng vì suy luận đồng bộ — chạy trong server thì cả app đứng hình; dừng =
// cha kill tiến trình này (dừng ngay, trả RAM của model).
//
// Model (~240 MB) tải từ Hugging Face ở lần dùng đầu vào data/models/<repo>/ — tải ra file `.part` rồi mới đổi tên,
// nên tải dở (mất mạng, bị dừng) không để lại file hỏng bị tưởng là model.
//
// Giao thức (IPC, serialization 'advanced'):
//   cha → con  { type:'run', id, engine, language, pcm: Buffer(PCM 16 kHz mono 16-bit LE), modelDir, repo, files }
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

/** Số lần thử lại mỗi file khi kết nối đứt giữa chừng (file lớn ~750 MB hay bị đứt). */
const DL_RETRIES = 5;

/**
 * Tải các file model còn thiếu (báo % theo tổng dung lượng). Trả thư mục model. Tải vào `<file>.part`; đứt giữa chừng
 * thì thử lại, xin phần CÒN THIẾU bằng HTTP Range (máy chủ không nhận Range thì tải lại từ đầu) — kể cả lần chạy sau
 * (file .part còn lại từ lần bị dừng).
 */
async function ensureModel(m) {
  const dir = path.join(m.modelDir, ...m.repo.split('/'));
  const missing = m.files.filter((f) => !fs.existsSync(path.join(dir, f)));
  if (!missing.length) return dir;
  process.send({ type: 'status', id: m.id, status: 'loading', loadPct: 0 });
  const url = (f) => `https://huggingface.co/${m.repo}/resolve/main/${f}`;
  const partSize = (f) => { try { return fs.statSync(path.join(dir, `${f}.part`)).size; } catch { return 0; } };
  // Dung lượng từng file (HEAD) để báo % chung.
  const sizes = {};
  for (const f of missing) {
    const res = await fetch(url(f), { method: 'HEAD', redirect: 'follow' });
    if (!res.ok) throw new Error(`tải ${f} lỗi HTTP ${res.status}`);
    sizes[f] = Number(res.headers.get('content-length')) || 0;
  }
  const total = Object.values(sizes).reduce((x, y) => x + y, 0);
  let doneBytes = 0;
  let lastPct = -1;
  const report = (cur) => {
    const pct = total ? Math.min(99, Math.floor(((doneBytes + cur) / total) * 100)) : null;
    if (pct !== lastPct) { lastPct = pct; process.send({ type: 'status', id: m.id, status: 'loading', loadPct: pct }); }
  };
  for (const f of missing) {
    const part = path.join(dir, `${f}.part`);
    fs.mkdirSync(path.dirname(part), { recursive: true }); // có file nằm trong thư mục con (tokenizer/…)
    for (let attempt = 1; ; attempt++) {
      let have = partSize(f);
      if (sizes[f] && have >= sizes[f]) break; // đã đủ (lần trước đứt đúng lúc đổi tên)
      try {
        const res = await fetch(url(f), { redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
        if (res.status === 416) break; // xin quá cuối file = đã đủ
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        if (have && res.status !== 206) have = 0; // máy chủ không nhận Range → ghi đè từ đầu
        const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
        let cur = have;
        try {
          for await (const chunk of res.body) {
            if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
            cur += chunk.length;
            report(cur);
          }
        } finally {
          await new Promise((r) => out.end(r));
        }
        if (sizes[f] && partSize(f) < sizes[f]) throw new Error('kết nối đứt giữa chừng');
        break;
      } catch (e) {
        if (attempt >= DL_RETRIES) throw new Error(`tải ${f} lỗi sau ${DL_RETRIES} lần thử: ${(e && e.message) || e}`);
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
    fs.renameSync(part, path.join(dir, f));
    doneBytes += sizes[f] || 0;
  }
  return dir;
}

/** Phần cấu hình riêng của từng engine (tên file khớp `files` của LOCAL_STT_ENGINES). */
function engineConfig(engine, dir, language) {
  const f = (name) => path.join(dir, name);
  switch (engine) {
    case 'sensevoice':
      return {
        senseVoice: {
          model: f('model.int8.onnx'),
          language: language === 'auto' ? '' : language,
          // Chuẩn hoá chữ: có dấu câu, số viết bằng chữ số.
          useInverseTextNormalization: 1,
        },
        tokens: f('tokens.txt'),
      };
    case 'zipformer-vi':
      return {
        transducer: {
          encoder: f('encoder-epoch-12-avg-8.int8.onnx'),
          decoder: f('decoder-epoch-12-avg-8.onnx'),
          joiner: f('joiner-epoch-12-avg-8.int8.onnx'),
        },
        tokens: f('tokens.txt'),
        modelType: 'transducer',
      };
    case 'qwen3-asr':
      // Qwen3-ASR tự nhận ngôn ngữ (sherpa-onnx không có tham số ép ngôn ngữ cho model này).
      return {
        qwen3Asr: {
          convFrontend: f('conv_frontend.onnx'),
          encoder: f('encoder.int8.onnx'),
          decoder: f('decoder.int8.onnx'),
          tokenizer: f('tokenizer'),
        },
        tokens: '',
      };
    default:
      throw new Error(`engine không hỗ trợ: ${engine}`);
  }
}

/** Recognizer theo engine + ngôn ngữ (SenseVoice ghi ngôn ngữ trong cấu hình — đổi ngôn ngữ thì dựng lại). */
function recognizer(engine, dir, language) {
  const key = `${engine}|${dir}|${language}`;
  if (rec && recKey === key) return rec;
  rec = null; // bản cũ được GC thu (handle native có finalizer)
  const sherpa = require('sherpa-onnx-node');
  rec = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: { ...engineConfig(engine, dir, language), numThreads: THREADS, provider: 'cpu', debug: 0 },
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

/**
 * Zipformer tiếng Việt ra chữ IN HOA không dấu câu (đặc điểm bộ token của model) → chữ thường, hoa chữ đầu đoạn.
 * Engine khác giữ nguyên.
 */
function tidy(engine, text) {
  const t = text.trim();
  if (engine !== 'zipformer-vi' || !t) return t;
  const low = t.toLocaleLowerCase('vi');
  return low.charAt(0).toLocaleUpperCase('vi') + low.slice(1);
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
    const r = recognizer(m.engine || 'sensevoice', dir, m.language);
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
        const text = tidy(m.engine, out && out.text ? String(out.text) : '');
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
