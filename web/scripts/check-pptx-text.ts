// Kiểm đọc PowerPoint .pptx → Markdown (lib/fileText.ts: pptxText qua fileToText) — Trợ lý AI.
// Chạy: npm run check:pptx-text
// .pptx dựng tay bằng JSZip: thứ tự trình chiếu NGƯỢC tên file slide, slide ẩn, bảng, nhóm hình, số trang, ghi chú.

import JSZip from 'jszip';
import { fileToText } from '../lib/fileText';

let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `\n    ${extra.replace(/\n/g, '\n    ')}`}`);
  if (!cond) fail++;
};

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const para = (t: string, lvl = 0) => `<a:p>${lvl ? `<a:pPr lvl="${lvl}"/>` : '<a:pPr/>'}<a:r><a:rPr lang="vi-VN"/><a:t>${t}</a:t></a:r></a:p>`;
const sp = (ph: string | null, ...ps: string[]) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ''}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${ps.join('')}</p:txBody></p:sp>`;
const tbl = (rows: string[][]) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/>${
  rows.map((r) => `<a:tr h="1">${r.map((c) => `<a:tc><a:txBody><a:bodyPr/>${para(c)}</a:txBody><a:tcPr/></a:tc>`).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
const slide = (inner: string, hidden = false) => `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS}${hidden ? ' show="0"' : ''}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld></p:sld>`;
const rels = (items: [string, string, string][]) => `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
  items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

async function build(): Promise<string> {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  // Thứ tự trình chiếu: slide2.xml trước, slide1.xml sau.
  z.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${NS}><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`);
  z.file('ppt/_rels/presentation.xml.rels', rels([['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'], ['rId9', 'theme', 'theme/theme1.xml']]));
  z.file('ppt/slides/slide2.xml', slide([
    sp('ctrTitle', para('Kế hoạch Q1 &amp; Q2')),
    sp('body', para('Mục tiêu doanh thu'), para('Tăng 20% &lt;so với&gt; 2025', 1)),
    sp('sldNum', para('5')),
  ].join('')));
  z.file('ppt/slides/_rels/slide2.xml.rels', rels([['rId1', 'notesSlide', '../notesSlides/notesSlide1.xml']]));
  z.file('ppt/notesSlides/notesSlide1.xml', slide([sp('sldImg'), sp('body', para('Nhấn mạnh con số 20%.')), sp('sldNum', para('1'))].join('')));
  z.file('ppt/slides/slide1.xml', slide([
    sp('title', para('Phân công')),
    tbl([['Việc', 'Người'], ['Thiết kế | UI', 'Lan']]),
    `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp(null, para('Trong nhóm A'))}${sp(null, para('Trong nhóm B'))}</p:grpSp>`,
  ].join(''), true));
  return (await z.generateAsync({ type: 'nodebuffer' })).toString('base64');
}

async function main() {
  const r = await fileToText('ke-hoach.pptx', await build());
  const want = [
    '## Slide 1 — Kế hoạch Q1 & Q2',
    '- Mục tiêu doanh thu\n  - Tăng 20% <so với> 2025',
    '> Ghi chú người thuyết trình: Nhấn mạnh con số 20%.',
    '## Slide 2 — Phân công (slide ẩn)',
    '| Việc | Người |\n| --- | --- |\n| Thiết kế \\| UI | Lan |',
    '- Trong nhóm A',
    '- Trong nhóm B',
  ].join('\n\n');
  ok('pptx: thứ tự trình chiếu, tiêu đề, cấp thụt, bảng, nhóm, ghi chú, slide ẩn; bỏ số trang', r.text === want, `nhận:\n${r.text}\nmong:\n${want}`);
  ok('pptx: ghi chú cho người dùng', r.note === '2 slide · 1 slide có ghi chú' && r.kind === 'PPTX', `${r.note} ${r.kind}`);

  let err = '';
  try { await fileToText('hong.pptx', Buffer.from('not a zip').toString('base64')); } catch (e) { err = (e as Error).message; }
  ok('pptx hỏng → lỗi rõ', err.startsWith('hong.pptx: không đọc được'), err);

  const z = new JSZip(); z.file('word/document.xml', '<x/>');
  err = '';
  try { await fileToText('nham.pptx', (await z.generateAsync({ type: 'nodebuffer' })).toString('base64')); } catch (e) { err = (e as Error).message; }
  ok('zip không phải PowerPoint → lỗi rõ', err.includes('không phải file PowerPoint'), err);

  console.log(fail ? `\nTHẤT BẠI: ${fail} ca` : '\nOK');
  process.exit(fail ? 1 : 0);
}

void main();
