// Chèn mốc thời gian (epoch) vào ô query Elastic / Mongo — phần logic thuần.
//
// Người dùng đang gõ `"range": {"createdDate": │` thì chuột phải → "🕘 Chèn thời
// gian…" → chọn giờ (gõ theo pattern hoặc bấm Hôm nay / Tuần trước…) → app chèn
// số epoch (giây hoặc millis) vào đúng chỗ con trỏ. Giao diện ở
// components/TimeInsert.tsx; file này chỉ tính toán để kiểm được bằng script.
//
// Các kỳ gợi ý tính theo LỊCH của múi giờ đã chọn, tuần bắt đầu thứ Hai, và luôn
// là TRỌN kỳ: "Tuần này" = thứ Hai 00:00:00.000 → Chủ Nhật 23:59:59.999, kể cả khi
// tuần chưa hết (người dùng chọn vậy, để đầu/cuối luôn đối xứng, dễ đoán).

import {
  detectUnit, parseDateInput, parseWithPattern, quickRange, toMillis, zonedPartsToMillis,
  type QuickRange, type ZonedParts,
} from './epoch';

export type TimeDialect = 'es' | 'mongo';
export type TimeUnit = 's' | 'ms';
export type TimeEdge = 'start' | 'end';
export type TimeMode = 'single' | 'range';

export const QUICK_RANGES: [QuickRange, string][] = [
  ['today', 'Hôm nay'], ['yesterday', 'Hôm qua'],
  ['thisWeek', 'Tuần này'], ['lastWeek', 'Tuần trước'],
  ['thisMonth', 'Tháng này'], ['lastMonth', 'Tháng trước'],
];

export const PATTERN_PRESETS = [
  'HH:mm:ss dd/MM/yyyy',
  'dd/MM/yyyy HH:mm:ss',
  'yyyy-MM-dd HH:mm:ss',
  'dd/MM/yyyy HH:mm',
  'dd/MM/yyyy',
  'yyyy-MM-dd',
];

const dayParts = (y: number, m: number, d: number, end: boolean): ZonedParts => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return {
    year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate(),
    hour: end ? 23 : 0, minute: end ? 59 : 0, second: end ? 59 : 0, ms: end ? 999 : 0,
  };
};

/** Đầu / cuối TRỌN kỳ (millis). Kỳ đang chạy cũng lấy cuối kỳ thật, không lấy "bây giờ". */
export function periodBounds(kind: QuickRange, zone: string, now = Date.now()): { from: number; to: number } {
  const r = quickRange(kind, zone, now);
  const f = r.from;
  let to = r.to;
  if (kind === 'today') to = dayParts(f.year, f.month, f.day, true);
  else if (kind === 'thisWeek') to = dayParts(f.year, f.month, f.day + 6, true);
  else if (kind === 'thisMonth') to = dayParts(f.year, f.month + 1, 0, true);
  return { from: zonedPartsToMillis(f, zone), to: zonedPartsToMillis(to, zone) };
}

/** Pattern có phần giờ không (token H). Không có thì ô "Đầu / Cuối ngày" quyết định giờ. */
export function patternHasTime(pattern: string): boolean {
  return /H/.test(pattern.replace(/'[^']*'/g, ''));
}

/**
 * Đọc giờ người dùng gõ: theo pattern trước, không khớp thì thử các dạng quen
 * (2026-11-20 10:00, 20/11/2026…, ISO có offset), hoặc dán thẳng số epoch.
 * Chuỗi chỉ có ngày → 00:00:00.000 (edge = start) hoặc 23:59:59.999 (edge = end).
 */
export function parseTimeInput(raw: string, pattern: string, zone: string, edge: TimeEdge): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{10,19}$/.test(s)) return toMillis(s, detectUnit(s));
  const setEdge = (p: ZonedParts): ZonedParts =>
    edge === 'end' ? { ...p, hour: 23, minute: 59, second: 59, ms: 999 } : { ...p, hour: 0, minute: 0, second: 0, ms: 0 };

  const byPattern = parseWithPattern(s, pattern);
  if (byPattern) {
    return zonedPartsToMillis(patternHasTime(pattern) ? byPattern : setEdge(byPattern), zone);
  }
  const loose = parseDateInput(s);
  if (!loose) return null;
  if (loose.absoluteMs !== undefined) return loose.absoluteMs;
  const hasTime = /\d{1,2}:\d{2}/.test(s);
  return zonedPartsToMillis(hasTime ? loose.parts : setEdge(loose.parts), zone);
}

