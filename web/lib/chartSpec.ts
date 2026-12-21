// Mô tả biểu đồ để SỬA / THÊM / XOÁ từ tab Excel — thuần, dùng chung trình duyệt (components/sheet/ChartEditor,
// UniverPane) và server (lib/xlsxChartKeep ghi vào file, lib/xlsxChartWrite dựng XML).
//
// Số liệu luôn là THAM CHIẾU Ô (`'Doanh thu'!$B$2:$B$5`), như Excel: biểu đồ đi theo ô, không chép số.

import { formatRef, parseRef } from './chartRef';
import type { ChartKind, SheetChart } from './xlsxCharts';

/** Loại biểu đồ sửa/tạo được trong app. */
export const EDIT_KINDS = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter'] as const;
export type EditKind = (typeof EDIT_KINDS)[number];
export const KIND_LABEL: Record<EditKind, string> = {
  column: 'Cột', bar: 'Thanh ngang', line: 'Đường', area: 'Vùng', pie: 'Tròn', doughnut: 'Vành khuyên', scatter: 'Phân tán (XY)',
};
export const GROUPINGS = ['standard', 'stacked', 'percentStacked'] as const;
export type Grouping = (typeof GROUPINGS)[number];
export const GROUPING_LABEL: Record<Grouping, string> = { standard: 'Cạnh nhau', stacked: 'Chồng', percentStacked: 'Chồng 100%' };
/** Loại có kiểu chồng. */
export const STACKABLE: ReadonlySet<EditKind> = new Set(['column', 'bar', 'line', 'area']);

export interface SpecSeries {
  /** Tên chữ cố định (khi không có nameRef). */
  name?: string;
  /** Tên lấy từ một ô. */
  nameRef?: string;
  /** Nhãn danh mục (cột/thanh/đường/vùng/tròn) hoặc giá trị X (phân tán). */
  cat?: string;
  /** Số liệu — bắt buộc. */
  val: string;
  /** #rrggbb. */
  color?: string;
}

export interface ChartSpec {
  title: string;
  kind: EditKind;
  grouping: Grouping;
  legend: boolean;
  series: SpecSeries[];
}

/** Ô góc trên-trái của biểu đồ (0-based) + cỡ theo số cột/dòng (chỉ dùng khi tạo mới). */
export interface ChartPos { col: number; row: number; cols?: number; rows?: number }

/** Một thay đổi gửi lên khi lưu. Có id = biểu đồ có sẵn (part trong file); không id = biểu đồ mới. */
export interface ChartChange {
  id?: string;
  sheet: string;
  delete?: boolean;
  spec?: ChartSpec;
  /** Chỉ đổi tiêu đề (giữ nguyên mọi định dạng khác của biểu đồ gốc). */
  titleOnly?: boolean;
  pos?: ChartPos;
}

export const MAX_SERIES = 50;
const isKind = (k: unknown): k is EditKind => (EDIT_KINDS as readonly string[]).includes(k as string);

/** Biểu đồ đọc từ file → spec để sửa. null nếu không sửa được (loại lạ, hoặc chuỗi không có tham chiếu số liệu). */
export function specFromChart(c: SheetChart): ChartSpec | null {
  if (!isKind(c.kind)) return null;
  if (!c.series.length || c.series.some((s) => !s.refs?.val)) return null;
  const g = c.grouping === 'stacked' || c.grouping === 'percentStacked' ? c.grouping : 'standard';
  return {
    title: c.title,
    kind: c.kind,
    grouping: g,
    legend: c.legend ?? true,
    series: c.series.map((s) => ({
      ...(s.refs?.name ? { nameRef: s.refs.name } : { name: s.name }),
      ...(s.refs?.cat ? { cat: s.refs.cat } : {}),
      val: s.refs!.val!,
      ...(s.color ? { color: s.color } : {}),
    })),
  };
}

