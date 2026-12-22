// Chạy lại KHÂU TRỘN của "vẽ lại vùng chạm mặt bằng OpenAI" (dán bản vẽ + mặt thật) từ ảnh debug
// (DEVBOX_IMAGE_DEBUG_DIR) — không gọi OpenAI / engine, vài giây một lượt. SHIFT=<px> dời bản vẽ để thử
// ngưỡng khớp; MINCORR đổi ngưỡng; CW / CH = cỡ khung đã gửi (ghi trong ghi chú lượt chạy).
//   tsx scripts/replay-cloud-face.ts <orig> <debugDir> <cloudStamp> <faceVisible.png> <out.jpg>
import sharp from 'sharp';
import path from 'node:path';
import { _blendCloudFace } from '../lib/imageServer';
(async () => {
  const [, , origF, dir, stamp, faceF, outF] = process.argv;
  const o = await sharp(origF).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = o.info.width, H = o.info.height, cw = Number(process.env.CW ?? 635), ch = Number(process.env.CH ?? 423);
  const inS = await sharp(path.join(dir, `cloud-${stamp}-in.png`)).removeAlpha().resize(cw, ch, { fit: 'fill' }).raw().toBuffer();
  const sad = (cx: number, cy: number, st: number) => { let s = 0; for (let y = 0; y < ch; y += st) for (let x = 0; x < cw; x += st) { const q = ((cy + y) * W + cx + x) * 3, p = (y * cw + x) * 3; s += Math.abs(o.data[q] - inS[p]) + Math.abs(o.data[q + 1] - inS[p + 1]); } return s; };
  let best = [0, 0, Infinity];
  for (let cy = 0; cy <= H - ch; cy += 6) for (let cx = 0; cx <= W - cw; cx += 6) { const s = sad(cx, cy, 12); if (s < best[2]) best = [cx, cy, s]; }
  for (let cy = Math.max(0, best[1] - 6); cy <= Math.min(H - ch, best[1] + 6); cy++) for (let cx = Math.max(0, best[0] - 6); cx <= Math.min(W - cw, best[0] + 6); cx++) { const s = sad(cx, cy, 6); if (s < best[2]) best = [cx, cy, s]; }
  const [cx, cy] = best;
  const back = await sharp(path.join(dir, `cloud-${stamp}-out.png`)).removeAlpha().resize(cw, ch, { fit: 'fill' }).raw().toBuffer();
  { const sh = Number(process.env.SHIFT ?? 0); if (sh) { const t = Buffer.from(back); for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const sx = Math.min(cw - 1, Math.max(0, x - sh)), sy = Math.min(ch - 1, Math.max(0, y - Math.round(sh / 2))); for (let c = 0; c < 3; c++) back[(y * cw + x) * 3 + c] = t[(sy * cw + sx) * 3 + c]; } } }
  const growA = await sharp(path.join(dir, `cloud-${stamp}-mask.png`)).extractChannel('alpha').resize(cw, ch, { fit: 'fill' }).negate().toColourspace('b-w').raw().toBuffer();
  const grow = Buffer.from(growA.map((v: number) => (v > 127 ? 255 : 0)));
  const faceFull = await sharp(faceF).toColourspace('b-w').raw().toBuffer();
  const face = Buffer.alloc(cw * ch), origC = Buffer.alloc(cw * ch * 3);
  for (let y = 0; y < ch; y++) { faceFull.copy(face, y * cw, (cy + y) * W + cx, (cy + y) * W + cx + cw); o.data.copy(origC, y * cw * 3, ((cy + y) * W + cx) * 3, ((cy + y) * W + cx + cw) * 3); }
  for (let k = 0; k < face.length; k++) { face[k] = face[k] > 127 && !grow[k] ? 255 : 0; }
  const feather = Math.max(2, Math.round(Math.min(cw, ch) * 0.012));
  const r = await _blendCloudFace(origC, back, grow, face, cw, ch, feather, Number(process.env.MINCORR ?? 0.5));
  console.log('box', cx, cy, 'feather', feather, 'ok', r.ok, 'corr', r.corr.toFixed(3), 'aiShare', r.aiShare.toFixed(3), 'shift', r.shift.join(','));
  const ex = { left: Math.round(cw * 0.24), top: Math.round(ch * 0.14), width: Math.round(cw * 0.56), height: Math.round(ch * 0.8) };
  const png = (b: Buffer) => sharp(b, { raw: { width: cw, height: ch, channels: 3 } }).extract(ex).png().toBuffer();
  const parts = [await png(origC), await png(back), await png(r.rgb)];
  await sharp({ create: { width: ex.width * 3 + 12, height: ex.height, channels: 3, background: '#f0f' } }).composite(parts.map((input, i) => ({ input, left: i * (ex.width + 6), top: 0 }))).jpeg({ quality: 93 }).toFile(outF);
  process.exit(0);
})();
