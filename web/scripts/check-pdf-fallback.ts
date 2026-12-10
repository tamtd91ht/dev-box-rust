// Kiểm phần server của "PDF lớn → chỉ gửi phần chữ" (Trợ lý AI): pdfPageCount + fileToText cho PDF.
// Chạy: npm run check:pdf-fallback
// PDF dựng tay (không cần thư viện tạo PDF): mỗi trang một dòng chữ Helvetica; bản "scan" = trang không có chữ.

import { fileToText, pdfPageCount } from '../lib/fileText';
import { AI_LIMITS } from '../lib/aiChat';

let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${extra}`}`);
  if (!cond) fail++;
};

/** PDF `pages` trang; withText=false → trang trống (như bản scan không có lớp chữ). */
function makePdf(pages: number, withText = true): string {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add('');
  const pagesId = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids: number[] = [];
  for (let i = 1; i <= pages; i++) {
    const stream = withText ? `BT /F1 12 Tf 72 720 Td (Page ${i} invoice total ${i * 100} USD) Tj ET` : '';
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1').toString('base64');
}

async function main() {
  ok('ngưỡng: 100 trang / 10 MB gửi nguyên file, nhận tới 20 MB',
    AI_LIMITS.pdfNativeMaxPages === 100 && AI_LIMITS.pdfNativeMaxBytes === 10 * 1048576 && AI_LIMITS.pdfMaxBytes === 20 * 1048576);

  const small = makePdf(3);
  ok('pdfPageCount: 3 trang', (await pdfPageCount(small)) === 3);

  const big = makePdf(150);
  const t0 = Date.now();
  const n = await pdfPageCount(big);
  ok('pdfPageCount: 150 trang (> ngưỡng → rút chữ)', n === 150 && n > AI_LIMITS.pdfNativeMaxPages, String(n));
  console.log(`    (đếm trang mất ${Date.now() - t0} ms)`);

  const r = await fileToText('hoa-don.pdf', big);
  ok('rút chữ: ghi chú số trang', r.note === '150 trang', r.note);
  ok('rút chữ: có chữ trang đầu + trang cuối, chia theo [Trang N]',
    r.text.includes('[Trang 1]\nPage 1 invoice total 100 USD') && r.text.includes('[Trang 150]\nPage 150 invoice total 15000 USD'), r.text.slice(0, 200));
  ok('rút chữ: không cắt', !r.truncated);

  let err = '';
  try { await fileToText('scan.pdf', makePdf(120, false)); } catch (e) { err = (e as Error).message; }
  ok('PDF scan lớn (không lớp chữ) → lỗi rõ', err.includes('PDF không có lớp chữ'), err);

  err = '';
  try { await pdfPageCount(Buffer.from('not a pdf').toString('base64')); } catch (e) { err = (e as Error).message; }
  ok('PDF hỏng → pdfPageCount ném lỗi (client gửi nguyên file như trước)', !!err, err);

  console.log(fail ? `\nTHẤT BẠI: ${fail} ca` : '\nOK');
  process.exit(fail ? 1 : 0);
}

void main();
