// Tab Ảnh — tài liệu, phiên bản, chỉnh cơ bản, và hàng đợi job AI. Phía server.
//
// TÀI LIỆU = một ảnh đang sửa. Mỗi thao tác sinh ra một PHIÊN BẢN mới (PNG không
// mất dữ liệu) trong data/image-work/<id>/ — không bao giờ ghi đè phiên bản cũ,
// không đụng file gốc cho tới khi người dùng bấm Lưu. Undo/redo ở renderer chỉ
// là đổi con trỏ phiên bản.
//
// CAM KẾT "CHỈ SỬA CHỖ ĐƯỢC TÔ" được giữ ở ĐÂY chứ không tin engine:
//   1. công cụ có mask chỉ gửi cho engine một CỬA SỔ quanh mask (đỡ RAM: ảnh
//      24MP thành tensor float là ~300 MB mỗi bản sao);
//   2. kết quả về, pixel nằm ngoài (mask nở ra) được lấy lại từ ảnh gốc bằng
//      sharp — vòng uint8 → float → uint8 của engine có thể lệch 1 đơn vị;
//   3. cửa sổ dán đè vào ảnh gốc — ngoài cửa sổ không byte nào đổi.

import { promises as fs } from 'node:fs';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp, { type Metadata, type OverlayOptions, type Sharp } from 'sharp';
import {
  AUTO_LABELS, AUTO_MAX_STEPS, IMAGE_EXT_RE, MAX_PIXELS, MAX_UPLOAD_BYTES, TOOLS, gpuTier,
  type AutoStep, type BasicOp, type DocView, type JobStatus, type JobView, type RunOptions, type ToolId, type VersionView,
} from './image';
import { ENGINE_DIR, engineAlive, engineNote, ensureRunning, hardware, hold, packReady, toolState } from './imageEngine';
import { useQwen } from './imageWorkflows';
import { hasImageProfile, imageEdit } from './openaiServer';
import { buildGraph, type Graph } from './imageWorkflows';
import { atomicWrite } from './officeFiles';

const WORK_DIR = path.join(process.cwd(), 'data', 'image-work');
const KEEP_DOC_MS = 7 * 24 * 3600_000;
const KEEP_JOB_MS = 15 * 60_000;
/** Công cụ nhìn-cả-ảnh (tách nền, chọn vật thể) chỉ cần ảnh cỡ này; mask ra phóng lại. */
const ANALYZE_MAX = 2048;
/** Sửa-cả-ảnh: gửi tối đa chừng này pixel (engine tự thu về ~1MP để vẽ). */
const EDIT_MAX_PIXELS = 16_000_000;

sharp.cache(false); // phiên bản là file lớn, đổi liên tục — cache của libvips chỉ tốn RAM

// ── Tài liệu ─────────────────────────────────────────────────────────────────

interface VersionMeta extends VersionView { file: string }
interface DocMeta { id: string; name: string; path: string; createdAt: number; versions: VersionMeta[] }

const docDir = (id: string) => path.join(WORK_DIR, id);
const ID_RE = /^[a-z0-9-]{8,64}$/;

async function loadDoc(id: unknown): Promise<DocMeta> {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('doc không hợp lệ.');
  try {
    return JSON.parse(await fs.readFile(path.join(docDir(id), 'meta.json'), 'utf8')) as DocMeta;
  } catch {
    throw new Error('Không còn phiên làm việc này (đã quá 7 ngày hoặc bị xoá) — mở lại ảnh giúp.');
  }
}

// Ghi meta nối đuôi nhau theo từng tài liệu: job AI và chỉnh cơ bản có thể cùng
// thêm phiên bản, đọc-sửa-ghi chồng nhau là mất một phiên bản.
const metaLocks = new Map<string, Promise<unknown>>();
function withDoc<T>(id: string, fn: (doc: DocMeta) => Promise<T>): Promise<T> {
  const run = (metaLocks.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => fn(await loadDoc(id)));
  metaLocks.set(id, run);
  void run.finally(() => { if (metaLocks.get(id) === run) metaLocks.delete(id); }).catch(() => {});
  return run;
}

const saveMeta = (doc: DocMeta) => fs.writeFile(path.join(docDir(doc.id), 'meta.json'), JSON.stringify(doc));

const view = (d: DocMeta): DocView => ({
  id: d.id, name: d.name, path: d.path,
  versions: d.versions.map(({ v, label, w, h, alpha }) => ({ v, label, w, h, alpha })),
});

/** Ghi một phiên bản mới từ buffer ảnh bất kỳ định dạng. */
async function addVersion(id: string, input: Buffer | Sharp, label: string): Promise<VersionView> {
  const img = Buffer.isBuffer(input) ? sharp(input, { limitInputPixels: MAX_PIXELS }) : input;
  // compressionLevel thấp: phiên bản trung gian cần ghi NHANH, không cần nhỏ.
  const { data, info } = await img.png({ compressionLevel: 2 }).toBuffer({ resolveWithObject: true });
  return withDoc(id, async (doc) => {
    const v = (doc.versions.at(-1)?.v ?? -1) + 1;
    const file = `v${v}.png`;
    await fs.writeFile(path.join(docDir(id), file), data);
    const ver: VersionMeta = { v, label, w: info.width, h: info.height, alpha: info.channels === 4, file };
    doc.versions.push(ver);
    await saveMeta(doc);
    return { v, label, w: ver.w, h: ver.h, alpha: ver.alpha };
  });
}

async function sweepDocs(): Promise<void> {
  const now = Date.now();
  for (const name of await fs.readdir(WORK_DIR).catch(() => [] as string[])) {
    const dir = path.join(WORK_DIR, name);
    const st = await fs.stat(path.join(dir, 'meta.json')).catch(() => null);
    // Tính theo lần sửa cuối (meta.json được ghi mỗi phiên bản), không phải lúc mở.
    if (st && now - st.mtimeMs > KEEP_DOC_MS) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function createDoc(buf: Buffer, name: string, srcPath: string): Promise<DocView> {
  if (buf.length > MAX_UPLOAD_BYTES) throw new Error(`Ảnh nặng quá ${Math.round(MAX_UPLOAD_BYTES / 1e6)} MB.`);
  let meta: Metadata;
  try {
    meta = await sharp(buf, { limitInputPixels: false }).metadata();
  } catch {
    throw new Error('Không đọc được file này như một ảnh.');
  }
  // autoOrient đổi chỗ rộng ↔ cao với ảnh chụp dọc; số pixel thì như nhau.
  if ((meta.width ?? 0) * (meta.height ?? 0) > MAX_PIXELS) {
    throw new Error(`Ảnh ${meta.width}×${meta.height} lớn quá ${MAX_PIXELS / 1e6} MP — thu nhỏ trước rồi mở lại.`);
  }
  void sweepDocs();
  const id = randomUUID();
  await fs.mkdir(docDir(id), { recursive: true });
  await saveMeta({ id, name, path: srcPath, createdAt: Date.now(), versions: [] });
  // .rotate() không tham số = xoay theo EXIF rồi bỏ thẻ; ảnh động chỉ lấy khung đầu.
  await addVersion(id, sharp(buf, { limitInputPixels: MAX_PIXELS, pages: 1 }).rotate().toColourspace('srgb'), 'Ảnh gốc');
  return view(await loadDoc(id));
}

export async function docOpen(p: unknown): Promise<DocView> {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Thiếu đường dẫn ảnh.');
  const abs = path.resolve(p.trim());
  if (!IMAGE_EXT_RE.test(abs)) throw new Error('Chỉ mở được ảnh png / jpg / webp / bmp / tiff / gif / avif.');
  const st = await fs.stat(abs).catch(() => null);
  if (!st?.isFile()) throw new Error(`Không thấy file: ${abs}`);
  if (st.size > MAX_UPLOAD_BYTES) throw new Error(`Ảnh nặng quá ${Math.round(MAX_UPLOAD_BYTES / 1e6)} MB.`);
  return createDoc(await fs.readFile(abs), path.basename(abs), abs);
}

export const docUpload = (buf: Buffer, name: string): Promise<DocView> =>
  createDoc(buf, (name || 'anh-dan.png').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120), '');

export const docGet = async (id: unknown): Promise<DocView> => view(await loadDoc(id));

async function versionOf(id: unknown, v: unknown): Promise<{ doc: DocMeta; ver: VersionMeta; file: string }> {
  const doc = await loadDoc(id);
  const ver = doc.versions.find((x) => x.v === Number(v));
  if (!ver) throw new Error('Không có phiên bản này.');
  return { doc, ver, file: path.join(docDir(doc.id), ver.file) };
}

// ── Chỉnh cơ bản (sharp, không cần engine) ───────────────────────────────────

const num = (v: unknown, lo: number, hi: number, name: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name}: cần số trong khoảng ${lo}..${hi}.`);
  return n;
};
const pct = (v: unknown): number => (v === undefined || v === null ? 0 : num(v, -100, 100, 'adjust'));

/** Áp một thao tác cơ bản lên pipeline sharp; trả kèm nhãn cho lịch sử. */
function applyBasic(img: Sharp, op: BasicOp, w: number, h: number): { img: Sharp; label: string } {
  switch (op.type) {
    case 'crop': {
      const left = Math.round(num(op.x, 0, w - 1, 'x'));
      const top = Math.round(num(op.y, 0, h - 1, 'y'));
      const width = Math.round(num(op.w, 1, w - left, 'w'));
      const height = Math.round(num(op.h, 1, h - top, 'h'));
      return { img: img.extract({ left, top, width, height }), label: `Cắt ${width}×${height}` };
    }
    case 'rotate': {
      const deg = num(op.deg, -360, 360, 'deg');
      // Góc lẻ: góc ảnh hở ra → nền trong suốt chứ không tô đen.
      return { img: img.rotate(deg, { background: { r: 0, g: 0, b: 0, alpha: 0 } }), label: `Xoay ${deg}°` };
    }
    case 'flip':
      return op.axis === 'v' ? { img: img.flip(), label: 'Lật dọc' } : { img: img.flop(), label: 'Lật ngang' };
    case 'resize': {
      const width = Math.round(num(op.w, 1, 16384, 'w'));
      const height = Math.round(num(op.h, 1, 16384, 'h'));
      if (width * height > MAX_PIXELS) throw new Error(`Cỡ ${width}×${height} vượt ${MAX_PIXELS / 1e6} MP.`);
      return { img: img.resize(width, height, { fit: 'fill', kernel: 'lanczos3' }), label: `Đổi cỡ ${width}×${height}` };
    }
    case 'adjust': {
      const b = pct(op.brightness), c = pct(op.contrast), s = pct(op.saturation), t = pct(op.warmth), sh = pct(op.sharpen);
      let out = img;
      if (b || s) out = out.modulate({ brightness: 1 + b / 200, saturation: 1 + s / 100 });
      if (c) {
        // Co giãn quanh xám giữa (128): kéo tương phản mà không đổi độ sáng trung bình.
        const a = c >= 0 ? 1 + c / 100 : 1 + c / 200;
        out = out.linear(a, 128 * (1 - a));
      }
      // Ấm/lạnh: đổi cán cân đỏ ↔ lam, giữ lục.
      if (t) out = out.recomb([[1 + t / 500, 0, 0], [0, 1, 0], [0, 0, 1 - t / 500]]);
      if (sh > 0) out = out.sharpen({ sigma: 0.6 + sh / 60 });
      else if (sh < 0) out = out.blur(0.3 + -sh / 12);
      return { img: out, label: 'Chỉnh màu' };
    }
    default:
      throw new Error('Thao tác không hỗ trợ.');
  }
}

function parseOp(op: unknown): BasicOp {
  if (!op || typeof op !== 'object' || typeof (op as { type?: unknown }).type !== 'string') throw new Error('Thiếu thao tác.');
  return op as BasicOp;
}

export async function basicApply(id: unknown, v: unknown, opIn: unknown): Promise<VersionView> {
  const op = parseOp(opIn);
  const { doc, ver, file } = await versionOf(id, v);
  const { img, label } = applyBasic(sharp(file, { limitInputPixels: MAX_PIXELS }), op, ver.w, ver.h);
  return addVersion(doc.id, img, label);
}

/** Ảnh để hiển thị: phiên bản nguyên bản, hoặc bản xem trước (thu nhỏ + áp `op`). */
export async function versionImage(id: unknown, v: unknown, opts: { max?: number; op?: string | null; grid?: boolean; crop?: string | null }): Promise<{ data: Buffer; type: string }> {
  const { ver, file } = await versionOf(id, v);
  if (!opts.max && !opts.op && !opts.grid && !opts.crop) return { data: await fs.readFile(file), type: 'image/png' };
  let img = sharp(file, { limitInputPixels: MAX_PIXELS });
  let w = ver.w, h = ver.h;
  // crop = "x0,y0,x1,y1" (0..1): cắt vùng ở ĐỘ PHÂN GIẢI GỐC trước khi thu nhỏ — ảnh cận cảnh
  // cho trợ lý kiểm kết quả (cả khung 1024 px thì mặt người chỉ vài chục điểm ảnh, không thấy méo).
  if (opts.crop) {
    const c = opts.crop.split(',').map(Number);
    if (c.length !== 4 || c.some((x) => !Number.isFinite(x))) throw new Error('crop sai định dạng.');
    const x0 = Math.max(0, Math.min(w - 1, Math.round(c[0] * w))), y0 = Math.max(0, Math.min(h - 1, Math.round(c[1] * h)));
    const cw = Math.max(1, Math.min(w - x0, Math.round((c[2] - c[0]) * w))), ch = Math.max(1, Math.min(h - y0, Math.round((c[3] - c[1]) * h)));
    img = sharp(await img.extract({ left: x0, top: y0, width: cw, height: ch }).png({ compressionLevel: 1 }).toBuffer());
    w = cw; h = ch;
  }
  const max = Math.min(4096, Math.max(64, Number(opts.max) || 1600));
  if (Math.max(w, h) > max) {
    const k = max / Math.max(w, h);
    w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    // Thu nhỏ TRƯỚC rồi mới áp op: xem trước kéo thanh trượt phải ra trong vài chục ms.
    img = sharp(await img.resize(w, h, { fit: 'fill' }).png({ compressionLevel: 1 }).toBuffer());
  }
  if (opts.op) {
    const op = parseOp(JSON.parse(opts.op));
    // Xem trước chỉ dành cho chỉnh màu — cắt/xoay đổi hình học, renderer tự vẽ khung.
    if (op.type !== 'adjust') throw new Error('Chỉ xem trước được chỉnh màu.');
    img = applyBasic(img, op, w, h).img;
  }
  if (opts.grid) {
    // Bản CÓ KẺ LƯỚI TOẠ ĐỘ cho trợ lý: model nhìn ảnh ước lượng toạ độ rất lệch
    // (đã đo: đặt người lơ lửng giữa tán cây thay vì trên bờ kè); có vạch 0.1 ghi
    // số sẵn thì nó ĐỌC toạ độ thay vì đoán. Lưới chỉ có ở bản gửi trợ lý.
    const fs2 = Math.max(11, Math.round(Math.min(w, h) / 42));
    const txt = (x: number, y: number, s: string) =>
      `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="${fs2}" font-weight="700" fill="#fff" stroke="#000" stroke-width="${Math.max(2, fs2 / 5)}" paint-order="stroke">${s}</text>`;
    let svg = '';
    for (let i = 1; i < 10; i++) {
      const x = Math.round((w * i) / 10), y = Math.round((h * i) / 10), major = i === 5 ? 0.9 : 0.6;
      svg += `<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#000" stroke-width="3" opacity="0.35"/><line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#fff" stroke-width="1" opacity="${major}"/>`;
      svg += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#000" stroke-width="3" opacity="0.35"/><line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#fff" stroke-width="1" opacity="${major}"/>`;
      svg += txt(x + 3, fs2 + 2, `x=.${i}`) + txt(3, y - 4, `y=.${i}`);
    }
    const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${svg}</svg>`);
    return { data: await img.flatten({ background: '#ffffff' }).composite([{ input: overlay, left: 0, top: 0 }]).jpeg({ quality: 88 }).toBuffer(), type: 'image/jpeg' };
  }
  return ver.alpha
    ? { data: await img.png({ compressionLevel: 1 }).toBuffer(), type: 'image/png' }
    : { data: await img.jpeg({ quality: 88 }).toBuffer(), type: 'image/jpeg' };
}

/** Tối đa 2 vùng THAY ĐỔI NHIỀU NHẤT giữa hai phiên bản cùng cỡ (0..1, đã nới, gần vuông) — để
 *  gửi trợ lý ảnh cận cảnh khi kiểm kết quả. Khác cỡ (cắt / đổi cỡ) thì không có vùng nào. */
export async function changedRegions(id: unknown, before: unknown, after: unknown): Promise<[number, number, number, number][]> {
  const a = await versionOf(id, before), b = await versionOf(id, after);
  if (a.ver.w !== b.ver.w || a.ver.h !== b.ver.h) return [];
  const k = 384 / Math.max(a.ver.w, a.ver.h), W = Math.max(8, Math.round(a.ver.w * k)), H = Math.max(8, Math.round(a.ver.h * k));
  const rd = (f: string) => sharp(f, { limitInputPixels: MAX_PIXELS }).removeAlpha().resize(W, H, { fit: 'fill' }).raw().toBuffer();
  const [pa, pb] = await Promise.all([rd(a.file), rd(b.file)]);
  const C = 12, gw = Math.ceil(W / C), gh = Math.ceil(H / C), cnt = new Float32Array(gw * gh);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 45) cnt[Math.floor(y / C) * gw + Math.floor(x / C)]++;
  }
  const on = Array.from(cnt, (n) => n > C * C * 0.12);
  const seen = new Uint8Array(gw * gh), groups: { n: number; x0: number; y0: number; x1: number; y1: number }[] = [];
  for (let s0 = 0; s0 < on.length; s0++) {
    if (!on[s0] || seen[s0]) continue;
    const g = { n: 0, x0: gw, y0: gh, x1: -1, y1: -1 }, st = [s0];
    seen[s0] = 1;
    while (st.length) {
      const c = st.pop()!, cx = c % gw, cy = (c - cx) / gw;
      g.n++; g.x0 = Math.min(g.x0, cx); g.x1 = Math.max(g.x1, cx); g.y0 = Math.min(g.y0, cy); g.y1 = Math.max(g.y1, cy);
      // Nối cả ô cách 1 ô (vùng sửa hay lốm đốm) — 8 hướng, bán kính 2.
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = cx + dx, ny = cy + dy, q = ny * gw + nx;
        if (nx >= 0 && ny >= 0 && nx < gw && ny < gh && on[q] && !seen[q]) { seen[q] = 1; st.push(q); }
      }
    }
    if (g.n >= 2) groups.push(g);
  }
  groups.sort((p, q) => q.n - p.n);
  return groups.slice(0, 2).map((g) => {
    let x0 = g.x0 * C / W, y0 = g.y0 * C / H, x1 = Math.min(1, (g.x1 + 1) * C / W), y1 = Math.min(1, (g.y1 + 1) * C / H);
    // Nới 12% + tối thiểu 18% cạnh ảnh, rồi kéo gần vuông (theo điểm ảnh thật).
    const pad = 0.12 * Math.max(x1 - x0, y1 - y0);
    x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    const wpx = (x1 - x0) * a.ver.w, hpx = (y1 - y0) * a.ver.h, side = Math.max(wpx, hpx, 0.18 * Math.min(a.ver.w, a.ver.h));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hw = Math.min(0.5, side / a.ver.w / 2), hh = Math.min(0.5, side / a.ver.h / 2);
    const nx0 = Math.max(0, Math.min(1 - 2 * hw, cx - hw)), ny0 = Math.max(0, Math.min(1 - 2 * hh, cy - hh));
    const r = (x: number) => Math.round(x * 1000) / 1000;
    return [r(nx0), r(ny0), r(nx0 + 2 * hw), r(ny0 + 2 * hh)] as [number, number, number, number];
  });
}

// ── Lưu ra file ──────────────────────────────────────────────────────────────

export async function docSave(id: unknown, v: unknown, target: unknown, overwrite: unknown): Promise<{ path: string; bytes: number }> {
  const { doc, ver, file } = await versionOf(id, v);
  const want = typeof target === 'string' && target.trim() ? target.trim() : doc.path;
  if (!want || !path.isAbsolute(want)) throw new Error('Ảnh này chưa có đường dẫn — chọn nơi lưu.');
  const dest = path.resolve(want);
  const ext = path.extname(dest).toLowerCase();
  if (existsSync(dest) && overwrite !== true) throw new Error(`EXISTS:${dest}`);
  const img = sharp(file, { limitInputPixels: MAX_PIXELS });
  let data: Buffer;
  if (ext === '.jpg' || ext === '.jpeg') {
    // JPEG không có trong suốt → lót trắng (không thì vùng trong suốt ra đen).
    data = await (ver.alpha ? img.flatten({ background: '#ffffff' }) : img).jpeg({ quality: 93, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer();
  } else if (ext === '.webp') data = await img.webp({ quality: 92 }).toBuffer();
  else if (ext === '.png') data = await img.png({ compressionLevel: 9 }).toBuffer();
  else if (ext === '.avif') data = await img.avif({ quality: 70 }).toBuffer();
  else if (ext === '.tif' || ext === '.tiff') data = await img.tiff({ compression: 'lzw' }).toBuffer();
  else throw new Error('Lưu được dạng .png / .jpg / .webp / .avif / .tiff — đổi đuôi file giúp.');
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await atomicWrite(dest, data);
  if (!doc.path) await withDoc(doc.id, async (d) => { d.path = dest; d.name = path.basename(dest); await saveMeta(d); });
  return { path: dest, bytes: data.length };
}

// ── Job AI ───────────────────────────────────────────────────────────────────

interface Job {
  id: string;
  doc: string;
  v: number;
  tool: ToolId;
  prompt: string;
  options: RunOptions;
  mask: Buffer | null;
  status: JobStatus;
  stage: string;
  progress: number | null;
  preview: number;
  previewBuf: Buffer | null;
  previewType: string;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  version: VersionView | null;
  maskOut: string | null;
  promptId: string | null;
  cancel: boolean;
  base: string | null;
  /** "Làm giúp": chuỗi bước trợ lý đã lập — chạy lần lượt trong MỘT job. */
  auto: AutoStep[] | null;
  /** "Làm giúp": ảnh kèm ĐANG DÙNG cho bước hiện tại (một trong `refs`). */
  ref: { doc: string; v: number } | null;
  /** "Làm giúp": mọi ảnh kèm người dùng đưa (tối đa 3) — bước chọn bằng `refNo`. */
  refs: { doc: string; v: number }[];
  /** "Làm giúp": người dùng đã TICK cho phép gửi ảnh kèm lên OpenAI (hướng C) cho bước đổi tư thế. */
  cloud: boolean;
  /** Mọi phiên bản job này tạo ra, theo thứ tự (job thường: một; auto: mỗi bước một). */
  versions: VersionView[];
  /** Ghi chú cho người dùng khi job xong (auto: vùng nào đã chọn bằng cách nào…). */
  note: string | null;
  /** auto: "Bước 2/3 · Xoá vật thể" — ghép trước `stage` khi trả về renderer. */
  stagePrefix: string;
}

interface JobStore { jobs: Map<string, Job>; tail: Promise<void>; lastFamily?: string }
const g = globalThis as typeof globalThis & { __imageJobs?: JobStore };
const jobs = (): JobStore => (g.__imageJobs ??= { jobs: new Map(), tail: Promise.resolve() });

function needJob(id: unknown): Job {
  const job = typeof id === 'string' ? jobs().jobs.get(id) : undefined;
  if (!job) throw new Error('Không còn lượt chạy này (server vừa khởi động lại?) — chạy lại giúp.');
  return job;
}

const jobView = (j: Job): JobView => ({
  id: j.id, status: j.status, stage: j.stagePrefix ? `${j.stagePrefix} · ${j.stage}` : j.stage, progress: j.progress, preview: j.preview, error: j.error,
  seconds: Math.round(((j.endedAt ?? Date.now()) - (j.startedAt ?? j.createdAt)) / 1000),
  version: j.version, mask: !!j.maskOut, versions: j.versions, note: j.note,
});

function finish(job: Job, status: JobStatus, error: string | null): void {
  if (job.endedAt) return;
  job.status = status; job.error = error; job.endedAt = Date.now();
  job.mask = null; job.previewBuf = null;
}

/** data URL / base64 PNG từ renderer → Buffer. */
function decodeMask(raw: unknown): Buffer {
  if (typeof raw !== 'string' || !raw) throw new Error('Thiếu vùng tô.');
  const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
  if (b64.length > 24_000_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error('Vùng tô không hợp lệ.');
  return Buffer.from(b64, 'base64');
}

export async function runStart(body: Record<string, unknown>): Promise<{ id: string }> {
  const tool = body.tool as ToolId;
  const def = TOOLS.find((t) => t.id === tool);
  if (!def && tool !== 'select') throw new Error(`tool: ${[...TOOLS.map((t) => t.id), 'select'].join(' | ')}`);
  const { doc, ver } = await versionOf(body.doc, body.v);
  const state = toolState(tool);
  if (!state.ready) throw new Error(state.reason ?? 'Công cụ chưa sẵn sàng.');
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 2000) : '';
  const options = (body.options && typeof body.options === 'object' ? body.options : {}) as RunOptions;
  let mask: Buffer | null = null;
  if (def?.mask === 'required' || (def?.mask === 'optional' && body.mask)) mask = decodeMask(body.mask);
  if (def?.prompt === 'required' && !prompt) throw new Error('Hãy mô tả điều muốn có.');
  if (tool === 'select' && !options.points?.length && !options.text?.trim()) throw new Error('Bấm vào vật thể hoặc gõ tên nó.');
  if (tool === 'upscale') {
    const k = options.scale === 4 ? 4 : 2;
    if (ver.w * k * ver.h * k > MAX_PIXELS) throw new Error(`Phóng ×${k} ra ${ver.w * k}×${ver.h * k} — vượt ${MAX_PIXELS / 1e6} MP. Thu nhỏ hoặc cắt bớt trước.`);
  }

  return enqueue({ doc: doc.id, v: ver.v, tool, prompt, options, mask, auto: null, ref: null });
}

function enqueue(init: Pick<Job, 'doc' | 'v' | 'tool' | 'prompt' | 'options' | 'mask' | 'auto' | 'ref'> & { cloud?: boolean; refs?: Job['refs'] }): { id: string } {
  const s = jobs();
  const now = Date.now();
  for (const [id, j] of s.jobs) if (j.endedAt && now - j.endedAt > KEEP_JOB_MS) s.jobs.delete(id);
  const job: Job = {
    id: `img_${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    ...init, refs: init.refs ?? (init.ref ? [init.ref] : []), cloud: init.cloud === true, status: 'queued', stage: 'Chờ lượt', progress: null,
    preview: 0, previewBuf: null, previewType: 'image/jpeg', error: null, createdAt: now, startedAt: null, endedAt: null,
    version: null, maskOut: null, promptId: null, cancel: false, base: null, versions: [], note: null, stagePrefix: '',
  };
  s.jobs.set(job.id, job);
  // Mỗi lúc một job: engine chỉ có một CPU/GPU, chạy song song chỉ tổ tranh RAM.
  s.tail = s.tail.then(() => execute(job)).catch(() => {});
  return { id: job.id };
}

export const runPoll = (id: unknown): JobView => jobView(needJob(id));

export function runPreview(id: unknown): { data: Buffer; type: string } | null {
  const j = needJob(id);
  return j.previewBuf ? { data: j.previewBuf, type: j.previewType } : null;
}

export async function runMask(id: unknown): Promise<Buffer> {
  const j = needJob(id);
  if (!j.maskOut) throw new Error('Lượt này không có vùng chọn.');
  return fs.readFile(j.maskOut);
}

export function runCancel(id: unknown): void {
  const job = needJob(id);
  if (job.endedAt) return;
  job.cancel = true;
  // Đang chờ lượt, hoặc đang chờ engine khởi động (nửa phút): chưa có gì chạy
  // trong engine để ngắt → báo huỷ NGAY, execute() thấy cờ cancel sẽ tự dừng.
  if (job.status === 'queued' || job.status === 'starting') { finish(job, 'cancelled', null); return; }
  if (job.base) void fetch(`${job.base}/interrupt`, { method: 'POST', signal: AbortSignal.timeout(5000) }).catch(() => {});
}

// ── Nói chuyện với engine ────────────────────────────────────────────────────

/** File đã upload cho job `tag` nằm ở input/devbox của engine — xoá khi job xong
 *  (engine không tự dọn thư mục input; để lại là phình dần theo từng lượt chạy). */
async function dropUploads(tag: string): Promise<void> {
  const dir = path.join(ENGINE_DIR, 'input', 'devbox');
  for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
    if (f.startsWith(tag)) await fs.rm(path.join(dir, f), { force: true }).catch(() => {});
  }
}