/** Hai spec giống nhau trừ tiêu đề? (→ chỉ sửa tiêu đề trong XML gốc, giữ định dạng.) */
export function onlyTitleDiffers(a: ChartSpec, b: ChartSpec): boolean {
  return JSON.stringify({ ...a, title: '' }) === JSON.stringify({ ...b, title: '' }) && a.title !== b.title;
}

/**
 * Chuỗi người dùng gõ (`B2:B5`, `Sheet1!B2:B5`, `'Doanh thu'!$B$2`) → tham chiếu tuyệt đối có tên sheet.
 * null nếu không hiểu.
 */
export function normalizeRef(input: string, defaultSheet: string): string | null {
  const t = input.trim().replace(/^=/, '');
  if (!t) return null;
  const r = parseRef(t);
  if (!r) return null;
  return formatRef({ ...r, sheet: r.sheet ?? defaultSheet });
}

/** Bỏ tên sheet khi trùng sheet của biểu đồ — cho ô nhập của khung sửa gọn hơn (validateSpec thêm lại). */
export function shortRef(f: string | undefined, sheet: string): string {
  if (!f) return '';
  const r = parseRef(f);
  return r && r.sheet === sheet ? formatRef({ ...r, sheet: null }) : f;
}

/** Kiểm + chuẩn hoá spec (server dùng cho dữ liệu gửi lên; client dùng trước khi áp). Ném lỗi tiếng Việt. */
export function validateSpec(raw: unknown, sheet: string): ChartSpec {
  const o = (raw ?? {}) as Record<string, unknown>;
  const kind = o.kind;
  if (!isKind(kind)) throw new Error('Loại biểu đồ không hợp lệ.');
  const grouping = (GROUPINGS as readonly string[]).includes(o.grouping as string) && STACKABLE.has(kind) ? (o.grouping as Grouping) : 'standard';
  const series = Array.isArray(o.series) ? o.series : [];
  if (!series.length) throw new Error('Biểu đồ cần ít nhất một chuỗi số liệu.');
  if (series.length > MAX_SERIES) throw new Error(`Tối đa ${MAX_SERIES} chuỗi.`);
  const ref = (v: unknown, what: string, required: boolean): string | undefined => {
    if (v == null || v === '') {
      if (required) throw new Error(`Thiếu ${what}.`);
      return undefined;
    }
    if (typeof v !== 'string' || v.length > 300) throw new Error(`${what} không hợp lệ.`);
    const n = normalizeRef(v, sheet);
    if (!n) throw new Error(`${what} "${v}" không phải vùng ô hợp lệ (vd B2:B10).`);
    return n;
  };
  return {
    title: typeof o.title === 'string' ? o.title.slice(0, 255) : '',
    kind,
    grouping,
    legend: o.legend !== false,
    series: series.map((x, i) => {
      const s = (x ?? {}) as Record<string, unknown>;
      const nameRef = ref(s.nameRef, `ô tên chuỗi ${i + 1}`, false);
      const cat = ref(s.cat, `vùng nhãn của chuỗi ${i + 1}`, false);
      const color = typeof s.color === 'string' && /^#[0-9a-f]{6}$/i.test(s.color) ? s.color.toUpperCase() : undefined;
      return {
        ...(nameRef ? { nameRef } : { name: typeof s.name === 'string' ? s.name.slice(0, 255) : `Chuỗi ${i + 1}` }),
        ...(cat ? { cat } : {}),
        val: ref(s.val, `vùng số liệu của chuỗi ${i + 1}`, true)!,
        ...(color ? { color } : {}),
      };
    }),
  };
}

/** Kiểm vị trí. */
export function validatePos(raw: unknown): ChartPos | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const int = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : undefined);
  const col = int(o.col, 16_383), row = int(o.row, 1_048_575);
  if (col == null || row == null) return undefined;
  return { col, row, cols: int(o.cols, 100) || undefined, rows: int(o.rows, 500) || undefined };
}