export const toUnit = (ms: number, unit: TimeUnit): number => (unit === 's' ? Math.floor(ms / 1000) : ms);

const RANGE_OPS = new Set(['gte', 'gt', 'lte', 'lt', 'from', 'to', '$gte', '$gt', '$lte', '$lt', '$eq', '$ne']);
const END_OPS = new Set(['lte', 'lt', 'to', '$lte', '$lt']);

export interface CaretContext {
  /** Field đang đứng trong — vd `createdDate`. Null nếu không đoán được. */
  field: string | null;
  /** Toán tử ngay trước con trỏ (`gte`, `$lt`…) — có thì mặc định chèn MỘT mốc. */
  op: string | null;
}

/**
 * Key mà giá trị của nó còn đang mở ở con trỏ: từ dấu `:` sau key tới con trỏ
 * không đóng ngoặc quá mức và không có `,` ở cùng tầng (nếu có thì giá trị của key
 * đó đã xong, con trỏ đang ở key khác).
 */
function keyStillOpen(text: string, from: number, caret: number): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < caret; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth < 0) return false; }
    else if (c === ',' && depth === 0) return false;
  }
  return true;
}

/** Đoán field + toán tử ở con trỏ, chỉ để chọn mặc định (đơn vị nhớ theo field, một mốc hay khoảng). */
export function caretContext(text: string, caret: number): CaretContext {
  const prefix = text.slice(0, caret);
  const keys: { name: string; end: number }[] = [];
  const re = /(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([$\w.]+))\s*:/g;
  for (let m = re.exec(prefix); m; m = re.exec(prefix)) {
    keys.push({ name: m[1] ?? m[2] ?? m[3], end: m.index + m[0].length });
  }
  let op: string | null = null;
  for (let i = keys.length - 1; i >= 0; i--) {
    const k = keys[i];
    if (!keyStillOpen(text, k.end, caret)) continue;
    if (RANGE_OPS.has(k.name)) {
      if (op === null) op = k.name;
      continue;
    }
    // `range` / `$match`… là khung, không phải field.
    if (k.name === 'range' || k.name.startsWith('$')) continue;
    return { field: k.name, op };
  }
  return { field: null, op };
}

export const defaultMode = (ctx: CaretContext): TimeMode => (ctx.op ? 'single' : 'range');
export const defaultEdge = (ctx: CaretContext): TimeEdge => (ctx.op && END_OPS.has(ctx.op) ? 'end' : 'start');

/** Chữ sẽ chèn: một số, hoặc object khoảng theo cú pháp của ES / Mongo. */
export function buildInsert(opts: {
  mode: TimeMode; dialect: TimeDialect; unit: TimeUnit; single?: number | null; from?: number | null; to?: number | null;
}): string | null {
  const { mode, dialect, unit } = opts;
  if (mode === 'single') return opts.single == null ? null : String(toUnit(opts.single, unit));
  if (opts.from == null || opts.to == null) return null;
  const [g, l] = dialect === 'mongo' ? ['$gte', '$lte'] : ['gte', 'lte'];
  return `{"${g}": ${toUnit(opts.from, unit)}, "${l}": ${toUnit(opts.to, unit)}}`;
}

/** Ngay sau `:` mà không có dấu cách thì chèn thêm một dấu cách cho dễ đọc. */
export function padInsert(text: string, start: number, s: string): string {
  return text[start - 1] === ':' ? ` ${s}` : s;
}