async function upload(base: string, data: Buffer, name: string): Promise<string> {
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(data)], { type: 'image/png' }), name);
  form.append('subfolder', 'devbox');
  form.append('overwrite', 'true');
  const r = await fetch(`${base}/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`Gửi ảnh cho engine thất bại (HTTP ${r.status}).`);
  const j = await r.json() as { name: string; subfolder?: string };
  return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
}

interface WsMsg { type: string; data?: Record<string, unknown> }

/** Gửi graph, theo dõi tới khi xong, trả buffer ảnh ở node `out`. */
async function runGraph(job: Job, base: string, graph: Graph): Promise<Buffer> {
  const clientId = job.id;
  let done = false;
  let settle: (e: Error | null) => void = () => {};
  const finished = new Promise<void>((resolve, reject) => {
    settle = (e) => { if (done) return; done = true; if (e) reject(e); else resolve(); };
  });
  finished.catch(() => {}); // lỗi được ném lại ở `await finished` bên dưới

  // Tin nhắn có thể tới TRƯỚC khi ta biết prompt_id (graph toàn node đã cache
  // chạy xong trong vài ms) → giữ lại, biết id rồi mới xử lý.
  const early: WsMsg[] = [];
  let stepAt = 0, slowNoted = false;
  const handle = (m: WsMsg): void => {
    const d = m.data ?? {};
    if (d.prompt_id && d.prompt_id !== job.promptId) return;
    if (m.type === 'executing') {
      if (d.node === null) { settle(null); return; }
      const label = graph.stages[String(d.node)];
      if (label) { job.stage = label; job.progress = null; }
    } else if (m.type === 'progress') {
      const value = Number(d.value), max = Number(d.max);
      if (max > 0) job.progress = Math.min(1, value / max);
      // Mỗi bước lặp chậm bất thường + RAM trống ít: engine đang kéo trọng số model qua
      // bộ nhớ ảo trên đĩa. Đo 2026-12-18: 21,4 s/bước thay vì 1,8 s khi máy còn ~1 GB RAM
      // (vẽ lại nền sau khi xoá mất 458 s). Nói thật lý do trên thanh tiến độ.
      const now = Date.now();
      if (value <= 1 || !stepAt) { stepAt = now; slowNoted = false; }
      else if (!slowNoted && value >= 3 && (now - stepAt) / (value - 1) > 8000) {
        const free = Math.round(os.freemem() / 1048576);
        if (free < 2048) {
          slowNoted = true;
          engineNote(`Chạy chậm ${(((now - stepAt) / (value - 1)) / 1000).toFixed(1)} s/bước, RAM trống ${free} MB.`);
          job.stage = `${job.stage.replace(/ · máy thiếu RAM.*$/, '')} · máy thiếu RAM (còn ${free} MB trống) nên chạy chậm — đóng bớt ứng dụng sẽ nhanh hơn`;
        }
      }
    } else if (m.type === 'execution_success') settle(null);
    else if (m.type === 'execution_interrupted') settle(new Error('__cancelled'));
    else if (m.type === 'execution_error') settle(new Error(String(d.exception_message ?? 'Engine báo lỗi khi chạy.').trim()));
  };

  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?clientId=${clientId}`);
  ws.binaryType = 'arraybuffer';
  ws.addEventListener('message', (ev: MessageEvent) => {
    if (typeof ev.data !== 'string') {
      // Khung nhị phân: [loại u32][định dạng u32][ảnh] — loại 1 = ảnh xem trước.
      const buf = Buffer.from(ev.data as ArrayBuffer);
      if (buf.length > 8 && buf.readUInt32BE(0) === 1) {
        job.previewType = buf.readUInt32BE(4) === 2 ? 'image/png' : 'image/jpeg';
        job.previewBuf = buf.subarray(8);
        job.preview += 1;
      }
      return;
    }
    let m: WsMsg;
    try { m = JSON.parse(ev.data) as WsMsg; } catch { return; }
    if (job.promptId) handle(m); else early.push(m);
  });

  let poll: NodeJS.Timeout | null = null;
  try {
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('Không mở được kênh tiến độ tới engine.')), { once: true });
    });
    const r = await fetch(`${base}/prompt`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: graph.prompt, client_id: clientId }), signal: AbortSignal.timeout(60_000),
    });
    const j = await r.json().catch(() => ({})) as { prompt_id?: string; error?: { message?: string }; node_errors?: Record<string, { errors?: { message?: string; details?: string }[]; class_type?: string }> };
    if (!r.ok || !j.prompt_id) {
      const first = Object.values(j.node_errors ?? {})[0];
      const detail = first?.errors?.[0] ? `${first.class_type}: ${first.errors[0].message} ${first.errors[0].details ?? ''}` : '';
      throw new Error(`Engine từ chối workflow — ${j.error?.message ?? `HTTP ${r.status}`}${detail ? ` (${detail.trim()})` : ''}`);
    }
    job.promptId = j.prompt_id;
    early.forEach(handle);
    if (job.cancel) void fetch(`${base}/interrupt`, { method: 'POST' }).catch(() => {});

    // Kênh WS chỉ để lấy tiến độ. Chuyện XONG hay CHƯA thì hỏi thêm /history
    // định kỳ: WS đứt giữa chừng (engine bận nạp model 20 GB…) không được làm
    // job treo, và engine chết hẳn (hết RAM) phải thành lỗi đọc được.
    // Không trả lời ≠ chết: lúc nạp model từ ổ HDD hoặc khi máy thiếu RAM (Windows đẩy
    // bộ nhớ xuống đĩa) engine có thể im 10–40 s. Bản cũ báo "dừng giữa chừng" sau 4 lần
    // hỏi trượt (đo 2026-12-18: 2 lần, cùng ở bước nạp LaMa, chạy lại thì được). Giờ chỉ báo
    // khi tiến trình đã thoát thật, hoặc im quá 3 phút.
    let misses = 0, silentSince = 0;
    poll = setInterval(() => {
      void (async () => {
        try {
          const h = await fetch(`${base}/history/${job.promptId}`, { signal: AbortSignal.timeout(8000) });
          misses = 0; silentSince = 0;
          const hist = await h.json() as Record<string, { status?: { completed?: boolean; status_str?: string; messages?: [string, { exception_message?: string }][] } }>;
          const st = hist[job.promptId!]?.status;
          if (st?.completed) settle(null);
          else if (st?.status_str === 'error') {
            const err = st.messages?.find((x) => x[0] === 'execution_error')?.[1]?.exception_message;
            settle(new Error((err ?? 'Engine báo lỗi khi chạy.').trim()));
          }
        } catch {
          if (++misses < 4) return;
          if (!silentSince) {
            silentSince = Date.now();
            engineNote(`Engine không trả lời /history (${job.stage}); tiến trình ${engineAlive() ? 'còn sống' : 'đã thoát'}; RAM trống ${Math.round(os.freemem() / 1048576)} MB.`);
          }
          const alive = engineAlive();
          if (!alive || Date.now() - silentSince > 180_000) {
            engineNote(`Báo lỗi sau ${Math.round((Date.now() - silentSince) / 1000)}s im lặng; tiến trình ${alive ? 'còn sống' : 'đã thoát'}.`);
            settle(new Error(alive
              ? 'Engine không trả lời hơn 3 phút — máy có thể đang thiếu RAM. Đóng bớt ứng dụng rồi thử lại.'
              : 'Engine dừng giữa chừng — thường là hết RAM. Thử vùng nhỏ hơn hoặc đóng bớt ứng dụng.'));
          } else {
            job.stage = `${job.stage.replace(/ · engine đang bận.*$/, '')} · engine đang bận (${Math.round((Date.now() - silentSince) / 1000)}s không trả lời, vẫn chạy)`;
          }
        }
      })();
    }, 2500);
    await finished;

    // Tin "xong" trên WS có thể tới TRƯỚC khi engine ghi kết quả vào /history
    // (đã gặp trên GTX 1050: job báo "không trả ảnh" dù ảnh ra đủ) — hỏi lại vài lượt.
    type Hist = Record<string, { outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }> }>;
    let img: { filename: string; subfolder: string; type: string } | undefined;
    for (let i = 0; i < 12 && !img; i++) {
      if (i) await new Promise((r) => setTimeout(r, 500));
      const h = await fetch(`${base}/history/${job.promptId}`, { signal: AbortSignal.timeout(20_000) });
      img = (await h.json() as Hist)[job.promptId]?.outputs?.[graph.out]?.images?.[0];
    }
    if (!img) throw new Error('Engine chạy xong nhưng không trả ảnh.');
    const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type });
    const res = await fetch(`${base}/view?${q}`, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`Không lấy được ảnh kết quả (HTTP ${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    if (poll) clearInterval(poll);
    try { ws.close(); } catch { /* đã đóng */ }
  }
}

/** Tầng máy phải bảo engine nhả model công cụ trước khi nạp model công cụ sau:
 *  CPU (engine tưởng RAM còn nhiều) và GPU nhỏ (không đủ chỗ cho hai model). */
const FREE_ON_SWITCH = new Set(['cpu', 'small']);

const OOM_RE =/out of memory|not enough memory|bad allocation|DefaultCPUAllocator|CUDA out|Allocation on device/i;

/** runGraph + MỘT lần thử lại khi hết bộ nhớ: bảo engine nhả hết model đang giữ
 *  (của công cụ chạy trước đó) rồi chạy lại — trên máy ít RAM, lượt đầu sau khi
 *  đổi công cụ hay chết đúng kiểu này trong khi lượt hai thì qua. */
async function runGraphSafe(job: Job, base: string, graph: Graph): Promise<Buffer> {
  try {
    return await runGraph(job, base, graph);
  } catch (e) {
    if (job.cancel || !OOM_RE.test((e as Error).message)) throw e;
    job.stage = 'Thiếu bộ nhớ — giải phóng rồi thử lại';
    job.progress = null; job.promptId = null;
    await fetch(`${base}/free`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(15_000),
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 4000));
    return runGraph(job, base, graph);
  }
}

// ── Chuẩn bị vùng làm việc cho công cụ có mask ───────────────────────────────

interface Region { left: number; top: number; width: number; height: number }

/** Mask của renderer (cỡ bất kỳ) → 1 kênh 0/255 đúng cỡ ảnh, kèm bbox vùng tô. */
async function normalizeMask(mask: Buffer, w: number, h: number): Promise<{ raw: Buffer; box: Region }> {
  const raw = await sharp(mask, { limitInputPixels: MAX_PIXELS })
    .resize(w, h, { fit: 'fill', kernel: 'linear' }).flatten({ background: '#000000' }).greyscale().threshold(96).raw().toBuffer()
    .catch(() => { throw new Error('Vùng tô không đọc được.'); });
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let hit = false;
    for (let x = 0; x < w; x++) {
      if (raw[row + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        hit = true;
      }
    }
    if (hit) { if (y < y0) y0 = y; y1 = y; }
  }
  if (x1 < 0) throw new Error('Chưa tô vùng nào — tô lên chỗ cần sửa trước.');
  return { raw, box: { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } };
}

/** Cửa sổ gửi cho engine: bbox mask nới rộng đủ cho mức ngữ cảnh lớn nhất của node cắt. */
function workWindow(box: Region, w: number, h: number): Region {
  const pad = Math.round(Math.max(box.width, box.height) * 1.25) + 160;
  const left = Math.max(0, box.left - pad);
  const top = Math.max(0, box.top - pad);
  const right = Math.min(w, box.left + box.width + pad);
  const bottom = Math.min(h, box.top + box.height + pad);
  return { left, top, width: right - left, height: bottom - top };
}

// LƯU Ý sharp: buffer raw 1 kênh đi qua pipeline sẽ ra 3 KÊNH (tự đổi sang sRGB)
// trừ khi chốt `.toColourspace('b-w')` trước `.raw()`. Mọi chỗ lấy mask/alpha
// thô bên dưới đều phải có bước đó, không thì buffer dài gấp ba và lệch hết.
const gray = (raw: Buffer, width: number, height: number) => sharp(raw, { raw: { width, height, channels: 1 } });

/** Nở mask nhị phân 1 kênh thêm `r` pixel (hình vuông) — hai lượt trượt, O(n). */
function dilate(src: Buffer, w: number, h: number, r: number): Buffer {
  const tmp = Buffer.alloc(w * h);
  const out = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let until = -1; // cột cuối cùng còn nằm trong tầm của một pixel trắng đã gặp
    for (let x = 0; x < w; x++) {
      if (!src[row + x]) continue;
      const from = Math.max(until + 1, x - r);
      until = Math.min(w - 1, x + r);
      tmp.fill(255, row + from, row + until + 1);
    }
  }
  for (let x = 0; x < w; x++) {
    let until = -1;
    for (let y = 0; y < h; y++) {
      if (!tmp[y * w + x]) continue;
      const from = Math.max(until + 1, y - r);
      until = Math.min(h - 1, y + r);
      for (let k = from; k <= until; k++) out[k * w + x] = 255;
    }
  }
  return out;
}

const rawPng = (raw: Buffer, width: number, height: number, channels: 1 | 3 | 4) =>
  sharp(raw, { raw: { width, height, channels } }).png({ compressionLevel: 1 }).toBuffer();

/** Làm nét ×2 ảnh lớn hơn mức này (điểm ảnh) thì thu ảnh vào ½ rồi ×4. Ở 4 MP cách
 *  thường đã ~3 phút trên GTX 1050 (Đẹp nhất ≈ 46 s / MP ảnh vào). */
const UPSCALE_HALF_INPUT_PIXELS = 4_000_000;

/** Một lượt chạy một công cụ trên một phiên bản. Job thường có đúng một task;
 *  job "Làm giúp" chạy nhiều task nối nhau (chọn vật thể → xoá → …). */
interface Task {
  tool: ToolId; v: number; mask: Buffer | null; prompt: string; options: RunOptions; tag: string;
  /** Chạy trên tài liệu khác job.doc (ảnh kèm của "Làm giúp"). */
  doc?: string;
  /** cutout: chỉ trả matte chủ thể (0..255, cỡ ảnh), không tạo phiên bản. */
  matteOnly?: boolean;
  /** Trả ảnh kết quả (PNG) thay vì thêm phiên bản: phiên bản luôn vào job.doc (ảnh người dùng
   *  đang sửa) — bước phụ chạy trên ảnh tạm (vd vẽ lại vùng quần) không được chèn vào lịch sử đó. */
  resultOnly?: boolean;
}

/** Chạy `t` trong engine. Trả phiên bản mới — hoặc, với 'select', mask 0/255 cỡ ảnh. */
async function runTask(job: Job, base: string, t: Task): Promise<{ version: VersionView | null; mask: Buffer | null; image?: Buffer }> {
  {
    const { ver, file } = await versionOf(t.doc ?? job.doc, t.v);
    const { device, gpu } = hardware();
    const hasEditPack = packReady('edit');
    // Trên CPU, "VRAM" của engine chính là RAM máy và nó tưởng còn rất nhiều,
    // nên giữ nguyên model của công cụ trước khi nạp model công cụ sau → hết
    // RAM. Đổi sang họ model khác thì bảo nó nhả hết TRƯỚC khi chạy.
    const family = t.tool === 'remove' ? 'lama' : t.tool === 'cutout' ? 'birefnet' : t.tool === 'upscale' ? `esrgan-${t.options.quality ?? 'best'}`
      : t.tool === 'select' ? 'sam' : t.tool === 'edit' || useQwen({ device, hasEditPack }) ? 'qwen' : 'sd15';
    const js = jobs();
    if (FREE_ON_SWITCH.has(gpuTier(device, gpu?.vramMb ?? 0)) && js.lastFamily && js.lastFamily !== family) {
      job.stage = 'Giải phóng model của công cụ trước';
      await fetch(`${base}/free`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(15_000),
      }).catch(() => {});
    }
    js.lastFamily = family;
    if (job.cancel) throw new Error('__cancelled');
    job.status = 'running';
    job.stage = 'Chuẩn bị ảnh';

    const src = sharp(file, { limitInputPixels: MAX_PIXELS });
    // Bóc RGB ra buffer thô MỘT lần rồi dựng mọi pipeline từ đó. Không dùng
    // `src.removeAlpha().joinChannel(...)` trong cùng pipeline: sharp chạy các
    // bước theo thứ tự cố định của nó (removeAlpha SAU joinChannel) → mất alpha.
    const rgbRaw = await src.clone().removeAlpha().raw().toBuffer();
    const rgb = () => sharp(rgbRaw, { raw: { width: ver.w, height: ver.h, channels: 3 } });
    const alpha = ver.alpha ? await src.clone().extractChannel('alpha').toColourspace('b-w').raw().toBuffer() : null;
    const common = { tool: t.tool, prompt: t.prompt, options: t.options, device, vramMb: gpu?.vramMb ?? 0, hasEditPack };
    const tag = t.tag;
    let result: Sharp;

    if (t.mask) {
      // ── công cụ có mask: chỉ gửi cửa sổ quanh vùng tô ──
      const { raw: maskRaw, box } = await normalizeMask(t.mask, ver.w, ver.h);
      const win = workWindow(box, ver.w, ver.h);
      const winMask = await gray(maskRaw, ver.w, ver.h).extract(win).toColourspace('b-w').raw().toBuffer();
      const winRgb = await rgb().extract(win).raw().toBuffer();
      const [imgName, maskName] = await Promise.all([
        upload(base, await rawPng(winRgb, win.width, win.height, 3), `${tag}-i.png`),
        upload(base, await rawPng(winMask, win.width, win.height, 1), `${tag}-m.png`),
      ]);
      const out = await runGraphSafe(job, base, buildGraph({ ...common, image: imgName, mask: maskName }));
      job.stage = 'Ghép vào ảnh gốc';
      const outRaw = await sharp(out).removeAlpha().resize(win.width, win.height, { fit: 'fill' }).raw().toBuffer();
      // Vùng ĐƯỢC PHÉP đổi = mask nở ra đủ phủ viền mềm của node dán (≤ 30px ở
      // cỡ 512, tỉ lệ theo cỡ cửa sổ). Ngoài vùng đó lấy lại pixel gốc.
      const reach = Math.ceil(30 * Math.max(1, Math.max(win.width, win.height) / 512)) + 4;
      const allow = dilate(winMask, win.width, win.height, reach);
      const merged = Buffer.from(winRgb);
      for (let p = 0, q = 0; p < allow.length; p++, q += 3) {
        if (allow[p]) { merged[q] = outRaw[q]; merged[q + 1] = outRaw[q + 1]; merged[q + 2] = outRaw[q + 2]; }
      }
      const patch = await rawPng(merged, win.width, win.height, 3);
      result = sharp(await rgb().composite([{ input: patch, left: win.left, top: win.top }]).png({ compressionLevel: 1 }).toBuffer());
      if (alpha) result = result.joinChannel(alpha, { raw: { width: ver.w, height: ver.h, channels: 1 } });
    } else if (t.tool === 'cutout' || t.tool === 'select') {
      // ── công cụ trả mask: phân tích trên ảnh thu nhỏ, mask phóng lại cỡ gốc ──
      const k = Math.min(1, ANALYZE_MAX / Math.max(ver.w, ver.h));
      const small = await rgb().resize(Math.round(ver.w * k), Math.round(ver.h * k), { fit: 'fill' }).png({ compressionLevel: 1 }).toBuffer();
      const options = t.tool === 'select'
        ? { ...t.options, points: (t.options.points ?? []).map((p) => ({ ...p, x: p.x * k, y: p.y * k })) }
        : t.options;
      const out = await runGraphSafe(job, base, buildGraph({ ...common, options, image: await upload(base, small, `${tag}-i.png`) }));
      job.stage = 'Hoàn thiện';
      // Ảnh nhãn (từng vật một mức xám): phóng kiểu "điểm gần nhất" để không trộn nhãn hai vật.
      if (t.tool === 'select' && t.options.labels) {
        return { version: null, mask: await sharp(out).removeAlpha().greyscale().resize(ver.w, ver.h, { fit: 'fill', kernel: 'nearest' }).toColourspace('b-w').raw().toBuffer() };
      }
      const m = sharp(out).removeAlpha().greyscale().resize(ver.w, ver.h, { fit: 'fill', kernel: 'cubic' });
      if (t.tool === 'select') return { version: null, mask: await m.threshold(128).toColourspace('b-w').raw().toBuffer() };
      const matte = await m.toColourspace('b-w').raw().toBuffer();
      if (t.matteOnly) return { version: null, mask: matte };
      const cut = rgb().joinChannel(matte, { raw: { width: ver.w, height: ver.h, channels: 1 } });
      const bg = t.options.background ?? 'transparent';
      if (bg === 'transparent') result = cut;
      else if (bg === 'blur') {
        const blurred = await rgb().blur(Math.max(6, Math.round(Math.max(ver.w, ver.h) / 90))).png({ compressionLevel: 1 }).toBuffer();
        result = sharp(blurred).composite([{ input: await cut.png({ compressionLevel: 1 }).toBuffer() }]);
      } else {
        const color = bg === 'white' ? '#ffffff' : bg === 'black' ? '#000000' : /^#[0-9a-f]{6}$/i.test(bg) ? bg : '#ffffff';
        result = sharp(await cut.png({ compressionLevel: 1 }).toBuffer()).flatten({ background: color });
      }
    } else {
      // ── công cụ cả-ảnh: làm nét, sửa theo câu lệnh ──
      let input = rgb();
      if (t.tool === 'edit' && ver.w * ver.h > EDIT_MAX_PIXELS) {
        const k = Math.sqrt(EDIT_MAX_PIXELS / (ver.w * ver.h));
        input = input.resize(Math.round(ver.w * k), Math.round(ver.h * k), { fit: 'fill' });
      }
      const name = await upload(base, await input.png({ compressionLevel: 1 }).toBuffer(), `${tag}-i.png`);
      // Làm nét ×2 ảnh lớn: thu vào ½ rồi ×4 (xem upscale() trong imageWorkflows.ts).
      const opts = t.tool === 'upscale' && t.options.scale !== 4 && ver.w * ver.h > UPSCALE_HALF_INPUT_PIXELS
        ? { ...t.options, halfInput: true } : t.options;
      const out = await runGraphSafe(job, base, buildGraph({ ...common, options: opts, image: name }));
      job.stage = 'Hoàn thiện';
      result = sharp(out).removeAlpha();
      if (alpha) {
        const meta = await sharp(out).metadata();
        const a = await gray(alpha, ver.w, ver.h).resize(meta.width, meta.height, { fit: 'fill' }).toColourspace('b-w').raw().toBuffer();
        result = result.joinChannel(a, { raw: { width: meta.width!, height: meta.height!, channels: 1 } });
      }
    }

    const def = TOOLS.find((x) => x.id === t.tool);
    const label = `${def?.label ?? t.tool}${t.prompt ? ` — ${t.prompt.slice(0, 40)}` : ''}`;
    if (t.resultOnly) return { version: null, mask: null, image: await result.png({ compressionLevel: 1 }).toBuffer() };
    return { version: await addVersion(job.doc, result, label), mask: null };
  }
}

async function execute(job: Job): Promise<void> {
  if (job.endedAt) return; // đã huỷ lúc còn xếp hàng
  const release = hold();
  job.startedAt = Date.now();
  job.status = 'starting';
  try {
    if (job.auto) {
      await executeAuto(job);
    } else {
      const base = await startEngine(job);
      job.base = base;
      const r = await runTask(job, base, { tool: job.tool, v: job.v, mask: job.mask, prompt: job.prompt, options: job.options, tag: job.id });
      if (r.mask) {
        const { ver } = await versionOf(job.doc, job.v);
        const maskFile = path.join(docDir(job.doc), `mask-${job.id}.png`);
        await fs.writeFile(maskFile, await gray(r.mask, ver.w, ver.h).png().toBuffer());
        job.maskOut = maskFile;
      } else if (r.version) {
        job.version = r.version;
        job.versions = [r.version];
      }
    }
    finish(job, 'done', null);
  } catch (e) {
    const msg = (e as Error).message || 'Lỗi không rõ';
    if (msg === '__cancelled' || job.cancel) finish(job, 'cancelled', null);
    else if (OOM_RE.test(msg)) {
      finish(job, 'error', 'Hết bộ nhớ khi xử lý — thử tô vùng nhỏ hơn, thu nhỏ ảnh, hoặc đóng bớt ứng dụng rồi chạy lại.');
    } else finish(job, 'error', msg);
  } finally {
    release();
    void dropUploads(job.id);
  }
}

// ── "Làm giúp": chạy chuỗi bước trợ lý đã lập ────────────────────────────────

const unit = (v: unknown, lo: number, hi: number): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null;
};

/** Kế hoạch từ trợ lý là DỮ LIỆU KHÔNG TIN ĐƯỢC (model viết ra) — lọc từng trường. */
function parseSteps(raw: unknown): AutoStep[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('Kế hoạch trống.');
  if (raw.length > AUTO_MAX_STEPS) throw new Error(`Kế hoạch quá dài (tối đa ${AUTO_MAX_STEPS} bước).`);
  const tools = new Set(['remove', 'inpaint', 'harmonize', 'cutout', 'upscale', 'adjust', 'insert', 'background', 'reshape', 'crop', 'text']);
  return raw.map((r, i) => {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    if (!tools.has(String(o.tool))) throw new Error(`Bước ${i + 1}: công cụ "${String(o.tool)}" không chạy tự động được.`);
    const step: AutoStep = { tool: o.tool as AutoStep['tool'] };
    // Tên vật thể đi vào prompt của SAM — chỉ ASCII in được, ngắn.
    if (typeof o.target === 'string') step.target = o.target.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 80) || undefined;
    if (Array.isArray(o.point) && o.point.length === 2) {
      const [x, y] = [unit(o.point[0], 0, 1), unit(o.point[1], 0, 1)];
      if (x !== null && y !== null) step.point = [x, y];
    }
    step.single = o.single === true;
    if (Array.isArray(o.box) && o.box.length === 4) {
      const b = o.box.map((v) => unit(v, 0, 1));
      if (b.every((v) => v !== null)) {
        const [x0, y0, x1, y1] = b as number[];
        if (x1 - x0 >= 0.01 && y1 - y0 >= 0.01) step.box = [x0, y0, x1, y1];
      }
    }
    if (step.tool === 'remove' && Array.isArray(o.extra)) {
      const boxes = o.extra.slice(0, 3).map((b) => (Array.isArray(b) && b.length === 4 ? b.map((v) => unit(v, 0, 1)) : null))
        .filter((b): b is number[] => !!b && b.every((v) => v !== null) && b[2] - b[0] >= 0.005 && b[3] - b[1] >= 0.005);
      if (boxes.length) step.extra = boxes as [number, number, number, number][];
    }
    if (step.tool === 'reshape') {
      if (Array.isArray(o.band) && o.band.length === 2) {
        const [b0, b1] = [unit(o.band[0], 0, 1), unit(o.band[1], 0, 1)];
        if (b0 !== null && b1 !== null && Math.abs(b1 - b0) >= 0.03) step.band = [Math.min(b0, b1), Math.max(b0, b1)];
      }
      const am = unit(o.amount, -0.2, 0.3);
      if (am !== null && Math.abs(am) >= 0.01) step.amount = am;
    }
    if (step.tool === 'insert' && Array.isArray(o.refPoint) && o.refPoint.length === 2) {
      const [x, y] = [unit(o.refPoint[0], 0, 1), unit(o.refPoint[1], 0, 1)];
      if (x !== null && y !== null) step.refPoint = [x, y];
    }
    if (step.tool === 'insert' && o.behind === true) step.behind = true;
    if (step.tool === 'insert' && o.repose === true) {
      step.repose = true;
      if (typeof o.look === 'string') step.look = o.look.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 240) || undefined;
      for (const f of ['wearTop', 'wearBottom'] as const) {
        if (typeof o[f] === 'string') step[f] = (o[f] as string).replace(/[^\x20-\x7e]/g, ' ').replace(/[():,]/g, ' ').replace(/\bbucket hats?\b/gi, 'sun hat').trim().slice(0, 120) || undefined;
      }
      if (Array.isArray(o.refFace) && o.refFace.length === 4) {
        const f = o.refFace.map((x) => unit(x, 0, 1));
        if (f.every((x) => x !== null) && f[2]! - f[0]! > 0.01 && f[3]! - f[1]! > 0.01) step.refFace = f as [number, number, number, number];
      }
      if (o.faceTurn === 'left' || o.faceTurn === 'right') step.faceTurn = o.faceTurn;
      if (o.faceDown === true) step.faceDown = true;
      if (o.pose === 'wave' || o.pose === 'arms-up') step.pose = o.pose;
      if (typeof o.poseText === 'string' && o.poseText.trim()) step.poseText = o.poseText.trim().slice(0, 160);
    }
    if (step.tool === 'insert' && typeof o.relightPrompt === 'string') step.relightPrompt = o.relightPrompt.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 200) || undefined;
    if (typeof o.prompt === 'string') step.prompt = o.prompt.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 1500);
    const st = unit(o.strength, 0.15, 0.75);
    if (st !== null) step.strength = st;
    if (step.tool === 'text') {
      if (typeof o.text === 'string') step.text = o.text.replace(/\r/g, '').trim().slice(0, 300) || undefined;
      if (typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color)) step.color = o.color;
      if (typeof o.font === 'string' && /^(bold|normal|serif)$/.test(o.font)) step.font = o.font;
    }
    if (o.adjust && typeof o.adjust === 'object') {
      const a = o.adjust as Record<string, unknown>;
      const pick = (k: string) => Math.round(unit(a[k], -100, 100) ?? 0);
      step.adjust = { brightness: pick('brightness'), contrast: pick('contrast'), saturation: pick('saturation'), warmth: pick('warmth'), sharpen: pick('sharpen') };
    }
    if (typeof o.background === 'string' && /^(transparent|white|black|blur|#[0-9a-f]{6})$/i.test(o.background)) step.background = o.background;
    if (o.scale === 4) step.scale = 4;
    if (step.tool === 'insert' && Array.isArray(o.refCut) && o.refCut.length === 2) {
      const pts = o.refCut.map((q) => (Array.isArray(q) && q.length === 2 ? [unit(q[0], 0, 1), unit(q[1], 0, 1)] : null));
      if (pts.every((q) => q && q[0] !== null && q[1] !== null)) {
        const [[ax, ay], [bx, by]] = pts as [number, number][];
        // Đường cắt phải đi ngang (không dựng đứng) và không nằm sát đỉnh ảnh.
        if (Math.abs(bx - ax) >= 0.2 && Math.abs(by - ay) <= Math.abs(bx - ax) && Math.max(ay, by) >= 0.2) {
          step.refCut = ax <= bx ? [[ax, ay], [bx, by]] : [[bx, by], [ax, ay]];
        }
      }
    }
    step.flip = o.flip === true;
    step.shadow = o.shadow === true;
    if (o.source === 'attached') step.source = 'attached';
    if ((step.tool === 'insert' || step.source === 'attached') && typeof o.refNo === 'number' && Number.isInteger(o.refNo) && o.refNo >= 1 && o.refNo <= 3) step.refNo = o.refNo;
    // Người có sẵn trong ảnh đang sửa → đứng: insert + repose lấy chính ảnh đang sửa làm ảnh kèm.
    if (step.tool === 'insert' && step.repose && o.refNo === 0) step.refNo = 0;
    if (step.tool === 'insert' && step.repose && typeof o.faceRefNo === 'number' && Number.isInteger(o.faceRefNo) && o.faceRefNo >= 1 && o.faceRefNo <= 3) step.faceRefNo = o.faceRefNo;
    if (typeof o.from === 'number' && Number.isInteger(o.from) && o.from >= 0 && o.from <= i) step.from = o.from;
    if (typeof o.label === 'string') step.label = o.label.trim().slice(0, 120);
    const needsRegion = step.tool === 'remove' || step.tool === 'inpaint' || step.tool === 'harmonize';
    if (needsRegion && !step.target && !step.point && !step.box) throw new Error(`Bước ${i + 1}: không biết sửa ở vùng nào.`);
    if (step.tool === 'inpaint' && !step.prompt) throw new Error(`Bước ${i + 1}: thiếu mô tả thứ cần vẽ.`);
    if (step.tool === 'insert' && !step.box) throw new Error(`Bước ${i + 1}: không biết ghép vào chỗ nào.`);
    if (step.tool === 'text' && (!step.text || !step.box)) throw new Error(`Bước ${i + 1}: thêm chữ cần nội dung và chỗ đặt.`);
    if (step.tool === 'crop' && !step.box) throw new Error(`Bước ${i + 1}: không biết cắt khung nào.`);
    if (step.tool === 'background' && !step.prompt && step.source !== 'attached') throw new Error(`Bước ${i + 1}: thiếu mô tả nền mới.`);
    if (step.tool === 'reshape' && !step.target && !step.point) throw new Error(`Bước ${i + 1}: không biết chỉnh dáng người nào.`);
    if (step.tool === 'reshape' && step.amount === undefined) throw new Error(`Bước ${i + 1}: thiếu mức chỉnh vóc dáng.`);
    if (step.tool === 'adjust' && !Object.values(step.adjust ?? {}).some((v) => v)) throw new Error(`Bước ${i + 1}: chỉnh màu mà không đổi gì.`);
    return step;
  });
}

export async function runAutoStart(body: Record<string, unknown>): Promise<{ id: string }> {
  const steps = parseSteps(body.steps);
  const { doc, ver } = await versionOf(body.doc, body.v);
  // Ảnh kèm: một tài liệu khác (đã upload qua docUpload) — kiểm nó có thật.
  // Nhiều ảnh kèm (body.refs, tối đa 3) hoặc một (body.ref — bản cũ).
  const refs: Job['refs'] = [];
  const raw = Array.isArray(body.refs) ? body.refs.slice(0, 3) : body.ref ? [body.ref] : [];
  for (const r of raw as { doc?: unknown; v?: unknown }[]) {
    if (!r || typeof r !== 'object') continue;
    const x = await versionOf(r.doc, r.v ?? 0);
    refs.push({ doc: x.doc.id, v: x.ver.v });
  }
  const ref: Job['ref'] = refs[0] ?? null;
  const need = new Set<ToolId>();
  for (const [i, s] of steps.entries()) {
    const self = s.tool === 'insert' && s.refNo === 0;
    if ((s.tool === 'insert' || s.source === 'attached') && !self && !ref) throw new Error(`Bước ${i + 1} cần ảnh kèm — bấm "Ảnh kèm" trong ô Trợ lý để đưa ảnh vào.`);
    if ((s.tool === 'insert' || s.source === 'attached') && !self && (s.refNo ?? 1) > refs.length) throw new Error(`Bước ${i + 1} dùng ảnh kèm thứ ${s.refNo} nhưng chỉ có ${refs.length} ảnh kèm.`);
    if (s.tool === 'insert') { need.add('cutout'); if (s.repose) { need.add('select'); if (body.cloud !== true) need.add('repose'); } }
    else if (s.tool === 'background') { need.add('cutout'); if (s.source !== 'attached') need.add('inpaint'); }
    else if (s.tool === 'reshape') need.add('select');
    // Có OpenAI: xoá / vẽ lại vùng do OpenAI vẽ — không cần gói model vẽ trên máy (chỉ cần chọn vùng).
    else if (body.cloud === true && (s.tool === 'remove' || s.tool === 'inpaint')) { /* chọn vùng thêm ở dưới */ }
    else if (s.tool !== 'adjust' && s.tool !== 'crop' && s.tool !== 'text') need.add(s.tool);
    if ((s.target || s.point) && (s.tool === 'remove' || s.tool === 'inpaint' || s.tool === 'harmonize')) need.add('select');
  }
  for (const id of need) {
    const st = toolState(id);
    // Thiếu "chọn vật thể" mà bước có sẵn khung chữ nhật thì vẫn chạy được.
    if (!st.ready && !(id === 'select' && steps.every((s) => s.box || (!s.target && !s.point)))) {
      throw new Error(`${id === 'select' ? 'Chọn vật thể' : TOOLS.find((t) => t.id === id)?.label ?? id}: ${st.reason ?? 'chưa sẵn sàng'}`);
    }
  }
  // Mọi bước OpenAI vẽ (đổi tư thế, xoá, vẽ lại vùng, hoà mép người ghép) cần khoá — báo ngay, không để lỗi giữa chừng.
  if (body.cloud === true && steps.some((s) => s.tool === 'insert' || s.tool === 'remove' || s.tool === 'inpaint') && !(await hasImageProfile())) {
    throw new Error('Chưa có cấu hình OpenAI kèm khoá API — vào tab OpenAI › ⚙ thêm khoá, hoặc bỏ tick "dùng OpenAI".');
  }
  return enqueue({ doc: doc.id, v: ver.v, tool: 'select', prompt: '', options: {}, mask: null, auto: steps, ref, refs, cloud: body.cloud === true });
}

/** Tỉ lệ pixel trắng của mask 0/255. */
const coverage = (m: Buffer): number => { let n = 0; for (let i = 0; i < m.length; i++) if (m[i]) n++; return n / m.length; };

/** Vùng sửa cho một bước: SAM theo tên → theo điểm → khung chữ nhật. Trả mask PNG + cách đã chọn. */
async function autoRegion(job: Job, getBase: () => Promise<string>, step: AutoStep, v: number, tag: string): Promise<{ mask: Buffer; how: string }> {
  const { ver } = await versionOf(job.doc, v);
  const tries: { how: string; options: RunOptions; near?: boolean }[] = [];
  // Tên chọn TẤT CẢ vật cùng loại (tối đa 20) — trừ khi trợ lý đánh dấu "single" (khi đó tên
  // chỉ là phương án dự phòng sau điểm, lấy 1 vật). Trước 2026-12-21 tên luôn ra đúng 1 vật vì
  // SAM 3 mặc định max_detections = 1 ("xoá tất cả quả bóng" chỉ xoá một quả).
  const byText = step.target ? { how: `tìm "${step.target}"`, options: { text: step.target, maxDetections: step.single ? 1 : 20 } } : null;
  const byPoint = step.point ? { how: 'chọn theo điểm trợ lý chỉ', options: { points: [{ x: step.point[0] * ver.w, y: step.point[1] * ver.h }] } } : null;
  // Một vật trong nhiều vật cùng loại, có cả tên lẫn điểm: tìm MỌI vật theo tên (ảnh nhãn) rồi lấy
  // vật gần điểm — chọn theo điểm đơn thuần hay chỉ bắt một mảng (gặp 2026-12-21: "girl in purple
  // dress" theo điểm chỉ ra 1% ảnh → bé vẫn ngồi đó, ảnh ra có hai bé váy tím).
  const byTextNear = step.single && step.target && step.point
    ? { how: `tìm "${step.target}" gần điểm trợ lý chỉ`, options: { text: step.target, maxDetections: 10, labels: true }, near: true } : null;
  // Nhiều vật cùng loại mà chỉ sửa một: điểm trước (tên sẽ chọn TẤT CẢ).
  for (const t of step.single ? [byTextNear, byPoint, byText] : [byText, byPoint]) if (t) tries.push(t);
  if (tries.length && toolState('select').ready) {
    const base = await getBase();
    for (const [i, t] of tries.entries()) {
      if (job.cancel) throw new Error('__cancelled');
      job.stage = `Tìm vùng cần sửa (${t.how})`;
      job.progress = null;
      const r = await runTask(job, base, { tool: 'select', v, mask: null, prompt: '', options: t.options, tag: `${tag}r${i}` });
      if (t.near && r.mask && step.point) {
        // Vật CHỨA điểm (khung nhỏ quanh điểm) — tâm gần nhất có thể là người bên cạnh.
        const px = step.point[0] * ver.w, py = step.point[1] * ver.h, rr = Math.max(4, ver.w * 0.02);
        const hit = labelNear(r.mask, ver.w, ver.h, px, py, [px - rr, py - rr, px + rr, py + rr]);
        r.mask = hit ? Buffer.from(hit.mask.map((x) => (x ? 255 : 0))) : null;
      }
      const cov = r.mask ? coverage(r.mask) : 0;
      // Rỗng = không tìm thấy; phủ gần hết ảnh = SAM chọn nhầm cả khung hình.
      if (!r.mask || cov < 0.0004 || cov > 0.85) continue;
      // Nới mask theo cỡ vật thể: viền / bóng sát vật mà sót thì xoá để lại "ma",
      // vẽ lại thì lộ đường cắt. SAM bám sát mép nên phải nới tay.
      const side = Math.sqrt(cov * ver.w * ver.h);
      const grow = Math.round(Math.min(48, Math.max(6, side * (step.tool === 'remove' ? 0.08 : 0.05))));
      const grown = dilate(r.mask, ver.w, ver.h, grow);
      // Bóng đổ / phản chiếu không thuộc vật thể nên SAM không chọn — trợ lý khoanh riêng, gộp vào.
      for (const [x0, y0, x1, y1] of step.extra ?? []) {
        const ex0 = Math.floor(x0 * ver.w), ex1 = Math.min(ver.w, Math.ceil(x1 * ver.w));
        for (let y = Math.floor(y0 * ver.h), yEnd = Math.min(ver.h, Math.ceil(y1 * ver.h)); y < yEnd; y++) grown.fill(255, y * ver.w + ex0, y * ver.w + ex1);
      }
      return { mask: await gray(grown, ver.w, ver.h).png({ compressionLevel: 1 }).toBuffer(), how: `${t.how}${step.extra?.length ? ' + vùng bóng trợ lý khoanh' : ''}` };
    }
  }
  if (step.box) {
    const [x0, y0, x1, y1] = step.box;
    const left = Math.round(x0 * ver.w), top = Math.round(y0 * ver.h);
    const width = Math.max(8, Math.round((x1 - x0) * ver.w)), height = Math.max(8, Math.round((y1 - y0) * ver.h));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ver.w}" height="${ver.h}"><rect width="100%" height="100%" fill="black"/><rect x="${left}" y="${top}" width="${width}" height="${height}" rx="${Math.round(Math.min(width, height) * 0.12)}" fill="white"/></svg>`;
    return { mask: await sharp(Buffer.from(svg)).png({ compressionLevel: 1 }).toBuffer(), how: 'khung trợ lý khoanh' };
  }
  throw new Error(`Không xác định được vùng "${step.target ?? step.label ?? step.tool}" trong ảnh — hãy tự tô vùng đó rồi chạy công cụ ${TOOLS.find((t) => t.id === step.tool)?.label ?? step.tool}.`);
}

