// Lưu âm thanh TTS hàng loạt xuống MÁY (Giọng nói › Import file, nơi lưu = Local).
// Người dùng chọn thư mục gốc; mỗi lượt chạy một thư mục con riêng, mỗi dòng một file.
//
// Giới hạn: thư mục gốc phải là đường dẫn tuyệt đối đã tồn tại; tên thư mục con và
// tên file chỉ gồm chữ-số-chấm-gạch (không có dấu phân cách đường dẫn → không thoát
// ra ngoài thư mục đã chọn); chỉ đuôi âm thanh; không ghi đè file có sẵn.

import { promises as fs } from 'fs';
import path from 'path';
import { AUDIO_EXT, SOURCE_MAX_BYTES } from './speechSourceServer';

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

export async function saveSpeechAudio(dirRaw: unknown, subRaw: unknown, nameRaw: unknown, data: Buffer): Promise<{ path: string }> {
  const dir = String(dirRaw ?? '').trim();
  if (!dir || !path.isAbsolute(dir)) throw new Error('thư mục lưu phải là đường dẫn tuyệt đối');
  let st;
  try { st = await fs.stat(dir); } catch { throw new Error(`không thấy thư mục: ${dir}`); }
  if (!st.isDirectory()) throw new Error(`không phải thư mục: ${dir}`);
  const sub = String(subRaw ?? '');
  const name = String(nameRaw ?? '');
  if (!SAFE.test(sub) || sub.includes('..')) throw new Error('tên thư mục con không hợp lệ');
  if (!SAFE.test(name) || name.includes('..')) throw new Error('tên file không hợp lệ');
  if (!AUDIO_EXT[path.extname(name).toLowerCase()]) throw new Error('chỉ lưu file âm thanh');
  if (!data.length) throw new Error('file rỗng');
  if (data.length > SOURCE_MAX_BYTES) throw new Error('file quá lớn');
  const folder = path.join(dir, sub);
  await fs.mkdir(folder, { recursive: true });
  const ext = path.extname(name);
  const stem = name.slice(0, -ext.length);
  for (let n = 0; n < 100; n++) {
    const full = path.join(folder, n ? `${stem}-${n}${ext}` : name);
    try {
      await fs.writeFile(full, data, { flag: 'wx' });
      return { path: full };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error('trùng tên file quá nhiều lần');
}
