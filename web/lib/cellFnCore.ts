// HÀM TỰ VIẾT cho một cột khi xuất Excel ("⋯ › Bổ sung dữ liệu cho ô"): biểu thức / thân hàm JavaScript nhận giá trị
// của ô và trả giá trị mới. Phần lõi (biên dịch + hàm tiện ích) — chạy được cả trong Web Worker (lib/cellFn.worker.ts)
// lẫn luồng chính, không đụng DOM.
//
// VÌ SAO JAVASCRIPT (không phải Java / Python): việc xuất chạy ngay trong trình duyệt của app, nên JS chạy tại chỗ —
// không cần cài JDK / Python, không tốn 1–2 giây khởi động JVM + biên dịch mỗi lần xuất, xem trước kết quả TỨC THÌ
// lúc đang gõ, và nhận nguyên dòng dữ liệu (object lồng nhau) mà không phải tuần tự hoá qua tiến trình khác. Cú pháp
// biểu thức gần với Java: `v.toUpperCase()`, `v.substring(0, 3)`, `v.length() → v.length`, toán tử ba ngôi `? :`.
//
// Hợp đồng của hàm:
//   · `v`   giá trị của ô SAU bảng đổi giá trị (field là list thì `v` là mảng)
//   · `row` nguyên dòng dữ liệu (document / hit / hàng SQL) — lấy field khác: `row.status`, `get(row, "a.b")`
//   · `i`   số thứ tự dòng, từ 0
//   · trả về: giá trị mới (chuỗi / số / ngày…), rồi mới tới định dạng cột và thêm chuỗi trái / phải.
// Viết một biểu thức (`v.trim().toUpperCase()`) hoặc thân hàm có `return` (nhiều dòng, có if / biến tạm).

import { collectByPath, formatTimePattern, toEpochMs } from './mongoReport';

const asStr = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  try { return JSON.stringify(v); } catch { return String(v); }
};

/** Hàm tiện ích dùng được ngay trong ô hàm (khai đúng thứ tự tham số của hàm biên dịch). */
export const CELL_FN_HELPERS = {
  /** Chuỗi hoá an toàn: null → "". */
  str: asStr,
  /** Số hoặc null: "1,234" → 1234 (bỏ dấu phẩy ngăn nghìn). */
  num: (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const n = Number(asStr(v).replace(/,/g, '').trim());
    return asStr(v).trim() === '' || !Number.isFinite(n) ? null : n;
  },
  /** Thêm ký tự vào bên trái cho đủ độ dài: pad(7, 4) → "0007". */
  pad: (v: unknown, len: number, ch = '0'): string => asStr(v).padStart(len, ch),
  /** Thời gian (epoch giây/ms, chuỗi ISO…) → chuỗi theo pattern: date(v, "dd/MM/yyyy HH:mm", "Asia/Ho_Chi_Minh"). */
  date: (v: unknown, pattern = 'dd/MM/yyyy HH:mm:ss', tz = ''): string => {
    const ms = v instanceof Date ? v.getTime() : toEpochMs(v);
    return ms === null ? asStr(v) : formatTimePattern(ms, pattern, tz);
  },
  /** Số kiểu Việt Nam: money(1234567.5) → "1.234.567,5". */
  money: (v: unknown, digits = 2): string => {
    const n = typeof v === 'number' ? v : Number(asStr(v).replace(/,/g, ''));
    return Number.isFinite(n) ? n.toLocaleString('vi-VN', { maximumFractionDigits: digits }) : asStr(v);
  },
  /** Lấy field lồng nhau của dòng (đi xuyên list): get(row, "profile.phone"). */
  get: (row: unknown, path: string): unknown => collectByPath(row, path),
  /** Nối mảng: join(v, " | ") — giá trị đơn thì trả nguyên. */
  join: (v: unknown, sep = ', '): string => (Array.isArray(v) ? v.map(asStr).join(sep) : asStr(v)),
  /** Ô rỗng? (null / "" / mảng rỗng) */
  empty: (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0),
};