/** Chừa NGƯỜI BÊN CẠNH khỏi vùng xoá (0/255, cỡ ảnh, sửa tại chỗ): mask đã nới quanh vật cần xoá
 *  thường lấn sang tay / vai người đang chạm nó, rồi LaMa + SD vẽ lại phần đó thành một vật lạ
 *  trên tay người ta. Từ ảnh nhãn SAM (người thứ i mức xám (i+1)*10): người nằm ≥ 50% trong vùng
 *  là người bị xoá; người khác mà lấn vào vùng thì phần lấn (nở 2 px) bị trừ khỏi vùng xoá. */
function spareNeighbours(mask: Uint8Array | Buffer, lab: Buffer, w: number, h: number): { spared: number; px: number } {
  const size = new Int32Array(26), inside = new Int32Array(26);
  for (let p = 0; p < lab.length; p++) {
    const k = Math.round(lab[p] / 10); if (k < 1 || k > 25) continue;
    size[k]++; if (mask[p] > 127) inside[k]++;
  }
  const keep = new Uint8Array(26); let spared = 0;
  for (let k = 1; k <= 25; k++) {
    if (size[k] < w * h * 0.001 || inside[k] === 0) continue;
    if (inside[k] / size[k] < 0.5) { keep[k] = 1; spared++; }
  }
  if (!spared) return { spared: 0, px: 0 };
  const nb = Buffer.alloc(w * h);
  for (let p = 0; p < lab.length; p++) { const k = Math.round(lab[p] / 10); if (k >= 1 && k <= 25 && keep[k]) nb[p] = 255; }
  const grown = dilate(nb, w, h, 2);
  let px = 0;
  for (let p = 0; p < mask.length; p++) if (grown[p] && mask[p] > 127) { mask[p] = 0; px++; }
  return { spared, px };
}

// ── Ghép chủ thể từ ảnh kèm / thay nền ───────────────────────────────────────

type GetBase = () => Promise<string>;

/** Co mask nhị phân `r` pixel = nở phần NỀN rồi đảo lại. */
function erode(src: Buffer, w: number, h: number, r: number): Buffer {
  const inv = Buffer.alloc(src.length);
  for (let i = 0; i < src.length; i++) inv[i] = src[i] ? 0 : 255;
  const grown = dilate(inv, w, h, r);
  for (let i = 0; i < grown.length; i++) grown[i] = grown[i] ? 0 : 255;
  return grown;
}

/** Matte mềm (0..255, cỡ ảnh) của chủ thể chính trong một phiên bản — BiRefNet. */
async function subjectMatte(job: Job, getBase: GetBase, docId: string, v: number, tag: string): Promise<Buffer> {
  const r = await runTask(job, await getBase(), { tool: 'cutout', doc: docId, v, mask: null, prompt: '', options: {}, tag, matteOnly: true });
  if (!r.mask) throw new Error('Không tách được chủ thể.');
  return r.mask;
}

/** Dải hẹp dọc theo mép chủ thể (0/255) — vùng duy nhất bước "hoà mép" được vẽ
 *  lại. KHÔNG vẽ lại bên trong chủ thể: SD 1.5 sẽ đổi mặt người. */
function edgeBand(bin: Buffer, w: number, h: number, r: number): Buffer {
  const outer = dilate(bin, w, h, r);
  const inner = erode(bin, w, h, r);
  for (let i = 0; i < outer.length; i++) if (inner[i]) outer[i] = 0;
  return outer;
}

/** Hoà mép chủ thể vừa ghép với cảnh (vẽ lại nhẹ trên dải mép). Thiếu gói model vẽ thì bỏ qua. */
async function blendEdge(job: Job, getBase: GetBase, v: number, bin: Buffer, w: number, h: number, prompt: string, tag: string): Promise<VersionView | null> {
  if (!toolState('harmonize').ready) return null;
  let on = 0;
  for (let i = 0; i < bin.length; i++) if (bin[i]) on++;
  // Chủ thể nhỏ (người đứng xa): dải mép chỉ vài pixel, vẽ lại không thêm gì mà
  // còn dễ làm méo — đã đo trên ảnh thật, trước / sau gần như y hệt, tốn ~35 s.
  if (Math.sqrt(on) < 160) return null;
  const r = Math.round(Math.min(12, Math.max(3, Math.sqrt(on) * 0.012)));
  job.stage = 'Hoà mép với cảnh';
  job.progress = null;
  const mask = await gray(edgeBand(bin, w, h, r), w, h).png({ compressionLevel: 1 }).toBuffer();
  return (await runTask(job, await getBase(), { tool: 'harmonize', v, mask, prompt, options: { strength: 0.3 }, tag })).version;
}

/** PHẦN MẶT THẬT ĐANG NHÌN THẤY của mọi khuôn mặt (SAM "face") chạm vùng `maskPng` = mặt trừ vùng cần vẽ.
 *  Nguyên tắc giữ nhận dạng (người dùng yêu cầu 2026-12-22): điểm ảnh mặt thật nhìn thấy được thì KHÔNG
 *  BAO GIỜ bị AI vẽ đè — AI chỉ vẽ phần bị che (mũ, kính…). Đã đo các cách cho AI vẽ lại mặt: gộp cả mặt
 *  / nửa trên mặt vào vùng vẽ đều ra người khác (4–5/10), không gộp thì "hai mũi" vì vùng nới lấn vào mặt. */
async function visibleFaces(job: Job, getBase: GetBase, v: number, maskPng: Buffer, tag: string): Promise<Buffer | null> {
  const { ver } = await versionOf(job.doc, v);
  const W = ver.w, H = ver.h;
  const mk = await sharp(maskPng).toColourspace('b-w').resize(W, H, { fit: 'fill' }).raw().toBuffer();
  job.stage = 'Tìm khuôn mặt chạm vùng cần vẽ';
  const fm = (await runTask(job, await getBase(), { tool: 'select', v, mask: null, prompt: '', options: { text: 'face', threshold: 0.3, maxDetections: 10 }, tag })).mask;
  if (!fm || fm.length !== W * H) return null;
  const near = dilate(mk, W, H, Math.max(2, Math.round(Math.min(W, H) * 0.03)));
  const seen = new Uint8Array(W * H), vis = Buffer.alloc(W * H);
  let n = 0;
  for (let s0 = 0; s0 < fm.length; s0++) {
    if (!fm[s0] || seen[s0]) continue;
    const comp: number[] = [s0]; seen[s0] = 1;
    let touch = false;
    for (let k = 0; k < comp.length; k++) {
      const p = comp[k], x = p % W, y = (p - x) / W;
      if (near[p]) touch = true;
      for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1]) if (q >= 0 && fm[q] && !seen[q]) { seen[q] = 1; comp.push(q); }
    }
    if (!touch || comp.length < 64) continue;
    let kept = 0;
    for (const p of comp) if (mk[p] <= 127) { vis[p] = 255; kept++; }
    if (kept) n++;
  }
  if (process.env.DEVBOX_IMAGE_DEBUG_DIR) await gray(vis, W, H).png().toFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${tag}-face-visible.png`)).catch(() => {});
  return n ? vis : null;
}

/** Mặt THẬT sau khi bỏ vật che (mũ…): bóng vật cũ còn nằm trên mặt → vệt tối. Không vẽ lại mặt. TÁCH TẦN SỐ:
 *  chi tiết (tần số cao — nét mặt, cấu trúc) lấy từ ảnh THẬT, ánh sáng / màu (tần số thấp) lấy từ bản OpenAI
 *  đã bỏ bóng. Chỗ ảnh thật tối tới mức phải nhân > ~2× (sát vành mũ, hết chi tiết) mới dùng nét OpenAI.
 *  Chỉ làm khi hai ảnh KHỚP hình học ở phần mặt không bị bóng (tương quan ≥ 0,5, có dò độ dời) — không khớp thì giữ
 *  nguyên mặt thật (ngưỡng 0,5 sau khi dò độ dời: lệch cố ý 25 px đo được 0,3). Đã thử và bỏ 2026-12-22: nhân sáng theo hàng (vệt cam, đường ranh ngang mắt, 3/10).
 *  `real` / `ai`: RGB cùng cỡ cw×ch (khung gửi đi); `f`: độ khoá mặt 0..255 cùng cỡ. Trộn kết quả vào `dst`
 *  (ảnh đã dán bản vẽ) theo `f`; `real` không bị sửa. */
export async function _relightRealFace(real: Buffer, ai: Buffer, f: Buffer, cw: number, ch: number, dst: Buffer, minCorr = 0.5): Promise<{ ok: boolean; corr: number; aiShare: number; shift: number[] }> {
  let x0 = cw, x1 = -1, n = 0;
  for (let p = 0; p < f.length; p++) if (f[p] > 127) { const x = p % cw; if (x < x0) x0 = x; if (x > x1) x1 = x; n++; }
  if (n < 200) return { ok: false, corr: 0, aiShare: 0, shift: [0, 0] };
  const sigma = Math.max(3, (x1 - x0 + 1) * 0.05);
  const low = (b: Buffer) => sharp(b, { raw: { width: cw, height: ch, channels: 3 } }).blur(sigma).raw().toBuffer();
  const [lr, la] = await Promise.all([low(real), low(ai)]);
  // Làm mịn để đo độ khớp (nhiễu hạt hai ảnh khác nhau kéo tương quan xuống dù hình khớp).
  const sm = (b: Buffer) => sharp(b, { raw: { width: cw, height: ch, channels: 3 } }).blur(Math.max(1, sigma * 0.25)).raw().toBuffer();
  const [sr, sa2] = await Promise.all([sm(real), sm(ai)]);
  const L = (b: Buffer, q: number) => 0.299 * b[q] + 0.587 * b[q + 1] + 0.114 * b[q + 2];
  // Bản vẽ hay LỆCH vài điểm so với mặt thật (đo 2026-12-22: lệch ~6 px, tương quan 0,56 → 0,69 khi dời).
  // Tìm độ dời (±12% bề ngang mặt) cho tương quan độ sáng cao nhất trên phần mặt KHÔNG bị bóng (tỉ lệ sáng
  // 0,8–1,25); ánh sáng / nét vẽ lấy theo độ dời đó. Lệch hẳn (tương quan thấp) → không chỉnh.
  const corrAt = (dx: number, dy: number): number => {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, m = 0;
    for (let y = 0; y < ch; y += 2) for (let x = 0; x < cw; x += 2) {
      const p = y * cw + x;
      if (f[p] <= 127) continue;
      const xs = x - dx, ys = y - dy;
      if (xs < 0 || ys < 0 || xs >= cw || ys >= ch) continue;
      const q = p * 3, qs = (ys * cw + xs) * 3;
      const r = L(la, qs) / Math.max(8, L(lr, q));
      if (r < 0.8 || r > 1.25) continue;
      // Dải GIỮA (mịn nhẹ − mịn nhiều): nét mũi / miệng / cằm. Độ sáng thô thì chỗ nào trên da cũng tương
      // quan cao (đo: lệch cố ý 45 px vẫn 0,69) nên không phân biệt được khớp hay lệch.
      const a = L(sr, q) - L(lr, q), b = L(sa2, qs) - L(la, qs);
      sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b; m++;
    }
    if (m < 60) return 0;
    return (sab - sa * sb / m) / Math.sqrt(Math.max(1e-6, (saa - sa * sa / m) * (sbb - sb * sb / m)));
  };
  const reach = Math.max(4, Math.round((x1 - x0 + 1) * 0.12)), stp = Math.max(1, Math.round(reach / 6));
  let corr = corrAt(0, 0), dx = 0, dy = 0;
  for (let b = -reach; b <= reach; b += stp) for (let a = -reach; a <= reach; a += stp) {
    const c = corrAt(a, b) - Math.hypot(a, b) / reach * 0.03; // ưu tiên nhẹ độ dời nhỏ
    if (c > corr) { corr = c; dx = a; dy = b; }
  }
  if (corr < minCorr) return { ok: false, corr, aiShare: 0, shift: [dx, dy] };
  let aiPx = 0;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const p = y * cw + x;
    if (!f[p]) continue;
    const q = p * 3, qs = (Math.min(ch - 1, Math.max(0, y - dy)) * cw + Math.min(cw - 1, Math.max(0, x - dx))) * 3;
    const rl = L(la, qs) / Math.max(8, L(lr, q));
    // Bóng sâu sát vật che (ảnh thật tối hơn bản vẽ ≥ ~1,3×): chi tiết thật ở đó là bóng / mép vật, không
    // phải nét mặt → chuyển dần sang nét OpenAI (1,3× → 1,75×). `real` phải là ảnh GỐC (còn vật che).
    const t = Math.min(1, Math.max(0, (rl - 1.3) / 0.45)), wAi = t * t * (3 - 2 * t), w = f[p] / 255;
    if (wAi > 0.5 && f[p] > 127) aiPx++;
    for (let c = 0; c < 3; c++) {
      const ratio = Math.min(2.6, Math.max(0.6, la[qs + c] / Math.max(8, lr[q + c])));
      const fs2 = Math.min(255, real[q + c] * ratio);
      const v = fs2 * (1 - wAi) + ai[qs + c] * wAi;
      dst[q + c] = Math.round(dst[q + c] * (1 - w) + v * w);
    }
  }
  return { ok: true, corr, aiShare: aiPx / n, shift: [dx, dy] };
}

/** Khâu trộn khi vẽ lại vùng CHẠM MẶT (bỏ mũ…), thuần tính toán — `scripts/_replay-face.ts` chạy lại được từ
 *  ảnh debug mà không gọi OpenAI. `orig` / `back`: RGB khung gửi đi (gốc / bản vẽ); `grow`: vùng vẽ, `face`:
 *  phần mặt thật bị khoá (nhị phân, cùng cỡ). Bản vẽ dán trên cả (vùng ∪ mặt) với mép mềm RA NGOÀI; mặt
 *  thật (đã chỉnh sáng) đặt lên trên với mép mềm LÙI VÀO TRONG — hai lớp chồng nhau nên không hở ảnh gốc ở
 *  ranh giới (cách cũ nhân hai độ mờ → còn 75% vành mũ thành một đường tối ngang mắt, đo 2026-12-22). */
export async function _blendCloudFace(orig: Buffer, back: Buffer, grow: Buffer, face: Buffer, cw: number, ch: number, feather: number, minCorr = 0.5): Promise<{ rgb: Buffer; ok: boolean; corr: number; aiShare: number; shift: number[] }> {
  const uni = Buffer.alloc(cw * ch);
  for (let k = 0; k < uni.length; k++) uni[k] = grow[k] || face[k] ? 255 : 0;
  const soft = await sharp(dilate(uni, cw, ch, feather), { raw: { width: cw, height: ch, channels: 1 } }).blur(feather).toColourspace('b-w').raw().toBuffer();
  const rgb = Buffer.from(orig);
  for (let p = 0, q = 0; p < soft.length; p++, q += 3) {
    const a = soft[p] / 255;
    if (a) for (let c = 0; c < 3; c++) rgb[q + c] = Math.round(orig[q + c] * (1 - a) + back[q + c] * a);
  }
  const e = Math.max(2, Math.round(feather * 0.8));
  const fw = await sharp(erode(face, cw, ch, e), { raw: { width: cw, height: ch, channels: 1 } }).blur(Math.max(1, e * 0.6)).toColourspace('b-w').raw().toBuffer();
  const r = await _relightRealFace(orig, back, fw, cw, ch, rgb, minCorr);
  if (!r.ok) for (let p = 0, q = 0; p < fw.length; p++, q += 3) {
    const w = fw[p] / 255;
    if (w) for (let c = 0; c < 3; c++) rgb[q + c] = Math.round(rgb[q + c] * (1 - w) + orig[q + c] * w);
  }
  return { rgb, ...r };
}

/** Hoà người vừa ghép bằng OpenAI: chỉ vẽ lại DẢI VIỀN quanh người + dải sàn dưới chân (bóng tiếp
 *  đất); lõi người (mặt, quần áo) bị khoá bằng `keep` nên không đổi một điểm ảnh nào. */
async function cloudBlend(job: Job, v: number, bin: Buffer, w: number, h: number, scene: string, notes: string[]): Promise<VersionView | null> {
  let on = 0, x0 = w, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (bin[y * w + x]) { on++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  if (Math.sqrt(on) < 120) return null;
  const r = Math.round(Math.min(18, Math.max(4, Math.sqrt(on) * 0.015)));
  const band = edgeBand(bin, w, h, r);
  // Dải sàn dưới chân: theo bề ngang phần chân (6% hàng dưới của người).
  let y0 = h; for (let y = 0; y < h && y0 === h; y++) for (let x = x0; x <= x1; x++) if (bin[y * w + x]) { y0 = y; break; }
  const ph = y1 - y0 + 1;
  let fx0 = w, fx1 = -1;
  for (let y = Math.max(0, y1 - Math.round(ph * 0.06)); y <= y1; y++) for (let x = x0; x <= x1; x++) if (bin[y * w + x]) { if (x < fx0) fx0 = x; if (x > fx1) fx1 = x; }
  if (fx1 >= fx0 && y1 < h - 4) {
    const pad = Math.round((fx1 - fx0 + 1) * 0.35);
    for (let y = Math.max(0, y1 - Math.round(ph * 0.03)); y <= Math.min(h - 1, y1 + Math.round(ph * 0.04)); y++)
      for (let x = Math.max(0, fx0 - pad); x <= Math.min(w - 1, fx1 + pad); x++) band[y * w + x] = 255;
  }
  const keep = erode(bin, w, h, r);
  job.stage = 'Hoà mép và bóng chân bằng OpenAI';
  job.progress = null;
  const mask = await gray(band, w, h).png({ compressionLevel: 1 }).toBuffer();
  const prompt = `Blend the outline of the person naturally into this photo: match the scene's light, color and edge softness, remove any halo or cut-out look, and draw a soft natural contact shadow on the floor where the feet touch it${scene ? ` (${scene})` : ''}`;
  return cloudRegionEdit(job, { tool: 'harmonize', prompt } as AutoStep, v, mask, 'Hoà mép (OpenAI)', notes, keep);
}

/** Chủ thể trong ảnh kèm có bị khung ảnh cắt ngang ở mép nào không (dải matte
 *  dày dính sát mép, rộng ≥ 25% bề ngang / dọc của chủ thể). */
function cutEdges(m: Buffer, w: number, h: number, x0: number, x1: number, y0: number, y1: number) {
  const run = (n: number, at: (k: number) => number) => { let c = 0; for (let k = 0; k < n; k++) if (at(k) > 128) c++; return c; };
  const sw = x1 - x0 + 1, sh = y1 - y0 + 1;
  return {
    bottom: y1 >= h - 2 && run(w, (x) => m[(h - 1) * w + x]) >= sw * 0.25,
    left: x0 <= 1 && run(h, (y) => m[y * w]) >= sh * 0.25,
    right: x1 >= w - 2 && run(h, (y) => m[y * w + w - 1]) >= sh * 0.25,
  };
}

/** Khớp trung bình / độ lệch chuẩn từng kênh của chủ thể (rgb 3 kênh, trọng số a)
 *  theo vùng `box` của ảnh nền. Dời 70% về đích, kẹp để không biến màu da. */
function matchTone(rgb: Buffer, a: Buffer, base: Buffer, bw: number, box: number[]): void {
  // Khớp ĐỘ SÁNG (trung bình + độ tương phản) đầy đủ, còn MÀU chỉ nhích nhẹ về tông cảnh.
  // Bản cũ khớp riêng từng kênh R/G/B: màu trung bình của chủ thể do quần áo quyết định (áo
  // vàng), nên kênh xanh bị đẩy lên và tóc đen ám xanh (đo 2026-12-18).
  const [x0, y0, x1, y1] = box;
  const L = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
  let tL = 0, tQ = 0, tn = 0; const tC = [0, 0, 0];
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
    const i = (y * bw + x) * 3, l = L(base[i], base[i + 1], base[i + 2]);
    tL += l; tQ += l * l; tn++; for (let c = 0; c < 3; c++) tC[c] += base[i + c] - l;
  }
  let sL = 0, sQ = 0, sn = 0; const sC = [0, 0, 0];
  for (let p = 0, q = 0; p < a.length; p++, q += 3) if (a[p] > 200) {
    const l = L(rgb[q], rgb[q + 1], rgb[q + 2]);
    sL += l; sQ += l * l; sn++; for (let c = 0; c < 3; c++) sC[c] += rgb[q + c] - l;
  }
  if (!tn || sn < 50) return;
  const k = 0.7, tm = tL / tn, sm = sL / sn;
  const ts = Math.sqrt(Math.max(1, tQ / tn - tm * tm)), ss = Math.sqrt(Math.max(1, sQ / sn - sm * sm));
  const g = 1 + (Math.min(1.2, Math.max(0.9, ts / ss)) - 1) * k;
  // Phơi sáng NHÂN (như chỉnh EV), không CỘNG: cộng một lượng cố định nâng đồ đen thành xám
  // (áo navy ghép vào lớp sáng thành xanh xám, đo 2026-12-18). Nhân giữ chỗ tối vẫn tối.
  const e = Math.min(1.4, Math.max(0.7, Math.pow(Math.max(1, tm) / Math.max(1, sm), k)));
  // Ám màu: 25% chênh lệch sắc trung bình, tối đa ±10 mỗi kênh — giảm dần ở vùng tối.
  const cast = [0, 1, 2].map((c) => Math.min(10, Math.max(-10, (tC[c] / tn - sC[c] / sn) * 0.25)));
  for (let q = 0; q < rgb.length; q += 3) {
    const l = L(rgb[q], rgb[q + 1], rgb[q + 2]);
    const d = Math.max(0, ((l - sm) * g + sm) * e) - l;
    const w = Math.min(1, l / 60);
    for (let c = 0; c < 3; c++) rgb[q + c] = Math.min(255, Math.max(0, Math.round(rgb[q + c] + d + cast[c] * w)));
  }
}

/** Hộp mờ tách trục (nhanh, O(n)) trên mảng float một kênh. */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    let acc = 0; const o = y * w;
    for (let x = -r; x <= r; x++) acc += src[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) { tmp[o + x] = acc / (2 * r + 1); acc += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)]; }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) { out[y * w + x] = acc / (2 * r + 1); acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]; }
  }
  return out;
}

/** Vật trong suốt / mờ NẰM TRONG chủ thể (túi ni-lông, ly nhựa cầm trên tay): BiRefNet
 *  cho alpha loãng nên cảnh MỚI lộ qua — đo 2026-12-18: túi trong tay bé lộ vệt đen của
 *  bếp phía sau. Pixel alpha loãng cách xa "bên ngoài" (nền nối ra mép khung, hoặc lỗ gần
 *  như trong suốt hẳn như khe giữa tay và người) thì làm đặc, giữ màu ảnh kèm. Viền tóc
 *  sát bên ngoài nên không bị đụng. */
function fillTranslucent(a: Buffer, w: number, h: number): void {
  // "Bên ngoài" = alpha < 128 nối được ra mép khung.
  const out = Buffer.alloc(w * h);
  const flood = (seeds: number[], mark: Buffer, val: number): number[] => {
    const q = seeds.slice();
    for (const p of q) mark[p] = val;
    for (let k = 0; k < q.length; k++) {
      const p = q[k], x = p % w;
      for (const n of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (n >= 0 && n < a.length && !mark[n] && a[n] < 128) { mark[n] = val; q.push(n); }
      }
    }
    return q;
  };
  const border: number[] = [];
  for (let p = 0; p < a.length; p++) {
    const x = p % w, y = (p / w) | 0;
    if (a[p] < 128 && (x === 0 || y === 0 || x === w - 1 || y === h - 1)) border.push(p);
  }
  flood(border, out, 255);
  // Lỗ kín bên trong: lớn (khe giữa tay và người, thấy nền) thì là nền thật → coi như bên
  // ngoài; nhỏ (< 0,5% diện tích chủ thể — giữa túi ni-lông BiRefNet cho alpha 0) thì lấp.
  let solid = 0;
  for (let p = 0; p < a.length; p++) if (a[p] >= 128) solid++;
  const seen = Buffer.alloc(w * h);
  for (let p = 0; p < a.length; p++) {
    if (out[p] || seen[p] || a[p] >= 128) continue;
    const comp = flood([p], seen, 1);
    if (comp.length >= solid * 0.005) for (const c of comp) out[c] = 255;
    else for (const c of comp) a[c] = 255;
  }
  // Alpha loãng còn lại mà xa bên ngoài (giữa vật trong suốt) → đặc; viền tóc sát bên ngoài giữ nguyên.
  const near = dilate(out, w, h, Math.max(4, Math.round(Math.min(w, h) * 0.012)));
  for (let p = 0; p < a.length; p++) if (!near[p] && a[p] < 250) a[p] = 255;
}

/** Khử quầng nền cũ ở viền: pixel có alpha < 250 lấy màu = trung bình có trọng số
 *  alpha của vùng lân cận (chỉ phần đặc góp màu), hai cỡ lân cận. */
function defringe(rgb: Buffer, a: Buffer, w: number, h: number): void {
  const n = w * h, wt = new Float32Array(n);
  for (let p = 0; p < n; p++) wt[p] = a[p] > 235 ? 1 : 0;
  const r1 = Math.max(2, Math.round(Math.min(w, h) * 0.006)), r2 = r1 * 4;
  const W1 = boxBlur(wt, w, h, r1), W2 = boxBlur(wt, w, h, r2);
  for (let c = 0; c < 3; c++) {
    const ch = new Float32Array(n);
    for (let p = 0; p < n; p++) ch[p] = rgb[p * 3 + c] * wt[p];
    const C1 = boxBlur(ch, w, h, r1), C2 = boxBlur(ch, w, h, r2);
    for (let p = 0; p < n; p++) {
      if (a[p] >= 250 || a[p] === 0) continue;
      const f = W1[p] > 0.02 ? C1[p] / W1[p] : W2[p] > 0.002 ? C2[p] / W2[p] : rgb[p * 3 + c];
      const t = a[p] / 255; // viền càng loãng càng lấy màu ước lượng
      rgb[p * 3 + c] = Math.round(f * (1 - t * 0.5) + rgb[p * 3 + c] * t * 0.5);
    }
  }
}

