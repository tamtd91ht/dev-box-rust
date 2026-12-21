// Đọc BIỂU ĐỒ GỐC của Excel (xl/charts/chartN.xml) ra dữ liệu thuần để trình xem tự vẽ lại (components/sheet/
// SheetCharts). ExcelJS không đọc biểu đồ, Univer bản mã nguồn mở cũng không có biểu đồ → tự đọc zip.
//
// Đường đi: workbook.xml (tên sheet) → rels → sheetN.xml <drawing r:id> → drawingN.xml (anchor nào chứa <c:chart>)
// → rels → chartN.xml. So khớp theo localName (bỏ qua tiền tố) vì mỗi công cụ ghi khác nhau: Excel dùng `xdr:`/`c:`,
// openpyxl dùng namespace mặc định không tiền tố, đường dẫn rels có khi tuyệt đối (/xl/...).
//
// Số liệu: ưu tiên GIÁ TRỊ HIỆN TẠI của các ô mà công thức tham chiếu (`'Sheet'!$B$2:$B$5`) — đúng cả khi file không
// có bộ nhớ đệm (openpyxl không ghi numCache/strCache); ô không đọc được thì lấy cache trong chart.
// Không bao giờ ném lỗi ra ngoài: biểu đồ hỏng thì bỏ qua, file vẫn mở được.

import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import type ExcelJS from 'exceljs';
import { resolveTarget } from './xlsxRepair';
import { colName, parseRef } from './chartRef';

export type ChartKind = 'bar' | 'column' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter' | 'radar' | 'other';

export interface ChartSeries {
  name: string;
  /** Nhãn trục danh mục (cột/thanh/đường/vùng/tròn) hoặc giá trị X (scatter, dạng chuỗi số). */
  categories: string[];
  values: (number | null)[];
  /** Màu đặt trong file (#rrggbb) nếu có. */
  color?: string;
  /** Công thức tham chiếu ô (nếu có) — trình xem đọc lại các vùng này khi người dùng sửa ô. */
  refs?: { name?: string; cat?: string; val?: string };
}

export interface SheetChart {
  /** Đường dẫn part trong zip (xl/charts/chart1.xml) — định danh biểu đồ khi lưu (lib/xlsxChartKeep). */
  id: string;
  sheet: string;
  title: string;
  kind: ChartKind;
  /** Loại gốc trong XML (barChart, line3DChart…) — để báo khi kind = 'other'. */
  rawType: string;
  /** clustered | stacked | percentStacked | standard. */
  grouping: string;
  series: ChartSeries[];
  /** Ô góc trên-trái nơi biểu đồ đặt (vd "E2"), nếu biết. */
  anchor?: string;
  /** Cùng ô đó dạng số (0-based) — để sửa vị trí. */
  col?: number;
  row?: number;
  /** Có chú thích (legend). */
  legend?: boolean;
  /** Kích thước gần đúng (px) theo anchor, để giữ tỉ lệ. */
  width?: number;
  height?: number;
}

type El = Element;
const kids = (e: El | null | undefined, name?: string): El[] => {
  const out: El[] = [];
  if (!e) return out;
  for (let n = e.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (!name || (n as El).localName === name)) out.push(n as El);
  }
  return out;
};
const kid = (e: El | null | undefined, name: string): El | null => kids(e, name)[0] ?? null;
const path = (e: El | null | undefined, ...names: string[]): El | null => {
  let cur: El | null = e ?? null;
  for (const n of names) cur = kid(cur, n);
  return cur;
};
const val = (e: El | null | undefined) => e?.getAttribute('val') ?? undefined;
const descendants = (e: El, name: string): El[] => {
  const out: El[] = [];
  const walk = (x: El) => { for (const c of kids(x)) { if (c.localName === name) out.push(c); walk(c); } };
  walk(e);
  return out;
};
const rid = (e: El) => {
  for (let i = 0; i < e.attributes.length; i++) {
    const a = e.attributes[i];
    if (a.localName === 'id' && a.prefix) return a.value;
  }
  return undefined;
};

