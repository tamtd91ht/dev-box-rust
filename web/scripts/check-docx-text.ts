// Kiểm đọc Word .docx → Markdown (lib/fileText.ts: htmlToMarkdown + fileToText) — Trợ lý AI, menu OpenAI / Claude.
// Chạy: npm run check:docx-text

import JSZip from 'jszip';
import { fileToText, htmlToMarkdown } from '../lib/fileText';

let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `\n    ${extra.replace(/\n/g, '\n    ')}`}`);
  if (!cond) fail++;
};

/** .docx tối thiểu (document.xml) dựng bằng JSZip. */
async function docx(body: string): Promise<string> {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return (await z.generateAsync({ type: 'nodebuffer' })).toString('base64');
}
const p = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const tc = (...ps: string[]) => `<w:tc>${ps.map(p).join('')}</w:tc>`;
const tr = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;

async function main() {
  // ── htmlToMarkdown (HTML kiểu mammoth) ──
  ok('tiêu đề + đoạn', htmlToMarkdown('<h1>Báo cáo</h1><p>Nội dung <strong>đậm</strong>.</p><h2>Mục 1</h2>') === '# Báo cáo\n\nNội dung đậm.\n\n## Mục 1');
  ok('danh sách lồng + số', htmlToMarkdown('<ul><li>A<ul><li>A1</li></ul></li><li>B</li></ul><ol><li>Một</li><li>Hai</li></ol>') === '- A\n\n  - A1\n\n- B\n\n1. Một\n\n2. Hai',
    JSON.stringify(htmlToMarkdown('<ul><li>A<ul><li>A1</li></ul></li><li>B</li></ul><ol><li>Một</li><li>Hai</li></ol>')));
  ok('li chứa p giữ dấu đầu dòng', htmlToMarkdown('<ul><li><p>Ý một</p></li></ul>') === '- Ý một', JSON.stringify(htmlToMarkdown('<ul><li><p>Ý một</p></li></ul>')));
  ok('thực thể HTML', htmlToMarkdown('<p>a &amp; b &lt;c&gt; &#39;d&#39; &#x41;</p>') === "a & b <c> 'd' A");
  const nested = htmlToMarkdown('<table><tr><td><p>X</p></td><td><table><tr><td>n1</td><td>n2</td></tr></table></td></tr></table>');
  ok('bảng lồng trải vào ô cha', nested === '| X | n1 / n2 |\n| --- | --- |', JSON.stringify(nested));
  ok('bảng trống bỏ qua', htmlToMarkdown('<p>a</p><table><tr><td></td></tr></table><p>b</p>') === 'a\n\nb');
  ok('ảnh bỏ', htmlToMarkdown('<p>trước<img src="" />sau</p>') === 'trướcsau');

  // ── .docx thật qua fileToText ──
  const data = await docx([
    p('Biên bản họp dự án'),
    p('Ngày 10/12/2026 tại Hà Nội — R&amp;D &lt;nội bộ&gt;.'),
    `<w:tbl>${tr(tc('Việc'), tc('Người làm'), tc('Hạn'))}${tr(tc('Sửa lỗi đăng nhập', 'ưu tiên cao'), tc('Tâm'), tc('12/12'))}${tr(tc('Viết tài liệu | API'), tc('Lan'))}</w:tbl>`,
    p('Kết luận: phát hành thứ Sáu.'),
  ].join(''));
  const r = await fileToText('bien-ban.docx', data);
  const want = [
    'Biên bản họp dự án',
    'Ngày 10/12/2026 tại Hà Nội — R&D <nội bộ>.',
    '| Việc | Người làm | Hạn |\n| --- | --- | --- |\n| Sửa lỗi đăng nhập ưu tiên cao | Tâm | 12/12 |\n| Viết tài liệu \\| API | Lan |  |',
    'Kết luận: phát hành thứ Sáu.',
  ].join('\n\n');
  ok('docx: giữ bảng thành bảng Markdown', r.text === want, `nhận:\n${r.text}\nmong:\n${want}`);
  ok('docx: kind / không cắt', r.kind === 'DOCX' && !r.truncated);

  let err = '';
  try { await fileToText('hong.docx', Buffer.from('not a zip').toString('base64')); } catch (e) { err = (e as Error).message; }
  ok('docx hỏng → lỗi rõ', err.startsWith('hong.docx: không đọc được'), err);

  console.log(fail ? `\nTHẤT BẠI: ${fail} ca` : '\nOK');
  process.exit(fail ? 1 : 0);
}

void main();