/** Đổi họ model trên CPU / GPU nhỏ → bảo engine nhả model cũ trước (như runTask). */
async function freeOnSwitch(job: Job, base: string, family: string): Promise<void> {
  const { device, gpu } = hardware();
  const js = jobs();
  if (FREE_ON_SWITCH.has(gpuTier(device, gpu?.vramMb ?? 0)) && js.lastFamily && js.lastFamily !== family) {
    job.stage = 'Giải phóng model của công cụ trước';
    await fetch(`${base}/free`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(15_000),
    }).catch(() => {});
  }
  js.lastFamily = family;
}

/** "Ánh sáng theo cảnh" cho chủ thể vừa ghép (IC-Light fbc). `v` = bản đã ghép,
 *  `bgV` = cảnh TRƯỚC khi ghép, `bin` = mask chủ thể (0/255, cỡ ảnh).
 *  Engine vẽ lại cả vùng chủ thể ở ~512 px; server chỉ lấy phần TẦN SỐ THẤP của
 *  thay đổi (ánh sáng, tông) cộng vào ảnh gốc — chi tiết (mặt, tóc) giữ nguyên từng
 *  nét. Không chạy được (thiếu gói, CPU) thì trả null. */
async function autoRelight(job: Job, getBase: GetBase, v: number, bgV: number, bin: Buffer, prompt: string, tag: string): Promise<VersionView | null> {
  if (!toolState('relight').ready) return null;
  const { ver, file } = await versionOf(job.doc, v);
  const { ver: bver, file: bfile } = await versionOf(job.doc, bgV);
  if (bver.w !== ver.w || bver.h !== ver.h) return null;
  const W = ver.w, H = ver.h;
  let x0 = W, y0 = H, x1 = -1, y1 = -1, on = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (bin[y * W + x]) { on++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0 || Math.sqrt(on) < 48) return null;
  job.stage = 'Chuẩn bị ánh sáng theo cảnh';
  job.progress = null;
  // Vùng cắt: bbox chủ thể nới 25% (IC-Light cần thấy nền quanh để đoán hướng sáng), gần vuông tối đa 2:1.
  let px = Math.round((x1 - x0 + 1) * 0.25), py = Math.round((y1 - y0 + 1) * 0.25);
  let cx0 = Math.max(0, x0 - px), cx1 = Math.min(W, x1 + 1 + px), cy0 = Math.max(0, y0 - py), cy1 = Math.min(H, y1 + 1 + py);
  if (cx1 - cx0 > (cy1 - cy0) * 2) { const add = Math.ceil(((cx1 - cx0) / 2 - (cy1 - cy0)) / 2); cy0 = Math.max(0, cy0 - add); cy1 = Math.min(H, cy1 + add); }
  else if (cy1 - cy0 > (cx1 - cx0) * 2) { const add = Math.ceil(((cy1 - cy0) / 2 - (cx1 - cx0)) / 2); cx0 = Math.max(0, cx0 - add); cx1 = Math.min(W, cx1 + add); }
  const cw = cx1 - cx0, ch = cy1 - cy0;
  const region = { left: cx0, top: cy0, width: cw, height: ch };
  const { device, gpu } = hardware();
  const target = gpuTier(device, gpu?.vramMb ?? 0) === 'big' ? 768 : 512;
  const k = Math.sqrt((target * target) / (cw * ch));
  const nw = Math.max(64, Math.round(cw * k / 8) * 8), nh = Math.max(64, Math.round(ch * k / 8) * 8);

  const comp = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract(region).raw().toBuffer();
  const bgc = await sharp(bfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract(region).raw().toBuffer();
  const aMask = await gray(bin, W, H).extract(region).blur(1.2).toColourspace('b-w').raw().toBuffer();
  const fg = Buffer.alloc(comp.length);
  for (let p = 0, q = 0; p < aMask.length; p++, q += 3) {
    const t = aMask[p] / 255;
    for (let c = 0; c < 3; c++) fg[q + c] = Math.round(comp[q + c] * t + 127 * (1 - t));
  }
  const small = async (raw: Buffer) => sharp(raw, { raw: { width: cw, height: ch, channels: 3 } }).resize(nw, nh, { fit: 'fill', kernel: 'lanczos3' }).png({ compressionLevel: 1 }).toBuffer();
  const base = await getBase();
  await freeOnSwitch(job, base, 'iclight');
  const [fgName, bgName] = await Promise.all([upload(base, await small(fg), `${tag}-fg.png`), upload(base, await small(bgc), `${tag}-bg.png`)]);
  const out = await runGraphSafe(job, base, buildGraph({
    tool: 'relight', image: fgName, image2: bgName, prompt, options: {}, device, vramMb: gpu?.vramMb ?? 0, hasEditPack: false,
  }));

  job.stage = 'Áp ánh sáng, giữ chi tiết gốc';
  // Chuyển chi tiết: kết quả = gốc + (mờ(relight) − mờ(gốc)). σ ứng với ~6 px ở cỡ
  // làm việc: đủ thấp để chỉ mang ánh sáng / tông, không mang nét mặt model vẽ lại.
  const sigma = Math.max(2, 6 * (cw / nw));
  const relit = await sharp(out).removeAlpha().resize(cw, ch, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  const blur = (raw: Buffer) => sharp(raw, { raw: { width: cw, height: ch, channels: 3 } }).blur(sigma).raw().toBuffer();
  const [lowR, lowO] = await Promise.all([blur(relit), blur(comp)]);
  // Chỉ trong chủ thể (mask hơi co để mép không ăn màu nền xám của ảnh điều kiện).
  const inner = await gray(erode(bin, W, H, Math.max(1, Math.round(sigma * 0.5))), W, H).extract(region).blur(Math.max(1, sigma * 0.5)).toColourspace('b-w').raw().toBuffer();
  // CHỈ lấy sáng / tối theo hướng đèn: tỉ lệ độ sáng mờ(relight) / mờ(gốc), chuẩn hoá để
  // trung bình trong chủ thể = 1 (độ sáng chung đã do matchTone lo), kẹp 0,7–1,3, nhân
  // đều 3 kênh → giữ nguyên MÀU. Hai cách trước (cộng hiệu RGB mờ; hiệu trừ trung bình)
  // đều đổi màu da: nhợt / xám xanh (đo 2026-12-18).
  const lum = (b: Buffer, q: number) => 0.299 * b[q] + 0.587 * b[q + 1] + 0.114 * b[q + 2];
  const logR = new Float32Array(inner.length);
  let sw = 0, sl = 0;
  for (let p = 0, q = 0; p < inner.length; p++, q += 3) {
    logR[p] = Math.log((lum(lowR, q) + 8) / (lum(lowO, q) + 8));
    if (inner[p] > 200) { sw++; sl += logR[p]; }
  }
  const mean = sw ? sl / sw : 0;
  const res = Buffer.from(comp);
  for (let p = 0, q = 0; p < inner.length; p++, q += 3) {
    const t = inner[p] / 255;
    if (!t) continue;
    const r = Math.exp(Math.min(Math.log(1.3), Math.max(Math.log(0.7), logR[p] - mean)) * t);
    for (let c = 0; c < 3; c++) res[q + c] = Math.min(255, Math.max(0, Math.round(comp[q + c] * r)));
  }
  let full = sharp(await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha()
    .composite([{ input: await rawPng(res, cw, ch, 3), left: cx0, top: cy0 }]).png({ compressionLevel: 1 }).toBuffer());
  if (ver.alpha) {
    const alpha = await sharp(file, { limitInputPixels: MAX_PIXELS }).extractChannel('alpha').toColourspace('b-w').raw().toBuffer();
    full = full.joinChannel(alpha, { raw: { width: W, height: H, channels: 1 } });
  }
  return addVersion(job.doc, full, 'Ánh sáng theo cảnh (IC-Light)');
}

// ── Đổi tư thế người ghép (hướng A trên máy / hướng C qua OpenAI) ─────────────

/** Khung xương OpenPose 18 điểm, người ĐỨNG thẳng nhìn thẳng, tay buông — vẽ theo màu chuẩn
 *  của bộ vẽ OpenPose (controlnet_aux) vì ControlNet học trên đúng bảng màu đó. Toạ độ
 *  0..1 trên khung `w`×`h` dọc. Trẻ em (`child`): đầu to, chân ngắn hơn. */
const poseRatios = (child: boolean) => child
  ? { head: 0.19, neck: 0.29, sh: 0.31, el: 0.44, wr: 0.56, hip: 0.59, kn: 0.76, an: 0.92, shw: 0.115, hw: 0.06 }
  : { head: 0.13, neck: 0.20, sh: 0.21, el: 0.35, wr: 0.48, hip: 0.50, kn: 0.70, an: 0.90, shw: 0.11, hw: 0.055 };

const CLOTH_RGB: [RegExp, [number, number, number]][] = [
  [/\bnavy\b/, [30, 40, 85]], [/\b(white|ivory)\b/, [238, 238, 234]], [/\bblack\b/, [28, 28, 30]], [/\b(grey|gray|silver)\b/, [128, 128, 130]],
  [/\bcharcoal\b/, [62, 64, 68]], [/\b(red|scarlet)\b/, [200, 35, 40]], [/\b(maroon|burgundy|wine)\b/, [110, 25, 40]],
  [/\borange\b/, [235, 125, 35]], [/\b(coral|salmon)\b/, [240, 120, 100]], [/\bpeach\b/, [245, 185, 150]],
  [/\b(gold|golden|mustard)\b/, [215, 165, 40]], [/\byellow\b/, [245, 205, 40]], [/\b(olive|army green)\b/, [100, 105, 50]],
  [/\b(mint|mint green)\b/, [165, 225, 190]], [/\b(teal|turquoise)\b/, [30, 150, 150]], [/\bcyan\b/, [60, 190, 215]],
  [/\bgreen\b/, [55, 140, 70]], [/\b(sky blue)\b/, [130, 180, 230]], [/\b(denim|jeans)\b/, [70, 95, 140]], [/\bblue\b/, [40, 90, 185]],
  [/\b(lavender|lilac)\b/, [190, 165, 220]], [/\b(purple|violet)\b/, [120, 70, 160]], [/\b(magenta|fuchsia|hot pink)\b/, [210, 40, 140]],
  [/\bpink\b/, [235, 140, 175]], [/\b(brown|chocolate)\b/, [110, 70, 45]], [/\b(tan|camel)\b/, [190, 150, 105]],
  [/\b(beige|cream|khaki)\b/, [215, 200, 165]],
];
/** Màu ĐẦU TIÊN nhắc tới trong mô tả món đồ (vd "white shorts, barefoot" → trắng); null nếu không có.
 *  Nhận mã #rrggbb và từ bổ nghĩa ngay trước tên màu: dark / deep → tối hơn; light / pale / pastel /
 *  baby → pha trắng. Món có HOẠ TIẾT (kẻ sọc, ca rô, hoa…) trả null: tô một màu sẽ xoá hoạ tiết. */
function clothRgb(text?: string): [number, number, number] | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/\b(striped|stripes|plaid|checked|checkered|floral|polka|patterned|print(ed)?|camo|camouflage|tie-dye)\b/.test(t)) return null;
  const hex = /#([0-9a-f]{6})\b/.exec(t);
  let best: [number, number, number] | null = null, at = Infinity;
  if (hex) { at = hex.index; best = [0, 2, 4].map((o) => parseInt(hex[1].slice(o, o + 2), 16)) as [number, number, number]; }
  for (const [re, rgb] of CLOTH_RGB) { const m = re.exec(t); if (m && m.index < at) { at = m.index; best = rgb; } }
  if (!best || hex?.index === at) return best;
  const mod = /\b(dark|deep|light|pale|pastel|baby)[\s-]+$/.exec(t.slice(Math.max(0, at - 12), at))?.[1];
  if (mod === 'dark' || mod === 'deep') return best.map((c) => Math.round(c * 0.55)) as [number, number, number];
  if (mod) return best.map((c) => Math.round(c + (245 - c) * 0.5)) as [number, number, number];
  return best;
}

/** Tô lại màu ÁO / QUẦN người vừa vẽ theo mô tả: SD 1.5 không giữ được hai màu khác nhau cho áo
 *  và quần (màu áo lan xuống quần, đo 2026-12-21). Vùng lấy từ khung xương; chỉ đổi điểm ảnh VẢI,
 *  giữ sáng tối của nếp vải. Phông: theo `matte` tách người (không có thì đoán theo màu hai mép
 *  dòng). Da / vải: so SẮC ĐỘ (tỉ lệ R:G:B) với hai mẫu — da ở cẳng tay, vải ở chỗ chắc chắn là
 *  vải (giữa thân áo; ngay dưới hông) — điểm gần mẫu nào thì thuộc mẫu đó. Một khoảng màu da
 *  chung không dùng được: vải be / kaki / vàng nhạt trùng sắc độ da (đo 2026-12-21: áo be bị coi
 *  là da; tô riêng giữa thân thì ra một mảng chữ nhật). Hai mẫu quá giống nhau → không tô món đó. */
function recolorWear(rgb: Buffer, w: number, h: number, child: boolean, top?: string, bottom?: string, matte?: Buffer, unsure?: string[], garment?: { 'áo'?: Buffer | null; 'quần'?: Buffer | null }): string[] {
  const k = poseRatios(child), done: string[] = [];
  const L = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
  const dist = (i: number, c: number[]) => Math.abs(rgb[i] - c[0]) + Math.abs(rgb[i + 1] - c[1]) + Math.abs(rgb[i + 2] - c[2]);
  const chromaOf = (r: number, g: number, b: number) => { const t = Math.max(1, r + g + b); return [r / t, g / t, b / t]; };
  const cdist = (i: number, c: number[]) => { const q = chromaOf(rgb[i], rgb[i + 1], rgb[i + 2]); return Math.abs(q[0] - c[0]) + Math.abs(q[1] - c[1]) + Math.abs(q[2] - c[2]); };
  const skinRange = (i: number) => {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
    const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
    return cb >= 77 && cb <= 127 && cr >= 137 && cr <= 173 && r > g;
  };
  // Phông của điểm (x, y): matte nếu có, không thì gần màu hai mép dòng đó.
  const isBg = (i: number, x: number, y: number) => {
    if (matte) return matte[y * w + x] < 128;
    const a = (y * w + 2) * 3, b = (y * w + w - 3) * 3;
    return dist(i, [rgb[a], rgb[a + 1], rgb[a + 2]]) < 40 || dist(i, [rgb[b], rgb[b + 1], rgb[b + 2]]) < 40;
  };
  const median = (xs: number[][]) => xs.map((a) => a.sort((p, q) => p - q)[a.length >> 1]);
  // Mẫu DA: hai cẳng tay (khuỷu → cổ tay theo khung xương), trong khoảng màu da chung.
  const sk: number[][] = [[], [], []];
  for (const side of [-1, 1]) {
    const cx = 0.5 + side * (k.shw + 0.035);
    for (let y = Math.round(k.el * h); y < Math.round(k.wr * h); y += 2) for (let x = Math.round((cx - 0.02) * w); x < Math.round((cx + 0.02) * w); x += 2) {
      const i = (y * w + x) * 3; if (!skinRange(i) || isBg(i, x, y)) continue;
      for (let c = 0; c < 3; c++) sk[c].push(rgb[i + c]);
    }
  }
  const skinC = sk[0].length >= 20 ? (() => { const m = median(sk); return chromaOf(m[0], m[1], m[2]); })() : null;
  const shortish = /\b(shorts|skirt|dress)\b/i.test(bottom ?? '');
  // Vùng món đồ (x0, y0, x1, y1) + các ô CHẮC CHẮN là vải để lấy mẫu màu vải (x0, y0, x1, y1).
  const jobs: { rgbT: [number, number, number] | null; box: [number, number, number, number]; seeds: [number, number, number, number][]; name: string; core: [number, number, number, number] }[] = [
    // Áo từ sát cổ (vai áo SD vẽ cao hơn điểm vai khung xương; bắt đầu ở vai thì còn một dải vàng
    // nhạt ngang vai, đo 2026-12-21).
    { rgbT: clothRgb(top), box: [0.5 - k.shw - 0.09, k.neck - 0.015, 0.5 + k.shw + 0.09, k.hip + 0.02],
      seeds: [[0.5 - k.shw * 0.6, k.sh + 0.05, 0.5 + k.shw * 0.6, k.hip - 0.03]], name: 'áo',
      core: [0.5 - k.shw * 0.95, k.sh + 0.02, 0.5 + k.shw * 0.95, k.hip - 0.02] },
    { rgbT: clothRgb(bottom), box: [0.5 - k.hw - 0.11, k.hip + 0.01, 0.5 + k.hw + 0.11, shortish ? k.kn : k.an - 0.03],
      seeds: [[0.5 - k.hw - 0.025, k.hip + 0.015, 0.5 - k.hw + 0.025, k.hip + 0.06], [0.5 + k.hw - 0.025, k.hip + 0.015, 0.5 + k.hw + 0.025, k.hip + 0.06]], name: 'quần',
      core: [0.5 - k.hw - 0.04, k.hip + 0.015, 0.5 + k.hw + 0.04, shortish ? k.hip + 0.07 : k.kn] },
  ];
  for (const j of jobs) {
    if (!j.rgbT) continue;
    const ch: number[][] = [[], [], []];
    for (const [sx0, sy0, sx1, sy1] of j.seeds) {
      for (let y = Math.round(sy0 * h); y < Math.round(sy1 * h); y += 2) for (let x = Math.round(sx0 * w); x < Math.round(sx1 * w); x += 2) {
        const i = (y * w + x) * 3; if (isBg(i, x, y)) continue;
        for (let c = 0; c < 3; c++) ch[c].push(rgb[i + c]);
      }
    }
    if (ch[0].length < 30) continue;
    const med = median(ch), medC = chromaOf(med[0], med[1], med[2]);
    // Đã gần đúng màu (vd áo navy SD vẽ đúng): để nguyên, khỏi làm phẳng màu vải.
    if (Math.abs(med[0] - j.rgbT[0]) + Math.abs(med[1] - j.rgbT[1]) + Math.abs(med[2] - j.rgbT[2]) < 90) continue;
    // Có vùng món đồ do SAM tìm theo TÊN ("shirt", "shorts"…): tô thẳng trong vùng đó (∩ khung món
    // đồ, ∩ người) — không cần tách da / vải theo màu, nên vải be / kaki / vàng nhạt cũng tô được.
    const gm = garment?.[j.name as 'áo' | 'quần'];
    if (gm && gm.length === w * h) {
      const X0 = Math.max(0, Math.round(j.box[0] * w)), X1 = Math.min(w, Math.round(j.box[2] * w));
      const Y0 = Math.max(0, Math.round(j.box[1] * h)), Y1 = Math.min(h, Math.round(j.box[3] * h));
      const lMed = L(med[0], med[1], med[2]);
      // SAM hay lấy thiếu một phần món đồ (đo 2026-12-21: chỉ nửa dưới quần short, còn dải be ở
      // cạp) → nới vùng ra các điểm LIỀN KỀ cùng màu vải gốc (gần trung vị màu trong vùng SAM), trong
      // khung món đồ. Da khác màu vải đủ xa nên không lan sang.
      const grown = Buffer.from(gm);
      // Quần: cho nới lên trên khung một đoạn (cạp quần SD vẽ cao hơn điểm hông khung xương; áo đã
      // tô xong trước đó nên khác màu, không lan sang).
      const GY0 = j.name === 'quần' ? Math.max(0, Math.round((k.hip - 0.06) * h)) : Y0;
      {
        const gs: number[][] = [[], [], []];
        for (let y = Y0; y < Y1; y += 2) for (let x = X0; x < X1; x += 2) if (gm[y * w + x] >= 128) { const i = (y * w + x) * 3; for (let c = 0; c < 3; c++) gs[c].push(rgb[i + c]); }
        if (gs[0].length >= 20) {
          const gMed = median(gs), q: number[] = [];
          for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) if (gm[y * w + x] >= 128) q.push(y * w + x);
          while (q.length) {
            const p = q.pop()!, x = p % w, y = (p / w) | 0;
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const nx = x + dx, ny = y + dy; if (nx < X0 || ny < GY0 || nx >= X1 || ny >= Y1) continue;
              const n = ny * w + nx; if (grown[n] >= 128) continue;
              const i = n * 3; if (isBg(i, nx, ny) || dist(i, gMed) >= 40) continue;
              grown[n] = 255; q.push(n);
            }
          }
        }
      }
      const px: number[] = []; let sum = 0;
      for (let y = GY0; y < Y1; y++) for (let x = X0; x < X1; x++) {
        if (grown[y * w + x] < 128) continue;
        const i = (y * w + x) * 3; if (isBg(i, x, y)) continue;
        if (L(rgb[i], rgb[i + 1], rgb[i + 2]) < lMed * 0.35) continue;
        px.push(i); sum += L(rgb[i], rgb[i + 1], rgb[i + 2]);
      }
      if (px.length >= (X1 - X0) * (Y1 - Y0) * 0.08) {
        const mean = sum / px.length, lt = L(...j.rgbT);
        for (const i of px) {
          const f = Math.min(1.35, Math.max(0.45, L(rgb[i], rgb[i + 1], rgb[i + 2]) / Math.max(1, mean)));
          for (let c = 0; c < 3; c++) rgb[i + c] = Math.min(255, Math.max(0, Math.round(j.rgbT[c] * (lt > 200 ? 0.6 + 0.4 * f : f))));
        }
        done.push(j.name);
        continue;
      }
    }
    // Vải trùng sắc độ da (be, kaki…): không tách được da / vải theo màu → không tô (tô sẽ loang).
    if (skinC && Math.abs(medC[0] - skinC[0]) + Math.abs(medC[1] - skinC[1]) + Math.abs(medC[2] - skinC[2]) < 0.06) { unsure?.push(j.name); continue; }
    const X0 = Math.max(0, Math.round(j.box[0] * w)), X1 = Math.min(w, Math.round(j.box[2] * w));
    const Y0 = Math.max(0, Math.round(j.box[1] * h)), Y1 = Math.min(h, Math.round(j.box[3] * h));
    const cloth: number[] = []; let sum = 0;
    const lMed = L(med[0], med[1], med[2]);
    const isSkinPx = (i: number) => (skinC ? skinRange(i) && cdist(i, skinC) < cdist(i, medC) : skinRange(i));
    // Các ô mẫu CHẮC CHẮN là vải: phân loại mà gán > 15% số điểm ở đó là da thì không đáng tin —
    // tô sẽ loang lổ (đo 2026-12-21: quần cát gần màu da tô thành mảng trắng / cát xen kẽ).
    {
      let tot = 0, bad = 0;
      // Xét cả THÂN món đồ (core), không chỉ ô mẫu: đo 2026-12-21 áo vàng nhạt loang ở HAI BÊN thân
      // trong khi ô mẫu giữa ngực vẫn đạt.
      for (const [sx0, sy0, sx1, sy1] of [...j.seeds, j.core]) for (let y = Math.round(sy0 * h); y < Math.round(sy1 * h); y++) for (let x = Math.round(sx0 * w); x < Math.round(sx1 * w); x++) {
        const i = (y * w + x) * 3; if (isBg(i, x, y)) continue;
        tot++; if (isSkinPx(i)) bad++;
      }
      if (!tot || bad / tot > 0.15) { unsure?.push(j.name); continue; }
    }
    for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) {
      const i = (y * w + x) * 3;
      if (isBg(i, x, y)) continue;
      if (isSkinPx(i)) continue;
      // Khác hẳn màu vải mà SÁNG hơn nhiều: đồ khác (vành mũ…) — nếp tối / hoạ tiết sẫm vẫn là vải.
      if (dist(i, med) > 110 && L(rgb[i], rgb[i + 1], rgb[i + 2]) > lMed + 25) continue;
      // Tối hẳn so với vải (tóc rủ xuống cổ, bóng nách): không tô.
      if (L(rgb[i], rgb[i + 1], rgb[i + 2]) < lMed * 0.35) continue;
      cloth.push(i); sum += L(rgb[i], rgb[i + 1], rgb[i + 2]);
    }
    if (cloth.length < (X1 - X0) * (Y1 - Y0) * 0.12) { unsure?.push(j.name); continue; }   // ít vải quá: không chắc là đúng món
    const mean = sum / cloth.length, lt = L(...j.rgbT);
    for (const i of cloth) {
      // Sáng tối tương đối của nếp vải (quanh 1) nhân vào màu đích; màu sáng (trắng) nén lại cho khỏi cháy.
      const f = Math.min(1.35, Math.max(0.45, L(rgb[i], rgb[i + 1], rgb[i + 2]) / Math.max(1, mean)));
      for (let c = 0; c < 3; c++) rgb[i + c] = Math.min(255, Math.max(0, Math.round(j.rgbT[c] * (lt > 200 ? 0.6 + 0.4 * f : f))));
    }
    done.push(j.name);
  }
  return done;
}

/** Khung DA trong khung mặt `box` (0..1) của ảnh `file`: bỏ các dòng / cột trên-dưới-hai bên gần
 *  như không có da (mũ, tóc, nền). null nếu không chắc (quá ít da / khung còn lại quá nhỏ). */
async function skinRows(file: string, W: number, H: number, box: [number, number, number, number]): Promise<[number, number, number, number] | null> {
  const left = Math.max(0, Math.round(box[0] * W)), top = Math.max(0, Math.round(box[1] * H));
  const width = Math.min(W - left, Math.round((box[2] - box[0]) * W)), height = Math.min(H - top, Math.round((box[3] - box[1]) * H));
  if (width < 16 || height < 16) return null;
  const { data } = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract({ left, top, width, height }).raw().toBuffer({ resolveWithObject: true });
  const row = new Float64Array(height), col = new Float64Array(width);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3, r = data[i], g = data[i + 1], b = data[i + 2];
    const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
    if (cb >= 77 && cb <= 127 && cr >= 137 && cr <= 173 && r > g) { row[y]++; col[x]++; }
  }
  const firstAt = (a: Float64Array, n: number, from: number, step: number, thr: number) => {
    for (let k = from; k >= 0 && k < a.length; k += step) if (a[k] / n >= thr) return k;
    return -1;
  };
  const y0 = firstAt(row, width, 0, 1, 0.3), y1 = firstAt(row, width, height - 1, -1, 0.3);
  const x0 = firstAt(col, height, 0, 1, 0.2), x1 = firstAt(col, height, width - 1, -1, 0.2);
  if (y0 < 0 || y1 - y0 < height * 0.4 || x1 - x0 < width * 0.4) return null;
  return [(left + x0) / W, (top + y0) / H, (left + x1 + 1) / W, (top + y1 + 1) / H];
}

/** Hai MẮT trong khung mặt (toạ độ ảnh), từ ảnh RGB thô `rgb` cỡ `W`×`H`: hai vùng tối nhất (làm
 *  mờ cỡ mắt) ở dải 15–60% chiều cao khung, cách nhau 20–58% bề ngang, gần ngang hàng. Trả về
 *  [trái, phải] theo x; null nếu không chắc (không đủ tối so với da quanh đó). */
function findEyes(rgb: Buffer, W: number, H: number, box: { x0: number; y0: number; x1: number; y1: number }): [[number, number], [number, number]] | null {
  const bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
  const X0 = Math.max(0, Math.round(box.x0 + bw * 0.05)), X1 = Math.min(W, Math.round(box.x1 - bw * 0.05));
  const Y0 = Math.max(0, Math.round(box.y0 + bh * 0.15)), Y1 = Math.min(H, Math.round(box.y0 + bh * 0.6));
  const w = X1 - X0, h = Y1 - Y0;
  if (w < 12 || h < 8) return null;
  // Ảnh tích phân của độ sáng → trung bình cửa sổ (2r+1)² nhanh.
  const I = new Float64Array((w + 1) * (h + 1));
  let total = 0;
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const i = ((Y0 + y) * W + X0 + x) * 3, l = 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
      row += l; total += l; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const mean = total / (w * h), r = Math.max(2, Math.round(bw * 0.04));
  const avg = (x: number, y: number) => {
    const a0 = Math.max(0, x - r), a1 = Math.min(w, x + r + 1), b0 = Math.max(0, y - r), b1 = Math.min(h, y + r + 1);
    return (I[b1 * (w + 1) + a1] - I[b0 * (w + 1) + a1] - I[b1 * (w + 1) + a0] + I[b0 * (w + 1) + a0]) / ((a1 - a0) * (b1 - b0));
  };
  // Ứng viên: các cực tiểu cục bộ của độ sáng trung bình (cách nhau ≥ 2r). Điểm = độ tối trừ nửa
  // độ TƯƠNG PHẢN quanh đó: mắt có tròng đen sát lòng trắng (tương phản cao), bóng tai / tóc mai tối
  // đều (đo 2026-12-21: bóng tai là chỗ tối nhất của mặt nghiêng). Chọn CẶP điểm thấp nhất.
  const lum = (x: number, y: number) => { const i = ((Y0 + y) * W + X0 + x) * 3; return 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2]; };
  const cands: { x: number; y: number; v: number; score: number }[] = [];
  for (let y = r; y < h - r; y += 2) for (let x = r; x < w - r; x += 2) {
    const v = avg(x, y);
    if (v > mean * 0.85) continue;
    let isMin = true;
    for (let dy = -2 * r; dy <= 2 * r && isMin; dy += r) for (let dx = -2 * r; dx <= 2 * r; dx += r) {
      if (!dx && !dy) continue;
      const xx = x + dx, yy = y + dy;
      if (xx < r || yy < r || xx >= w - r || yy >= h - r) continue;
      if (avg(xx, yy) < v) { isMin = false; break; }
    }
    if (!isMin) continue;
    let lo = 255, hi = 0;
    for (let yy = Math.max(0, y - 2 * r); yy < Math.min(h, y + 2 * r + 1); yy += 1) for (let xx = Math.max(0, x - 2 * r); xx < Math.min(w, x + 2 * r + 1); xx += 1) {
      const l = lum(xx, yy); if (l < lo) lo = l; if (l > hi) hi = l;
    }
    cands.push({ x, y, v, score: v - 0.5 * (hi - lo) });
  }
  cands.sort((p, q) => p.score - q.score);
  const top = cands.slice(0, 10);
  let best: [typeof top[0], typeof top[0]] | null = null, bestS = Infinity;
  for (let a = 0; a < top.length; a++) for (let b = a + 1; b < top.length; b++) {
    const A = top[a], B = top[b], dx = Math.abs(A.x - B.x);
    // Hai mắt cách nhau ~35–50% bề ngang khung da mặt; xa hơn 58% thường là bóng tai / tóc mai.
    if (dx < bw * 0.2 || dx > bw * 0.58 || Math.abs(A.y - B.y) > bh * 0.15) continue;
    if (A.score + B.score < bestS) { bestS = A.score + B.score; best = [A, B]; }
  }
  if (!best) return null;
  const a: [number, number] = [X0 + best[0].x, Y0 + best[0].y], b: [number, number] = [X0 + best[1].x, Y0 + best[1].y];
  return a[0] < b[0] ? [a, b] : [b, a];
}

