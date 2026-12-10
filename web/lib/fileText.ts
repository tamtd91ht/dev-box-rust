// Server-only: đọc CHỮ từ một file người dùng import (menu 🤖 OpenAI — đính file vào prompt).
//
// Hỗ trợ: .txt .csv (giữ nguyên), .docx (mammoth → HTML → Markdown: giữ tiêu đề, danh sách, BẢNG),
// .doc Word 97-2003 (word-extractor), .pptx PowerPoint (JSZip — chữ từng slide theo thứ tự trình chiếu, bảng,
// ghi chú người thuyết trình),
// .pdf (unpdf — pdf.js gói sẵn cho Node), .xlsx (ExcelJS — mỗi sheet thành bảng TSV).
// Chỉ lấy chữ: ảnh, định dạng, công thức bị bỏ; PDF scan (chỉ có ảnh) không có chữ
// thì báo rõ. Không ghi gì xuống đĩa — đọc thẳng từ buffer.

import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import { loadXlsx } from './xlsxLoad';
import WordExtractor from 'word-extractor';
import JSZip from 'jszip';

export const FILE_TEXT_EXTS = ['.txt', '.csv', '.doc', '.docx', '.pdf', '.xlsx', '.pptx'] as const;
/** File vào tối đa (byte). */
export const FILE_MAX_BYTES = 20 * 1024 * 1024;
/** Chữ ra tối đa mỗi file (ký tự) — phần sau bị cắt và có ghi chú. */
export const FILE_MAX_CHARS = 200_000;
/** Sheet Excel: tối đa chừng này dòng mỗi sheet. */
const XLSX_MAX_ROWS = 5_000;

export interface FileText {
  name: string;
  kind: string;
  text: string;
  chars: number;
  truncated: boolean;
  /** Ghi chú cho người dùng (vd số trang, số sheet, dòng bị bỏ). */
  note: string;
}

const extOf = (name: string) => (/\.[^.]+$/.exec(name.toLowerCase())?.[0] ?? '');

/** Chữ UTF-8; không hợp lệ thì thử Windows-1258 (file CSV xuất từ Excel tiếng Việt cũ). */
function decodeText(buf: Buffer): string {
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bom);
  } catch {
    try { return new TextDecoder('windows-1258').decode(bom); } catch { return bom.toString('latin1'); }
  }
}

// ── Word .docx → Markdown ──────────────────────────────────────────────────
// extractRawText của mammoth trải bảng thành từng đoạn rời (mất quan hệ hàng–cột) — với biên bản / báo cáo có bảng
// thì model không đọc được. Nên lấy HTML của mammoth (chỉ có p, h1–h6, ul/ol/li, table/tr/td/th, strong/em/a, br, img
// — HTML đơn giản, đúng chuẩn) rồi đổi sang Markdown bằng bộ đọc thẻ nhỏ dưới đây. Ảnh bỏ.

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (t: string) => t.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') {
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

interface MdTable { rows: string[][]; row: string[] | null; cell: string | null }

