// Sửa cấu trúc zip của .xlsx cho ExcelJS 4.4 nạp được — browser-safe (chỉ JSZip), dùng ở server (lib/xlsxLoad.ts:
// menu Office, Trợ lý AI đọc link…) và trình duyệt (lib/speechBatch.ts readWorkbook: Giọng nói › Import file, bảng
// tính đính kèm Trợ lý AI). Chỉ chạy SAU KHI nạp thường đã vỡ đúng các lỗi dưới — file lành không bị đụng tới; sửa
// trong bộ nhớ, file trên đĩa giữ nguyên.
//
// ExcelJS tra các phần phụ của sheet bằng tên + đường dẫn CỐ ĐỊNH mà không kiểm tra, nên file do Excel bản mới /
// Google Sheets / WPS xuất (đặt tên, thư mục khác, đường dẫn tuyệt đối, hoặc rels trỏ tới file không có) làm nó vỡ:
//
//   1. "reading 'anchors'" — `<drawing r:id>` trỏ tới file ExcelJS không nạp vào bảng drawings (chỉ nhận
//      xl/drawings/<chữ+số>.xml), hoặc drawing không có tiền tố `xdr:` (openpyxl, có biểu đồ) mà ExcelJS không
//      parse được. Sửa: gỡ `<drawing/>` đó (biểu đồ vẫn hiện — lib/xlsxCharts đọc thẳng từ zip).
//   2. "reading 'comments'" — ghi chú (comment / note). ExcelJS chỉ nạp xl/commentsN.xml (khoá `../commentsN.xml`) và
//      xl/drawings/vmlDrawingN.vml (khoá `../drawings/vmlDrawingN.vml`), rồi tra `options.comments[rel.Target]` /
//      `options.vmlDrawings[rel.Target]` đúng NGUYÊN VĂN Target trong rels của sheet. Target khác (thư mục con
//      xl/comments/comment1.xml, `/xl/comments1.xml` tuyệt đối, vmlDrawing_1.vml…) hoặc file thiếu → undefined.
//      Sửa: chép phần đó sang tên chuẩn chưa dùng + viết lại Target; file thiếu thì bỏ rel (và `<legacyDrawing>`
//      trỏ tới nó). Ghi chú GIỮ NGUYÊN.

import JSZip from 'jszip';

/** Lỗi ExcelJS mà repairXlsx sửa được. */
export function isRepairableXlsxError(e: unknown): boolean {
  return /reading '(anchors|comments)'|(anchors|comments).*undefined|undefined.*(anchors|comments)/i
    .test(String((e as Error)?.message ?? e));
}

/** Tên drawing ExcelJS chịu nạp: xl/drawings/<chữ+số>.xml (xem exceljs/lib/xlsx/xlsx.js). */
const LOADABLE_DRAWING = /^xl\/drawings\/[a-zA-Z0-9]+\.xml$/;
const CANON_COMMENTS = /^xl\/comments(\d+)\.xml$/;
const CANON_VML = /^xl\/drawings\/vmlDrawing(\d+)\.vml$/;
const REL_COMMENTS = /\/comments$/;
const REL_VML = /\/vmlDrawing$/;

/** Ghép Target của rels (tương đối với thư mục của part) thành tên entry trong zip. */
export function resolveTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = baseDir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** Số chưa dùng kế tiếp cho tên chuẩn (comments<N>.xml / vmlDrawing<N>.vml). */
function allocator(entries: Set<string>, re: RegExp): () => number {
  let n = 0;
  for (const e of entries) { const m = re.exec(e); if (m) n = Math.max(n, Number(m[1])); }
  return () => ++n;
}

/**
 * Sửa zip cho ExcelJS (xem đầu file). Trả bytes mới, hoặc null nếu không có gì để sửa (lỗi do nguyên nhân khác).
 */