function poseSkeleton(w: number, h: number, child: boolean, turn?: 'left' | 'right', pose?: 'stand' | 'wave' | 'arms-up', down?: boolean): Buffer {
  const k = poseRatios(child);
  // 0 mũi,1 cổ,2 vai P,3 khuỷu P,4 cổ tay P,5 vai T,6 khuỷu T,7 cổ tay T,8 hông P,9 gối P,10 cổ chân P,
  // 11 hông T,12 gối T,13 cổ chân T,14 mắt P,15 mắt T,16 tai P,17 tai T. "P" = bên phải NGƯỜI = bên trái ảnh.
  const P: [number, number][] = [
    [0.5, k.head], [0.5, k.neck], [0.5 - k.shw, k.sh], [0.5 - k.shw - 0.03, k.el], [0.5 - k.shw - 0.04, k.wr],
    [0.5 + k.shw, k.sh], [0.5 + k.shw + 0.03, k.el], [0.5 + k.shw + 0.04, k.wr], [0.5 - k.hw, k.hip], [0.5 - k.hw, k.kn],
    [0.5 - k.hw, k.an], [0.5 + k.hw, k.hip], [0.5 + k.hw, k.kn], [0.5 + k.hw, k.an], [0.48, k.head - 0.015], [0.52, k.head - 0.015],
    [0.46, k.head - 0.005], [0.54, k.head - 0.005],
  ];
  // Mặt ảnh kèm quay nghiêng 3/4 (đo 2026-12-21: mặt thật nghiêng dán lên đầu vẽ nhìn thẳng lộ rõ
  // là ghép) → XOAY đầu quanh trục dọc (không nghiêng / cúi — xem dưới): mũi + hai mắt dời về
  // phía quay, mắt xa thu sát mũi, tai phía quay bị che (bỏ điểm). Thân vẫn nhìn thẳng.
  // Tay: vẫy = tay phải NGƯỜI (bên trái ảnh) giơ lên cạnh đầu; giơ hai tay = cả hai chữ V.
  // Khuỷu đưa RA NGOÀI ngang vai, cẳng tay dựng lên, bàn tay xa đầu: đo 2026-12-21, khi tay sát
  // đầu (khuỷu chỉ lệch 0,07) SD vẽ thành tay chạm vành mũ chứ không phải vẫy.
  if (pose === 'wave' || pose === 'arms-up') { P[3] = [0.5 - k.shw - 0.13, k.sh + 0.01]; P[4] = [0.5 - k.shw - 0.15, k.sh - 0.13]; }
  if (pose === 'arms-up') { P[6] = [0.5 + k.shw + 0.13, k.sh + 0.01]; P[7] = [0.5 + k.shw + 0.15, k.sh - 0.13]; }
  // Đầu CÚI (mặt ảnh kèm nhìn xuống): hạ mũi + hai mắt về phía cổ, tai giữ nguyên nên cao hơn mắt —
  // như OpenPose thấy một đầu cúi nhìn từ trước. Chỉ dời theo chiều dọc: nghiêng đầu kiểu cũ từng ra
  // người quay lưng. Chữ "head bowed" trong câu vẽ không có tác dụng (đo 2026-12-22).
  if (down) {
    P[0] = [P[0][0], k.head + 0.022];
    P[14] = [P[14][0], k.head + 0.006]; P[15] = [P[15][0], k.head + 0.006];
  }
  let hide = -1;
  if (turn) {
    const s = turn === 'left' ? -1 : 1;
    P[0] = [0.5 + s * 0.025, P[0][1]];
    P[14] = [0.5 + s * 0.025 - 0.018, P[14][1]]; P[15] = [0.5 + s * 0.025 + 0.018, P[15][1]];
    hide = turn === 'left' ? 17 : 18;   // tai phía quay (số điểm 1-based)
  }
  // KHÔNG nghiêng đầu (hạ mũi / nâng tai) để khớp mặt cúi: thử 2026-12-18, model hiểu thành người
  // QUAY LƯNG và mặt thật bị dán lên gáy.
  const limbs = [[2, 3], [2, 6], [3, 4], [4, 5], [6, 7], [7, 8], [2, 9], [9, 10], [10, 11], [2, 12], [12, 13], [13, 14], [2, 1], [1, 15], [15, 17], [1, 16], [16, 18]];
  const col = [[255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0], [170, 255, 0], [85, 255, 0], [0, 255, 0], [0, 255, 85], [0, 255, 170], [0, 255, 255], [0, 170, 255], [0, 85, 255], [0, 0, 255], [85, 0, 255], [170, 0, 255], [255, 0, 255], [255, 0, 170], [255, 0, 85]];
  const sw = Math.max(3, Math.round(w / 128));
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#000"/>`;
  limbs.forEach(([a, b], i) => {
    if (a === hide || b === hide) return;
    const [x1, y1] = P[a - 1], [x2, y2] = P[b - 1];
    const [r, g, bl] = col[i].map((c) => Math.round(c * 0.6));
    svg += `<line x1="${x1 * w}" y1="${y1 * h}" x2="${x2 * w}" y2="${y2 * h}" stroke="rgb(${r},${g},${bl})" stroke-width="${sw * 2}" stroke-linecap="round"/>`;
  });
  P.forEach(([x, y], i) => { if (i + 1 === hide) return; svg += `<circle cx="${x * w}" cy="${y * h}" r="${sw}" fill="rgb(${col[i].join(',')})"/>`; });
  return Buffer.from(`${svg}</svg>`);
}

/** Người đứng TRƯỚC chỗ ghép, từ ảnh nhãn SAM (người thứ i có mức xám (i+1)*10): người có đáy
 *  (chân, hoặc mép ảnh nếu bị cắt) THẤP hơn `footY` = gần máy hơn → che người ghép. Xét TỪNG
 *  người: trước đây gộp mảng liền nên người hàng sau chạm vai hàng trước cũng bị tính là trước.
 *  Mask kết quả nở 1 px để mép che khỏi lộ viền người ghép. */
function frontPeople(lab: Buffer, w: number, h: number, footY: number): { mask: Uint8Array; front: number; total: number } {
  const bottom = new Int32Array(26).fill(-1), size = new Int32Array(26);
  for (let p = 0; p < lab.length; p++) {
    const k = Math.round(lab[p] / 10);
    if (k < 1 || k > 25) continue;
    size[k]++;
    const y = (p / w) | 0; if (y > bottom[k]) bottom[k] = y;
  }
  const isFront = new Uint8Array(26);
  let front = 0, total = 0;
  for (let k = 1; k <= 25; k++) {
    if (size[k] < w * h * 0.002) continue;
    total++;
    if (bottom[k] > footY) { isFront[k] = 1; front++; }
  }
  const out = new Uint8Array(w * h);
  for (let p = 0; p < lab.length; p++) { const k = Math.round(lab[p] / 10); if (k >= 1 && k <= 25 && isFront[k]) out[p] = 1; }
  const grown = new Uint8Array(out);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x; if (!out[p] && (out[p - 1] || out[p + 1] || out[p - w] || out[p + w])) grown[p] = 1; }
  return { mask: grown, front, total };
}

/** Từ ảnh nhãn (vật i có mức xám (i+1)*10): vật trùng nhiều nhất với khung `box` (nếu có —
 *  không trùng chút nào thì null: là mặt NGƯỜI KHÁC), không có khung thì vật có tâm gần (cx, cy). */
function labelNear(lab: Buffer, w: number, h: number, cx: number, cy: number, box: number[] | null): { x0: number; y0: number; x1: number; y1: number; mask: Buffer } | null {
  const n = new Int32Array(26), inBox = new Int32Array(26), sx = new Float64Array(26), sy = new Float64Array(26);
  for (let p = 0; p < lab.length; p++) {
    const k = Math.round(lab[p] / 10);
    if (k < 1 || k > 25) continue;
    const x = p % w, y = (p / w) | 0;
    n[k]++; sx[k] += x; sy[k] += y;
    if (box && x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) inBox[k]++;
  }
  let best = 0, score = -Infinity;
  for (let k = 1; k <= 25; k++) {
    if (n[k] < 30) continue;
    // Có khung: tỉ lệ phần nằm trong khung (mặt to tràn khung vẫn thắng mặt nhỏ ngoài khung).
    const sc = box ? inBox[k] / n[k] + inBox[k] / Math.max(1, (box[2] - box[0]) * (box[3] - box[1]))
      : -Math.hypot(sx[k] / n[k] - cx, sy[k] / n[k] - cy);
    if (box && !inBox[k]) continue;
    if (sc > score) { score = sc; best = k; }
  }
  if (!best) return null;
  const m = Buffer.alloc(w * h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let p = 0; p < lab.length; p++) if (Math.round(lab[p] / 10) === best) {
    m[p] = 255; const x = p % w, y = (p / w) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1, mask: m };
}

/** Mặt dựng từ một khung (khi SAM không ra): elip nội tiếp khung — mép mềm do bước dán làm. */
function ellipseBox(w: number, h: number, x0: number, y0: number, x1: number, y1: number): { x0: number; y0: number; x1: number; y1: number; mask: Buffer } {
  const bx0 = Math.max(0, Math.round(x0)), by0 = Math.max(0, Math.round(y0)), bx1 = Math.min(w - 1, Math.round(x1)), by1 = Math.min(h - 1, Math.round(y1));
  const m = Buffer.alloc(w * h), cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2, rx = Math.max(1, (bx1 - bx0) / 2), ry = Math.max(1, (by1 - by0) / 2);
  for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) m[y * w + x] = 255;
  return { x0: bx0, y0: by0, x1: bx1, y1: by1, mask: m };
}

/** Thu mask mặt (elip) về DA MẶT thật: bỏ vành mũ / quai mũ / nền lọt vào elip (đo 2026-12-21: mặt
 *  bé đội mũ vải kem, elip dán cả một mảng kem lên má người vẽ). Da = sắc độ (Cb, Cr) gần mẫu ở
 *  giữa-dưới mặt; mắt, lông mày, miệng không phải màu da nhưng nằm TRONG da → lấp lỗ (đóng hình
 *  học + lấp vùng không thông ra mép elip). Giữ mảng liền lớn nhất. Không chắc (da < 30% elip — elip cố ý ôm cả chóp mũ) → null. */
function faceSkinMask(rgb: Buffer, W: number, H: number, face: { x0: number; y0: number; x1: number; y1: number; mask: Buffer }): Buffer | null {
  const bx = face.x0, by = face.y0, w = face.x1 - face.x0 + 1, h = face.y1 - face.y0 + 1;
  if (w < 16 || h < 16) return null;
  const cb = new Float32Array(w * h), cr = new Float32Array(w * h), inE = new Uint8Array(w * h);
  let eN = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const g = (by + y) * W + bx + x, i = g * 3, r = rgb[i], gg = rgb[i + 1], b = rgb[i + 2];
    cb[y * w + x] = 128 - 0.1687 * r - 0.3313 * gg + 0.5 * b; cr[y * w + x] = 128 + 0.5 * r - 0.4187 * gg - 0.0813 * b;
    if (face.mask[g]) { inE[y * w + x] = 1; eN++; }
  }
  // Mẫu da: má + mũi (45–75% cao, 30–70% ngang) — tránh mắt, tóc mái, vành mũ.
  const sCb: number[] = [], sCr: number[] = [];
  for (let y = Math.round(h * 0.45); y < Math.round(h * 0.75); y++) for (let x = Math.round(w * 0.3); x < Math.round(w * 0.7); x++) { sCb.push(cb[y * w + x]); sCr.push(cr[y * w + x]); }
  if (sCb.length < 20) return null;
  const med = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1];
  const mCb = med(sCb), mCr = med(sCr);
  const skin = Buffer.alloc(w * h);
  // Môi: đỏ hơn da (Cr cao hơn), Cb gần da — vẫn là mặt (môi chạm mép elip thì lấp lỗ không cứu được).
  for (let p = 0; p < w * h; p++) {
    if (!inE[p]) continue;
    const dcb = cb[p] - mCb, dcr = cr[p] - mCr;
    if (Math.hypot(dcb, dcr) < 11 || (dcr > 0 && dcr < 32 && Math.abs(dcb) < 14)) skin[p] = 255;
  }
  // Đóng hình học (nối các mảng da bị mắt / miệng cắt), rồi lấp lỗ: điểm không-da không thông ra
  // ngoài elip qua điểm không-da khác là lỗ trong mặt (mắt, miệng) → giữ.
  const rc = Math.max(2, Math.round(w * 0.05));
  const closed = erode(dilate(skin, w, h, rc), w, h, rc);
  const out = Buffer.alloc(w * h), seen = new Uint8Array(w * h), q: number[] = [];
  for (let p = 0; p < w * h; p++) if (!inE[p] || !closed[p]) { const x = p % w, y = (p / w) | 0; if (!inE[p] || x === 0 || y === 0 || x === w - 1 || y === h - 1) { if (!seen[p]) { seen[p] = 1; q.push(p); } } }
  while (q.length) {
    const p = q.pop()!, x = p % w, y = (p / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx; if (seen[n] || (inE[n] && closed[n])) continue; seen[n] = 1; q.push(n);
    }
  }
  for (let p = 0; p < w * h; p++) if (inE[p] && !seen[p]) out[p] = 255;
  // Mở hình học nhẹ: bỏ sợi mỏng dính vào mặt (quai mũ, mép nền).
  const ro = Math.max(1, Math.round(w * 0.025));
  const opened = dilate(erode(out, w, h, ro), w, h, ro);
  for (let p = 0; p < w * h; p++) out[p] = out[p] && opened[p] ? 255 : 0;
  // Mảng liền lớn nhất.
  const lab = new Int32Array(w * h); let best = 0, bestN = 0, id = 0;
  for (let p = 0; p < w * h; p++) {
    if (!out[p] || lab[p]) continue;
    id++; let n = 0; const st = [p]; lab[p] = id;
    while (st.length) { const c = st.pop()!; n++; const x = c % w, y = (c / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const k = ny * w + nx; if (out[k] && !lab[k]) { lab[k] = id; st.push(k); } } }
    if (n > bestN) { bestN = n; best = id; }
  }
  if (bestN < eN * 0.3) return null;
  const full = Buffer.alloc(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (lab[y * w + x] === best) full[(by + y) * W + bx + x] = 255;
  return full;
}

/** Khung bao của mảng liền gần (cx, cy) nhất trong mask; null nếu mask rỗng. */
function boxNear(m: Buffer, w: number, h: number, cx: number, cy: number): { x0: number; y0: number; x1: number; y1: number; mask: Buffer } | null {
  const comp = componentNear(m, w, h, Math.round(cx), Math.round(cy));
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let p = 0; p < comp.length; p++) if (comp[p]) { const x = p % w, y = (p / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x0, y0, x1, y1, mask: comp };
}

/** Vẽ lại người trong ảnh kèm ở tư thế ĐỨNG trên nền xám, dán lại đúng khuôn mặt thật của
 *  họ, trả tài liệu mới dùng làm "ảnh kèm" cho bước ghép. Thân / quần áo do model vẽ theo
 *  `look` (A: SD 1.5 + ControlNet OpenPose trên máy) hoặc theo chính ảnh kèm (C: OpenAI —
 *  CHỈ khi người dùng tick cho phép; chỉ gửi phần ảnh kèm quanh người đó, ảnh đang sửa không
 *  rời máy). Mặt là pixel thật từ ảnh kèm — không vẽ lại. */
/** Bước VẼ trong vùng (xoá / vẽ lại vùng) bằng OpenAI khi người dùng tick ô OpenAI. Card 3 GB vẽ
 *  kém (2026-12-22, người dùng: "không được điểm nào làm tôi hài lòng": bỏ mũ ra mắt hoạt hình, xoá
 *  vùng lớn ra đồ vật lạ). Chỉ gửi một KHUNG quanh vùng (vùng + ngữ cảnh, đúng tỉ lệ cỡ OpenAI nhận),
 *  kèm mặt nạ; ảnh trả về chỉ được dán lại TRONG vùng (mép mềm) — phần còn lại giữ nguyên điểm ảnh gốc. */