function parseXml(s: string): El | null {
  try {
    const doc = new DOMParser({ onError: () => {} } as never).parseFromString(s, 'text/xml');
    return (doc.documentElement as unknown as El) ?? null;
  } catch {
    return null;
  }
}

async function readXml(zip: JSZip, name: string): Promise<El | null> {
  const f = zip.file(name);
  return f ? parseXml(await f.async('string')) : null;
}

/** rels của một part → Map Id → tên entry trong zip. */
export async function readRels(zip: JSZip, part: string): Promise<Map<string, string>> {
  const dir = part.slice(0, part.lastIndexOf('/'));
  const base = part.slice(part.lastIndexOf('/') + 1);
  const root = await readXml(zip, `${dir}/_rels/${base}.rels`);
  const m = new Map<string, string>();
  for (const r of kids(root, 'Relationship')) {
    if (r.getAttribute('TargetMode') === 'External') continue;
    const id = r.getAttribute('Id');
    const t = r.getAttribute('Target');
    if (id && t) m.set(id, resolveTarget(dir, t));
  }
  return m;
}

// ── Tham chiếu ô ────────────────────────────────────────────────────────────

export type CellReader = (sheet: string, row: number, col: number) => string | number | null;

/** `'Doanh thu'!$B$2:$B$5` → các giá trị theo thứ tự dòng rồi cột. null nếu không hiểu được công thức. */
export function readRef(f: string, read: CellReader, fallbackSheet: string): (string | number | null)[] | null {
  const r = parseRef(f);
  if (!r) return null;
  const sheet = r.sheet ?? fallbackSheet;
  const out: (string | number | null)[] = [];
  for (let row = r.r1; row <= r.r2; row++) for (let c = r.c1; c <= r.c2; c++) out.push(read(sheet, row, c));
  return out;
}

/** <c:numCache>/<c:strCache> → mảng theo idx. */
function readCache(cache: El | null): (string | number | null)[] {
  if (!cache) return [];
  const count = Number(val(kid(cache, 'ptCount')) ?? 0);
  const out: (string | number | null)[] = Array(count).fill(null);
  for (const pt of kids(cache, 'pt')) {
    const i = Number(pt.getAttribute('idx') ?? out.length);
    const v = kid(pt, 'v')?.textContent ?? '';
    out[i] = cache.localName === 'numCache' && v !== '' && !isNaN(Number(v)) ? Number(v) : v;
  }
  return out;
}

/** <c:cat>/<c:val>/<c:tx>… → giá trị: công thức → ô hiện tại; thiếu thì cache; hoặc numLit/strLit/<c:v>. */
function readData(e: El | null, read: CellReader, sheet: string): (string | number | null)[] {
  if (!e) return [];
  const lit = kid(e, 'v');
  if (lit) return [lit.textContent ?? ''];
  const ref = kid(e, 'numRef') ?? kid(e, 'strRef') ?? kid(e, 'multiLvlStrRef');
  const litE = kid(e, 'numLit') ?? kid(e, 'strLit');
  if (litE) return readCache(litE);
  if (!ref) return [];
  const cache = readCache(kid(ref, 'numCache') ?? kid(ref, 'strCache') ?? kid(ref, 'multiLvlStrCache'));
  const f = kid(ref, 'f')?.textContent;
  const live = f ? readRef(f, read, sheet) : null;
  if (!live) return cache;
  return live.map((v, i) => (v === null || v === '' ? cache[i] ?? null : v));
}

const toNum = (v: string | number | null): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function richText(e: El | null): string {
  if (!e) return '';
  return descendants(e, 'p').map((p) => descendants(p, 't').map((t) => t.textContent ?? '').join('')).join(' ').trim();
}

function seriesColor(ser: El): string | undefined {
  const sp = kid(ser, 'spPr');
  const fill = kid(sp, 'solidFill') ?? kid(kid(sp, 'ln'), 'solidFill');
  const c = val(kid(fill, 'srgbClr'));
  return c && /^[0-9a-f]{6}$/i.test(c) ? `#${c}` : undefined;
}

