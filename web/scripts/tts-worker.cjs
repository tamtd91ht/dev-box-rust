// Tiến trình con đọc chữ thành giọng nói bằng model TTS của sherpa-onnx chạy TRÊN MÁY — được lib/speechServer.ts
// fork ra. Danh sách engine + file model ở LOCAL_TTS_ENGINES (lib/speech.ts); tên file phải khớp engineConfig() ở đây.
//   · piper-vi  Piper (VITS) giọng vais1000 tiếng Việt. sherpa-onnx 2.x không còn espeak bên trong nên chữ → âm vị đi
//               qua từ điển lexicon-vi.txt (sinh từ espeak-ng 'vi', có thanh điệu) + luật chuẩn hoá chữ
//               vietnamese_tn.fst (đọc số, ngày tháng…) — cả hai do sherpa-onnx phát hành, tải kèm model.
// Chạy riêng một tiến trình vì suy luận đồng bộ — chạy trong server thì cả app đứng hình.
//
// Giao thức (IPC, serialization 'advanced'):
//   cha → con  { type:'prepare', id, engine, modelDir, repo, files }            (chỉ tải model)
//              { type:'run', id, engine, text, sid, speed, modelDir, repo, files }
//   con → cha  { type:'status', id, loadPct }          (đang tải model, % hoặc null)
//              { type:'ready', id }                    (prepare xong)
//              { type:'done', id, wav: Buffer }        (WAV PCM 16-bit mono)
//              { type:'error', id, error }
// Việc chạy lần lượt theo thứ tự nhận. Rảnh IDLE_EXIT_MS thì tự thoát để nhả RAM (~270 MB với Piper).

'use strict';

const os = require('node:os');
const path = require('node:path');
const { ensureModel } = require('./model-fetch.cjs');

const IDLE_EXIT_MS = 10 * 60 * 1000;
const CPUS = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
/** Nửa số luồng logic (≈ số nhân vật lý), tối đa 4 — model nhỏ, thêm luồng không nhanh hơn. */
const THREADS = Math.max(1, Math.min(4, Math.floor(CPUS / 2)));

let tts = null;
let ttsKey = null;
let idle = null;
/** Hàng việc — mỗi lúc một việc (tải model và suy luận đều dùng chung `tts`). */
let chain = Promise.resolve();

function armIdle() {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => process.exit(0), IDLE_EXIT_MS);
}

/** Phần cấu hình riêng của từng engine (tên file khớp `files` của LOCAL_TTS_ENGINES). */
function engineConfig(engine, dir) {
  const f = (name) => path.join(dir, name);
  switch (engine) {
    case 'piper-vi':
      return {
        model: { vits: { model: f('vi_VN-vais1000-medium.onnx'), tokens: f('tokens.txt'), lexicon: f('lexicon-vi.txt') } },
        ruleFsts: f(path.join('vietnamese-tn', 'vietnamese_tn.fst')),
      };
    default:
      throw new Error(`engine TTS không hỗ trợ: ${engine}`);
  }
}

function engineOf(engine, dir) {
  const key = `${engine}|${dir}`;
  if (tts && ttsKey === key) return tts;
  tts = null; // bản cũ được GC thu (handle native có finalizer)
  const sherpa = require('sherpa-onnx-node');
  const c = engineConfig(engine, dir);
  tts = new sherpa.OfflineTts({
    model: { ...c.model, numThreads: THREADS, provider: 'cpu', debug: 0 },
    ruleFsts: c.ruleFsts,
    maxNumSentences: 1,
  });
  ttsKey = key;
  return tts;
}

/** Float32 [-1, 1] → WAV PCM 16-bit mono. */
function toWav(samples, sampleRate) {
  const n = samples.length;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    b.writeInt16LE(Math.round(s < 0 ? s * 32768 : s * 32767), 44 + i * 2);
  }
  return b;
}

async function handle(m) {
  try {
    const dir = await ensureModel(m, (loadPct) => process.send({ type: 'status', id: m.id, loadPct }));
    if (m.type === 'prepare') { process.send({ type: 'ready', id: m.id }); return; }
    const engine = engineOf(m.engine, dir);
    const speed = Number(m.speed) > 0 ? Math.min(2, Math.max(0.5, Number(m.speed))) : 1;
    const out = engine.generate({ text: String(m.text || ''), sid: Math.max(0, Math.floor(Number(m.sid) || 0)), speed });
    if (!out || !out.samples || !out.samples.length) throw new Error('Model không đọc ra được âm thanh nào (chữ không có từ tiếng Việt nào đọc được?).');
    process.send({ type: 'done', id: m.id, wav: toWav(out.samples, out.sampleRate) });
  } catch (e) {
    process.send({ type: 'error', id: m.id, error: (e && e.message) || String(e) });
    tts = null; ttsKey = null; // lần sau dựng lại sạch
  }
}

process.on('message', (m) => {
  if (!m || (m.type !== 'run' && m.type !== 'prepare')) return;
  if (idle) { clearTimeout(idle); idle = null; }
  chain = chain.then(() => handle(m)).finally(armIdle);
});
// Cha chết / ngắt kênh → không để tiến trình mồ côi giữ RAM.
process.on('disconnect', () => process.exit(0));
armIdle();