async function cloudRegionEdit(job: Job, step: AutoStep, v: number, maskPng: Buffer, label: string, notes: string[], keep?: Buffer, face?: Buffer): Promise<VersionView> {
  const { ver, file } = await versionOf(job.doc, v);
  const W = ver.w, H = ver.h;
  const mk = await sharp(maskPng).toColourspace('b-w').resize(W, H, { fit: 'fill' }).raw().toBuffer();
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mk[y * W + x] > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) throw new Error('Vùng chọn trống.');
  // Khung gửi đi: vùng + ngữ cảnh (≥ 60% cạnh vùng, ≥ 35% cạnh ngắn ảnh), rồi nới cho đúng tỉ lệ cỡ ra.
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  let cw = Math.max(bw * 1.6, Math.min(W, H) * 0.35), ch = Math.max(bh * 1.6, Math.min(W, H) * 0.35);
  const ar = cw / ch;
  const [size, tw, th]: ['1024x1024' | '1536x1024' | '1024x1536', number, number] = ar > 1.25 ? ['1536x1024', 1536, 1024] : ar < 0.8 ? ['1024x1536', 1024, 1536] : ['1024x1024', 1024, 1024];
  if (cw / ch < tw / th) cw = ch * tw / th; else ch = cw * th / tw;
  if (cw > W) { ch *= W / cw; cw = W; }
  if (ch > H) { cw *= H / ch; ch = H; }
  cw = Math.max(16, Math.round(cw)); ch = Math.max(16, Math.round(ch));
  const cx = Math.min(Math.max(0, Math.round((x0 + x1) / 2 - cw / 2)), W - cw), cy = Math.min(Math.max(0, Math.round((y0 + y1) / 2 - ch / 2)), H - ch);
  const box = { left: cx, top: cy, width: cw, height: ch };
  const crop = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract(box).resize(tw, th, { fit: 'fill' }).png().toBuffer();
  // Mặt nạ OpenAI: trong suốt = được vẽ. Nới vài điểm để phủ kín viền vật.
  // Vẽ lại vùng (bỏ mũ…): nới rộng hơn để phủ cả BÓNG vật trên da / nền quanh đó — nới ít thì bóng vành
  // mũ cũ trên mặt còn lại thành vệt tối cắt ngang mặt ngay mép vùng (đo 2026-12-22).
  // Có mặt thật bị khoá (`face`): nới ÍT — bóng vật trên mặt do `liftFaceShadow` lo, nới rộng chỉ làm đổi
  // tai / khuyên tai / cổ quanh đó (đo 2026-12-22: khuyên tai bị vẽ thành kiểu khác).
  const grow = dilate(mk, W, H, Math.max(2, Math.round(Math.min(W, H) * (face ? 0.008 : step.tool === 'inpaint' ? 0.025 : 0.006))));
  if (face) {
    // Mặt SÁT vật che (~6% bề ngang mặt) KHÔNG khoá: ở đó là viền vật / bóng đậm lẫn vào chứ không phải nét
    // mặt — khoá thì còn một đường tối ngay mép vành mũ (đo bằng chạy lại khâu trộn 2026-12-22).
    let fx0 = W, fx1 = -1;
    for (let k = 0; k < face.length; k++) if (face[k]) { const x = k % W; if (x < fx0) fx0 = x; if (x > fx1) fx1 = x; }
    const rim = dilate(mk, W, H, Math.max(3, Math.round((fx1 - fx0 + 1) * 0.06)));
    for (let k = 0; k < face.length; k++) if (rim[k]) { if (face[k]) grow[k] = 255; face[k] = 0; }
    for (let k = 0; k < grow.length; k++) if (face[k]) grow[k] = 0;
  }
  // `keep`: điểm ảnh tuyệt đối không được vẽ lại (lõi người vừa ghép — mặt, quần áo).
  if (keep) for (let k = 0; k < grow.length; k++) if (keep[k]) grow[k] = 0;
  // toColourspace('b-w'): sharp đổi ảnh 1 kênh sang 3 kênh khi resize / blur — đọc theo 1 kênh thì mặt nạ
  // lệch hẳn (đo 2026-12-22: mũ vẫn còn, bé bị xoá chỉ mờ đi như bóng ma).
  const mc = await sharp(grow, { raw: { width: W, height: H, channels: 1 } }).extract(box).resize(tw, th, { fit: 'fill' }).toColourspace('b-w').raw().toBuffer();
  const rgba = Buffer.alloc(tw * th * 4);
  for (let k = 0; k < tw * th; k++) { rgba[k * 4 + 3] = mc[k] > 127 ? 0 : 255; }
  const omask = await sharp(rgba, { raw: { width: tw, height: th, channels: 4 } }).png().toBuffer();
  const desc = (step.prompt ?? '').trim();
  const prompt = step.tool === 'remove'
    ? `Remove ${step.target ? `the ${step.target}` : 'the object'} in the masked area completely. Fill that area with exactly what would naturally be behind it${desc ? ` (${desc})` : ''}, continuing the surrounding lines, textures and lighting. Do not add any person, animal or new object. Keep everything outside the masked area exactly the same. Photorealistic.`
    : `${desc || 'Repaint the masked area naturally'}.${step.target && step.tool === 'inpaint' ? ` Remove every part of the ${step.target}, including any strap or string.` : ''} Change only the masked area; keep every person's face, eyes, identity, apparent gender, age and expression exactly the same as in the photo, and keep their earrings, jewelry and other small details. Any hair that becomes visible must suit this same person (length and style plausible for them, not a different haircut that changes how they look). Same lighting and camera. Photorealistic, no cartoon or painting style.`;
  // Đo 2026-12-22 (trợ lý kiểm có ảnh cận cảnh): bỏ mũ bằng OpenAI biến bé gái đeo khuyên tai thành bé trai
  // tóc húi cua, mất khuyên tai, quai mũ còn dưới cằm — câu cũ chỉ dặn "giữ mặt".
  const facePrompt = face
    ? ' IMPORTANT: the part of the face that is already visible outside the masked area (eyes, nose, mouth, cheeks, chin) is the real person and stays untouched at exactly the same position and size. Inside the masked area draw only what was hidden (hair, forehead, ears, background) so that it connects naturally to that existing face. Do not draw another pair of eyes, a nose or a mouth inside the masked area, and do not move or resize the head.'
    : '';
  job.stage = 'Gửi vùng ảnh lên OpenAI để vẽ';
  const out = await imageEdit('', crop, prompt + facePrompt, size, omask, step.tool === 'inpaint');
  if (process.env.DEVBOX_IMAGE_DEBUG_DIR) {
    const t = `cloud-${Date.now()}`;
    await fs.writeFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${t}-in.png`), crop).catch(() => {});
    await fs.writeFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${t}-mask.png`), omask).catch(() => {});
    await fs.writeFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${t}-out.png`), out).catch(() => {});
  }
  // Dán lại chỉ trong vùng, mép mềm.
  const back = await sharp(out).removeAlpha().resize(cw, ch, { fit: 'fill' }).raw().toBuffer();
  const feather = Math.max(2, Math.round(Math.min(cw, ch) * (face ? 0.012 : step.tool === 'inpaint' ? 0.03 : 0.01)));
  const soft = await sharp(dilate(grow, W, H, feather), { raw: { width: W, height: H, channels: 1 } }).extract(box).blur(feather).toColourspace('b-w').raw().toBuffer();
  if (keep) for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (keep[(cy + y) * W + cx + x]) soft[y * cw + x] = 0;
  const base = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
  if (face) {
    // Có mặt thật: khâu trộn riêng (bản vẽ dán cả vùng ∪ mặt, rồi mặt thật đã chỉnh sáng đặt lên trên).
    const cut1 = (b: Buffer) => { const o = Buffer.alloc(cw * ch); for (let y = 0; y < ch; y++) b.copy(o, y * cw, (cy + y) * W + cx, (cy + y) * W + cx + cw); return o; };
    const origC = Buffer.alloc(cw * ch * 3);
    for (let y = 0; y < ch; y++) base.copy(origC, y * cw * 3, ((cy + y) * W + cx) * 3, ((cy + y) * W + cx + cw) * 3);
    const r = await _blendCloudFace(origC, back, cut1(grow), cut1(face), cw, ch, feather);
    for (let y = 0; y < ch; y++) r.rgb.copy(base, ((cy + y) * W + cx) * 3, y * cw * 3, (y + 1) * cw * 3);
    notes.push(r.ok
      ? `${label}: mặt thật giữ nguyên nét, chỉ lấy ánh sáng từ bản vẽ (khớp ${r.corr.toFixed(2)}; ${Math.round(r.aiShare * 100)}% mặt quá tối phải dùng nét vẽ)`
      : `${label}: giữ nguyên phần mặt thật đang nhìn thấy (bản vẽ lệch hình, khớp ${r.corr.toFixed(2)} — không chỉnh sáng)`);
    notes.push(`${label}: do OpenAI vẽ (đã gửi khung ${cw}×${ch} quanh vùng ra ngoài)`);
    return addVersion(job.doc, sharp(base, { raw: { width: W, height: H, channels: 3 } }), label);
  }
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const a = soft[y * cw + x] / 255;
    if (!a) continue;
    const q = ((cy + y) * W + cx + x) * 3, p = (y * cw + x) * 3;
    for (let c = 0; c < 3; c++) base[q + c] = Math.round(base[q + c] * (1 - a) + back[p + c] * a);
  }
  notes.push(`${label}: do OpenAI vẽ (đã gửi khung ${cw}×${ch} quanh vùng ra ngoài)`);
  return addVersion(job.doc, sharp(base, { raw: { width: W, height: H, channels: 3 } }), label);
}

/** Vẽ THÂN từ ĐẦU THẬT: cắt đầu (SAM "head" quanh khung mặt) đặt lên khung xám 1024×1536, khoá bằng mặt
 *  nạ, OpenAI vẽ phần còn lại; xong dán lại điểm ảnh đầu thật đè lên. `refCrop` = ảnh quanh người đó làm
 *  tham chiếu quần áo / vóc dáng. Ném lỗi khi không tìm được đầu hợp lệ. */
async function bodyFromRealHead(
  job: Job, getBase: GetBase, fRef: { doc: string; v: number }, rfile: string, rw: number, rh: number,
  face: { x0: number; y0: number; x1: number; y1: number }, refCrop: Buffer, child: boolean, poseWords: string, wearWords: string, tag: string,
): Promise<Buffer> {
  job.stage = 'Tìm đầu (mặt + tóc) của người cần ghép';
  const hr = await runTask(job, await getBase(), { tool: 'select', doc: fRef.doc, v: fRef.v, mask: null, prompt: '', options: { text: 'head', maxDetections: 10, threshold: 0.3, labels: true }, tag });
  const fw = face.x1 - face.x0 + 1, fh = face.y1 - face.y0 + 1, fcx = (face.x0 + face.x1) / 2, fcy = (face.y0 + face.y1) / 2;
  const head = hr.mask ? labelNear(hr.mask, rw, rh, fcx, fcy, [face.x0 - fw * 0.5, face.y0 - fh * 0.8, face.x1 + fw * 0.5, face.y1 + fh * 0.3]) : null;
  if (!head) throw new Error('không tìm thấy đầu');
  const hw = head.x1 - head.x0 + 1, hh = head.y1 - head.y0 + 1;
  // Đầu phải chứa tâm mặt và không quá bé / quá to so với khung mặt (to quá = SAM lấy cả người).
  if (fcx < head.x0 || fcx > head.x1 || fcy < head.y0 || fcy > head.y1) throw new Error('đầu tìm được không trùng khung mặt');
  if (hw * hh < fw * fh * 0.8 || hw > fw * 3.2 || hh > fh * 3.2) throw new Error('vùng đầu không hợp lệ');
  const dbg = process.env.DEVBOX_IMAGE_DEBUG_DIR;
  // Đầu → RGBA (viền mềm 1,2 px), co giãn về cỡ đích: trẻ nhỏ đầu ≈ 1/4,6 người, người lớn ≈ 1/7.
  const CW = 1024, CH = 1536, target = child ? 300 : 205;
  const k = Math.min(1.6, target / hh), nw = Math.max(8, Math.round(hw * k)), nh = Math.max(8, Math.round(hh * k));
  const region = { left: head.x0, top: head.y0, width: hw, height: hh };
  const rgb = await sharp(rfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract(region).resize(nw, nh, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  const al = await gray(head.mask, rw, rh).extract(region).blur(1.2).resize(nw, nh, { fit: 'fill' }).toColourspace('b-w').raw().toBuffer();
  const rgba = Buffer.alloc(nw * nh * 4);
  for (let p = 0, q = 0, o = 0; p < al.length; p++, q += 3, o += 4) { rgba[o] = rgb[q]; rgba[o + 1] = rgb[q + 1]; rgba[o + 2] = rgb[q + 2]; rgba[o + 3] = al[p]; }
  const headPng = await rawPng(rgba, nw, nh, 4);
  const left = Math.round((CW - nw) / 2), top = 64;
  const canvas = await sharp({ create: { width: CW, height: CH, channels: 3, background: '#d6d6d6' } }).composite([{ input: headPng, left, top }]).png().toBuffer();
  // Mặt nạ OpenAI: đục (giữ) ở LÕI đầu (co 3 px để mép tóc được hoà), trong suốt = vẽ.
  const core = erode(Buffer.from(al.map((x: number) => (x > 128 ? 255 : 0))), nw, nh, 3);
  const m = Buffer.alloc(CW * CH * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) if (core[y * nw + x]) m[((top + y) * CW + left + x) * 4 + 3] = 255;
  const omask = await sharp(m, { raw: { width: CW, height: CH, channels: 4 } }).png().toBuffer();
  job.stage = 'Gửi đầu thật + ảnh tham chiếu lên OpenAI để vẽ thân';
  const out = await imageEdit('', canvas,
    `The first image shows the real head of a person on a plain grey background. This head is locked: keep it exactly as it is — same position, same size, same face, hair, expression and head tilt; do not redraw, beautify or move it. Draw the rest of this same person below it: the neck, shoulders and the whole body down to the feet, ${poseWords}. The body must be in natural proportion to the head (${child ? 'a small child with toddler proportions — the head is about one quarter of the total height' : 'adult proportions'}), the neck and hair must connect seamlessly to the head, and the body must follow the direction the head is facing. Whole body visible with both feet inside the frame, plain light grey studio background, soft even light that matches the light on the head. The second image is a photo of the same person: copy the clothes, their colours and the body type from it. ${wearWords}. Photorealistic, same camera look as the head.`.trim(),
    '1024x1536', omask, false, [refCrop]);
  if (dbg) {
    await fs.writeFile(path.join(dbg, `${tag}-head-canvas.png`), canvas).catch(() => {});
    await fs.writeFile(path.join(dbg, `${tag}-head-out.png`), out).catch(() => {});
  }
  // Dán lại ĐẦU THẬT đè lên (OpenAI không giữ đúng từng điểm ảnh vùng khoá): viền mềm sẵn trong alpha.
  return sharp(await sharp(out).removeAlpha().resize(CW, CH, { fit: 'fill' }).png().toBuffer()).composite([{ input: headPng, left, top }]).png().toBuffer();
}

async function reposeRef(job: Job, getBase: GetBase, step: AutoStep, tag: string, notes: string[]): Promise<{ doc: string; v: number }> {
  const ref = job.ref!;
  // Mặt có thể lấy từ ẢNH KÈM KHÁC của cùng người (`faceRefNo`: ảnh rõ mặt / nhìn thẳng hơn ảnh lấy
  // dáng). rv / rfile dưới đây là ảnh lấy MẶT; ảnh lấy dáng chỉ cần cho đường OpenAI.
  const fRef = step.faceRefNo && job.refs[step.faceRefNo - 1] ? job.refs[step.faceRefNo - 1] : ref;
  const ownFace = fRef === ref || (fRef.doc === ref.doc && fRef.v === ref.v);
  if (!ownFace) notes.push(`Đổi tư thế: mặt lấy từ ảnh kèm ${step.faceRefNo} (rõ mặt hơn)`);
  const { ver: rv, file: rfile } = await versionOf(fRef.doc, fRef.v);
  const child = /\b(child|kid|boy|girl|toddler|baby|little)\b/i.test(step.look ?? '');
  // Trẻ: khung vẽ thấp hơn (2:3 → 3:4 bè ra) và nói rõ tuổi để SD không vẽ thành thiếu niên.
  const kidWords = child ? 'small child, toddler proportions, chubby cheeks, short legs, ' : '';

  // 1) Mặt thật trong ảnh kèm: SAM "face", lấy mảng gần khung mặt trợ lý chỉ (hoặc gần đỉnh người).
  job.stage = 'Tìm khuôn mặt trong ảnh kèm';
  job.progress = null;
  // Có khung mặt trợ lý chỉ → dùng elip trong khung, KHÔNG hỏi SAM: đo 2026-12-21, viền mặt SAM
  // lấy cả trán (bé vén tóc) nên dán đè lên tóc mái người vẽ, lộ viền + má tái; elip co 10% tự
  // nhiên hơn và đỡ ~60 s. Không có khung: SAM "face" trả MỌI mặt (ảnh nhãn) — lấy mặt gần điểm gợi ý.
  const fr = step.refFace ? { mask: null as Buffer | null }
    : await runTask(job, await getBase(), { tool: 'select', doc: fRef.doc, v: fRef.v, mask: null, prompt: '', options: { text: 'face', maxDetections: 10, threshold: 0.35, labels: true }, tag: `${tag}f` });
  const hint = step.refFace
    ? [(step.refFace[0] + step.refFace[2]) / 2 * rv.w, (step.refFace[1] + step.refFace[3]) / 2 * rv.h]
    : step.refPoint && ownFace ? [step.refPoint[0] * rv.w, Math.max(0, step.refPoint[1] - 0.2) * rv.h] : [rv.w / 2, rv.h * 0.3];
  let face = fr.mask ? labelNear(fr.mask, rv.w, rv.h, hint[0], hint[1],
    step.refFace ? [step.refFace[0] * rv.w, step.refFace[1] * rv.h, step.refFace[2] * rv.w, step.refFace[3] * rv.h] : null) : null;
  if (face) notes.push('Đổi tư thế: mặt thật lấy theo viền mặt SAM tìm được');
  else if (step.refFace) {
    // Khung trợ lý đọc từ lưới, co
    // lại 10% mỗi bên (khung trợ lý thường rộng ra tóc / nền).
    let [a0, b0, a1, b1] = step.refFace;
    // Thu khung về vùng DA mặt: khung trợ lý hay ôm cả chóp mũ / tóc (đo 2026-12-21: 30% trên
    // khung là mũ vải kem → elip dán một mảng kem lên trán, mặt trông nhạt).
    const sb = await skinRows(rfile, rv.w, rv.h, [a0, b0, a1, b1]).catch(() => null);
    if (sb) { [a0, b0, a1, b1] = sb; notes.push('Đổi tư thế: khung mặt thu về vùng da (bỏ mũ / tóc)'); }
    const dx = (a1 - a0) * (sb ? 0.06 : 0.1), dy = (b1 - b0) * (sb ? 0.03 : 0.06);
    face = ellipseBox(rv.w, rv.h, (a0 + dx) * rv.w, (b0 + dy) * rv.h, (a1 - dx) * rv.w, (b1 - dy) * rv.h);
    notes.push('Đổi tư thế: mặt thật lấy theo khung trợ lý chỉ');
    // Elip trong khung đã thu thì hẹp dần ở trên → mặt dưới vành mũ mất mắt; elip rộng thì lẫn
    // vành mũ kem (đo 2026-12-21). Elip cao tới đỉnh khung trợ lý ∩ DA MẶT (giữ mắt, môi; bỏ mũ,
    // nền). Không chắc → giữ elip cũ. Khung (cỡ, tâm) giữ như cũ.
    const tall = ellipseBox(rv.w, rv.h, face.x0, step.refFace[1] * rv.h, face.x1, face.y1);
    const rRgb = await sharp(rfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
    const sk = faceSkinMask(rRgb, rv.w, rv.h, tall);
    if (sk) { face = { ...face, mask: sk }; notes.push('Đổi tư thế: mặt thật cắt theo vùng da (bỏ vành mũ / nền)'); }
  }
  if (!face) throw new Error('Không tìm thấy khuôn mặt của người cần ghép trong ảnh kèm — thử ảnh rõ mặt hơn.');

  // 2) Vẽ người đứng.
  let body: Buffer;
  if (job.cloud) {
    job.stage = 'Gửi ảnh người cần ghép lên OpenAI để vẽ dáng đứng';
    // Chỉ phần quanh người đó (khung mặt nới rộng xuống dưới), không gửi nguyên ảnh kèm.
    const fw = face.x1 - face.x0 + 1, fh = face.y1 - face.y0 + 1;
    const cx0 = Math.max(0, Math.round(face.x0 - fw * 2.2)), cx1 = Math.min(rv.w, Math.round(face.x1 + fw * 2.2));
    const cy0 = Math.max(0, Math.round(face.y0 - fh * 0.8)), cy1 = Math.min(rv.h, Math.round(face.y1 + fh * 7));
    // Mặt lấy từ ảnh khác → không biết khung người trong ảnh lấy dáng: gửi cả ảnh lấy dáng.
    const crop = ownFace
      ? await sharp(rfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract({ left: cx0, top: cy0, width: cx1 - cx0, height: cy1 - cy0 }).png().toBuffer()
      : await sharp((await versionOf(ref.doc, ref.v)).file, { limitInputPixels: MAX_PIXELS }).removeAlpha().png().toBuffer();
    const poseWords = step.poseText ? `in this pose: ${step.poseText}` : `standing upright on both feet, ${step.pose === 'wave' ? 'waving one hand' : step.pose === 'arms-up' ? 'both arms raised up happily' : 'arms relaxed at the sides'}`;
    const wearWords = `${step.look ?? ''}${step.wearTop ? `. Top: ${step.wearTop}` : ''}${step.wearBottom ? `. Bottom: ${step.wearBottom}` : ''}`;
    // GIỮ NHẬN DẠNG: đầu thật (mặt + tóc) đặt sẵn lên khung trống và KHOÁ, OpenAI chỉ vẽ cổ / thân / tay
    // chân bên dưới — mặt trong kết quả là điểm ảnh thật. Cách cũ (OpenAI vẽ lại cả người) ra mặt "giống
    // giống" chứ không phải người đó (người dùng chê 2026-12-22). Không tìm được đầu → lùi về cách cũ.
    const locked = await bodyFromRealHead(job, getBase, fRef, rfile, rv.w, rv.h, face, crop, child, poseWords, wearWords, `${tag}h`).catch((e: Error) => {
      if (e.message === '__cancelled') throw e;
      notes.push(`Đổi tư thế: không khoá được đầu thật (${e.message}) — OpenAI vẽ lại cả người`);
      return null;
    });
    if (locked) {
      body = locked;
      notes.push('Đổi tư thế: ĐẦU THẬT (mặt, tóc) giữ nguyên điểm ảnh — OpenAI chỉ vẽ thân bên dưới (đã gửi đầu + phần ảnh kèm quanh người đó ra ngoài)');
    } else {
      body = await imageEdit('', crop,
        `Full-body photo of this exact same person ${poseWords}, face towards the camera, whole body visible from head to feet, on a plain light grey studio background, soft even light. Keep the same face, hair, age, body type and the same clothes and colours. ${wearWords}`.trim());
      notes.push('Đổi tư thế: dáng đứng do OpenAI vẽ (đã gửi phần ảnh kèm quanh người đó ra ngoài)');
    }
  } else {
    const { device, gpu } = hardware();
    const [w, h] = gpuTier(device, gpu?.vramMb ?? 0) === 'big' ? (child ? [720, 960] : [640, 960]) : (child ? [576, 768] : [512, 768]);
    const base = await getBase();
    await freeOnSwitch(job, base, 'repose');
    const poseName = await upload(base, await sharp(poseSkeleton(w, h, child, step.faceTurn, step.pose, step.faceDown)).png().toBuffer(), `${tag}-pose.png`);
    job.stage = 'Vẽ người theo tư thế đứng';
    body = await runGraphSafe(job, base, buildGraph({
      tool: 'repose', image: poseName,
      // "bucket hat" → SD vẽ thêm cái XÔ cạnh chân, bước tách người ghép luôn (đo 2026-12-21).
      // Nền không ghi màu: "light grey studio background" làm áo vàng thành áo xám 2/5 lượt.
      // Áo / quần mỗi món một cụm trọng số riêng (gộp trong "look" thì SD tráo màu giữa các món;
      // thử vẽ theo VÙNG bằng ConditioningSetArea 2026-12-21: vẽ cả em bé tí hon trong vùng chân,
      // áp muộn thì không đổi được màu → bỏ).
      prompt: `(${(step.look ?? 'a person').replace(/[()]/g, ' ').replace(/\bbucket hats?\b/gi, 'sun hat')}:1.1), ${step.wearTop ? `(wearing ${step.wearTop}:1.3), ` : ''}${step.wearBottom ? `(${step.wearBottom}:1.15), ` : ''}${kidWords}full body photo, standing upright, front view, ${step.faceTurn ? `(head turned slightly to the ${step.faceTurn}, three-quarter view of the face:1.15), ` : 'facing the camera, '}${step.pose === 'wave' ? '(waving hello with one open palm raised beside the head:1.2), other arm relaxed' : step.pose === 'arms-up' ? 'both arms raised up happily' : 'arms relaxed at sides'}, empty hands, (plain empty seamless studio backdrop:1.2), soft even light, realistic photo, sharp focus`,
      options: { size: [w, h] }, device, vramMb: gpu?.vramMb ?? 0, hasEditPack: false,
    }));
    notes.push('Đổi tư thế: dáng đứng + quần áo do SD 1.5 vẽ lại theo mô tả (có thể khác đồ thật), mặt là ảnh thật');
  }

  // 3) Mặt trong ảnh vừa vẽ → thay bằng mặt thật.
  const dbg = process.env.DEVBOX_IMAGE_DEBUG_DIR;
  if (dbg) await sharp(body).png().toFile(path.join(dbg, `${tag}-body.png`)).catch(() => {});
  let gdoc = await createDoc(await sharp(body).removeAlpha().png().toBuffer(), 'dang-dung.png', '');
  if (!job.cloud && (step.wearTop || step.wearBottom)) {
    // Tô lại màu áo / quần theo mô tả, trong matte tách người (BiRefNet, ~15 s).
    job.stage = 'Tách người vừa vẽ để tô lại màu quần áo';
    const bm = await subjectMatte(job, getBase, gdoc.id, 0, `${tag}w`).catch(() => null);
    const { data, info } = await sharp(body).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (dbg && bm) await gray(bm, info.width, info.height).png().toFile(path.join(dbg, `${tag}-body-matte.png`)).catch(() => {});
    const unsure: string[] = [];
    // Vùng áo / quần theo TÊN (SAM), để tô cả vải trùng màu da. Chỉ món cần đổi màu (có màu trong
    // mô tả); mỗi món một lượt chọn.
    const garment: { 'áo'?: Buffer | null; 'quần'?: Buffer | null } = {};
    if (bm && toolState('select').ready) {
      const nounTop = (step.wearTop ?? '').match(/\b(t-shirt|polo shirt|shirt|blouse|dress|jacket|sweater|hoodie|top)\b/i)?.[1] ?? 'shirt';
      const nounBot = (step.wearBottom ?? '').match(/\b(shorts|jeans|trousers|pants|skirt|leggings)\b/i)?.[1] ?? 'pants';
      for (const [name, desc, noun] of [['áo', step.wearTop, nounTop], ['quần', step.wearBottom, nounBot]] as const) {
        if (!desc || !clothRgb(desc)) continue;
        job.stage = `Tìm ${name} trên người vừa vẽ`;
        const r = await runTask(job, await getBase(), { tool: 'select', doc: gdoc.id, v: 0, mask: null, prompt: '', options: { text: noun, maxDetections: 1, threshold: 0.3 }, tag: `${tag}g${name === 'áo' ? 't' : 'b'}` }).catch(() => null);
        garment[name] = r?.mask && r.mask.length === info.width * info.height ? r.mask : null;
        if (dbg && garment[name]) await gray(garment[name]!, info.width, info.height).png().toFile(path.join(dbg, `${tag}-mask-${name === 'áo' ? 'top' : 'bottom'}.png`)).catch(() => {});
      }
    }
    const fixed = bm && bm.length === info.width * info.height ? recolorWear(data, info.width, info.height, child, step.wearTop, step.wearBottom, bm, unsure, garment) : [];
    if (fixed.length) {
      body = await rawPng(data, info.width, info.height, 3);
      gdoc = await createDoc(await sharp(body).png().toBuffer(), 'dang-dung.png', '');
      notes.push(`Đổi tư thế: tô lại màu ${fixed.join(' + ')} theo mô tả`);
      if (dbg) await sharp(body).png().toFile(path.join(dbg, `${tag}-recolor.png`)).catch(() => {});
    }
    // Món SD vẽ sai màu mà tô lại không chắc (màu trùng da: quần cát / kaki, áo be — đo
    // 2026-12-21): cho SD VẼ LẠI riêng vùng món đó (theo khung xương, trong matte) với câu chỉ có
    // món đó. Áo: trừ cẳng tay + bàn tay (SD 1.5 vẽ lại tay rất dễ hỏng). Mỗi món một lượt — gộp
    // một câu hai màu thì SD lại tráo màu.
    const W = info.width, H = info.height, kr = poseRatios(child);
    for (const item of ['quần', 'áo'] as const) {
      const desc = item === 'quần' ? step.wearBottom : step.wearTop;
      if (!bm || !unsure.includes(item) || !desc || !clothRgb(desc) || !toolState('inpaint').ready) continue;
      const shortish = /\b(shorts|skirt|dress)\b/i.test(desc);
      const [y0, y1, x0, x1] = item === 'quần'
        ? [Math.round((kr.hip - 0.01) * H), Math.round((shortish ? kr.kn + 0.03 : kr.an - 0.02) * H), Math.round((0.5 - kr.hw - 0.12) * W), Math.round((0.5 + kr.hw + 0.12) * W)]
        : [Math.round((kr.neck - 0.015) * H), Math.round((kr.hip + 0.03) * H), Math.round((0.5 - kr.shw - 0.09) * W), Math.round((0.5 + kr.shw + 0.09) * W)];
      const inArmZone = (x: number, y: number) => item === 'áo' && y > kr.el * H && (x < (0.5 - kr.shw + 0.01) * W || x > (0.5 + kr.shw - 0.01) * W);
      const mm = Buffer.alloc(W * H);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (bm[y * W + x] >= 128 && !inArmZone(x, y)) mm[y * W + x] = 255;
      const grownM = dilate(mm, W, H, 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (y < y0 || y >= y1 || x < x0 || x >= x1 || inArmZone(x, y)) grownM[y * W + x] = 0;
      job.stage = `Vẽ lại vùng ${item} cho đúng màu`;
      const r = await runTask(job, await getBase(), {
        tool: 'inpaint', doc: gdoc.id, v: 0, mask: await gray(grownM, W, H).png().toBuffer(),
        // Chỉ tả MÓN ĐÓ (bỏ giày dép / mũ: đo 2026-12-21 "white shorts, pink sandals" → SD kéo dài
        // áo xuống thay vì vẽ quần).
        prompt: `(${desc.replace(/[()]/g, ' ').split(/\s*,\s*/).filter((x) => !/\b(sandals?|shoes?|sneakers?|boots?|barefoot|socks?|hat|cap)\b/i.test(x)).join(', ')}:1.3), ${child ? 'small child, ' : ''}full body photo, plain studio backdrop, soft even light, realistic photo`,
        // 0,65: giữ dáng món đồ SD đã vẽ (đo 2026-12-21: vẽ lại 1,0 rồi 0,8 vẫn đổi áo polo thành áo
        // bà ba rộng).
        options: { avoid: 'skin colored clothes, nude, bare legs, beige, khaki, tan', strength: 0.65 }, tag: `${tag}w${item === 'quần' ? 'b' : 't'}`, resultOnly: true,
      }).catch(() => null);
      if (!r?.image) continue;
      // Kiểm: lõi vùng món đồ phải GẦN màu mô tả hơn trước, không thì bỏ bản vẽ lại.
      {
        const want = clothRgb(desc)!;
        const [cx0, cy0, cx1, cy1] = item === 'quần'
          ? [0.5 - kr.hw - 0.03, kr.hip + 0.015, 0.5 + kr.hw + 0.03, shortish ? kr.hip + 0.07 : kr.kn]
          : [0.5 - kr.shw * 0.8, kr.sh + 0.03, 0.5 + kr.shw * 0.8, kr.hip - 0.03];
        const meanD = async (buf: Buffer) => {
          const d = await sharp(buf).removeAlpha().raw().toBuffer();
          let sd = 0, n = 0, skin = 0;
          for (let y = Math.round(cy0 * H); y < Math.round(cy1 * H); y += 2) for (let x = Math.round(cx0 * W); x < Math.round(cx1 * W); x += 2) {
            if (bm[y * W + x] < 128) continue;
            const i = (y * W + x) * 3, r0 = d[i], g0 = d[i + 1], b0 = d[i + 2];
            sd += Math.abs(r0 - want[0]) + Math.abs(g0 - want[1]) + Math.abs(b0 - want[2]); n++;
            const cb = 128 - 0.1687 * r0 - 0.3313 * g0 + 0.5 * b0, cr = 128 + 0.5 * r0 - 0.4187 * g0 - 0.0813 * b0;
            if (cb >= 77 && cb <= 127 && cr >= 137 && cr <= 173 && r0 > g0) skin++;
          }
          return { d: n ? sd / n : 999, skin: n ? skin / n : 0 };
        };
        const before = await meanD(body), after = await meanD(r.image);
        // Vẽ lại KHÔNG được làm mất món đồ (đo 2026-12-21: vẽ lại quần trắng ra chân trần — da sáng
        // "gần trắng" hơn quần be nên phép so màu vẫn cho qua).
        if (after.skin > before.skin + 0.1) { notes.push(`Đổi tư thế: vẽ lại ${item} làm lộ da — giữ bản trước`); continue; }
        if (after.d >= before.d - 15) { notes.push(`Đổi tư thế: vẽ lại ${item} không ra đúng màu — giữ bản trước`); continue; }
      }
      body = await sharp(r.image).removeAlpha().png().toBuffer();
      gdoc = await createDoc(body, 'dang-dung.png', '');
      notes.push(`Đổi tư thế: vẽ lại vùng ${item} cho đúng màu mô tả`);
      if (dbg) await fs.writeFile(path.join(dbg, `${tag}-redraw-${item === 'quần' ? 'bottom' : 'top'}.png`), body).catch(() => {});
    }
  }
  // OpenAI đã thấy ảnh kèm và giữ nét mặt người đó: dán mặt thật lên nữa chỉ làm hỏng (đo 2026-12-22,
  // 2 bé ngồi: mặt gốc nhỏ + cúi, phóng lên dán vào nhoè, lệch hẳn so với mặt OpenAI vẽ sắc nét).
  if (job.cloud) {
    notes.push('Đổi tư thế: giữ khuôn mặt OpenAI vẽ theo ảnh kèm (không dán mặt thật — mặt gốc nhỏ dán lên sẽ nhoè)');
    return { doc: gdoc.id, v: 0 };
  }
  const { ver: gv, file: gfile } = await versionOf(gdoc.id, 0);
  job.stage = 'Tìm khuôn mặt trong người vừa vẽ';
  const gr = await runTask(job, await getBase(), { tool: 'select', doc: gdoc.id, v: 0, mask: null, prompt: '', options: { text: 'face' }, tag: `${tag}g` });
  const headY = child ? 0.17 : 0.13;
  let gface = gr.mask ? boxNear(gr.mask, gv.w, gv.h, gv.w / 2, gv.h * headY) : null;
  if (gface && (gface.y0 > gv.h * 0.4 || gface.x1 - gface.x0 > gv.w * 0.6)) gface = null;
  // Trên máy, đầu nằm đúng chỗ khung xương đặt, cỡ mặt biết trước. SAM "face" hay ôm cả vành mũ
  // rộng → tưởng mặt rất to, mặt thật bị phóng quá cỡ, tràn qua tai / cổ áo (đo 2026-12-21; tách
  // theo màu da không được: phông be, mũ cói cùng khoảng màu da) → khung SAM rộng hơn hẳn cỡ dự
  // kiến hoặc lệch tâm đầu thì bỏ, dùng khung theo khung xương.
  if (gface && !job.cloud) {
    const efw = gv.w * (child ? 0.13 : 0.11), cxF = (gface.x0 + gface.x1) / 2, cyF = (gface.y0 + gface.y1) / 2;
    if (gface.x1 - gface.x0 > efw * 1.4 || Math.abs(cxF - gv.w / 2) > efw * 0.5 || Math.abs(cyF - gv.h * poseRatios(child).head) > efw * 0.8) {
      gface = null;
      notes.push('Đổi tư thế: khung mặt SAM ôm cả mũ / tóc — dùng khung theo khung xương');
    }
  }
  if (!gface && !job.cloud) {
    // Trên máy: đầu nằm đúng chỗ khung xương đặt (mũi ở (0.5, headY)) → mặt quanh đó, rộng
    // theo tỉ lệ mặt / ảnh kèm khi vẽ đầu cỡ chuẩn (~13% bề ngang khung với trẻ em, 11% người lớn).
    const fw = gv.w * (child ? 0.13 : 0.11), fh = fw * Math.min(1.5, Math.max(1, (face.y1 - face.y0 + 1) / (face.x1 - face.x0 + 1)));
    const noseY = gv.h * poseRatios(child).head;   // đúng mũi khung xương đặt (headY chỉ là gợi ý tìm)
    gface = ellipseBox(gv.w, gv.h, gv.w / 2 - fw / 2, noseY - fh * 0.5, gv.w / 2 + fw / 2, noseY + fh * 0.5);
    notes.push('Đổi tư thế: mặt người vẽ đặt theo khung xương');
  }
  if (!gface) throw new Error('Người vừa vẽ không rõ mặt — chạy lại thử (mỗi lần vẽ khác nhau).');
  {
    // Chặn người vẽ ra QUAY LƯNG: lõi khung mặt phải là da (sáng), không phải tóc (tối).
    const gRaw = await sharp(gfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
    const cx0 = Math.round(gface.x0 + (gface.x1 - gface.x0) * 0.3), cx1 = Math.round(gface.x1 - (gface.x1 - gface.x0) * 0.3);
    const cy0 = Math.round(gface.y0 + (gface.y1 - gface.y0) * 0.4), cy1 = Math.round(gface.y1 - (gface.y1 - gface.y0) * 0.2);
    let sum = 0, n = 0;
    for (let y = cy0; y < cy1; y++) for (let x = cx0; x < cx1; x++) { const i = (y * gv.w + x) * 3; sum += 0.299 * gRaw[i] + 0.587 * gRaw[i + 1] + 0.114 * gRaw[i + 2]; n++; }
    if (n && sum / n < 55) throw new Error('Người vừa vẽ bị quay lưng / che mặt — chạy lại thử (mỗi lần vẽ khác nhau).');
  }

  job.stage = 'Dán khuôn mặt thật';
  const fW = face.x1 - face.x0 + 1, fH = face.y1 - face.y0 + 1;
  const tW = gface.x1 - gface.x0 + 1, tH = gface.y1 - gface.y0 + 1;
  // Cỡ theo bề ngang mặt (đầu vẽ ra hay thiếu / thừa tóc phía trên), canh tâm hai khung.
  let sc = tW / fW;
  // Canh theo HAI MẮT nếu tìm được trên cả hai mặt: cỡ + góc nghiêng + vị trí (mặt ảnh kèm nghiêng /
  // ngước thì canh theo tâm khung làm lệch mắt, miệng — đo 2026-12-21). Không chắc thì canh tâm.
  const rRaw = await sharp(rfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
  const gRaw0 = await sharp(gfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
  const rEyes = findEyes(rRaw, rv.w, rv.h, face), gEyes = findEyes(gRaw0, gv.w, gv.h, gface);
  let eyeFit: { angle: number; rMid: [number, number]; gMid: [number, number] } | null = null;
  if (rEyes && gEyes) {
    const rd = Math.hypot(rEyes[1][0] - rEyes[0][0], rEyes[1][1] - rEyes[0][1]), gd = Math.hypot(gEyes[1][0] - gEyes[0][0], gEyes[1][1] - gEyes[0][1]);
    const sc2 = gd / Math.max(1, rd);
    const angle = (Math.atan2(gEyes[1][1] - gEyes[0][1], gEyes[1][0] - gEyes[0][0]) - Math.atan2(rEyes[1][1] - rEyes[0][1], rEyes[1][0] - rEyes[0][0])) * 180 / Math.PI;
    // Mắt người vẽ phải nằm ở dải giữa khung mặt (28–55% chiều cao, gần tâm ngang): ra ngoài dải
    // thường là chỗ tối dưới vành mũ / tóc (đo 2026-12-21) → không canh theo mắt.
    const gmx = (gEyes[0][0] + gEyes[1][0]) / 2, gmy = (gEyes[0][1] + gEyes[1][1]) / 2;
    const inBand = (gmy - gface.y0) / tH >= 0.28 && (gmy - gface.y0) / tH <= 0.55 && Math.abs(gmx - (gface.x0 + tW / 2)) <= tW * 0.15;
    // Mắt trên ẢNH KÈM cũng phải ở dải hợp lý của khung mặt: mặt cúi, mắt gần nhắm thì hay bắt
    // nhầm mép tóc / lông mày lệch một bên (gặp 2026-12-21 trong app: mặt dán lệch hẳn sang phải).
    const rmx = (rEyes[0][0] + rEyes[1][0]) / 2, rmy = (rEyes[0][1] + rEyes[1][1]) / 2;
    const rBand = (rmy - face.y0) / fH >= 0.2 && (rmy - face.y0) / fH <= 0.65 && Math.abs(rmx - (face.x0 + fW / 2)) <= fW * 0.18;
    if (inBand && rBand && sc2 > sc * 0.6 && sc2 < sc * 1.6 && Math.abs(angle) <= 35) {
      sc = sc2;
      eyeFit = { angle, rMid: [(rEyes[0][0] + rEyes[1][0]) / 2, (rEyes[0][1] + rEyes[1][1]) / 2], gMid: [(gEyes[0][0] + gEyes[1][0]) / 2, (gEyes[0][1] + gEyes[1][1]) / 2] };
      notes.push(`Đổi tư thế: mặt thật canh theo hai mắt (xoay ${angle.toFixed(0)}°)`);
    }
  }
  // Chỉ dán lên DA MẶT của người vẽ: mặt thật không được đè vành mũ / tóc mái người vẽ (đo
  // 2026-12-21: mặt dán phủ cả vành mũ cói, trông như dán đè). Elip rộng quanh đầu ∩ da mặt vẽ,
  // viền mềm 2–3 px. Không tách được da (mặt vẽ quá nhỏ…) → không chặn.
  let tgt: Buffer | null = null, tSkin: Buffer | null = null;
  const efw = Math.max(tW, gv.w * (child ? 0.13 : 0.11));
  if (!job.cloud) {
    const tcx = gface.x0 + tW / 2, tcy = gface.y0 + tH / 2;
    tSkin = faceSkinMask(gRaw0, gv.w, gv.h, ellipseBox(gv.w, gv.h, tcx - efw * 0.75, tcy - efw * 0.95, tcx + efw * 0.75, tcy + efw * 0.8));
    // Không tách được da (gặp 2026-12-21: một bé không có vùng da → mặt dán đè tóc mái, bỏ qua bước
    // hoà mặt) → elip mặt vẽ (bề ngang mặt, từ chân tóc tới cằm) làm vùng dán, viền mềm hơn.
    if (!tSkin) {
      const e = ellipseBox(gv.w, gv.h, tcx - tW * 0.48, gface.y0 + tH * 0.12, tcx + tW * 0.48, gface.y1);
      tSkin = e.mask;
      notes.push('Đổi tư thế: không tách được da mặt vẽ — dán trong elip mặt');
    }
    tgt = await sharp(tSkin, { raw: { width: gv.w, height: gv.h, channels: 1 } }).blur(Math.max(1, efw * 0.02)).extractChannel(0).raw().toBuffer();
  }
  // Đã thử 2026-12-21: không canh được theo mắt thì canh cỡ theo bề ngang da dải má + chỗ theo tâm
  // vùng da hai bên → mặt dán TO hơn, vẫn chạm vành mũ (1 lượt đo) → bỏ, giữ canh theo khung.
  const nw = Math.max(8, Math.round(fW * sc)), nh = Math.max(8, Math.round(fH * sc));
  const pad = Math.round(Math.max(fW, fH) * 0.12);
  const ex = { left: Math.max(0, face.x0 - pad), top: Math.max(0, face.y0 - pad) };
  const ew = Math.min(rv.w, face.x1 + 1 + pad) - ex.left, eh = Math.min(rv.h, face.y1 + 1 + pad) - ex.top;
  let pw = Math.max(8, Math.round(ew * sc)), ph = Math.max(8, Math.round(eh * sc));
  // Mặt ảnh kèm nhỏ bị phóng > 1,25× khi dán → nhoè (đo 2026-12-21: mặt 60–250 px phóng 1,5–3×).
  // Làm nét mảnh mặt bằng Real-ESRGAN ×4 (đã có trong gói Cơ bản, vài giây) rồi mới thu về cỡ dán.
  let faceSrc: Buffer = await sharp(rfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract({ left: ex.left, top: ex.top, width: ew, height: eh }).png().toBuffer();
  if (sc > 1.25 && !job.cloud && toolState('upscale').ready) {
    job.stage = 'Làm nét khuôn mặt thật';
    const fdoc = await createDoc(faceSrc, 'mat-that.png', '');
    const up = await runTask(job, await getBase(), { tool: 'upscale', doc: fdoc.id, v: 0, mask: null, prompt: '', options: { scale: 4, quality: 'best' }, tag: `${tag}u`, resultOnly: true }).catch(() => null);
    if (up?.image) { faceSrc = up.image; notes.push(`Đổi tư thế: làm nét mặt thật trước khi phóng ${sc.toFixed(1)}×`); }
  }
  let fRgb = await sharp(faceSrc).removeAlpha().resize(pw, ph, { kernel: 'lanczos3' }).raw().toBuffer();
  const fMaskFull = Buffer.alloc(rv.w * rv.h);
  face.mask.copy(fMaskFull);
  const r0 = Math.max(1, Math.round(Math.min(fW, fH) * 0.05));
  let fMask = await gray(erode(fMaskFull, rv.w, rv.h, r0), rv.w, rv.h).extract({ left: ex.left, top: ex.top, width: ew, height: eh })
    .resize(pw, ph).blur(Math.max(1, r0 * sc * 0.8)).toColourspace('b-w').raw().toBuffer();
  const gRgb = gRaw0;
  let ox = Math.round(gface.x0 + tW / 2 - (face.x0 - ex.left + fW / 2) * sc), oy = Math.round(gface.y0 + tH / 2 - (face.y0 - ex.top + fH / 2) * sc);
  if (eyeFit) {
    // Xoay mảnh mặt quanh tâm của nó (sharp: góc dương = chiều kim đồng hồ, khung nở ra), rồi đặt
    // cho trung điểm hai mắt trùng trung điểm hai mắt người vẽ.
    const m = [(eyeFit.rMid[0] - ex.left) * sc - pw / 2, (eyeFit.rMid[1] - ex.top) * sc - ph / 2];
    if (Math.abs(eyeFit.angle) >= 1) {
      const rr = await sharp(fRgb, { raw: { width: pw, height: ph, channels: 3 } }).rotate(eyeFit.angle, { background: { r: 0, g: 0, b: 0 } }).raw().toBuffer({ resolveWithObject: true });
      const rm = await sharp(fMask, { raw: { width: pw, height: ph, channels: 1 } }).rotate(eyeFit.angle, { background: { r: 0, g: 0, b: 0 } }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
      fRgb = rr.data; fMask = rm.data; pw = rr.info.width; ph = rr.info.height;
    }
    const t = eyeFit.angle * Math.PI / 180;
    const mx = m[0] * Math.cos(t) - m[1] * Math.sin(t) + pw / 2, my = m[0] * Math.sin(t) + m[1] * Math.cos(t) + ph / 2;
    ox = Math.round(eyeFit.gMid[0] - mx); oy = Math.round(eyeFit.gMid[1] - my);
  }
  // Mặt thật phải PHỦ KÍN mắt / mũi / miệng của mặt vẽ: dán lệch hoặc nhỏ hơn thì mắt vẽ lộ ra cạnh
  // mặt thật → hai bộ mắt mũi, mặt "biến dạng" (gặp 2026-12-21 trong app: 2 bé cúi mặt → đứng).
  // Đo độ phủ trên elip lõi mặt vẽ; thiếu thì dời tâm mặt dán về tâm lõi rồi nới cỡ tới 1,35×.
  {
    const ccx = gface.x0 + tW / 2, ccy = gface.y0 + tH * 0.6, rx = tW * 0.3, ry = tH * 0.3;
    const cover = (fm: Buffer, w: number, h: number, x0: number, y0: number) => {
      let sum = 0, n = 0;
      for (let y = Math.round(ccy - ry); y <= ccy + ry; y += 2) for (let x = Math.round(ccx - rx); x <= ccx + rx; x += 2) {
        if (((x - ccx) / rx) ** 2 + ((y - ccy) / ry) ** 2 > 1) continue;
        n++;
        const px = x - x0, py = y - y0;
        if (px >= 0 && py >= 0 && px < w && py < h) sum += fm[py * w + px] / 255;
      }
      return n ? sum / n : 1;
    };
    let c = cover(fMask, pw, ph, ox, oy);
    if (c < 0.85) {
      const c0 = c;
      let mx = 0, my = 0, mw = 0;
      for (let p = 0; p < fMask.length; p++) if (fMask[p] > 128) { mx += p % pw; my += (p / pw) | 0; mw++; }
      if (mw > 50) {
        mx /= mw; my /= mw;
        let best = { k: 1, x: ox, y: oy, c };
        const cx = Math.round(ccx - mx), cy = Math.round(ccy - my), cc = cover(fMask, pw, ph, cx, cy);
        if (cc > best.c) best = { k: 1, x: cx, y: cy, c: cc };
        for (const k of [1.1, 1.2, 1.35]) {
          if (best.c >= 0.9) break;
          const w2 = Math.round(pw * k), h2 = Math.round(ph * k);
          const m2 = await sharp(fMask, { raw: { width: pw, height: ph, channels: 1 } }).resize(w2, h2).extractChannel(0).raw().toBuffer();
          const x2 = Math.round(ccx - mx * k), y2 = Math.round(ccy - my * k), c2 = cover(m2, w2, h2, x2, y2);
          if (c2 > best.c + 0.02) best = { k, x: x2, y: y2, c: c2 };
        }
        if (best.k !== 1) {
          const w2 = Math.round(pw * best.k), h2 = Math.round(ph * best.k);
          fRgb = await sharp(fRgb, { raw: { width: pw, height: ph, channels: 3 } }).resize(w2, h2, { kernel: 'lanczos3' }).raw().toBuffer();
          fMask = await sharp(fMask, { raw: { width: pw, height: ph, channels: 1 } }).resize(w2, h2).extractChannel(0).raw().toBuffer();
          pw = w2; ph = h2;
        }
        ox = best.x; oy = best.y; c = best.c;
        notes.push(`Đổi tư thế: mặt thật dời / nới để phủ kín mặt vẽ (phủ ${Math.round(c0 * 100)}% → ${Math.round(c * 100)}%${best.k !== 1 ? `, ×${best.k}` : ''})`);
      }
    }
  }
  // Khớp tông mặt thật với DA MẶT vừa vẽ (cổ / tay liền màu với nó): so trung bình từng kênh
  // của mặt thật (lõi mask) với phần GIỮA khung mặt vẽ (bỏ mái tóc / nền — lấy cả vùng quanh
  // làm mặt tối + ám vàng, đo 2026-12-18), dịch 60% chênh lệch, tối đa ±40 mỗi kênh.
  {
    const gx0 = Math.round(gface.x0 + tW * 0.25), gx1 = Math.round(gface.x1 - tW * 0.25);
    const gy0 = Math.round(gface.y0 + tH * 0.35), gy1 = Math.round(gface.y1 - tH * 0.15);
    const tm = [0, 0, 0], sm = [0, 0, 0]; let tn = 0, sn = 0;
    for (let y = gy0; y < gy1; y++) for (let x = gx0; x < gx1; x++) { const i = (y * gv.w + x) * 3; for (let c = 0; c < 3; c++) tm[c] += gRgb[i + c]; tn++; }
    for (let p = 0; p < fMask.length; p++) if (fMask[p] > 220) { for (let c = 0; c < 3; c++) sm[c] += fRgb[p * 3 + c]; sn++; }
    if (tn > 20 && sn > 50) {
      const d = [0, 1, 2].map((c) => Math.min(40, Math.max(-40, (tm[c] / tn - sm[c] / sn) * 0.6)));
      for (let q = 0; q < fRgb.length; q += 3) for (let c = 0; c < 3; c++) fRgb[q + c] = Math.min(255, Math.max(0, Math.round(fRgb[q + c] + d[c])));
    }
  }
  // Giữ TÓC người vẽ phía trên đường mắt (mái, chân tóc): mặt thật thường gồm cả trán cao (bé buộc
  // tóc ra sau) nên dán đè lên mái tóc vẽ → trán "hói", đầu như bị cắt phẳng (gặp 2026-12-21 trong
  // app). Điểm tối, ít màu của ảnh vẽ phía trên mắt = tóc → không dán. Dưới đường mắt giữ nguyên
  // (mắt / lông mày vẽ cũng tối — phải bị che).
  const browY = gface.y0 + tH * 0.3;
  const hairKeep = Buffer.alloc(gv.w * gv.h);
  {
    const y1 = Math.min(gv.h, Math.round(browY));
    for (let y = Math.max(0, Math.round(gface.y0 - tH * 0.3)); y < y1; y++) for (let x = Math.max(0, Math.round(gface.x0 - tW * 0.3)); x < Math.min(gv.w, Math.round(gface.x1 + tW * 0.3)); x++) {
      const i = (y * gv.w + x) * 3, r = gRaw0[i], g = gRaw0[i + 1], bl = gRaw0[i + 2];
      const L = 0.299 * r + 0.587 * g + 0.114 * bl, ch = Math.max(r, g, bl) - Math.min(r, g, bl);
      if (L < 75 && ch < 45) hairKeep[y * gv.w + x] = 255;
    }
  }
  const hairSoft = await sharp(dilate(hairKeep, gv.w, gv.h, 1), { raw: { width: gv.w, height: gv.h, channels: 1 } }).blur(Math.max(1, tW * 0.015)).extractChannel(0).raw().toBuffer();
  for (let y = 0; y < ph; y++) {
    const gy = oy + y;
    if (gy < 0 || gy >= gv.h) continue;
    for (let x = 0; x < pw; x++) {
      const gx = ox + x;
      if (gx < 0 || gx >= gv.w) continue;
      const t = fMask[y * pw + x] / 255 * (tgt ? tgt[gy * gv.w + gx] / 255 : 1) * (1 - hairSoft[gy * gv.w + gx] / 255);
      if (!t) continue;
      const q = (gy * gv.w + gx) * 3, f = (y * pw + x) * 3;
      for (let c = 0; c < 3; c++) gRgb[q + c] = Math.round(gRgb[q + c] * (1 - t) + fRgb[f + c] * t);
    }
  }
  let outPng = await rawPng(gRgb, gv.w, gv.h, 3);
  if (dbg) await fs.writeFile(path.join(dbg, `${tag}-faced.png`), outPng).catch(() => {});
  // Hoà mặt dán: mặt thật dán lên đầu vẽ lộ viền, nhoè, lệch tông (đo 2026-12-21, mọi lượt). Vẽ lại
  // NHẸ (0,3) riêng vùng mặt — công cụ cắt vùng ra, phóng ~512 rồi vẽ: liền viền, thêm chi tiết, nét
  // mặt thật giữ gần nguyên ở mức này. Chỉ trên máy, khi có gói vẽ lại.
  if (!job.cloud && tgt && toolState('harmonize').ready) {
    job.stage = 'Hoà khuôn mặt vừa dán';
    const fm = Buffer.alloc(gv.w * gv.h);
    for (let q = 0; q < fm.length; q++) fm[q] = tgt[q] > 60 ? 255 : 0;
    const fdoc = await createDoc(outPng, 'mat-dan.png', '');
    const hr = await runTask(job, await getBase(), {
      tool: 'harmonize', doc: fdoc.id, v: 0, mask: await gray(dilate(fm, gv.w, gv.h, 3), gv.w, gv.h).png().toBuffer(),
      prompt: `${child ? 'young child' : 'person'} face, natural skin, soft even light, sharp focus, realistic photo`,
      options: { strength: 0.3 }, tag: `${tag}h`, resultOnly: true,
    }).catch(() => null);
    if (hr?.image) {
      outPng = await sharp(hr.image).removeAlpha().png().toBuffer();
      notes.push('Đổi tư thế: hoà nhẹ khuôn mặt vừa dán (vẽ lại 0,3)');
      if (dbg) await fs.writeFile(path.join(dbg, `${tag}-faced-blend.png`), outPng).catch(() => {});
    }
  }
  const out = await createDoc(outPng, 'dang-dung-mat-that.png', '');
  return { doc: out.id, v: 0 };
}

/** "insert": tách chủ thể khỏi ảnh kèm, đặt vào khung trợ lý chỉ (giữ tỉ lệ, canh
 *  đáy-giữa), khớp tông nhẹ theo vùng xung quanh, thêm bóng tiếp đất nếu cần. */
async function autoInsert(job: Job, getBase: GetBase, step: AutoStep, v: number, tag: string, notesOut?: string[]): Promise<{ version: VersionView; bin: Buffer; w: number; h: number }> {
  const ref = job.ref!;
  const { ver, file } = await versionOf(job.doc, v);
  const { ver: rv, file: rfile } = await versionOf(ref.doc, ref.v);
  job.stage = 'Tách chủ thể khỏi ảnh kèm';
  const matte = await subjectMatte(job, getBase, ref.doc, ref.v, `${tag}m`);
  // Ảnh kèm có nhiều người mà chỉ lấy MỘT: BiRefNet lấy cả nhóm "chủ thể chính", nên
  // SAM chọn đúng người ở điểm trợ lý chỉ. Giữ viền mềm của BiRefNet (tóc) trong vùng
  // SAM nới ra; BiRefNet bỏ sót người đó thì dùng thẳng mask SAM.
  if (step.refPoint && toolState('select').ready) {
    job.stage = 'Chọn đúng người trong ảnh kèm';
    const r = await runTask(job, await getBase(), {
      tool: 'select', doc: ref.doc, v: ref.v, mask: null, prompt: '',
      options: { points: [{ x: step.refPoint[0] * rv.w, y: step.refPoint[1] * rv.h }] }, tag: `${tag}p`,
    });
    const cov = r.mask ? coverage(r.mask) : 0;
    if (r.mask && cov >= 0.001 && cov <= 0.85) {
      const pick = dilate(r.mask, rv.w, rv.h, Math.max(4, Math.round(Math.sqrt(cov * rv.w * rv.h) * 0.03)));
      let kept = 0, sam = 0;
      for (let i = 0; i < matte.length; i++) {
        if (r.mask[i]) sam++;
        if (!pick[i]) matte[i] = 0; else if (matte[i] > 128) kept++;
      }
      if (kept < sam * 0.3) {
        const soft = await gray(r.mask, rv.w, rv.h).blur(1.5).toColourspace('b-w').raw().toBuffer();
        soft.copy(matte);
      }
    } else {
      job.note = 'Không chọn riêng được người trợ lý chỉ trong ảnh kèm — ghép cả nhóm.';
    }
  }
  // Chỉ script kiểm tra đặt biến này: lưu matte ảnh kèm để chỉnh heuristic mà không phải bật engine lại.
  if (process.env.DEVBOX_IMAGE_DEBUG_DIR) await gray(matte, rv.w, rv.h).png().toFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${tag}-ref-matte.png`)).catch(() => {});
  let sx0 = rv.w, sy0 = rv.h, sx1 = -1, sy1 = -1, on = 0;
  for (let y = 0; y < rv.h; y++) for (let x = 0; x < rv.w; x++) {
    if (matte[y * rv.w + x] > 128) { on++; if (x < sx0) sx0 = x; if (x > sx1) sx1 = x; if (y < sy0) sy0 = y; if (y > sy1) sy1 = y; }
  }
  if (sx1 < 0 || on / (rv.w * rv.h) < 0.002) throw new Error('Không tách được chủ thể trong ảnh kèm — thử ảnh có chủ thể rõ hơn.');
  // Người bị vật che ngang (mép bàn) — trợ lý chỉ đường cắt trên ảnh kèm. Không đoán
  // được bằng hình dạng matte: mép bàn hay xiên, đồ trên bàn (rổ…) dính liền với thân
  // (đã thử hai cách dò trên ảnh thật 2026-12-17, đều trượt).
  let cutByLine = false;
  if (step.refCut) {
    const [[ax, ay], [bx, by]] = step.refCut;
    const slope = (by - ay) / (bx - ax);
    let kept = 0;
    for (let x = 0; x < rv.w; x++) {
      const yl = Math.round((ay + slope * (x / rv.w - ax)) * rv.h);
      for (let y = Math.max(0, yl + 1); y < rv.h; y++) matte[y * rv.w + x] = 0;
    }
    sx0 = rv.w; sy0 = rv.h; sx1 = -1; sy1 = -1;
    for (let y = 0; y < rv.h; y++) for (let x = 0; x < rv.w; x++) {
      if (matte[y * rv.w + x] > 128) { kept++; if (x < sx0) sx0 = x; if (x > sx1) sx1 = x; if (y < sy0) sy0 = y; if (y > sy1) sy1 = y; }
    }
    if (sx1 < 0 || kept < on * 0.15) throw new Error('Đường cắt trợ lý chỉ bỏ gần hết chủ thể — thử mô tả lại chỗ ghép.');
    cutByLine = true;
  }
  const sw = sx1 - sx0 + 1, sh = sy1 - sy0 + 1;
  const cut = cutEdges(matte, rv.w, rv.h, sx0, sx1, sy0, sy1);
  if (cutByLine) cut.bottom = true;

  job.stage = 'Đặt chủ thể vào ảnh';
  let [bx0, by0, bx1, by1] = step.box!;
  // Ảnh kèm cắt ngang người (nửa người, chân ngoài khung): đặt "đứng" giữa ảnh thì
  // thành nửa người lơ lửng. Trợ lý được dặn y1 = 1 nhưng không phải lúc nào cũng
  // làm theo (đo trên ảnh thật 2026-12-17) → server ép: mép cắt dính mép ảnh.
  if (cut.bottom) by1 = 1;
  if (cut.left && !cut.right && bx0 < 0.5) bx0 = 0;
  if (cut.right && !cut.left && bx1 > 0.5) bx1 = 1;
  const bw = (bx1 - bx0) * ver.w, bh = (by1 - by0) * ver.h;
  const scale = Math.min(bw / sw, bh / sh, ver.w / sw, ver.h / sh);
  const nw = Math.max(2, Math.round(sw * scale)), nh = Math.max(2, Math.round(sh * scale));
  let left = Math.min(ver.w - nw, Math.max(0, Math.round((bx0 + bx1) / 2 * ver.w - nw / 2)));
  if (cut.left && !cut.right && bx0 === 0) left = 0;
  if (cut.right && !cut.left && bx1 === 1) left = ver.w - nw;
  const top = Math.min(ver.h - nh, Math.max(0, Math.round(by1 * ver.h - nh)));
  const region = { left: sx0, top: sy0, width: sw, height: sh };
  // Chủ thể bị PHÓNG > 1,3× (ảnh kèm nhỏ, người vẽ lại 576 px ghép vào ảnh lớn — đo 2026-12-21:
  // 1,33–2,5×) → nhoè hẳn so với cảnh. Làm nét phần chủ thể bằng Real-ESRGAN ×4 trước khi thu về
  // cỡ ghép. Phần cắt lớn (> 1,5 MP) thì bỏ qua (chậm, và đã đủ điểm ảnh).
  let src: Buffer | string = rfile, srcRegion = region;
  if (scale > 1.3 && sw * sh <= 1_500_000 && toolState('upscale').ready) {
    job.stage = 'Làm nét chủ thể trước khi phóng to';
    const cdoc = await createDoc(await sharp(rfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract(region).png().toBuffer(), 'chu-the.png', '');
    const up = await runTask(job, await getBase(), { tool: 'upscale', doc: cdoc.id, v: 0, mask: null, prompt: '', options: { scale: 4, quality: 'best' }, tag: `${tag}u`, resultOnly: true }).catch(() => null);
    if (up?.image) {
      const m = await sharp(up.image).metadata();
      src = up.image; srcRegion = { left: 0, top: 0, width: m.width!, height: m.height! };
      notesOut?.push(`Ghép: làm nét chủ thể trước khi phóng ${scale.toFixed(1)}×`);
    }
  }
  let rgbS = sharp(src, { limitInputPixels: MAX_PIXELS }).removeAlpha().extract(srcRegion).resize(nw, nh, { fit: 'fill', kernel: 'lanczos3' });
  let aS = gray(matte, rv.w, rv.h).extract(region).resize(nw, nh, { fit: 'fill' });
  if (step.flip) { rgbS = rgbS.flop(); aS = aS.flop(); }
  const rgb = await rgbS.raw().toBuffer();
  const a = await aS.toColourspace('b-w').raw().toBuffer();
  // Cắt bỏ phần alpha loãng ngoài rìa: đó là nền CŨ của ảnh kèm dính theo (viền sáng / tối).
  for (let i = 0; i < a.length; i++) a[i] = Math.min(255, Math.max(0, Math.round((a[i] - 30) * 255 / 195)));
  fillTranslucent(a, nw, nh);

  // Người ghép đứng TRƯỚC mà đè lên người có sẵn trông như dán đè (đo 2026-12-22: bé ghép che nửa
  // bạn áo đỏ — khung trợ lý thô, dặn trong lời nhắc vẫn không tránh được). Không "behind": tìm
  // người có sẵn, che > 8% thì trượt ngang (giữ nguyên đường chân) tới chỗ che ít nhất.
  if (!step.behind && toolState('select').ready && !cut.left && !cut.right) {
    job.stage = 'Kiểm chỗ đặt có đè người khác không';
    const pm = (await runTask(job, await getBase(), { tool: 'select', v, mask: null, prompt: '', options: { text: 'person', threshold: 0.3, maxDetections: 20 }, tag: `${tag}o` }).catch(() => null))?.mask;
    if (pm && pm.length === ver.w * ver.h) {
      const st = Math.max(1, Math.round(nw / 60)), sy = Math.max(1, Math.round(nh / 80));
      let tot = 0;
      for (let y = 0; y < nh; y += sy) for (let x = 0; x < nw; x += st) if (a[y * nw + x] > 128) tot++;
      const over = (l: number) => {
        let n = 0;
        for (let y = 0; y < nh; y += sy) for (let x = 0; x < nw; x += st) if (a[y * nw + x] > 128 && pm[(top + y) * ver.w + l + x]) n++;
        return tot ? n / tot : 0;
      };
      const now = over(left);
      if (now > 0.08) {
        let best = left, bestO = now;
        const reach = Math.round(nw * 1.2), dx = Math.max(1, Math.round(nw / 20));
        for (let l = Math.max(0, left - reach); l <= Math.min(ver.w - nw, left + reach); l += dx) {
          const o = over(l) + Math.abs(l - left) / ver.w * 0.3; // hơi ưu tiên chỗ gần khung trợ lý chọn
          if (o < bestO - 0.02) { bestO = o; best = l; }
        }
        if (best !== left && over(best) < now * 0.6) {
          notesOut?.push(`Ghép: chỗ trợ lý chọn đè ${Math.round(now * 100)}% lên người có sẵn → dời ngang ${Math.round((best - left) / ver.w * 100)}% ảnh (còn đè ${Math.round(over(best) * 100)}%)`);
          left = best;
        } else notesOut?.push(`Ghép: người ghép đè ${Math.round(now * 100)}% lên người có sẵn, không có chỗ trống gần hơn`);
      }
    }
  }

  // Khớp tông theo vùng quanh chỗ đặt: trung bình + độ tương phản từng kênh (kiểu
  // Reinhard, trên RGB tuyến tính hoá gần đúng), có kẹp. Bản cũ chỉ nhân gain mũ 0,35
  // nên người chụp đèn flash ghép vào phòng tối vẫn sáng rực.
  const base = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
  const px = Math.round(nw * 0.5), py = Math.round(nh * 0.25);
  const ax0 = Math.max(0, left - px), ax1 = Math.min(ver.w, left + nw + px), ay0 = Math.max(0, top - py), ay1 = Math.min(ver.h, top + nh + py);
  matchTone(rgb, a, base, ver.w, [ax0, ay0, ax1, ay1]);
  // Khử quầng: màu ở viền (alpha loãng) còn lẫn nền CŨ của ảnh kèm → thay bằng màu
  // ước lượng từ phần đặc bên trong (blur-fusion foreground estimation).
  defringe(rgb, a, nw, nh);

  let feetHidden = false;
  if (step.behind) {
    // Đứng sau: người có sẵn mà chân thấp hơn chân người ghép (gần máy hơn) che người ghép.
    job.stage = 'Tìm những người đứng phía trước';
    const pm = (await runTask(job, await getBase(), { tool: 'select', v, mask: null, prompt: '', options: { text: 'person', threshold: 0.3, maxDetections: 20, labels: true }, tag: `${tag}b` })).mask;
    if (pm && process.env.DEVBOX_IMAGE_DEBUG_DIR) await gray(pm, ver.w, ver.h).png().toFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${tag}-people.png`)).catch(() => {});
    if (pm) {
      // runTask select trả mask THÔ 1 kênh cỡ ảnh (không phải PNG).
      const fp = frontPeople(pm, ver.w, ver.h, top + nh - Math.round(ver.h * 0.01));
      const front = fp.mask;
      let hid = 0, tot = 0, fHid = 0, fTot = 0;
      for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
        const p = y * nw + x, foot = y >= nh * 0.94;
        if (a[p] > 128) { tot++; if (foot) fTot++; }
        if (front[(top + y) * ver.w + left + x]) { if (a[p] > 128) { hid++; if (foot) fHid++; } a[p] = 0; }
      }
      // Chân đã bị người trước che → không vẽ bóng tiếp đất (bóng sẽ đè lên người phía trước).
      feetHidden = fTot > 0 && fHid / fTot > 0.3;
      notesOut?.push(`Đứng sau: ${fp.front}/${fp.total} người có sẵn đứng trước, che ${tot ? Math.round(hid / tot * 100) : 0}% người ghép`);
    } else notesOut?.push('Đứng sau: không tìm thấy người nào phía trước');
  }
  const rgba = Buffer.alloc(nw * nh * 4);
  for (let p = 0, q = 0, o = 0; p < a.length; p++, q += 3, o += 4) { rgba[o] = rgb[q]; rgba[o + 1] = rgb[q + 1]; rgba[o + 2] = rgb[q + 2]; rgba[o + 3] = a[p]; }
  const layers: OverlayOptions[] = [];
  // Bóng tiếp đất: tự bật khi thấy đủ tới chân (không bị cắt ở dưới) và chân không nằm sát
  // mép dưới ảnh — đo 2026-12-18: trợ lý để "shadow": false cho bé đứng giữa sàn → trông lơ lửng.
  const grounded = !cut.bottom && top + nh < ver.h * 0.97;
  if ((step.shadow || grounded) && !feetHidden) {
    // Đo bề ngang bàn chân ở 6% hàng dưới cùng của chủ thể (không theo cả người — tay dang
    // ra làm bóng rộng quá).
    let fx0 = nw, fx1 = -1;
    for (let y = Math.max(0, Math.floor(nh * 0.94)); y < nh; y++) for (let x = 0; x < nw; x++) if (a[y * nw + x] > 128) { if (x < fx0) fx0 = x; if (x > fx1) fx1 = x; }
    const feet = fx1 >= fx0 ? fx1 - fx0 + 1 : nw * 0.5;
    const fcx = fx1 >= fx0 ? left + (fx0 + fx1) / 2 : left + nw / 2;
    const rx = Math.round(Math.min(nw * 0.5, Math.max(feet * 0.75, nw * 0.2))), ry = Math.max(3, Math.round(rx * 0.16)), blur = Math.max(2, Math.round(ry * 0.6));
    const cy = Math.min(ver.h - ry, top + nh - ry * 0.3);
    // Hai lớp: bóng loang mềm + lõi tối sát chân (chỗ tiếp xúc).
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${ver.w}" height="${ver.h}"><defs><filter id="b" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="${blur}"/></filter><filter id="c" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="${Math.max(1, Math.round(blur * 0.4))}"/></filter></defs><ellipse cx="${fcx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#000" opacity="0.32" filter="url(#b)"/><ellipse cx="${fcx}" cy="${cy - ry * 0.15}" rx="${Math.round(feet * 0.55)}" ry="${Math.max(2, Math.round(ry * 0.45))}" fill="#000" opacity="0.45" filter="url(#c)"/></svg>`), left: 0, top: 0 });
  }
  layers.push({ input: await rawPng(rgba, nw, nh, 4), left, top });
  let out = sharp(await sharp(base, { raw: { width: ver.w, height: ver.h, channels: 3 } }).composite(layers).png({ compressionLevel: 1 }).toBuffer());
  if (ver.alpha) {
    const alpha = await sharp(file, { limitInputPixels: MAX_PIXELS }).extractChannel('alpha').toColourspace('b-w').raw().toBuffer();
    out = out.joinChannel(alpha, { raw: { width: ver.w, height: ver.h, channels: 1 } });
  }
  const bin = Buffer.alloc(ver.w * ver.h);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) if (a[y * nw + x] > 128) bin[(top + y) * ver.w + left + x] = 255;
  return { version: await addVersion(job.doc, out, 'Ghép chủ thể từ ảnh kèm'), bin, w: ver.w, h: ver.h };
}

