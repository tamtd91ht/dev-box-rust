// Tải model chạy trên máy (sherpa-onnx) — dùng chung cho scripts/sherpa-worker.cjs (STT) và scripts/tts-worker.cjs
// (TTS). Chạy trong tiến trình con, không chạy trong server Next.
//
// Mỗi file khai một trong hai dạng (khớp kiểu ModelFile ở lib/speech.ts):
//   · 'ten/file.onnx'                             → https://huggingface.co/<repo>/resolve/main/ten/file.onnx
//   · { name, url, archive?: 'tar.bz2' }          → tải từ `url` (vd bản phát hành GitHub). Có `archive` thì `url`
//     là file nén: tải về, giải nén vào thư mục model (bằng `tar` có sẵn của Windows 10+ / Linux / macOS), xoá file
//     nén; `name` là file phải có sau khi giải nén.
// Tải ra `<file>.part` rồi mới đổi tên, nên tải dở (mất mạng, bị dừng) không để lại file hỏng bị tưởng là model. Đứt
// giữa chừng thì thử lại, xin phần CÒN THIẾU bằng HTTP Range (máy chủ không nhận Range thì tải lại từ đầu) — kể cả
// lần chạy sau (file .part còn lại từ lần bị dừng).

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/** Số lần thử lại mỗi file khi kết nối đứt giữa chừng (file lớn ~750 MB hay bị đứt). */
const DL_RETRIES = 5;

/** `tar` của hệ điều hành (Windows: bsdtar trong System32 — đọc được .tar.bz2). */
const TAR = process.platform === 'win32'
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar';

/** Thư mục model của `repo` trong `modelDir`. */
const modelPath = (modelDir, repo) => path.join(modelDir, ...repo.split('/'));

/** Khai báo file → { check: file phải có, url, dest: chỗ lưu bản tải, archive }. */
function entryOf(repo, dir, f) {
  if (typeof f === 'string') {
    return { check: path.join(dir, f), url: `https://huggingface.co/${repo}/resolve/main/${f}`, dest: path.join(dir, f), archive: null };
  }
  const dest = f.archive ? path.join(dir, path.basename(new URL(f.url).pathname)) : path.join(dir, f.name);
  return { check: path.join(dir, f.name), url: f.url, dest, archive: f.archive || null };
}

/** Model đã nằm đủ trên máy chưa (không tải gì). */
function modelReady(m) {
  const dir = modelPath(m.modelDir, m.repo);
  return m.files.every((f) => fs.existsSync(entryOf(m.repo, dir, f).check));
}

/**
 * Tải các file còn thiếu của model `m` ({ modelDir, repo, files }). `onPct(pct)` báo % theo tổng dung lượng (gọi
 * onPct(0) ngay khi bắt đầu tải; không có gì để tải thì không gọi). Trả thư mục model.
 */
async function ensureModel(m, onPct) {
  const dir = modelPath(m.modelDir, m.repo);
  const missing = m.files.map((f) => entryOf(m.repo, dir, f)).filter((e) => !fs.existsSync(e.check));
  if (!missing.length) return dir;
  onPct(0);
  const partOf = (e) => `${e.dest}.part`;
  const partSize = (e) => { try { return fs.statSync(partOf(e)).size; } catch { return 0; } };
  // Dung lượng từng file (HEAD) để báo % chung.
  const sizes = new Map();
  for (const e of missing) {
    const res = await fetch(e.url, { method: 'HEAD', redirect: 'follow' });
    if (!res.ok) throw new Error(`tải ${path.basename(e.dest)} lỗi HTTP ${res.status}`);
    sizes.set(e, Number(res.headers.get('content-length')) || 0);
  }
  const total = [...sizes.values()].reduce((x, y) => x + y, 0);
  let doneBytes = 0;
  let lastPct = -1;
  const report = (cur) => {
    const pct = total ? Math.min(99, Math.floor(((doneBytes + cur) / total) * 100)) : null;
    if (pct !== lastPct) { lastPct = pct; onPct(pct); }
  };
  for (const e of missing) {
    const size = sizes.get(e);
    const part = partOf(e);
    fs.mkdirSync(path.dirname(part), { recursive: true }); // có file nằm trong thư mục con (tokenizer/…)
    for (let attempt = 1; ; attempt++) {
      let have = partSize(e);
      if (size && have >= size) break; // đã đủ (lần trước đứt đúng lúc đổi tên)
      try {
        const res = await fetch(e.url, { redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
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
        if (size && partSize(e) < size) throw new Error('kết nối đứt giữa chừng');
        break;
      } catch (err) {
        if (attempt >= DL_RETRIES) throw new Error(`tải ${path.basename(e.dest)} lỗi sau ${DL_RETRIES} lần thử: ${(err && err.message) || err}`);
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
    fs.renameSync(part, e.dest);
    if (e.archive) {
      try {
        execFileSync(TAR, ['-xjf', e.dest, '-C', dir], { stdio: 'ignore', windowsHide: true });
      } catch (err) {
        throw new Error(`giải nén ${path.basename(e.dest)} lỗi: ${(err && err.message) || err}`);
      } finally {
        fs.rmSync(e.dest, { force: true });
      }
      if (!fs.existsSync(e.check)) throw new Error(`giải nén ${path.basename(e.dest)} xong nhưng thiếu ${path.relative(dir, e.check)}`);
    }
    doneBytes += size || 0;
  }
  return dir;
}

module.exports = { ensureModel, modelReady, modelPath };
