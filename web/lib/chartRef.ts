// Tham chiếu ô trong công thức của biểu đồ (`'Doanh thu'!$B$2:$B$5`) — thuần, dùng chung server (lib/xlsxCharts) và
// trình duyệt (components/sheet/SheetCharts đọc lại số liệu từ Univer khi sửa ô).

export interface CellRect {
  /** null = công thức không ghi tên sheet → sheet chứa biểu đồ. */
  sheet: string | null;
  /** 1-based, đã chuẩn hoá r1 ≤ r2, c1 ≤ c2. */
  r1: number; c1: number; r2: number; c2: number;
}

export const colNum = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
/** 0-based → "A", "B"… */
export const colName = (n: number) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/** Trần số ô một tham chiếu (tránh vòng lặp khổng lồ với `A:A`). */
export const MAX_REF_CELLS = 100_000;

/** Công thức một vùng → toạ độ. null nếu không hiểu (nhiều vùng, tên đặt, cả cột…). */
export function parseRef(f: string): CellRect | null {
  const m = /^\(?\s*(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?\s*\)?$/.exec(f.trim());
  if (!m) return null;
  const sheet = m[1] != null ? m[1].replace(/''/g, "'") : (m[2] ?? null);
  const a = colNum(m[3]), b = m[5] ? colNum(m[5]) : a;
  const x = Number(m[4]), y = m[6] ? Number(m[6]) : x;
  const rect = { sheet, r1: Math.min(x, y), r2: Math.max(x, y), c1: Math.min(a, b), c2: Math.max(a, b) };
  if ((rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1) > MAX_REF_CELLS) return null;
  return rect;
}

const quoteSheet = (s: string) => (/^[A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*$/.test(s) && !/^[A-Za-z]{1,3}\d+$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);

/** Toạ độ → công thức tuyệt đối (`'Doanh thu'!$B$2:$B$5`). */
export function formatRef(r: CellRect): string {
  const a = `$${colName(r.c1 - 1)}$${r.r1}`;
  const b = `$${colName(r.c2 - 1)}$${r.r2}`;
  return `${r.sheet != null ? `${quoteSheet(r.sheet)}!` : ''}${a}${r.r1 === r.r2 && r.c1 === r.c2 ? '' : `:${b}`}`;
}

/** Một lần chèn / xoá dòng hoặc cột trong lưới (0-based, cả hai đầu). */
export interface GridShift {
  sheet: string;
  axis: 'row' | 'col';
  op: 'insert' | 'remove';
  start: number;
  end: number;
}

/**
 * Dời tham chiếu theo một lần chèn/xoá — như Excel: chèn ở trước vùng thì vùng dời, chèn bên trong thì vùng giãn;
 * xoá phần trong thì vùng co, xoá hết thì null (#REF!). Tham chiếu ở sheet khác hoặc không hiểu được: giữ nguyên.
 * `chartSheet`: sheet chứa biểu đồ, cho công thức không ghi tên sheet.
 */
export function shiftRef(f: string, chartSheet: string, s: GridShift): string | null {
  const r = parseRef(f);
  if (!r || (r.sheet ?? chartSheet) !== s.sheet) return f;
  const [k1, k2] = s.axis === 'row' ? (['r1', 'r2'] as const) : (['c1', 'c2'] as const);
  const S = s.start + 1, E = s.end + 1, n = E - S + 1;
  const out = { ...r };
  if (s.op === 'insert') {
    if (out[k1] >= S) out[k1] += n;
    if (out[k2] >= S) out[k2] += n;
  } else {
    const lo = out[k1] > E ? out[k1] - n : out[k1] >= S ? S : out[k1];
    const hi = out[k2] > E ? out[k2] - n : out[k2] >= S ? S - 1 : out[k2];
    if (hi < lo) return null;
    out[k1] = lo; out[k2] = hi;
  }
  if (out.r1 === r.r1 && out.r2 === r.r2 && out.c1 === r.c1 && out.c2 === r.c2) return f;
  return formatRef(out);
}
