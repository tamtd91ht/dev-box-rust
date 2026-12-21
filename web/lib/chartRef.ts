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
