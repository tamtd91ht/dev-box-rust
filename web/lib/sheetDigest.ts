// Bảng tính → văn bản để Trợ lý AI đọc và PHÂN TÍCH (components/AiChat.tsx — đính kèm .xlsx / .xlsm / .csv / .tsv).
//
// Model chỉ nhận chữ, và file lớn không nhét hết được vào prompt. Nên mỗi sheet ra hai phần:
//   1. HỒ SƠ CỘT tính trên TẤT CẢ các dòng (kiểu, số ô có dữ liệu, số giá trị khác nhau, min / max / tổng / trung
//      bình với cột số, khoảng ngày với cột ngày, giá trị hay gặp với cột chữ) — để câu hỏi tổng hợp ("tổng doanh
//      thu", "bao nhiêu trạng thái Lỗi") vẫn đúng khi phần dữ liệu bị cắt.
//   2. DỮ LIỆU dạng CSV (cột đầu `#` = số dòng trong file gốc), cắt theo ngân sách ký tự; chỗ cắt ghi rõ.
// Browser-safe (đọc file bằng readWorkbook của lib/speechBatch — exceljs / papaparse nạp động), thuần: không gửi
// file gốc đi đâu.

import { cellText, colLetter, readWorkbook, tableOf, type BatchTable, type Cell, type SheetData } from './speechBatch';

export const SHEET_EXTS = ['.xlsx', '.xlsm', '.csv', '.tsv'];
export const isSheetFile = (name: string) => SHEET_EXTS.some((e) => name.toLowerCase().endsWith(e));

/** Ngân sách ký tự mặc định cho cả file (hồ sơ + dữ liệu mọi sheet). */
const DEFAULT_BUDGET = 300_000;
/** Giá trị hay gặp liệt kê tối đa với cột chữ. */
const TOP_N = 8;
/** Ô dài hơn chừng này trong phần CSV bị cắt (giữ chỗ cho nhiều dòng hơn). */
const CELL_MAX = 300;

export interface SheetDigest {
  text: string;
  /** Ghi chú ngắn cho người dùng (số sheet, dòng, phần bị cắt). */
  note: string;
  truncated: boolean;
}

const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString('vi-VN') : n.toLocaleString('vi-VN', { maximumFractionDigits: 4 }));
const isBlank = (c: Cell) => c === null || (typeof c === 'string' && c.trim() === '');

/** Số trong ô: số thật, hoặc chữ trông như số (1234 · 1,234.5 · 1.234,5 · 12%). null = không phải số. */
export function numOf(c: Cell): number | null {
  if (typeof c === 'number') return Number.isFinite(c) ? c : null;
  if (typeof c !== 'string') return null;
  let s = c.trim().replace(/\s/g, '');
  if (!s) return null;
  const pct = s.endsWith('%');
  if (pct) s = s.slice(0, -1);
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');            // 1,234.5
  else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); // 1.234,5
  else if (/^-?\d+,\d+$/.test(s)) s = s.replace(',', '.');                         // 12,5
  if (!/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? (pct ? n / 100 : n) : null;
}