/** "background": giữ chủ thể, thay nền — bằng ảnh kèm, hoặc vẽ theo mô tả. */
async function autoBackground(job: Job, getBase: GetBase, step: AutoStep, v: number, tag: string): Promise<{ version: VersionView; bin: Buffer | null; w: number; h: number }> {
  const { ver, file } = await versionOf(job.doc, v);
  job.stage = 'Tách chủ thể khỏi nền';
  const matte = await subjectMatte(job, getBase, job.doc, v, `${tag}m`);
  const bin = Buffer.alloc(matte.length);
  let on = 0;
  for (let i = 0; i < matte.length; i++) if (matte[i] > 128) { bin[i] = 255; on++; }
  const cov = on / matte.length;
  if (cov < 0.003) throw new Error('Không thấy chủ thể nào để giữ lại — ảnh này thay nền tự động không được.');
  if (cov > 0.97) throw new Error('Chủ thể chiếm gần hết ảnh, không còn nền để thay.');

  if (step.source === 'attached') {
    const ref = job.ref!;
    const { file: rfile } = await versionOf(ref.doc, ref.v);
    job.stage = 'Đặt chủ thể lên nền mới';
    const a = Buffer.from(matte);
    for (let i = 0; i < a.length; i++) a[i] = Math.min(255, Math.max(0, Math.round((a[i] - 30) * 255 / 195)));
    // RGB ra buffer thô TRƯỚC rồi mới ghép alpha: removeAlpha().joinChannel() trong cùng
    // pipeline làm mất alpha (sharp chạy removeAlpha SAU) → chủ thể đặc, che kín nền mới.
    // Đã gặp đúng lỗi này ở lượt chạy thật đầu tiên (2026-12-18): "thay nền" không đổi gì.
    const rgbRaw = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
    defringe(rgbRaw, a, ver.w, ver.h);   // viền tóc còn màu nền CŨ → lộ quầng trên nền mới
    const rgba = Buffer.alloc(ver.w * ver.h * 4);
    for (let p = 0, q = 0, o = 0; p < a.length; p++, q += 3, o += 4) { rgba[o] = rgbRaw[q]; rgba[o + 1] = rgbRaw[q + 1]; rgba[o + 2] = rgbRaw[q + 2]; rgba[o + 3] = a[p]; }
    const subject = await rawPng(rgba, ver.w, ver.h, 4);
    const bg = await sharp(rfile, { limitInputPixels: MAX_PIXELS }).removeAlpha().resize(ver.w, ver.h, { fit: 'cover' }).png({ compressionLevel: 1 }).toBuffer();
    const out = sharp(await sharp(bg).composite([{ input: subject, left: 0, top: 0 }]).png({ compressionLevel: 1 }).toBuffer());
    return { version: await addVersion(job.doc, out, 'Thay nền bằng ảnh kèm'), bin, w: ver.w, h: ver.h };
  }
  // Vẽ nền mới: vùng vẽ = mọi thứ NGOÀI chủ thể. Co chủ thể vài pixel để model vẽ
  // đè lên viền nền cũ còn dính quanh tóc / vai (không thì lộ quầng).
  const keep = erode(bin, ver.w, ver.h, Math.max(2, Math.round(Math.sqrt(on) * 0.006)));
  const bgMask = Buffer.alloc(keep.length);
  for (let i = 0; i < keep.length; i++) bgMask[i] = keep[i] ? 0 : 255;
  const mask = await gray(bgMask, ver.w, ver.h).png({ compressionLevel: 1 }).toBuffer();
  const r = await runTask(job, await getBase(), { tool: 'inpaint', v, mask, prompt: step.prompt ?? '', options: {}, tag });
  if (!r.version) throw new Error('Không vẽ được nền mới.');
  // Bản vẽ thô là một phiên bản riêng; dựng lại chi tiết mà hỏng / xấu thì lùi một bước.
  job.versions.push(r.version);
  job.version = r.version;
  const sharp2 = await refineBackground(job, getBase, r.version.v, bgMask, `${tag}d`).catch((e: Error) => {
    if (e.message === '__cancelled') throw e;
    return null;
  });
  if (sharp2) return { version: sharp2, bin: null, w: ver.w, h: ver.h };
  job.versions.pop();
  return { version: r.version, bin: null, w: ver.w, h: ver.h };
}

/** Nền vẽ mới bị MỀM: model vẽ cả vùng ở ~512 px (GPU nhỏ / CPU) rồi phóng lên cỡ ảnh
 *  (ảnh 1920×2560 → vẽ ở ~444×592, phóng ×4,3). Thu bản vẽ về đúng cỡ đã vẽ rồi cho
 *  Real-ESRGAN dựng lại chi tiết ×4, chỉ thay phần NỀN (`bgMask` 255), chủ thể giữ
 *  nguyên từng pixel. Vẽ gần cỡ thật (GPU lớn, ảnh nhỏ) thì bỏ qua. */
