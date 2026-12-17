// Kiểm bộ đọc / ghi .pptx của tab Office › PowerPoint (lib/pptxClient.ts), không cần UI.
//   npm run check:pptx-edit                 — file trắng tự tạo trong thư mục tạm
//   npm run check:pptx-edit -- <file.pptx>  — thêm: mở + lưu thử một BẢN SAO của file thật
// Sau mỗi lần lưu: mọi Override trong [Content_Types].xml và mọi quan hệ nội bộ phải trỏ tới part có thật.
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import JSZip from 'jszip';

process.env.OFFICE_TOOL_ENABLED = 'true';
process.env.OFFICE_ALLOW_WRITE = 'true';

let failed = 0;
const ok = (cond: unknown, msg: string) => {
  if (cond) console.log(`  ✓ ${msg}`);
  else { failed++; console.log(`  ✗ ${msg}`); }
};

async function integrity(file: string, baseline: string[] = []): Promise<string[]> {
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const ct = await zip.file('[Content_Types].xml')!.async('string');
  const missing: string[] = [];
  for (const m of ct.matchAll(/PartName="\/([^"]+)"/g)) if (!zip.file(m[1])) missing.push(`override ${m[1]}`);
  for (const name of Object.keys(zip.files)) {
    if (!name.endsWith('.rels')) continue;
    // 'ppt/slides/_rels/slide1.xml.rels' → thư mục 'ppt/slides'; '_rels/.rels' → gốc.
    const dir = name.split('/').slice(0, -2);
    const xml = await zip.file(name)!.async('string');
    for (const r of xml.matchAll(/<Relationship [^>]*>/g)) {
      if (/TargetMode="External"/.test(r[0])) continue;
      const target = /Target="([^"]+)"/.exec(r[0])![1];
      const stack = target.startsWith('/') ? [] : [...dir];
      for (const seg of target.replace(/^\//, '').split('/')) { if (seg === '..') stack.pop(); else stack.push(seg); }
      if (!zip.file(stack.join('/'))) missing.push(`${name} → ${target}`);
    }
  }
  const fresh = missing.filter((m) => !baseline.includes(m));
  ok(fresh.length === 0, `toàn vẹn gói${fresh.length ? ': thiếu ' + fresh.slice(0, 5).join(', ') : ''}${baseline.length ? ` (bỏ qua ${baseline.length} lỗi có sẵn trong file gốc)` : ''}`);
  return missing;
}