/** Bảng → Markdown (dòng đầu làm tiêu đề, dòng ngắn được đệm ô trống). */
function mdTable(rows: string[][]): string {
  const width = Math.max(...rows.map((r) => r.length), 1);
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
  return [line(rows[0] ?? []), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n');
}

/** HTML của mammoth → Markdown. Export để scripts/check-docx-text.ts kiểm. */
export function htmlToMarkdown(html: string): string {
  const out: string[] = [];
  let buf = '';
  let prefix = '';
  const tables: MdTable[] = [];
  const lists: { kind: 'ul' | 'ol'; n: number }[] = [];
  const inCell = () => tables.length > 0 && tables[tables.length - 1].cell !== null;
  const flush = () => {
    const t = buf.replace(/[ \t\r\n]+/g, ' ').trim();
    if (t) out.push(prefix + t);
    buf = '';
    prefix = '';
  };
  const text = (t: string) => {
    if (inCell()) tables[tables.length - 1].cell += t;
    else buf += t;
  };
  const re = /<(\/?)([a-z0-9]+)[^>]*?(\/?)>|([^<]+)/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[4] !== undefined) { text(decodeEntities(m[4])); continue; }
    const close = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (/^(p|h[1-6]|li)$/.test(tag)) {
      if (inCell()) { text(' '); continue; }
      // <li><p>…</p></li>: giữ dấu đầu dòng của li cho đoạn bên trong.
      if (tag === 'p' && !close && prefix && !buf.trim()) continue;
      flush();
      if (!close) {
        if (tag[0] === 'h') prefix = `${'#'.repeat(Number(tag[1]))} `;
        else if (tag === 'li') {
          const l = lists[lists.length - 1];
          const indent = '  '.repeat(Math.max(0, lists.length - 1));
          prefix = `${indent}${l?.kind === 'ol' ? `${++l.n}.` : '-'} `;
        }
      }
    } else if (tag === 'ul' || tag === 'ol') {
      if (close) lists.pop(); else { if (!inCell()) flush(); lists.push({ kind: tag, n: 0 }); }
    } else if (tag === 'br') {
      text(' ');
    } else if (tag === 'table') {
      if (!close) {
        if (!inCell()) flush();
        tables.push({ rows: [], row: null, cell: null });
      } else {
        const t = tables.pop();
        if (!t) continue;
        const rows = t.rows.filter((r) => r.some(Boolean));
        if (!rows.length) continue;
        // Bảng lồng trong ô → trải thành chữ trong ô cha; bảng ngoài cùng → bảng Markdown.
        if (inCell()) text(` ${rows.map((r) => r.filter(Boolean).join(' / ')).join(' ; ')} `);
        else out.push(mdTable(rows));
      }
    } else if (tag === 'tr') {
      const t = tables[tables.length - 1];
      if (!t) continue;
      if (close) { if (t.row) t.rows.push(t.row); t.row = null; } else t.row = [];
    } else if (tag === 'td' || tag === 'th') {
      const t = tables[tables.length - 1];
      if (!t) continue;
      if (close) {
        if (t.cell !== null) (t.row ??= []).push(t.cell.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'));
        t.cell = null;
      } else t.cell = '';
    }
    // Thẻ khác (strong, em, a, img, span…): bỏ thẻ, giữ chữ.
  }
  flush();
  return out.join('\n\n');
}

async function docxText(buf: Buffer): Promise<string> {
  const html = (await mammoth.convertToHtml({ buffer: buf }, {
    // Ảnh nhúng: không đưa base64 vào HTML (bỏ hẳn — chỉ lấy chữ).
    convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
  })).value;
  const md = htmlToMarkdown(html);
  // Phòng HTML lạ ra rỗng: quay về chữ thô như trước.
  return md.trim() ? md : (await mammoth.extractRawText({ buffer: buf })).value;
}

// ── PowerPoint .pptx → Markdown ──────────────────────────────────────────────
// .pptx là zip: ppt/presentation.xml (thứ tự slide: sldIdLst → r:id → ppt/_rels/presentation.xml.rels), mỗi slide
// ppt/slides/slideN.xml (DrawingML: hình <p:sp> chứa đoạn <a:p> / chữ <a:t>; bảng trong <p:graphicFrame><a:tbl>),
// ghi chú ở notesSlide do rels của slide trỏ tới. Đọc XML bằng regex: cấu trúc DrawingML cố định, chỉ cần chữ.
// Ảnh, biểu đồ (ppt/charts), SmartArt bỏ.

const xmlText = (frag: string) => decodeEntities(
  [...frag.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/g)].map((m) => m[1] ?? ' ').join(''),
).replace(/\s+/g, ' ').trim();

/** Các đoạn <a:p> của một hình: chữ + cấp thụt (lvl). */
const paragraphs = (frag: string) => [...frag.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map((m) => ({
  text: xmlText(m[0]),
  lvl: Number(/<a:pPr\b[^>]*\blvl="(\d+)"/.exec(m[0])?.[1] ?? 0),
})).filter((p) => p.text);

/** Đường dẫn rels của một part (ppt/slides/slide1.xml → ppt/slides/_rels/slide1.xml.rels). */
const relsOf = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels');
/** Target trong rels (tương đối với thư mục của part) → tên entry zip. */
function resolvePart(part: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = part.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
async function rels(zip: JSZip, part: string): Promise<{ id: string; type: string; target: string }[]> {
  const xml = await zip.file(relsOf(part))?.async('string');
  if (!xml) return [];
  return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((m) => ({
    id: /\bId="([^"]+)"/.exec(m[0])?.[1] ?? '',
    type: /\bType="([^"]+)"/.exec(m[0])?.[1] ?? '',
    target: resolvePart(part, decodeEntities(/\bTarget="([^"]+)"/.exec(m[0])?.[1] ?? '')),
  }));
}