const DMY = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const YMD = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/;
/** Ngày trong ô (Date của exceljs, hoặc chữ dd/mm/yyyy · yyyy-mm-dd) → ms UTC. */
export function dateOf(c: Cell): number | null {
  if (c instanceof Date) return Number.isNaN(c.getTime()) ? null : c.getTime();
  if (typeof c !== 'string') return null;
  const s = c.trim();
  let m = DMY.exec(s);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  m = YMD.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const showDate = (ms: number) => {
  const d = new Date(ms);
  const day = `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  return d.getUTCHours() || d.getUTCMinutes() ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : day;
};

/** Một dòng hồ sơ cột (Markdown). */
function profileRow(table: BatchTable, c: number): string {
  const vals = table.rows.map((r) => r.cells[c]).filter((v) => !isBlank(v ?? null)) as Exclude<Cell, null>[];
  const name = table.headers[c].replace(/\|/g, '/');
  const distinct = new Map<string, number>();
  for (const v of vals) { const k = cellText(v).trim(); distinct.set(k, (distinct.get(k) ?? 0) + 1); }
  const head = `| ${colLetter(c)} | ${name} |`;
  const tail = `${fmt(vals.length)} | ${fmt(distinct.size)} |`;
  if (!vals.length) return `${head} trống | 0 | 0 | — |`;

  const nums = vals.map(numOf);
  const numCount = nums.filter((n) => n !== null).length;
  if (numCount >= vals.length * 0.9) {
    const ns = nums.filter((n): n is number => n !== null);
    let min = Infinity; let max = -Infinity; let sum = 0;
    for (const n of ns) { if (n < min) min = n; if (n > max) max = n; sum += n; }
    const extra = numCount < vals.length ? ` · ${fmt(vals.length - numCount)} ô không phải số` : '';
    return `${head} số | ${tail} min ${fmt(min)} · max ${fmt(max)} · tổng ${fmt(sum)} · TB ${fmt(sum / ns.length)}${extra} |`;
  }
  const dates = vals.map(dateOf);
  const dateCount = dates.filter((d) => d !== null).length;
  if (dateCount >= vals.length * 0.9) {
    const ds = dates.filter((d): d is number => d !== null);
    return `${head} ngày | ${tail} từ ${showDate(Math.min(...ds))} đến ${showDate(Math.max(...ds))} |`;
  }
  const top = [...distinct.entries()].sort((a, b) => b[1] - a[1]);
  const lens = [...distinct.keys()].map((k) => k.length);
  const avgLen = lens.reduce((a, b) => a + b, 0) / lens.length;
  // Cột phân loại (ít giá trị lặp lại nhiều) → liệt kê giá trị hay gặp; cột chữ tự do (mỗi ô một khác) → ví dụ.
  const categorical = distinct.size <= Math.max(30, vals.length * 0.5) && avgLen <= 60;
  const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s).replace(/\|/g, '/');
  const stat = categorical
    ? `hay gặp: ${top.slice(0, TOP_N).map(([k, n]) => `${short(k)} (${fmt(n)})`).join(', ')}${top.length > TOP_N ? `, … +${fmt(top.length - TOP_N)} giá trị khác` : ''}`
    : `chữ tự do, dài TB ${Math.round(avgLen)} ký tự · vd: ${short(top[0][0])}`;
  return `${head} chữ | ${tail} ${stat} |`;
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csvLine = (cells: string[]) => cells.map(csvCell).join(',');

/** Dòng tiêu đề = dòng đầu tiên không trống (1-based); sheet trống hẳn → 0. */
function headerRowOf(sheet: SheetData): number {
  const i = sheet.rows.findIndex((r) => r.some((c) => !isBlank(c ?? null)));
  return i < 0 ? 0 : i + 1;
}

/** Hồ sơ + dữ liệu của các sheet → văn bản, tổng chừng `budget` ký tự. */
export function digestSheets(fileName: string, sheets: SheetData[], budget = DEFAULT_BUDGET): SheetDigest {
  const tables = sheets.map((s) => {
    const h = headerRowOf(s);
    return { name: s.name, headerRow: h, table: h ? tableOf(s, h) : { headers: [], rows: [] } };
  }).filter((t) => t.table.rows.length || t.table.headers.length);
  if (!tables.length) throw new Error(`${fileName}: không có sheet nào có dữ liệu.`);

  // Phần 1: hồ sơ mọi sheet (luôn giữ đủ).
  const profiles = tables.map(({ name, headerRow, table }) => [
    `### Sheet "${name}" — ${fmt(table.rows.length)} dòng dữ liệu × ${fmt(table.headers.length)} cột (tiêu đề ở dòng ${headerRow})`,
    `Hồ sơ cột — tính trên TẤT CẢ ${fmt(table.rows.length)} dòng:`,
    '| Cột | Tên | Kiểu | Có dữ liệu | Khác nhau | Thống kê |',
    '|---|---|---|---|---|---|',
    ...table.headers.map((_, c) => profileRow(table, c)),
  ].join('\n'));
  const intro = `# Bảng tính ${fileName} — ${tables.length} sheet\n` +
    'Số liệu trong hồ sơ cột tính trên mọi dòng; phần dữ liệu CSV có thể bị cắt nếu file dài (có ghi chú chỗ cắt).';
  let used = intro.length + profiles.reduce((n, p) => n + p.length + 2, 0);

  // Phần 2: dữ liệu CSV — chia đều ngân sách còn lại cho các sheet, sheet dùng không hết thì nhường sheet sau.
  const parts: string[] = [];
  let cutRows = 0;
  tables.forEach(({ name, table }, i) => {
    const share = Math.max(2000, Math.floor((budget - used) / (tables.length - i)));
    const lines = [`## Dữ liệu sheet "${name}" (CSV; cột đầu # = số dòng trong file gốc)`, csvLine(['#', ...table.headers])];
    let size = lines[0].length + lines[1].length + 2;
    let kept = 0;
    for (const r of table.rows) {
      const line = csvLine([String(r.rowNo), ...r.cells.map((c) => {
        const t = cellText(c);
        return t.length > CELL_MAX ? `${t.slice(0, CELL_MAX)}…` : t;
      })]);
      if (size + line.length + 1 > share) break;
      lines.push(line);
      size += line.length + 1;
      kept++;
    }
    const cut = table.rows.length - kept;
    if (cut) {
      cutRows += cut;
      lines.push(`[… bỏ ${fmt(cut)} dòng cuối (từ dòng ${table.rows[kept].rowNo}) vì quá dài — chỉ có ${fmt(kept)}/${fmt(table.rows.length)} dòng ở trên; số liệu hồ sơ cột vẫn tính trên mọi dòng]`);
    }
    parts.push(lines.join('\n'));
    used += size;
  });

  const rows = tables.reduce((n, t) => n + t.table.rows.length, 0);
  return {
    text: [intro, ...profiles, ...parts].join('\n\n'),
    note: `${tables.length} sheet · ${fmt(rows)} dòng${cutRows ? ` · phần dữ liệu bỏ ${fmt(cutRows)} dòng (hồ sơ cột vẫn tính đủ)` : ''}`,
    truncated: cutRows > 0,
  };
}

/** Đọc file bảng tính người dùng đính kèm → văn bản cho trợ lý. */
export async function sheetFileDigest(file: File, budget = DEFAULT_BUDGET): Promise<SheetDigest> {
  let sheets: SheetData[];
  try {
    sheets = await readWorkbook(file);
  } catch (e) {
    const msg = (e as Error).message;
    throw new Error(msg.startsWith(file.name) ? msg : `${file.name}: ${msg}`);
  }
  return digestSheets(file.name, sheets, budget);
}