export async function repairXlsx(bytes: Uint8Array | ArrayBuffer): Promise<Uint8Array | null> {
  const zip = await JSZip.loadAsync(bytes);
  const entries = new Set(Object.keys(zip.files).filter((n) => !zip.files[n].dir));
  const nextComments = allocator(entries, CANON_COMMENTS);
  const nextVml = allocator(entries, CANON_VML);
  let changed = false;

  for (const name of [...entries]) {
    const m = /^xl\/worksheets\/([^/]+)\.xml$/.exec(name);
    if (!m) continue;
    let sheetXml = await zip.file(name)!.async('string');
    const relsName = `xl/worksheets/_rels/${m[1]}.xml.rels`;
    let relsXml = entries.has(relsName) ? await zip.file(relsName)!.async('string') : '';
    const targets = new Map<string, string>();
    const dropIds = new Set<string>();

    // Ghi chú + VML: đưa về tên chuẩn ExcelJS nạp được; rels trỏ tới file không có → bỏ.
    relsXml = await replaceAsync(relsXml, /<Relationship\b[^>]*>/g, async (tag) => {
      const id = attr(tag, 'Id') ?? '';
      const type = attr(tag, 'Type') ?? '';
      const target = attr(tag, 'Target') ?? '';
      const entry = resolveTarget('xl/worksheets', target);
      targets.set(id, entry);
      const isComments = REL_COMMENTS.test(type);
      const isVml = REL_VML.test(type);
      if (!isComments && !isVml || /TargetMode="External"/.test(tag)) return tag;
      if (!entries.has(entry)) { dropIds.add(id); changed = true; return ''; }
      const canon = isComments ? CANON_COMMENTS : CANON_VML;
      let fileName = entry;
      if (!canon.test(entry)) {
        fileName = isComments ? `xl/comments${nextComments()}.xml` : `xl/drawings/vmlDrawing${nextVml()}.vml`;
        zip.file(fileName, await zip.file(entry)!.async('uint8array'));
        entries.add(fileName);
      }
      const want = isComments ? `../${fileName.slice(3)}` : `../drawings/${fileName.slice('xl/drawings/'.length)}`;
      if (want === target) return tag;
      changed = true;
      return tag.replace(/\bTarget="[^"]*"/, `Target="${want}"`);
    });

    // <legacyDrawing> trỏ tới rel vừa bỏ → gỡ luôn.
    if (dropIds.size) {
      sheetXml = sheetXml.replace(/<(?:\w+:)?legacyDrawing(?:HF)?\b[^>]*?\/>/g, (tag) => {
        const id = /\b(?:r|\w+):id="([^"]+)"/.exec(tag)?.[1];
        return id && dropIds.has(id) ? '' : tag;
      });
    }

    // <drawing> ExcelJS không phân giải được → gỡ (lỗi 'anchors').
    // ExcelJS chỉ hiểu drawing có gốc `<xdr:wsDr>`; file từ openpyxl… ghi `<wsDr xmlns=…>` (không tiền tố) → nó bỏ
    // qua cả file rồi vỡ 'anchors'. Biểu đồ trong drawing được đọc riêng (lib/xlsxCharts), nên gỡ ở đây không mất gì.
    if (/<(?:\w+:)?drawing\b/.test(sheetXml)) {
      const parsable = new Map<string, boolean>();
      for (const entry of targets.values()) {
        if (!LOADABLE_DRAWING.test(entry) || !entries.has(entry) || parsable.has(entry)) continue;
        const head = (await zip.file(entry)!.async('string')).slice(0, 2000);
        parsable.set(entry, /<xdr:wsDr\b/.test(head));
      }
      sheetXml = sheetXml.replace(/<(?:\w+:)?drawing\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?drawing>)/g, (tag) => {
        const id = /\br:id="([^"]+)"|\b\w+:id="([^"]+)"/.exec(tag);
        const entry = targets.get(id?.[1] ?? id?.[2] ?? '');
        if (entry && parsable.get(entry)) return tag;
        changed = true;
        return '';
      });
    }

    zip.file(name, sheetXml);
    if (relsXml) zip.file(relsName, relsXml);
  }

  // ExcelJS reconcile MỌI xl/drawings/*.xml nó nạp (kể cả không sheet nào trỏ tới) → drawing không parse được phải
  // rời khỏi bản sửa, kèm rels của nó. Chỉ bản trong bộ nhớ; file trên đĩa giữ nguyên.
  for (const entry of [...entries]) {
    if (!LOADABLE_DRAWING.test(entry)) continue;
    const head = (await zip.file(entry)!.async('string')).slice(0, 2000);
    if (/<xdr:wsDr\b/.test(head)) continue;
    zip.remove(entry);
    zip.remove(entry.replace(/^xl\/drawings\//, 'xl/drawings/_rels/') + '.rels');
    entries.delete(entry);
    changed = true;
  }

  if (!changed) return null;
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

async function replaceAsync(s: string, re: RegExp, fn: (m: string) => Promise<string>): Promise<string> {
  const parts: (string | Promise<string>)[] = [];
  let last = 0;
  for (const m of s.matchAll(re)) {
    parts.push(s.slice(last, m.index), fn(m[0]));
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(s.slice(last));
  return (await Promise.all(parts)).join('');
}