const HELPER_NAMES = Object.keys(CELL_FN_HELPERS);
const HELPER_FNS = Object.values(CELL_FN_HELPERS);

export type CellFn = (v: unknown, row: unknown, i: number) => unknown;

/**
 * Biên dịch mã người dùng. Không có `return` → coi là MỘT biểu thức. Ném lỗi cú pháp kèm câu dễ hiểu.
 * Chạy với "use strict" và không có `this` — không phải hộp cát bảo mật (đây là mã của chính người dùng trên máy
 * họ), chỉ để lỗi lộ ra sớm thay vì âm thầm.
 */
export function compileCellFn(code: string): CellFn {
  const src = code.trim();
  if (!src) throw new Error('hàm đang trống');
  const body = /\breturn\b/.test(src) ? src : `return (\n${src}\n);`;
  let f: (...a: unknown[]) => unknown;
  try {
    // eslint-disable-next-line no-new-func
    f = new Function('v', 'row', 'i', ...HELPER_NAMES, `"use strict";\n${body}`) as (...a: unknown[]) => unknown;
  } catch (e) {
    throw new Error(`lỗi cú pháp: ${(e as Error).message}`);
  }
  return (v, row, i) => f(v, row, i, ...HELPER_FNS);
}

/** Giá trị trả về phải ghi được ra ô: undefined → null, hàm / symbol → lỗi. */
export function normalizeFnResult(x: unknown): unknown {
  if (x === undefined) return null;
  if (typeof x === 'function' || typeof x === 'symbol') throw new Error('hàm trả về một function — thiếu dấu () khi gọi?');
  if (typeof x === 'number' && !Number.isFinite(x)) return null;
  return x;
}

/** Ô rỗng: hàm KHÔNG chạy trên ô rỗng trừ khi cột bật "áp cả ô trống" (đỡ phải viết `v == null ? … : …`). */
export const isEmptyCell = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Mô tả ngắn một giá trị cho câu báo lỗi. */
export function shortValue(v: unknown): string {
  const s = v === undefined ? 'undefined' : JSON.stringify(v) ?? String(v);
  return s.length > 60 ? `${s.slice(0, 60)}…` : s;
}

// ── Giao thức với worker ──────────────────────────────────────────────────────

export interface CellFnJob {
  /** Mỗi cột có hàm: mã + giá trị đầu vào (đã qua bảng đổi giá trị) của mọi dòng. */
  cols: Array<{ id: number; label: string; code: string; onEmpty: boolean; values: unknown[] }>;
  /** Nguyên dòng — chỉ gửi khi có hàm dùng tới `row` (đỡ chép dữ liệu sang worker). */
  rows: unknown[] | null;
}

export type CellFnReply =
  | { ok: true; out: Array<{ id: number; values: unknown[] }> }
  | { ok: false; error: string };

/** Chạy cả lô — dùng trong worker (và làm đường dự phòng khi trình duyệt không tạo được worker). */
export function runCellFnJob(job: CellFnJob): CellFnReply {
  const out: Array<{ id: number; values: unknown[] }> = [];
  for (const c of job.cols) {
    let fn: CellFn;
    try { fn = compileCellFn(c.code); }
    catch (e) { return { ok: false, error: `Cột "${c.label}": ${(e as Error).message}` }; }
    const values = new Array<unknown>(c.values.length);
    for (let i = 0; i < c.values.length; i++) {
      const v = c.values[i];
      if (!c.onEmpty && isEmptyCell(v)) { values[i] = v; continue; }
      try { values[i] = normalizeFnResult(fn(v, job.rows ? job.rows[i] : undefined, i)); }
      catch (e) {
        return { ok: false, error: `Cột "${c.label}": hàm lỗi ở dòng ${i + 1} (giá trị ${shortValue(v)}): ${(e as Error).message}` };
      }
    }
    out.push({ id: c.id, values });
  }
  return { ok: true, out };
}