/**
 * Biểu đồ mới từ vùng đang chọn, giống Excel: cột/dòng đầu toàn chữ thì làm nhãn / tên chuỗi, mỗi cột còn lại một
 * chuỗi (hoặc mỗi dòng, nếu vùng rộng hơn cao). `cell(r, c)` đọc ô (0-based) của sheet đang chọn.
 */
export function specFromSelection(
  sheet: string,
  sel: { startRow: number; endRow: number; startColumn: number; endColumn: number },
  cell: (r: number, c: number) => unknown,
): ChartSpec | null {
  const { startRow: r0, endRow: r1, startColumn: c0, endColumn: c1 } = sel;
  if (r1 < r0 || c1 < c0) return null;
  const isText = (v: unknown) => typeof v === 'string' && v.trim() !== '' && !Number.isFinite(Number(v));
  const rows = r1 - r0 + 1, cols = c1 - c0 + 1;
  // Hàng đầu là tiêu đề nếu mọi ô (trừ góc) là chữ; cột đầu là nhãn nếu ô dưới hàng đầu là chữ.
  const headRow = rows > 1 && Array.from({ length: cols }, (_, k) => c0 + k).filter((c) => c > c0 || cols === 1).every((c) => isText(cell(r0, c)) || cell(r0, c) == null);
  const labelCol = cols > 1 && Array.from({ length: rows }, (_, k) => r0 + k).filter((r) => !headRow || r > r0).some((r) => isText(cell(r, c0)));
  const dr0 = headRow ? r0 + 1 : r0, dc0 = labelCol ? c0 + 1 : c0;
  if (dr0 > r1 || dc0 > c1) return null;
  const R = (a: number, b: number, c: number, d: number) => formatRef({ sheet, r1: a + 1, r2: b + 1, c1: c + 1, c2: d + 1 });
  const byCol = r1 - dr0 >= c1 - dc0; // chuỗi theo cột khi vùng số liệu cao hơn rộng (mặc định của Excel)
  const series: SpecSeries[] = [];
  if (byCol) {
    for (let c = dc0; c <= c1 && series.length < MAX_SERIES; c++) {
      series.push({
        ...(headRow ? { nameRef: R(r0, r0, c, c) } : { name: `Chuỗi ${series.length + 1}` }),
        ...(labelCol ? { cat: R(dr0, r1, c0, c0) } : {}),
        val: R(dr0, r1, c, c),
      });
    }
  } else {
    for (let r = dr0; r <= r1 && series.length < MAX_SERIES; r++) {
      series.push({
        ...(labelCol ? { nameRef: R(r, r, c0, c0) } : { name: `Chuỗi ${series.length + 1}` }),
        ...(headRow ? { cat: R(r0, r0, dc0, c1) } : {}),
        val: R(r, r, dc0, c1),
      });
    }
  }
  return { title: '', kind: 'column', grouping: 'standard', legend: series.length > 1, series };
}

/** Spec → hình dạng SheetChart để ngăn biểu đồ vẽ (số liệu đọc sau từ lưới qua refs). */
export function chartFromSpec(spec: ChartSpec, base: { id: string; sheet: string; anchor?: string }): SheetChart {
  return {
    id: base.id,
    sheet: base.sheet,
    anchor: base.anchor,
    title: spec.title,
    kind: spec.kind as ChartKind,
    rawType: `${spec.kind}Chart`,
    grouping: spec.grouping === 'standard' && (spec.kind === 'column' || spec.kind === 'bar') ? 'clustered' : spec.grouping,
    legend: spec.legend,
    series: spec.series.map((s, i) => ({
      name: s.name ?? `Chuỗi ${i + 1}`,
      categories: [],
      values: [],
      ...(s.color ? { color: s.color } : {}),
      refs: { ...(s.nameRef ? { name: s.nameRef } : {}), ...(s.cat ? { cat: s.cat } : {}), val: s.val },
    })),
  };
}