async function main() {
  const { createPptx, openPptx, savePptx } = await import('../lib/pptxClient');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pptx-check-'));
  console.log('File trắng');
  let doc = await createPptx({ dir, name: 'blank' });
  ok(doc.slides.length === 1, '1 slide');
  ok(doc.w === 12192000 && doc.h === 6858000, 'khổ 16:9');
  ok(doc.layouts.length === 4, `4 layout (${doc.layouts.map((l) => l.name).join(', ')})`);
  ok(doc.canAddNotes, 'có notes master');
  const s1 = doc.slides[0];
  const title = s1.shapes.find((s) => s.ph === 'ctrTitle');
  ok(title?.editable && title.prompt === 'Click to add title', 'title placeholder sửa được, có prompt');
  ok(title && title.paras?.[0]?.endSz === 60, `cỡ chữ tiêu đề kế thừa từ layout = 60 (${title?.paras?.[0]?.endSz})`);
  ok(title && Math.abs(title.y - 1122363) < 2, 'vị trí kế thừa từ layout');
  await integrity(doc.path);

  console.log('Lưu: sửa chữ, thêm slide từ layout, nhân bản, ghi chú');
  const content = doc.layouts.find((l) => l.name === 'Title and Content')!;
  const keyOf = (ph: string) => content.preview.shapes.find((s) => s.ph === ph || (ph === 'body' && s.ph === 'obj'))?.key;
  let r = await savePptx({
    path: doc.path, mtimeMs: doc.mtimeMs, slides: [
      { id: s1.id, text: { [title!.key]: ['Xin chào & <PowerPoint>'] }, fmt: { [title!.key]: { b: true, color: '#c00000' } }, notes: 'Ghi chú 1\ndòng 2' },
      { id: 'new:1', from: { layout: content.id }, text: { [keyOf('title')!]: ['Mục lục'], [keyOf('body')!]: ['Một', 'Hai\vba'] } },
      { id: 'new:2', from: { dup: s1.id } },
    ],
  });
  doc = r.doc;
  ok(doc.slides.length === 3, '3 slide');
  const t1 = doc.slides[0].shapes.find((s) => s.ph === 'ctrTitle')!;
  ok(t1.paras![0].runs.map((x) => x.t).join('') === 'Xin chào & <PowerPoint>', 'chữ tiêu đề đã lưu (ký tự đặc biệt)');
  ok(t1.paras![0].runs[0].b && t1.paras![0].runs[0].color === '#c00000', 'đậm + màu đã lưu');
  ok(doc.slides[0].notes === 'Ghi chú 1\ndòng 2', `ghi chú đã lưu (${JSON.stringify(doc.slides[0].notes)})`);
  const body = doc.slides[1].shapes.find((s) => s.ph === 'body' || s.ph === undefined && s.editable);
  ok(body && body.paras!.length === 2 && body.paras![1].runs.map((x) => x.t).join('') === 'Hai\vba', 'slide mới: 2 đoạn, có ngắt dòng');
  ok(body && body.paras![0].bullet, 'slide mới: đoạn nội dung có bullet từ master');
  ok(doc.slides[2].shapes.find((s) => s.ph === 'ctrTitle')!.paras![0].runs.length === 0, 'bản nhân bản lấy nội dung trong FILE (trước khi sửa)');
  await integrity(doc.path);

  console.log('Lưu: đổi thứ tự + xoá');
  r = await savePptx({ path: doc.path, mtimeMs: doc.mtimeMs, slides: [{ id: doc.slides[1].id }, { id: doc.slides[0].id }] });
  doc = r.doc;
  ok(doc.slides.length === 2 && doc.slides[0].shapes.some((s) => s.paras?.[0]?.runs[0]?.t === 'Mục lục'), 'đã đổi thứ tự, đã xoá slide 3');
  await integrity(doc.path);
  const zip = await JSZip.loadAsync(await fs.readFile(doc.path));
  ok(!zip.file('ppt/slides/slide3.xml'), 'part của slide đã xoá bị gỡ');

  console.log('Chặn lưu khi file đổi ngoài app');
  let stale = false;
  try { await savePptx({ path: doc.path, mtimeMs: doc.mtimeMs - 5000, slides: [{ id: doc.slides[0].id }] }); } catch { stale = true; }
  ok(stale, 'mtime cũ bị từ chối');

  const real = process.argv[2];
  if (real) {
    console.log(`File thật: ${real}`);
    const copy = path.join(dir, 'real-copy.pptx');
    await fs.copyFile(real, copy);
    const before = await fs.readFile(copy);
    console.log('  (bản gốc, chỉ để biết lỗi có sẵn — không tính)');
    const f0 = failed;
    const base = await integrity(copy);
    failed = f0;
    const t0 = Date.now();
    const d = await openPptx(copy);
    console.log(`  mở ${d.slides.length} slide, ${d.layouts.length} layout trong ${Date.now() - t0} ms, ảnh bỏ qua: ${d.imagesSkipped ?? 0}`);
    const shapes = d.slides.flatMap((s) => s.shapes);
    console.log(`  shape: ${shapes.length} (sửa được ${shapes.filter((s) => s.editable).length}, khoá ${shapes.filter((s) => s.lockReason).length}, ảnh ${shapes.filter((s) => s.kind === 'pic').length})`);
    const ed = d.slides[0].shapes.find((s) => s.editable && s.paras?.some((p) => p.runs.length));
    const r2 = await savePptx({
      path: copy, mtimeMs: d.mtimeMs,
      slides: d.slides.map((s, i) => ({ id: s.id, ...(i === 0 && ed ? { text: { [ed.key]: [...ed.paras!.map((p) => p.runs.map((x) => x.t).join('')), 'THÊM'] } } : {}) })),
    });
    ok(r2.doc.slides.length === d.slides.length, 'lưu lại giữ đủ slide');
    const z0 = await JSZip.loadAsync(before), z1 = await JSZip.loadAsync(await fs.readFile(copy));
    const changed: string[] = [];
    for (const n of Object.keys(z0.files)) {
      if (z0.files[n].dir) continue;
      const a = await z0.file(n)!.async('nodebuffer'), b = await z1.file(n)?.async('nodebuffer');
      if (!b || !a.equals(b)) changed.push(n);
    }
    console.log(`  part đổi: ${changed.join(', ') || '(không)'}`);
    ok(changed.every((n) => n === d.slides[0].id || n === 'ppt/presentation.xml'), 'chỉ slide đã sửa (+ presentation.xml) đổi');
    await integrity(copy, base);
  }

  await fs.rm(dir, { recursive: true, force: true });
  console.log(failed ? `\n${failed} kiểm tra hỏng` : '\nTất cả đạt');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