/** Một slide → Markdown. */
function slideMarkdown(xml: string, n: number, notes: string): string {
  let title = '';
  const body: string[] = [];
  // Hình (p:sp) và khung (p:graphicFrame — bảng) theo thứ tự trong file; hình trong nhóm (p:grpSp) khớp riêng từng cái.
  for (const m of xml.matchAll(/<p:(sp|graphicFrame)\b[\s\S]*?<\/p:\1>/g)) {
    const shape = m[0];
    if (m[1] === 'graphicFrame') {
      if (!shape.includes('<a:tbl')) continue;
      const rows = [...shape.matchAll(/<a:tr\b[\s\S]*?<\/a:tr>/g)].map((r) =>
        [...r[0].matchAll(/<a:tc\b[\s\S]*?<\/a:tc>/g)].map((c) => paragraphs(c[0]).map((p) => p.text).join(' ').replace(/\|/g, '\\|')));
      if (rows.some((r) => r.some(Boolean))) body.push(mdTable(rows));
      continue;
    }
    const ph = /<p:ph\b[^>]*\btype="([^"]+)"/.exec(shape)?.[1];
    if (ph === 'sldNum' || ph === 'dt' || ph === 'ftr') continue; // số trang / ngày / chân trang
    const ps = paragraphs(shape);
    if (!ps.length) continue;
    if (!title && (ph === 'title' || ph === 'ctrTitle')) { title = ps.map((p) => p.text).join(' '); continue; }
    body.push(ps.map((p) => `${'  '.repeat(p.lvl)}- ${p.text}`).join('\n'));
  }
  const hidden = /<p:sld\b[^>]*\bshow="(0|false)"/.test(xml) ? ' (slide ẩn)' : '';
  return [
    `## Slide ${n}${title ? ` — ${title}` : ''}${hidden}`,
    ...body,
    notes ? `> Ghi chú người thuyết trình: ${notes}` : '',
  ].filter(Boolean).join('\n\n');
}

/** .pptx → Markdown, slide theo thứ tự trình chiếu. Export để scripts/check-pptx-text.ts kiểm. */
export async function pptxText(buf: Buffer): Promise<{ text: string; note: string }> {
  const zip = await JSZip.loadAsync(buf);
  const pres = await zip.file('ppt/presentation.xml')?.async('string');
  if (!pres) throw new Error('không phải file PowerPoint .pptx (thiếu ppt/presentation.xml)');
  const presRels = await rels(zip, 'ppt/presentation.xml');
  const order = [...pres.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)]
    .map((m) => presRels.find((r) => r.id === m[1])?.target)
    .filter((t): t is string => !!t && !!zip.file(t));
  const slides: string[] = [];
  let withNotes = 0;
  for (const [i, part] of order.entries()) {
    const xml = await zip.file(part)!.async('string');
    const notesPart = (await rels(zip, part)).find((r) => /\/notesSlide$/.test(r.type))?.target;
    const notesXml = notesPart ? await zip.file(notesPart)?.async('string') : undefined;
    // Ghi chú: chỉ hình placeholder "body" của notesSlide (bỏ ảnh thu nhỏ slide + số trang).
    const notes = notesXml
      ? [...notesXml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)].map((m) => m[0])
        .filter((s) => /<p:ph\b[^>]*\btype="body"/.test(s))
        .map((s) => paragraphs(s).map((p) => p.text).join(' ')).join(' ').trim()
      : '';
    if (notes) withNotes++;
    slides.push(slideMarkdown(xml, i + 1, notes));
  }
  if (!slides.length) throw new Error('file không có slide nào');
  return { text: slides.join('\n\n'), note: `${slides.length} slide${withNotes ? ` · ${withNotes} slide có ghi chú` : ''}` };
}

