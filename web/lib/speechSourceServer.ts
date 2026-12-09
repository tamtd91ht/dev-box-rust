// Đọc file âm thanh cho STT hàng loạt (Giọng nói › Import file): mỗi dòng Excel
// ghi một ĐƯỜNG DẪN trên máy hoặc một URL http(s). Trình duyệt không mở được
// đường dẫn trên đĩa, nên server đọc hộ rồi trả nguyên byte — giải mã + nhận
// dạng vẫn đi đúng đường của STT từng file (lib/speech.ts).
//
// Giới hạn để route này không thành "đọc file bất kỳ":
//   · đường dẫn trên máy chỉ nhận đuôi âm thanh / video (AUDIO_EXT);
//   · tối đa SOURCE_MAX_BYTES (cùng mức STT_LIMITS.maxFileBytes của trình duyệt);
//   · URL chỉ http / https.

import { promises as fs } from 'fs';
import path from 'path';

export const SOURCE_MAX_BYTES = 300 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 120_000;

export const AUDIO_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.webm': 'audio/webm', '.weba': 'audio/webm', '.amr': 'audio/amr', '.wma': 'audio/x-ms-wma',
  '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.3gp': 'video/3gpp',
};

export interface SpeechSource { data: Buffer; mime: string; name: string }

const tooBig = (n: number) => `file nặng ${(n / 1048576).toFixed(0)} MB — quá ${SOURCE_MAX_BYTES / 1048576} MB`;

/** Bỏ nháy bọc ngoài (Excel hay dán "D:\a b.mp3"), đổi file:// thành đường dẫn. */
function clean(raw: string): string {
  let s = raw.trim().replace(/^["']+|["']+$/g, '').trim();
  if (/^file:\/\//i.test(s)) {
    try { s = decodeURIComponent(new URL(s).pathname).replace(/^\/([A-Za-z]:)/, '$1'); } catch { /* giữ nguyên */ }
  }
  return s;
}

async function fromUrl(url: string): Promise<SpeechSource> {
  const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'follow' });
  if (!r.ok) throw new Error(`tải URL lỗi HTTP ${r.status}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > SOURCE_MAX_BYTES) throw new Error(tooBig(len));
  const data = Buffer.from(await r.arrayBuffer());
  if (data.length > SOURCE_MAX_BYTES) throw new Error(tooBig(data.length));
  const name = decodeURIComponent(new URL(r.url || url).pathname.split('/').pop() || 'audio');
  const mime = (r.headers.get('content-type') || '').split(';')[0].trim() || AUDIO_EXT[path.extname(name).toLowerCase()] || 'application/octet-stream';
  return { data, mime, name };
}

async function fromDisk(p: string, baseDir: string): Promise<SpeechSource> {
  let full = p;
  if (!path.isAbsolute(p)) {
    const base = clean(baseDir);
    if (!base) throw new Error('đường dẫn tương đối — cần điền "Thư mục gốc"');
    if (!path.isAbsolute(base)) throw new Error('"Thư mục gốc" phải là đường dẫn tuyệt đối');
    full = path.resolve(base, p);
  }
  const ext = path.extname(full).toLowerCase();
  const mime = AUDIO_EXT[ext];
  if (!mime) throw new Error(`chỉ đọc file âm thanh / video (đuôi "${ext || 'không có'}" không nhận)`);
  let st;
  try { st = await fs.stat(full); } catch { throw new Error(`không thấy file: ${full}`); }
  if (!st.isFile()) throw new Error(`không phải file: ${full}`);
  if (st.size > SOURCE_MAX_BYTES) throw new Error(tooBig(st.size));
  return { data: await fs.readFile(full), mime, name: path.basename(full) };
}

export async function readSpeechSource(sourceRaw: unknown, baseDirRaw: unknown): Promise<SpeechSource> {
  const s = clean(String(sourceRaw ?? ''));
  if (!s) throw new Error('ô đường dẫn trống');
  if (s.length > 4096 || s.includes('\0')) throw new Error('đường dẫn không hợp lệ');
  if (/^https?:\/\//i.test(s)) return fromUrl(s);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) throw new Error('URL chỉ nhận http / https');
  return fromDisk(s, String(baseDirRaw ?? ''));
}