async function refineBackground(job: Job, getBase: GetBase, v: number, bgMask: Buffer, tag: string): Promise<VersionView | null> {
  if (!toolState('upscale').ready) return null;
  const { ver, file } = await versionOf(job.doc, v);
  const W = ver.w, H = ver.h;
  const { device, gpu } = hardware();
  const side = device !== 'cuda' || gpuTier(device, gpu?.vramMb ?? 0) === 'small' ? 512 : 768;
  const k = Math.sqrt((side * side) / (W * H));
  if (k >= 0.6) return null;
  job.stage = 'Dựng lại chi tiết cho nền mới';
  job.progress = null;
  const ws = Math.max(64, Math.round(W * k)), hs = Math.max(64, Math.round(H * k));
  const small = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().resize(ws, hs, { fit: 'fill', kernel: 'lanczos3' }).png({ compressionLevel: 1 }).toBuffer();
  const base = await getBase();
  await freeOnSwitch(job, base, `esrgan-${device === 'cuda' ? 'best' : 'fast'}`);
  const name = await upload(base, small, `${tag}-i.png`);
  const out = await runGraphSafe(job, base, buildGraph({
    tool: 'upscale', image: name, options: { scale: 4, quality: device === 'cuda' ? 'best' : 'fast' },
    device, vramMb: gpu?.vramMb ?? 0, hasEditPack: false,
  }));
  job.stage = 'Ghép chi tiết vào phần nền';
  const up = await sharp(out).removeAlpha().resize(W, H, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  const cur = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
  // Mask nền co lại vài px + mềm: sát viền chủ thể giữ bản vẽ (đã hoà với tóc / vai).
  const r = Math.max(2, Math.round(Math.max(W, H) / 400));
  const m = await gray(erode(bgMask, W, H, r), W, H).blur(r).toColourspace('b-w').raw().toBuffer();
  const res = Buffer.from(cur);
  for (let p = 0, q = 0; p < m.length; p++, q += 3) {
    const t = m[p] / 255;
    if (!t) continue;
    for (let c = 0; c < 3; c++) res[q + c] = Math.round(cur[q + c] * (1 - t) + up[q + c] * t);
  }
  let full = sharp(await rawPng(res, W, H, 3));
  if (ver.alpha) {
    const alpha = await sharp(file, { limitInputPixels: MAX_PIXELS }).extractChannel('alpha').toColourspace('b-w').raw().toBuffer();
    full = full.joinChannel(alpha, { raw: { width: W, height: H, channels: 1 } });
  }
  return addVersion(job.doc, full, 'Nền mới — dựng lại chi tiết');
}

/** "Chỉnh vóc dáng" kiểu liquify: SAM tách đúng người, rồi kéo hai mép thân vào trong
 *  (amount > 0, thon) hoặc ra ngoài (< 0, đầy) trong dải chiều cao `band`. Ảnh KHÔNG bị
 *  vẽ lại — chỉ dời pixel (lấy mẫu song tuyến) — nên mặt, chữ, chi tiết vẫn đúng người.
 *  Biến dạng bám theo dáng thật từng hàng (tâm + nửa bề ngang của người ở hàng đó),
 *  giảm mượt ra nền; xa hơn ~1,6 lần nửa bề ngang thì nền giữ nguyên. Cả người thì chừa đầu. */
/** Mảng liền (4 hướng) của mask chứa điểm (x, y); điểm nằm ngoài mask thì lấy mảng có
 *  pixel gần điểm nhất. */
function componentNear(m: Buffer, w: number, h: number, x: number, y: number): Buffer {
  let seed = -1;
  const cx = Math.min(w - 1, Math.max(0, x)), cy = Math.min(h - 1, Math.max(0, y));
  if (m[cy * w + cx]) seed = cy * w + cx;
  else {
    let best = Infinity;
    for (let p = 0; p < m.length; p += 3) if (m[p]) { const d = (p % w - cx) ** 2 + (((p / w) | 0) - cy) ** 2; if (d < best) { best = d; seed = p; } }
  }
  const out = Buffer.alloc(m.length);
  if (seed < 0) return out;
  const q = [seed]; out[seed] = 255;
  for (let k = 0; k < q.length; k++) {
    const p = q[k], px = p % w;
    for (const n of [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, p - w, p + w]) if (n >= 0 && n < m.length && m[n] && !out[n]) { out[n] = 255; q.push(n); }
  }
  return out;
}

async function autoReshape(job: Job, getBase: GetBase, step: AutoStep, v: number, tag: string, notes: string[]): Promise<VersionView> {
  const { ver, file } = await versionOf(job.doc, v);
  const W = ver.w, H = ver.h;
  const tries: RunOptions[] = [];
  if (step.point) tries.push({ points: [{ x: step.point[0] * W, y: step.point[1] * H }] });
  if (step.target) tries.push({ text: step.target });
  // Vùng phải cỡ MỘT NGƯỜI. Đo 2026-12-18: điểm trợ lý chỉ rơi đúng thẻ tên trên ngực →
  // SAM chọn cái thẻ, "thon 20%" chỉ bóp cái thẻ. Vùng thấp hơn 15% chiều cao ảnh thì thử
  // cách sau; mask theo tên (có thể chọn cả hàng người) chỉ giữ mảng liền chứa / gần điểm.
  const px = step.point ? Math.round(step.point[0] * W) : -1, py = step.point ? Math.round(step.point[1] * H) : -1;
  let mask: Buffer | null = null, fallback: Buffer | null = null;
  for (const [i, options] of tries.entries()) {
    job.stage = 'Tìm người cần chỉnh dáng';
    job.progress = null;
    const r = await runTask(job, await getBase(), { tool: 'select', v, mask: null, prompt: '', options, tag: `${tag}r${i}` });
    if (!r.mask) continue;
    const comp = px >= 0 ? componentNear(r.mask, W, H, px, py) : r.mask;
    const cov = coverage(comp);
    if (cov < 0.002 || cov > 0.8) continue;
    let y0 = H, y1 = -1;
    for (let p = 0; p < comp.length; p++) if (comp[p]) { const y = (p / W) | 0; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (y1 - y0 >= H * 0.15) { mask = comp; break; }
    fallback ??= comp;
  }
  mask ??= fallback;
  if (!mask) throw new Error('Không tìm thấy người cần chỉnh dáng — thử chỉ rõ hơn (vd "bé áo xanh bên trái").');

  job.stage = 'Chỉnh vóc dáng';
  // Tâm + nửa bề ngang của người ở từng hàng, làm mượt theo chiều dọc (tay chìa ra / khe
  // giữa hai chân không được làm méo cả hàng).
  const cx = new Float32Array(H).fill(NaN), hw = new Float32Array(H).fill(0);
  let top = H, bot = -1;
  for (let y = 0; y < H; y++) {
    let x0 = -1, x1 = -1, n = 0, sx = 0;
    for (let x = 0; x < W; x++) if (mask[y * W + x]) { if (x0 < 0) x0 = x; x1 = x; n++; sx += x; }
    if (n > 2) { cx[y] = sx / n; hw[y] = Math.max(2, Math.min((x1 - x0) / 2, n / 2 * 1.15)); if (y < top) top = y; bot = y; }
  }
  if (bot < 0) throw new Error('Mask người rỗng.');
  const win = Math.max(3, Math.round((bot - top) * 0.03));
  const scx = new Float32Array(H), shw = new Float32Array(H);
  for (let y = 0; y < H; y++) {
    let a = 0, b = 0, n = 0;
    for (let k = Math.max(top, y - win); k <= Math.min(bot, y + win); k++) if (!Number.isNaN(cx[k])) { a += cx[k]; b += hw[k]; n++; }
    scx[y] = n ? a / n : NaN; shw[y] = n ? b / n : 0;
  }
  // Dải chỉnh: mặc định cả người. Hai đầu dải chuyển mượt (10% chiều cao dải).
  // Cả người (không có band): CHỪA ĐẦU — đo 2026-12-18: "đầy 10%" cả người làm mặt bè ra,
  // đổi diện mạo. Muốn chỉnh mặt thì trợ lý phải chỉ band riêng cho mặt.
  const by0 = step.band ? Math.round(step.band[0] * H) : Math.round(top + (bot - top) * 0.17), by1 = step.band ? Math.round(step.band[1] * H) : bot;
  const ramp = Math.max(4, Math.round((by1 - by0) * 0.1));
  // Tầm ảnh hưởng 1,6 × nửa bề ngang: 2,2 làm méo cả người ngồi sát bên (đo 2026-12-18).
  const amount = step.amount ?? 0.1, R = 1.6;
  const src = await sharp(file, { limitInputPixels: MAX_PIXELS }).removeAlpha().raw().toBuffer();
  const out = Buffer.from(src);
  for (let y = Math.max(0, by0 - ramp); y < Math.min(H, by1 + ramp); y++) {
    if (Number.isNaN(scx[y]) || shw[y] < 2) continue;
    const g = y < by0 ? (y - (by0 - ramp)) / ramp : y > by1 ? ((by1 + ramp) - y) / ramp : 1;
    const a = amount * Math.max(0, Math.min(1, g * g * (3 - 2 * g)));
    if (!a) continue;
    const c = scx[y], reach = shw[y] * R;
    const xa = Math.max(0, Math.floor(c - reach)), xb = Math.min(W - 1, Math.ceil(c + reach));
    for (let x = xa; x <= xb; x++) {
      const d = Math.abs(x - c) / reach;
      if (d >= 1) continue;
      const f = (1 - d * d) * (1 - d * d);
      // Lấy mẫu ngược: điểm ra ở x lấy từ điểm xa tâm hơn (thon) / gần tâm hơn (đầy).
      const xs = Math.min(W - 1, Math.max(0, c + (x - c) * (1 + a * f)));
      const xi = Math.floor(xs), t = xs - xi, xj = Math.min(W - 1, xi + 1);
      const o = (y * W + x) * 3, p0 = (y * W + xi) * 3, p1 = (y * W + xj) * 3;
      for (let k = 0; k < 3; k++) out[o + k] = Math.round(src[p0 + k] * (1 - t) + src[p1 + k] * t);
    }
  }
  let full = sharp(await rawPng(out, W, H, 3));
  if (ver.alpha) {
    const alpha = await sharp(file, { limitInputPixels: MAX_PIXELS }).extractChannel('alpha').toColourspace('b-w').raw().toBuffer();
    full = full.joinChannel(alpha, { raw: { width: W, height: H, channels: 1 } });
  }
  // Số đo cho vòng tự kiểm của trợ lý: vùng chọn quá nhỏ / ảnh gần như không đổi = chọn NHẦM
  // (vd cái thẻ tên), phải đổi điểm chứ không phải tăng mức.
  let moved = 0;
  for (let q = 0; q < out.length; q += 3) if (Math.abs(out[q] - src[q]) + Math.abs(out[q + 1] - src[q + 1]) + Math.abs(out[q + 2] - src[q + 2]) > 30) moved++;
  notes.push(`Chỉnh vóc dáng: vùng người chọn được cao ${Math.round(((bot - top + 1) / H) * 100)}% ảnh, phủ ${(coverage(mask) * 100).toFixed(1)}% ảnh; ${(moved / (W * H) * 100).toFixed(2)}% điểm ảnh thay đổi`);
  return addVersion(job.doc, full, `Chỉnh vóc dáng (${amount > 0 ? 'thon' : 'đầy'} ${Math.round(Math.abs(amount) * 100)}%)`);
}

/** Bật engine, kèm dòng trạng thái nói thật khi khởi động lâu. Engine nằm trên ổ HDD
 *  mà cache file của Windows đã bị đẩy ra (máy thiếu RAM) thì riêng việc nạp thư viện
 *  Python (hàng chục nghìn file nhỏ) mất vài phút — đo 2026-12-18: hơn 300 s. */
async function startEngine(job: Job): Promise<string> {
  const t0 = Date.now();
  job.stage = 'Khởi động engine (thường chừng nửa phút)…';
  const tick = setInterval(() => {
    const sec = Math.round((Date.now() - t0) / 1000);
    if (sec >= 60) job.stage = `Khởi động engine lâu hơn thường lệ (${sec}s) — đang nạp thư viện từ ổ đĩa; ổ cứng HDD hoặc máy thiếu RAM sẽ chậm, vẫn đang chạy…`;
  }, 5000);
  try { return await ensureRunning(); } finally { clearInterval(tick); }
}

async function executeAuto(job: Job): Promise<void> {
  const steps = job.auto!;
  const getBase = async (): Promise<string> => {
    if (!job.base) job.base = await startEngine(job);
    return job.base;
  };
  const notes: string[] = [];
  let v = job.v;
  // Chủ thể vừa ghép / giữ lại (co vào vài px): bước xoá / vẽ / hài hoà SAU đó không
  // được vẽ đè vào trong. Trợ lý hay thêm "harmonize" trùm cả người vừa ghép → SD 1.5
  // vẽ lại ở 512 rồi phóng lên: mặt mờ và đổi nét (đo trên ảnh thật 2026-12-17).
  let protect: { bin: Buffer; w: number; h: number } | null = null;
  const v0 = job.v, results: number[] = [];
  for (const [i, step] of steps.entries()) {
    if (job.cancel) throw new Error('__cancelled');
    // Nhánh mới từ ảnh gốc / kết quả một bước trước (mỗi người một ảnh…): vùng bảo vệ của nhánh cũ bỏ.
    if (step.from !== undefined) { v = step.from === 0 ? v0 : results[step.from - 1] ?? v; protect = null; }
    const def = TOOLS.find((t) => t.id === step.tool);
    const name = def?.label ?? AUTO_LABELS[step.tool] ?? step.tool;
    job.stagePrefix = `Bước ${i + 1}/${steps.length} · ${name}`;
    job.status = 'running';
    job.progress = null;
    const tag = `${job.id}-s${i}`;
    let version: VersionView | null;
    try {
      if (step.tool === 'reshape') {
        version = await autoReshape(job, getBase, step, v, tag, notes);
      } else if (step.tool === 'text') {
        job.stage = 'Viết chữ lên ảnh';
        version = await autoText(job.doc, v, step);
      } else if (step.tool === 'crop') {
        job.stage = 'Cắt khung';
        const { ver: cv } = await versionOf(job.doc, v);
        const [x0, y0, x1, y1] = step.box!;
        const x = Math.max(0, Math.round(x0 * cv.w)), y = Math.max(0, Math.round(y0 * cv.h));
        version = await basicApply(job.doc, v, { type: 'crop', x, y, w: Math.max(16, Math.min(cv.w - x, Math.round((x1 - x0) * cv.w))), h: Math.max(16, Math.min(cv.h - y, Math.round((y1 - y0) * cv.h))) });
        protect = null;
      } else if (step.tool === 'adjust') {
        job.stage = 'Áp chỉnh màu';
        version = await basicApply(job.doc, v, { type: 'adjust', ...step.adjust });
      } else if (step.tool === 'insert' || step.tool === 'background') {
        // Ảnh kèm của bước này (nhiều ảnh kèm: trợ lý chỉ bằng refNo, mặc định ảnh 1).
        if (step.refNo === 0) job.ref = { doc: job.doc, v: v0 };
        else if (job.refs.length) job.ref = job.refs[Math.min(job.refs.length, step.refNo ?? 1) - 1];
        let r: { version: VersionView; bin: Buffer | null; w: number; h: number };
        if (step.tool === 'insert' && step.repose) {
          // Đổi tư thế: vẽ lại người trong ảnh kèm ĐỨNG (trên máy / OpenAI), dán mặt thật, rồi
          // ghép người MỚI đó như ảnh kèm bình thường (refPoint / refCut thuộc ảnh kèm cũ → bỏ).
          const stood = await reposeRef(job, getBase, step, `${tag}p`, notes);
          const keep = job.ref;
          job.ref = stood;
          try { r = await autoInsert(job, getBase, { ...step, refPoint: undefined, refCut: undefined }, v, tag, notes); } finally { job.ref = keep; }
        } else {
          r = step.tool === 'insert' ? await autoInsert(job, getBase, step, v, tag, notes) : await autoBackground(job, getBase, step, v, tag);
        }
        version = r.version;
        if (r.bin) {
          const on = r.bin.reduce((n, x) => n + (x ? 1 : 0), 0);
          const inner = erode(r.bin, r.w, r.h, Math.round(Math.min(12, Math.max(3, Math.sqrt(on) * 0.012))) + 2);
          if (protect && protect.w === r.w && protect.h === r.h) for (let k = 0; k < inner.length; k++) inner[k] = inner[k] || protect.bin[k];
          protect = { bin: inner, w: r.w, h: r.h };
          // Bản ghép thô là một phiên bản riêng: hoà mép mà xấu đi thì lùi lại một bước là xong.
          job.versions.push(version);
          job.version = version;
          if (step.tool === 'insert') {
            const lit = await autoRelight(job, getBase, version.v, v, r.bin, step.relightPrompt ?? '', `${tag}l`).catch((e: Error) => {
              if (e.message === '__cancelled') throw e;
              notes.push(`${name}: chưa chỉnh được ánh sáng (${e.message})`);
              return null;
            });
            if (lit) { job.versions.push(lit); job.version = lit; version = lit; }
          }
          const blended = await (job.cloud ? cloudBlend(job, version.v, r.bin, r.w, r.h, step.prompt ?? '', notes) : blendEdge(job, getBase, version.v, r.bin, r.w, r.h, step.prompt ?? '', `${tag}e`)).catch((e: Error) => {
            if (e.message === '__cancelled') throw e;
            notes.push(`${name}: chưa hoà được mép (${e.message})`);
            return null;
          });
          if (blended) { v = version.v; version = blended; } else { job.versions.pop(); }
        }
      } else if (step.tool === 'cutout' || step.tool === 'upscale') {
        const options: RunOptions = step.tool === 'cutout' ? { background: step.background ?? 'transparent' }
          : { scale: step.scale ?? 2, quality: hardware().device === 'cuda' ? 'best' : 'fast' };
        version = (await runTask(job, await getBase(), { tool: step.tool, v, mask: null, prompt: '', options, tag })).version;
      } else {
        // Có OpenAI: bước "hài hoà" chạy SD 1.5 trên máy sẽ vẽ đè làm xấu lại vùng OpenAI vừa vẽ
        // (mặt người thành mặt hoạt hình — 2026-12-22). OpenAI tự khớp ánh sáng với quanh vùng.
        if (job.cloud && step.tool === 'harmonize') { notes.push(`${name}: bỏ qua — đã dùng OpenAI, không vẽ đè bằng model trên máy`); continue; }
        const region = await autoRegion(job, getBase, step, v, tag);
        {
          const { data: mk, info } = await sharp(region.mask).toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
          let on = 0;
          for (let k = 0; k < mk.length; k++) if (mk[k] > 127) on++;
          notes.push(`${def?.label ?? step.tool}: ${region.how} (vùng phủ ${(on / mk.length * 100).toFixed(1)}% ảnh)`);
          // Xoá vùng lớn: chừa người bên cạnh (tay / vai họ lấn vào vùng nới).
          if (step.tool === 'remove' && on / mk.length >= 0.01 && toolState('select').ready) {
            job.stage = 'Tìm người bên cạnh để chừa ra';
            const lab = (await runTask(job, await getBase(), { tool: 'select', v, mask: null, prompt: '', options: { text: 'person', threshold: 0.3, maxDetections: 20, labels: true }, tag: `${tag}n` })).mask;
            if (lab && lab.length === mk.length) {
              const r = spareNeighbours(mk, lab, info.width, info.height);
              if (r.spared && r.px < on * 0.6) {
                region.mask = await gray(mk, info.width, info.height).png({ compressionLevel: 1 }).toBuffer();
                notes.push(`${def?.label ?? step.tool}: chừa ${r.spared} người bên cạnh (${(r.px / mk.length * 100).toFixed(1)}% ảnh)`);
              }
              if (process.env.DEVBOX_IMAGE_DEBUG_DIR) await gray(mk, info.width, info.height).png().toFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${tag}-remove-mask.png`)).catch(() => {});
            }
          }
        }
        if (protect) {
          const { data, info } = await sharp(region.mask).toColourspace('b-w').resize(protect.w, protect.h, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
          let left = 0, cut = 0;
          for (let k = 0; k < info.width * info.height; k++) {
            if (data[k] > 127 && protect.bin[k]) { data[k] = 0; cut++; }
            if (data[k] > 127) left++;
          }
          if (cut) {
            if (left < data.length * 0.0005) { notes.push(`${name}: bỏ qua — vùng nằm gọn trong chủ thể vừa ghép (không vẽ lại mặt người)`); continue; }
            region.mask = await gray(data, info.width, info.height).png({ compressionLevel: 1 }).toBuffer();
            notes.push(`${name}: chừa phần trong chủ thể vừa ghép`);
          }
        }
        const options: RunOptions = step.tool === 'harmonize' ? { strength: step.strength ?? 0.4 } : {};
        if (step.tool === 'remove') {
          const rm = await sharp(region.mask).toColourspace('b-w').raw().toBuffer();
          let on = 0; for (let k = 0; k < rm.length; k++) if (rm[k] > 127) on++;
          // Lỗ ≥ 10% ảnh: LaMa ở 512 thay vì 1024 (1024 ra mảng sương nhoè, đo 2026-12-22).
          if (on / rm.length >= 0.1) options.lamaTarget = 512;
        }
        const viaCloud = job.cloud && (step.tool === 'remove' || step.tool === 'inpaint');
        // Vẽ lại vùng chạm một khuôn mặt (bỏ mũ / kính…): phần mặt thật đang nhìn thấy bị KHOÁ, OpenAI chỉ
        // vẽ phần bị che — xem `visibleFaces`.
        const face = viaCloud && step.tool === 'inpaint' && toolState('select').ready
          ? await visibleFaces(job, getBase, v, region.mask, `${tag}f`).catch(() => null) : null;
        // Bỏ mũ / nón: QUAI dưới cằm nằm ngoài vùng "mũ" SAM chọn nên còn nguyên (trợ lý kiểm chê ở mọi lượt
        // 2026-12-22). Tìm "chin strap" quanh mặt: mảnh nhỏ (< 1,5% ảnh), nằm gần mặt → gộp vào vùng vẽ.
        if (face && /\b(hat|cap|helmet|bonnet)\b/i.test(step.target ?? '')) {
          const { ver: sv } = await versionOf(job.doc, v);
          job.stage = 'Tìm quai mũ quanh khuôn mặt';
          const sm = (await runTask(job, await getBase(), { tool: 'select', v, mask: null, prompt: '', options: { text: 'chin strap', threshold: 0.3, maxDetections: 3 }, tag: `${tag}q` }).catch(() => null))?.mask;
          if (sm && sm.length === sv.w * sv.h) {
            // Gần mặt HOẶC gần vùng mũ (quai vòng dưới cằm nằm cách phần mặt nhìn thấy một quãng).
            const rmS = await sharp(region.mask).toColourspace('b-w').resize(sv.w, sv.h, { fit: 'fill' }).raw().toBuffer();
            const both = Buffer.from(face); for (let k = 0; k < both.length; k++) if (rmS[k] > 127) both[k] = 255;
            const nearFace = dilate(both, sv.w, sv.h, Math.round(Math.min(sv.w, sv.h) * 0.1));
            let on = 0, close = 0;
            for (let k = 0; k < sm.length; k++) if (sm[k]) { on++; if (nearFace[k]) close++; }
            if (process.env.DEVBOX_IMAGE_DEBUG_DIR) await gray(sm, sv.w, sv.h).png().toFile(path.join(process.env.DEVBOX_IMAGE_DEBUG_DIR, `${tag}-strap.png`)).catch(() => {});
            if (on > 20 && on < sm.length * 0.015 && close > on * 0.5) {
              const rm0 = await sharp(region.mask).toColourspace('b-w').resize(sv.w, sv.h, { fit: 'fill' }).raw().toBuffer();
              const wide = dilate(sm, sv.w, sv.h, Math.max(2, Math.round(Math.min(sv.w, sv.h) * 0.004)));
              for (let k = 0; k < wide.length; k++) if (wide[k]) { rm0[k] = 255; face[k] = 0; }
              region.mask = await gray(rm0, sv.w, sv.h).png({ compressionLevel: 1 }).toBuffer();
              notes.push(`${name}: gộp quai mũ (${(on / sm.length * 100).toFixed(2)}% ảnh) vào vùng vẽ`);
            }
          }
        }
        version = viaCloud
          ? await cloudRegionEdit(job, step, v, region.mask, `${def?.label ?? step.tool} (OpenAI)`, notes, undefined, face ?? undefined)
          : (await runTask(job, await getBase(), { tool: step.tool, v, mask: region.mask, prompt: step.prompt ?? '', options, tag })).version;
        // Xoá vật LỚN (người…): LaMa lấp vùng rộng bằng một mảng nhoè nâu xám (đo 2026-12-18:
        // xoá bé trai sau kệ gỗ). Vẽ lại vừa phải bằng SD theo mô tả phần nền phía sau để
        // có vân / cạnh kệ thật. Vùng nhỏ thì LaMa đã tốt, bỏ qua (thêm ~35 s).
        if (version && !viaCloud && step.tool === 'remove' && toolState('harmonize').ready) {
          const mk = await sharp(region.mask).toColourspace('b-w').raw().toBuffer();
          let on = 0;
          for (let k = 0; k < mk.length; k++) if (mk[k] > 127) on++;
          const big = on / mk.length;
          if (big >= 0.03) {
            // Lần 1 vẽ ra người mới → vẽ lại một lần nữa (hạt giống khác) trước khi lùi về LaMa: bản
            // LaMa của vùng lớn vẫn là vệt nhoè (đo 2026-12-22).
            // Lần 3 (thêm 2026-12-22): hai lần đầu cùng vẽ bé quỳ (seed khác vẫn kéo dài người cạnh) → vẽ
            // nhẹ hơn (0,45) và chỉ tả sàn / kệ trống: ít "sáng tác" hơn, vẫn đỡ nhoè hơn bản LaMa.
            const TRIES = 3;
            for (let attempt = 0; attempt < TRIES; attempt++) {
            job.stage = attempt ? `Vẽ lại phần nền lần ${attempt + 1} (lần trước có người lạ)` : 'Vẽ lại phần nền sau vật vừa xoá';
            const fill = (await runTask(job, await getBase(), {
              tool: 'harmonize', v: version.v, mask: region.mask,
              prompt: attempt === TRIES - 1 ? `${step.prompt ? `${step.prompt}, ` : ''}empty floor, empty space, nobody` : step.prompt || 'empty background, natural continuation of the surroundings, no people',
              // Không cho model "điền" người / đồ vật mới vào chỗ trống (đo 2026-12-18: còn một
              // bóng tối hình đồ chơi trên kệ sau khi xoá bé trai).
              // Đã thử 2026-12-22: vùng ≥ 10% ảnh vẽ lại ở 0,85 → một lần SD vẽ thêm người (bị chặn),
              // lần kia vẫn nhoè. Giữ 0,6; vùng lớn được LaMa chạy ở ~512 (xem lệnh remove).
              options: { strength: attempt === TRIES - 1 ? 0.45 : 0.6, // Tên đồ vật cụ thể: SD 1.5 hiểu "object" chung chung kém (đo 2026-12-22: lấp vùng ~30% ảnh bằng
              // túi vải nâu, hộp gỗ).
              avoid: 'person, people, child, figure, silhouette, toy, object, bag, sack, cushion, pillow, blanket, cloth, box, crate, cabinet, furniture, chair, dark shape, shadow, blurry, smudge, fog' }, tag: `${tag}f${attempt}`,
            })).version;
            // SD đôi khi VẼ THÊM người mới vào chỗ vừa xoá dù đã dặn tránh (gặp 2026-12-21: xoá bé
            // ngồi → hiện một em bé tóc vàng lạ). Kiểm bằng SAM "person" trong lõi vùng xoá (co mép
            // để không tính người bên cạnh được chừa): có người chiếm > 6% lõi → bỏ bản vẽ, giữ LaMa.
            let fillOk = !!fill;
            if (fill && toolState('select').ready) {
              job.stage = 'Kiểm chỗ vừa xoá không có người mới';
              const W0 = fill.w, H0 = fill.h;
              const core = erode(await sharp(region.mask).toColourspace('b-w').resize(W0, H0).raw().toBuffer(), W0, H0, Math.max(4, Math.round(Math.min(W0, H0) * 0.02)));
              // So với bản LaMa (cùng vùng): người có sẵn chạm vào vùng xoá (bé ngồi cạnh) có ở CẢ
              // HAI bản — chỉ phần người TĂNG thêm mới là người SD vẽ ra (đo 2026-12-21: không so
              // thì báo nhầm 48%, bỏ bản nền tốt, giữ bản LaMa nhoè).
              // Đếm điểm là NGƯỜI ở bản vẽ lại mà KHÔNG là người ở bản LaMa (không lấy hiệu hai tỉ lệ:
              // đo 2026-12-22, phần cậu bé bị LaMa làm nhoè bù trừ cho một bé mới SD vẽ nối vào cậu ấy).
              const people = async (vv: number, k: string): Promise<Buffer | null | undefined> => {
                const pr = await runTask(job, await getBase(), { tool: 'select', v: vv, mask: null, prompt: '', options: { text: 'person', maxDetections: 10, threshold: 0.35 }, tag: `${tag}${k}${attempt}` }).catch(() => undefined);
                if (pr === undefined) return undefined;
                return pr.mask && pr.mask.length === W0 * H0 ? pr.mask : null;
              };
              const after = await people(fill.v, 'p');
              if (after) {
                const before = await people(version.v, 'q');
                if (before !== undefined) {
                  // Mốc thứ hai: tổng phần NGƯỜI trong lõi bản vẽ lại (lõi nằm trong vùng xoá nên người
                  // được chừa không chạm tới). Bản LaMa nhoè hay bị SAM gộp mảng nhoè vào người bên cạnh
                  // → bản vẽ lại "kéo dài" người đó thành cả thân mới vẫn lọt mốc LaMa (đo 2026-12-22: bé
                  // áo đỏ ở mép thành bé quỳ chiếm chỗ bé vừa xoá). Vẽ nốt phần bị che của người cạnh thì
                  // nhỏ — chỉ chặn khi người chiếm > 25% lõi.
                  let cn = 0, added = 0, grown = 0;
                  for (let q = 0; q < core.length; q++) if (core[q] > 127) {
                    cn++;
                    if (after[q] > 127) {
                      if (!(before && before[q] > 127)) added++;
                      grown++;
                    }
                  }
                  const pa = cn ? added / cn : 0, pg = cn ? grown / cn : 0;
                  if (pa > 0.05 || pg > 0.25) {
                    fillOk = false;
                    notes.push(`${name}: bản vẽ lại nền ${attempt ? `lần ${attempt + 1} ` : ''}có người mới (${Math.round(Math.max(pa, pg) * 100)}% chỗ xoá) — ${attempt === TRIES - 1 ? 'giữ bản LaMa' : 'vẽ lại lần nữa'}`);
                  }
                }
              }
            }
            // Giữ bản LaMa làm phiên bản riêng: bản vẽ lại hỏng / xấu thì lùi một bước.
            if (fill && fillOk) { job.versions.push(version); version = fill; break; }
            if (!fill) break;
            }
          }
        }
      }
    } catch (e) {
      // Bước sau hỏng: các bước trước ĐÃ thành phiên bản — giữ lại, báo rõ dừng ở đâu.
      if ((e as Error).message === '__cancelled' || job.cancel || job.versions.length === 0) throw e;
      job.note = `Dừng ở bước ${i + 1}/${steps.length} (${name}): ${(e as Error).message}`;
      job.stagePrefix = '';
      return;
    }
    if (!version) throw new Error('Bước không trả về ảnh.');
    job.versions.push(version);
    job.version = version;
    v = version.v;
    results[i] = v;
  }
  if (steps.some((s) => s.from !== undefined)) {
    // Nhiều nhánh: kết quả cuối của mỗi nhánh là một ảnh riêng — nói rõ phiên bản nào.
    const ends = steps.map((_, i) => i).filter((i) => results[i] !== undefined && !steps.slice(i + 1).some((s, k) => s.from === undefined ? k === 0 : s.from === i + 1));
    if (ends.length > 1) notes.push(`Ra ${ends.length} ảnh riêng: ${ends.map((i) => `phiên bản ${results[i]} (bước ${i + 1}${steps[i].label ? ` — ${steps[i].label}` : ''})`).join('; ')}`);
  }
  job.stagePrefix = '';
  // Gộp với ghi chú các bước đã tự đặt (vd "không chọn riêng được người…").
  job.note = [job.note, ...notes].filter(Boolean).join(' · ') || null;
}

/** "text": viết chữ (có dấu tiếng Việt) vào khung `box`, tự chọn cỡ chữ lớn nhất vừa khung, tự
 *  ngắt dòng; viền tương phản mỏng để đọc được trên mọi nền. Không cần engine. */
async function autoText(docId: string, v: number, step: AutoStep): Promise<VersionView> {
  const { ver, file } = await versionOf(docId, v);
  const [x0, y0, x1, y1] = step.box!;
  const bw = Math.max(20, (x1 - x0) * ver.w), bh = Math.max(12, (y1 - y0) * ver.h);
  const words = step.text!.split('\n').map((l) => l.split(/\s+/).filter(Boolean));
  // Ước bề ngang chữ ≈ 0,56 em (in đậm, có dấu) — chọn cỡ lớn nhất mà mọi dòng vừa khung.
  const wrap = (size: number): string[] => {
    const max = bw / (size * 0.56), out: string[] = [];
    for (const para of words) {
      let line = '';
      for (const w of para) { const t = line ? `${line} ${w}` : w; if (t.length > max && line) { out.push(line); line = w; } else line = t; }
      out.push(line);
    }
    return out;
  };
  let size = Math.floor(bh), lines = wrap(size);
  while (size > 8 && (lines.length * size * 1.2 > bh || lines.some((l) => l.length * size * 0.56 > bw))) { size = Math.floor(size * 0.92); lines = wrap(size); }
  const color = step.color ?? '#ffffff';
  const lum = parseInt(color.slice(1, 3), 16) * 0.299 + parseInt(color.slice(3, 5), 16) * 0.587 + parseInt(color.slice(5, 7), 16) * 0.114;
  const stroke = lum > 128 ? '#000000' : '#ffffff';
  const family = step.font === 'serif' ? "'Times New Roman', 'Noto Serif', serif" : "'Segoe UI', Arial, 'Noto Sans', sans-serif";
  const weight = step.font === 'normal' || step.font === 'serif' ? 400 : 700;
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lh = size * 1.2, top = y0 * ver.h + (bh - lines.length * lh) / 2 + size * 0.95, cx = (x0 + x1) / 2 * ver.w;
  const tspans = lines.map((l, k) => `<text x="${cx}" y="${top + k * lh}">${esc(l)}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ver.w}" height="${ver.h}"><g font-family="${family}" font-weight="${weight}" font-size="${size}" text-anchor="middle" fill="${color}" stroke="${stroke}" stroke-width="${Math.max(1, size / 14)}" paint-order="stroke" stroke-linejoin="round">${tspans}</g></svg>`;
  const img = sharp(file, { limitInputPixels: MAX_PIXELS }).composite([{ input: Buffer.from(svg), top: 0, left: 0 }]);
  return addVersion(docId, img, `Thêm chữ "${step.text!.slice(0, 30)}"`);
}

/** Đường dẫn file meta — cho script kiểm tra. */
export const _workDir = (): string => WORK_DIR;
export const _readVersion = async (id: string, v: number): Promise<Buffer> => readFileSync((await versionOf(id, v)).file);

/** Cho script đo: tô lại màu áo / quần trên ảnh RGB thô (không cần engine). */
export const _recolorWear = recolorWear;
export const _clothRgb = clothRgb;

/** Cho script đo: khung da trong khung mặt. */
export const _skinRows = skinRows;

/** Cho script đo: tìm hai mắt trong khung mặt. */
export const _findEyes = findEyes;
export const _faceSkinMask = faceSkinMask;
export const _ellipseBox = ellipseBox;

export const _autoText = autoText;
export const _poseSkeleton = poseSkeleton;
export const _poseRatios = poseRatios;