/** Số trang của PDF (base64) — nhẹ, không rút chữ. Trợ lý AI dùng để quyết gửi nguyên file hay chỉ phần chữ. */
export async function pdfPageCount(data: unknown): Promise<number> {
  if (typeof data !== 'string' || !data) throw new Error('Thiếu dữ liệu PDF.');
  const buf = Buffer.from(data, 'base64');
  if (buf.length > FILE_MAX_BYTES) throw new Error(`PDF lớn hơn ${FILE_MAX_BYTES / 1024 / 1024} MB.`);
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  return pdf.numPages;
}

async function pdfText(buf: Buffer): Promise<{ text: string; note: string }> {
  // unpdf là ESM: nạp động để route vẫn chạy được khi Next đóng gói server dạng CJS.
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [String(text)];
  const joined = pages.map((t, i) => `[Trang ${i + 1}]\n${t.trim()}`).join('\n\n');
  if (!pages.some((t) => t.trim())) {
    throw new Error('PDF không có lớp chữ (có thể là bản scan / ảnh) — không đọc được chữ.');
  }
  return { text: joined, note: `${totalPages} trang` };
}

async function xlsxText(buf: Buffer): Promise<{ text: string; note: string }> {
  const wb = new ExcelJS.Workbook();
  await loadXlsx(wb, buf);
  const parts: string[] = [];
  let cut = 0;
  wb.eachSheet((ws) => {
    const rows: string[] = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      if (n > XLSX_MAX_ROWS) { cut += 1; return; }
      const cells: string[] = [];
      for (let c = 1; c <= row.cellCount; c++) {
        // .text = giá trị đã định dạng như Excel hiển thị (kể cả kết quả công thức).
        cells.push(row.getCell(c).text.replace(/[\t\r\n]+/g, ' ').trim());
      }
      rows.push(cells.join('\t').replace(/\t+$/, ''));
    });
    parts.push(`### Sheet: ${ws.name}\n${rows.join('\n')}`);
  });
  const note = `${parts.length} sheet${cut ? ` · bỏ ${cut} dòng sau dòng ${XLSX_MAX_ROWS}` : ''}`;
  return { text: parts.join('\n\n'), note };
}

/** Đọc chữ của một file (base64). Ném lỗi rõ ràng khi không hỗ trợ / không đọc được. */
export async function fileToText(name: unknown, data: unknown): Promise<FileText> {
  const fname = typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : 'file';
  if (typeof data !== 'string' || !data) throw new Error(`${fname}: không có dữ liệu.`);
  const ext = extOf(fname);
  if (!(FILE_TEXT_EXTS as readonly string[]).includes(ext)) {
    throw new Error(`${fname}: chỉ hỗ trợ ${FILE_TEXT_EXTS.join(', ')}.`);
  }
  const buf = Buffer.from(data, 'base64');
  if (buf.length > FILE_MAX_BYTES) throw new Error(`${fname}: lớn hơn ${FILE_MAX_BYTES / 1024 / 1024} MB.`);

  let text = '';
  let note = '';
  try {
    if (ext === '.txt' || ext === '.csv') {
      text = decodeText(buf);
    } else if (ext === '.docx') {
      text = await docxText(buf);
    } else if (ext === '.doc') {
      text = (await new WordExtractor().extract(buf)).getBody();
    } else if (ext === '.pdf') {
      ({ text, note } = await pdfText(buf));
    } else if (ext === '.pptx') {
      ({ text, note } = await pptxText(buf));
    } else {
      ({ text, note } = await xlsxText(buf));
    }
  } catch (e) {
    const msg = (e as Error).message || String(e);
    throw new Error(msg.startsWith(fname) ? msg : `${fname}: không đọc được (${msg}).`);
  }
  text = text.replace(/\r\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  if (!text) throw new Error(`${fname}: không có chữ nào để đưa vào prompt.`);
  const truncated = text.length > FILE_MAX_CHARS;
  if (truncated) text = text.slice(0, FILE_MAX_CHARS);
  return { name: fname, kind: ext.slice(1).toUpperCase(), text, chars: text.length, truncated, note };
}