const KIND: Record<string, ChartKind> = {
  lineChart: 'line', line3DChart: 'line', stockChart: 'line',
  areaChart: 'area', area3DChart: 'area',
  pieChart: 'pie', pie3DChart: 'pie', ofPieChart: 'pie',
  doughnutChart: 'doughnut',
  scatterChart: 'scatter', bubbleChart: 'scatter',
  radarChart: 'radar',
};

function parseChart(root: El, sheet: string, read: CellReader): Omit<SheetChart, 'id' | 'anchor' | 'width' | 'height'> | null {
  const chart = kid(root, 'chart');
  const plot = kid(chart, 'plotArea');
  if (!plot) return null;
  const groups = kids(plot).filter((e) => /Chart$/.test(e.localName ?? ''));
  if (!groups.length) return null;
  const g = groups[0];
  const rawType = g.localName ?? '';
  let kind: ChartKind = KIND[rawType] ?? 'other';
  if (rawType === 'barChart' || rawType === 'bar3DChart') kind = val(kid(g, 'barDir')) === 'bar' ? 'bar' : 'column';

  const series: ChartSeries[] = [];
  // Biểu đồ kết hợp (cột + đường…): gộp chuỗi của mọi nhóm, vẽ theo kiểu của nhóm đầu.
  for (const grp of groups) {
    for (const ser of kids(grp, 'ser')) {
      const scatter = kind === 'scatter';
      const cats = readData(kid(ser, scatter ? 'xVal' : 'cat'), read, sheet);
      const vals = readData(kid(ser, scatter ? 'yVal' : 'val'), read, sheet);
      const tx = kid(ser, 'tx');
      const refOf = (e: El | null) => {
        const ref = kid(e, 'numRef') ?? kid(e, 'strRef');
        const f = kid(ref, 'f')?.textContent?.trim();
        return f && parseRef(f) ? f : undefined;
      };
      const refs = { name: refOf(tx), cat: refOf(kid(ser, scatter ? 'xVal' : 'cat')), val: refOf(kid(ser, scatter ? 'yVal' : 'val')) };
      const name = String(readData(tx, read, sheet)[0] ?? richText(tx) ?? '') || `Series ${series.length + 1}`;
      series.push({
        name,
        categories: cats.map((c) => (c == null ? '' : String(c))),
        values: vals.map(toNum),
        color: seriesColor(ser),
        ...(refs.name || refs.cat || refs.val ? { refs } : {}),
      });
    }
  }

  const titleEl = kid(chart, 'title');
  let title = '';
  if (titleEl) {
    const tx = kid(titleEl, 'tx');
    title = richText(kid(tx, 'rich')) || String(readData(tx, read, sheet)[0] ?? '');
    // <c:title/> rỗng = Excel tự đặt tiêu đề theo tên chuỗi duy nhất.
    if (!title && series.length === 1) title = series[0].name;
  }
  if (val(kid(chart, 'autoTitleDeleted')) === '1' && !titleEl) title = '';

  return { sheet, title, kind, rawType, grouping: val(kid(g, 'grouping')) ?? 'standard', series, legend: !!kid(chart, 'legend') };
}

// ── Vị trí trong sheet ──────────────────────────────────────────────────────

const EMU_PX = 9525;

function anchorInfo(a: El): { anchor?: string; col?: number; row?: number; width?: number; height?: number } {
  const from = kid(a, 'from');
  const to = kid(a, 'to');
  const ext = kid(a, 'ext');
  const num = (e: El | null, n: string) => Number(kid(e, n)?.textContent ?? NaN);
  const out: { anchor?: string; col?: number; row?: number; width?: number; height?: number } = {};
  if (from) {
    const c = num(from, 'col'), r = num(from, 'row');
    if (Number.isFinite(c) && Number.isFinite(r)) { out.anchor = `${colName(c)}${r + 1}`; out.col = c; out.row = r; }
  }
  if (ext) {
    const cx = Number(ext.getAttribute('cx')), cy = Number(ext.getAttribute('cy'));
    if (cx > 0 && cy > 0) { out.width = Math.round(cx / EMU_PX); out.height = Math.round(cy / EMU_PX); }
  } else if (from && to) {
    // Ước theo cỡ ô mặc định (64×20 px) — chỉ để giữ tỉ lệ.
    const w = (num(to, 'col') - num(from, 'col')) * 64, h = (num(to, 'row') - num(from, 'row')) * 20;
    if (w > 0 && h > 0) { out.width = w; out.height = h; }
  }
  return out;
}

// ── Đọc cả workbook ─────────────────────────────────────────────────────────

/** ExcelJS cell value → giá trị phẳng cho biểu đồ. */
function plain(v: ExcelJS.CellValue): string | number | null {
  if (v == null) return null;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const o = v as { result?: ExcelJS.CellValue; richText?: { text: string }[]; text?: string; error?: string };
  if ('result' in o) return plain(o.result ?? null);
  if (o.richText) return o.richText.map((r) => r.text).join('');
  if (o.text != null) return o.text;
  return null;
}

/** Bộ đọc ô từ workbook ExcelJS đã nạp. */
export function excelJsReader(wb: ExcelJS.Workbook): CellReader {
  return (sheet, row, col) => {
    const ws = wb.getWorksheet(sheet);
    if (!ws) return null;
    try { return plain(ws.getCell(row, col).value); } catch { return null; }
  };
}

/** Các sheet theo thứ tự trong workbook: tên + part (xl/worksheets/sheet1.xml). */
export async function sheetParts(zip: JSZip): Promise<{ name: string; part: string }[]> {
  const wbRoot = await readXml(zip, 'xl/workbook.xml');
  const wbRels = await readRels(zip, 'xl/workbook.xml');
  const out: { name: string; part: string }[] = [];
  for (const s of kids(kid(wbRoot, 'sheets'), 'sheet')) {
    const part = wbRels.get(rid(s) ?? '');
    if (part) out.push({ name: s.getAttribute('name') ?? '', part });
  }
  return out;
}

/** Các part chart mà drawing này trỏ tới (rỗng = drawing chỉ có ảnh / hình). */
export async function drawingChartParts(zip: JSZip, drawingPart: string): Promise<string[]> {
  const drawing = await readXml(zip, drawingPart);
  if (!drawing) return [];
  const rels = await readRels(zip, drawingPart);
  return descendants(drawing, 'chart').map((c) => rels.get(rid(c) ?? '')).filter((p): p is string => !!p && !!zip.file(p));
}

/** Mọi biểu đồ trong file, theo thứ tự sheet. Lỗi gì cũng trả mảng (có thể rỗng). */
export async function readXlsxCharts(bytes: Uint8Array | ArrayBuffer, read: CellReader): Promise<SheetChart[]> {
  const out: SheetChart[] = [];
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return out; }
  if (!Object.keys(zip.files).some((n) => /^xl\/charts\/[^/]+\.xml$/.test(n))) return out;

  for (const { name, part: sheetPart } of await sheetParts(zip)) {
    try {
      const sheetRoot = await readXml(zip, sheetPart);
      const sheetRels = await readRels(zip, sheetPart);
      for (const d of kids(sheetRoot, 'drawing')) {
        const drawingPart = sheetRels.get(rid(d) ?? '');
        if (!drawingPart) continue;
        const drawing = await readXml(zip, drawingPart);
        if (!drawing) continue;
        const drawingRels = await readRels(zip, drawingPart);
        for (const a of kids(drawing).filter((e) => /Anchor$/.test(e.localName ?? ''))) {
          for (const c of descendants(a, 'chart')) {
            const chartPart = drawingRels.get(rid(c) ?? '');
            if (!chartPart) continue;
            const chartRoot = await readXml(zip, chartPart);
            const parsed = chartRoot && parseChart(chartRoot, name, read);
            if (parsed) out.push({ id: chartPart, ...parsed, ...anchorInfo(a) });
          }
        }
      }
    } catch {
      // Biểu đồ của sheet này hỏng — bỏ qua, các sheet khác vẫn đọc.
    }
  }
  return out;
}
