// CỘT "Σ THỐNG KÊ TỪ NGUỒN KHÁC" khi xuất Excel: mỗi dòng của file nhận một CON SỐ tính trên nguồn khác — số cuộc
// gọi của tenant này, tổng phút gọi, lần gọi gần nhất… (xem docs/EXPORT-STATS-HANDOFF.md).
//
// Khác phép nối thường (lib/exportJoin, chế độ `rows`) ở chỗ KHÔNG kéo dòng của nguồn về: database tự đếm / cộng
// theo từng khoá rồi chỉ trả về một dòng tổng hợp mỗi khoá. 1.200 tenant × 3 triệu cuộc gọi vẫn chỉ là 6 request.
//
// MÔ HÌNH: một phép nối `mode: 'stats'` = MỘT nguồn (bảng / index / collection, biến, hoặc tab query) + cặp khoá +
// điều kiện chung + khoảng thời gian, và NHIỀU chỉ số (`metrics`), mỗi chỉ số có điều kiện riêng. Mọi chỉ số của một
// nguồn tính chung MỘT truy vấn mỗi lô khoá:
//   · ES    — `size: 0`, aggs `terms` theo field khoá, mỗi chỉ số là một `filter` agg con.
//   · Mongo — aggregate `$match` khoá ∈ lô → `$group` theo khoá, mỗi chỉ số là `$sum: {$cond: …}` / `$min` / …
//   · PG    — `SELECT khoá, COUNT(*) FILTER (WHERE …), SUM(x) FILTER (WHERE …) … GROUP BY 1`.
// Nguồn là biến / tab: lấy query đã thay biến, ghép thêm điều kiện khoá (ES bọc bool.filter, Mongo `$and`, PG bọc
// subquery). Riêng biến Mongo dạng PIPELINE không ghép `$group` an toàn được → chạy pipeline (≤ 500 dòng) rồi tính
// phía client.
//
// GẮN VÀO DÒNG: `row['~alias'] = { $count: 12, $sum_duration: 3400 }` — MỘT object chứ không phải mảng document.
// Cột `~alias.$count` đọc qua collectByPath nên phần dựng file không phải sửa; hàm của cột dùng `~alias.$count`.
// Không có dòng khớp: đếm = 0, chỉ số khác để trống. Dòng có NHIỀU khoá (field list): đếm / tổng cộng dồn, nhỏ / lớn
// nhất lấy nhỏ / lớn nhất, trung bình tính lại bằng tổng ÷ số giá trị; đếm giá trị khác nhau thì cộng dồn (≈, có thể
// đếm trùng giá trị xuất hiện ở hai khoá) — UI ghi rõ.
//
// TÁCH THEO GIÁ TRỊ (`splitBy`): một chỉ số tách thành nhiều cột theo giá trị của một field — "Số cuộc gọi theo
// trạng thái" → success / failed / busy. Ô đọc `~alias.$tên.success`.

import { aggregateMongo } from '@/lib/mongo';
import { searchEs } from '@/lib/es';
import { queryPg } from '@/lib/pg';
import { parseRows } from '@/components/export/exportRun';
import { collectByPath, toEpochMs } from './mongoReport';
import { fetchVarRows, loadQueryVars, resolveVarQuery, type QueryVar } from './esQueryVars';
import {
  BATCH_KEYS, CONCURRENCY, escRegex, esCond, filterValues, filtersProblem, joinKeyOf, keysOf, matchFilter, mongoCond, mongoKeyValues, norm,
  pgCond, pgIdent, pgKeyList, pgLit, pgTable, pool, sourcePath,
  type JoinDraft, type JoinFilter, type JoinStat,
} from './exportJoin';

export type StatOp = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'distinct';

// ĐỪNG đặt tên JoinStat: lib/exportJoin đã có `JoinStat` (thống kê lượt nối mà enrichRows trả về).
export interface JoinMetric {
  id: string;
  /** Tên ngắn trong field code: cột đọc `~alias.$name`. Chữ / số / gạch dưới. */
  name: string;
  op: StatOp;
  /** Field tính (trống với `count`). */
  field: string;
  /** Điều kiện RIÊNG của chỉ số này (AND, cộng thêm điều kiện chung của nguồn). */
  filters: JoinFilter[];
  /** Tách theo giá trị của field này — mỗi giá trị một cột. */
  splitBy?: string;
  /** Các giá trị đã tạo cột (bấm "Tạo cột theo giá trị") — giá trị không có dòng khớp vẫn ra 0 với đếm. */
  splitValues?: string[];
}

export type TimePreset = 'all' | 'today' | '7d' | '30d' | 'thisMonth' | 'lastMonth' | 'custom';
export type TimeKind = 'date' | 'ms' | 's';

export const STAT_OPS: { value: StatOp; label: string; dateLabel?: string }[] = [
  { value: 'count', label: 'Đếm số dòng' },
  { value: 'sum', label: 'Tổng' },
  { value: 'avg', label: 'Trung bình' },
  { value: 'min', label: 'Nhỏ nhất', dateLabel: 'Sớm nhất' },
  { value: 'max', label: 'Lớn nhất', dateLabel: 'Gần nhất' },
  { value: 'distinct', label: 'Đếm giá trị khác nhau' },
];

export const TIME_PRESETS: { value: TimePreset; label: string }[] = [
  { value: 'all', label: 'Tất cả thời gian' },
  { value: 'today', label: 'Hôm nay' },
  { value: '7d', label: '7 ngày qua' },
  { value: '30d', label: '30 ngày qua' },
  { value: 'thisMonth', label: 'Tháng này' },
  { value: 'lastMonth', label: 'Tháng trước' },
  { value: 'custom', label: 'Tuỳ chọn…' },
];

export const TIME_KINDS: { value: TimeKind; label: string }[] = [
  { value: 'date', label: 'Ngày (date / ISO)' },
  { value: 'ms', label: 'Epoch mili giây' },
  { value: 's', label: 'Epoch giây' },
];

/** Số khoá mỗi lô khi chỉ số tách theo giá trị — kết quả là khoá × giá trị dòng, phải nằm dưới trần 500 dòng của Mongo / PG. */
const SPLIT_BATCH_KEYS = 40;
/** Số giá trị tối đa khi tạo cột theo giá trị. */
export const SPLIT_MAX_VALUES = 50;
const NAME_RE = /^[A-Za-z0-9_]+$/;

const isDateHint = (hint?: string) => /date|time/i.test(hint ?? '');
export const opLabel = (op: StatOp, fieldHint?: string) => {
  const o = STAT_OPS.find((x) => x.value === op)!;
  return isDateHint(fieldHint) && o.dateLabel ? o.dateLabel : o.label;
};
export const opNeedsField = (op: StatOp) => op !== 'count';
/** Ô trống khi không khớp với các phép không phải đếm. */
const isCountLike = (op: StatOp) => op === 'count' || op === 'distinct';

// ── Tên / tiêu đề tự đặt ───────────────────────────────────────────────────────

const slug = (s: string) => s.trim().replace(/\.keyword$/i, '').split('.').pop()!.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');

/** Tên tự đặt của chỉ số: count · count_status_failed · sum_duration … (trùng thì thêm số). */
export function autoMetricName(m: Pick<JoinMetric, 'op' | 'field' | 'filters' | 'id'>, others: Pick<JoinMetric, 'name' | 'id'>[]): string {
  const parts: string[] = [m.op];
  if (opNeedsField(m.op) && slug(m.field)) parts.push(slug(m.field));
  const f = m.filters[0];
  if (f && f.field.trim()) {
    parts.push(slug(f.field));
    const v = f.op === 'eq' || f.op === 'in' ? slug(f.value.split(',')[0] ?? '') : '';
    if (v) parts.push(v);
  }
  const base = parts.join('_').slice(0, 40) || 'm';
  let name = base;
  for (let n = 2; others.some((o) => o.id !== m.id && o.name === name); n++) name = `${base}${n}`;
  return name;
}

const OP_TEXT: Record<JoinFilter['op'], string> = {
  eq: '=', ne: '≠', in: '∈', nin: '∉', gt: '>', gte: '≥', lt: '<', lte: '≤', contains: 'chứa', exists: 'có giá trị', missing: 'trống',
};
export const filterText = (f: JoinFilter) => `${f.field.trim()} ${OP_TEXT[f.op]}${f.op === 'exists' || f.op === 'missing' ? '' : ` ${f.value.trim() || (f.type === 'boolean' ? 'true' : '')}`}`;

/** Tên nguồn ngắn cho tiêu đề cột: "calls" · "public.calls" → "calls" · "calls-*" → "calls" · biến → tên biến. */
export function sourceShort(j: Pick<JoinDraft, 'varName' | 'object'>): string {
  if (j.varName) return j.varName.replace(/^@/, '');
  const o = j.object.trim().split('.').pop() ?? '';
  return o.replace(/[-_*]+$/g, '') || 'nguồn';
}

/** Tiêu đề cột tự đặt: "Số dòng calls (status = failed) · Tháng này". */
export function autoMetricHeader(m: JoinMetric, j: Pick<JoinDraft, 'varName' | 'object' | 'timeField' | 'timePreset' | 'timeFrom' | 'timeTo'>, fieldHint?: string): string {
  const src = sourceShort(j);
  const f = m.field.trim().replace(/\.keyword$/i, '');
  const head = m.op === 'count' ? `Số dòng ${src}`
    : m.op === 'distinct' ? `Số ${f || '?'} khác nhau`
      : `${opLabel(m.op, fieldHint)} ${f || '?'}`;
  const cond = m.filters.filter((x) => x.field.trim()).map(filterText);
  const time = j.timeField?.trim() && j.timePreset && j.timePreset !== 'all' ? timeLabel(j) : '';
  return `${head}${cond.length ? ` (${cond.join(', ')})` : ''}${time ? ` · ${time}` : ''}`;
}

export function timeLabel(j: Pick<JoinDraft, 'timePreset' | 'timeFrom' | 'timeTo'>): string {
  if (j.timePreset === 'custom') {
    const d = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split('-').reverse().join('/') : '…');
    return `${d(j.timeFrom)} – ${d(j.timeTo)}`;
  }
  return TIME_PRESETS.find((p) => p.value === (j.timePreset ?? 'all'))?.label ?? '';
}

/** Định dạng cột mặc định: đếm → số nguyên có phân cách nghìn, trung bình → 2 chữ số lẻ, ngày → ngày giờ. */
export function metricFormat(op: StatOp, fieldHint?: string): 'int' | 'dec2' | 'number' | 'datetime' | 'auto' {
  if (isCountLike(op)) return 'int';
  if (op === 'avg') return 'dec2';
  if (op === 'sum') return 'number';
  if (isDateHint(fieldHint)) return 'datetime';
  return /^(int|long|short|byte|double|float|half_float|scaled_float|number|numeric|decimal|bigint|smallint|real|money)/i.test(fieldHint ?? '') ? 'number' : 'auto';
}

export function newMetric(others: JoinMetric[], op: StatOp = 'count'): JoinMetric {
  const m: JoinMetric = { id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: '', op, field: '', filters: [] };
  return { ...m, name: autoMetricName(m, others) };
}

/** Path của cột chỉ số: `~alias.$name` (+ `.giá_trị` khi tách). */
export const metricPath = (alias: string, m: Pick<JoinMetric, 'name'>, split?: string) => `~${alias}.$${m.name}${split === undefined ? '' : `.${split}`}`;
/** Giá trị tách → khoá trong object (dấu chấm thành `_` vì collectByPath tách path theo dấu chấm). */
export const splitKey = (v: unknown) => (v === null || v === undefined || v === '' ? '(trống)' : String(v).replace(/\./g, '_'));

export function statsProblem(j: JoinDraft): string | null {
  const ms = j.metrics ?? [];
  if (!ms.length) return 'chưa có chỉ số nào — bấm "+ Thêm chỉ số"';
  for (const m of ms) {
    if (!NAME_RE.test(m.name)) return `chỉ số "${m.name}": tên chỉ gồm chữ, số, gạch dưới`;
    if (ms.some((o) => o.id !== m.id && o.name === m.name)) return `trùng tên chỉ số "${m.name}"`;
    if (opNeedsField(m.op) && !m.field.trim()) return `chỉ số "${m.name}": chưa chọn field để tính ${opLabel(m.op).toLowerCase()}`;
    const bad = filtersProblem(m.filters, `chỉ số "${m.name}" — điều kiện`);
    if (bad) return bad;
  }
  if (j.timePreset && j.timePreset !== 'all') {
    if (!j.timeField?.trim()) return 'đã chọn khoảng thời gian nhưng chưa chọn field thời gian';
    if (j.timePreset === 'custom') {
      const ok = (s?: string) => !s || /^\d{4}-\d{2}-\d{2}$/.test(s);
      if (!j.timeFrom && !j.timeTo) return 'khoảng thời gian tuỳ chọn: chưa chọn ngày';
      if (!ok(j.timeFrom) || !ok(j.timeTo)) return 'khoảng thời gian tuỳ chọn: ngày không hợp lệ';
      if (j.timeFrom && j.timeTo && j.timeFrom > j.timeTo) return 'khoảng thời gian tuỳ chọn: ngày bắt đầu sau ngày kết thúc';
    }
  }
  return null;
}

// ── Khoảng thời gian ───────────────────────────────────────────────────────────

/** Khoảng [from, to) theo giờ máy, tính tại `now`. null = không lọc thời gian. */
export function timeRange(j: Pick<JoinDraft, 'timeField' | 'timePreset' | 'timeFrom' | 'timeTo'>, now = new Date()): { from: Date | null; to: Date | null } | null {
  const p = j.timePreset ?? 'all';
  if (p === 'all' || !j.timeField?.trim()) return null;
  const day = (d: Date, add = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + add);
  const today = day(now);
  switch (p) {
    case 'today': return { from: today, to: day(now, 1) };
    case '7d': return { from: day(now, -6), to: day(now, 1) };
    case '30d': return { from: day(now, -29), to: day(now, 1) };
    case 'thisMonth': return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: new Date(now.getFullYear(), now.getMonth() + 1, 1) };
    case 'lastMonth': return { from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: new Date(now.getFullYear(), now.getMonth(), 1) };
    default: {
      const parse = (s: string | undefined, add: number) => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '');
        return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + add) : null;
      };
      const from = parse(j.timeFrom, 0);
      const to = parse(j.timeTo, 1);
      return from || to ? { from, to } : null;
    }
  }
}

/** Mốc thời gian theo kiểu lưu của field: ISO · epoch ms · epoch s. */
const timeVal = (d: Date, kind: TimeKind | undefined): string | number =>
  kind === 'ms' ? d.getTime() : kind === 's' ? Math.floor(d.getTime() / 1000) : d.toISOString();

// ── Bộ cộng dồn ────────────────────────────────────────────────────────────────

/** Kết quả thô của một chỉ số tại một khoá. `split` = theo từng giá trị tách. */
interface Acc { c: number; s: number; n: number; mn: unknown; mx: unknown; d: number; set?: Set<string>; split?: Map<string, Acc> }
const emptyAcc = (): Acc => ({ c: 0, s: 0, n: 0, mn: null, mx: null, d: 0 });

/** So sánh để lấy nhỏ / lớn nhất: số theo số, ngày (epoch / ISO) theo thời điểm, còn lại theo chuỗi. */
function cmpVal(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const ta = typeof a === 'string' && /^\d{4}-\d{2}-\d{2}/.test(a) ? Date.parse(a) : NaN;
  const tb = typeof b === 'string' && /^\d{4}-\d{2}-\d{2}/.test(b) ? Date.parse(b) : NaN;
  if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}
const pickMin = (a: unknown, b: unknown) => (a === null || a === undefined ? b : b === null || b === undefined ? a : cmpVal(b, a) < 0 ? b : a);
const pickMax = (a: unknown, b: unknown) => (a === null || a === undefined ? b : b === null || b === undefined ? a : cmpVal(b, a) > 0 ? b : a);

function mergeAcc(into: Acc, x: Acc): void {
  into.c += x.c; into.s += x.s; into.n += x.n; into.d += x.d;
  into.mn = pickMin(into.mn, x.mn); into.mx = pickMax(into.mx, x.mx);
  if (x.split) {
    into.split ??= new Map();
    for (const [k, v] of x.split) { const t = into.split.get(k); if (t) mergeAcc(t, v); else { const n = emptyAcc(); mergeAcc(n, v); into.split.set(k, n); } }
  }
}

function finalValue(op: StatOp, a: Acc | undefined): unknown {
  if (!a) return isCountLike(op) ? 0 : null;
  switch (op) {
    case 'count': return a.c;
    case 'distinct': return a.d;
    case 'sum': return a.n > 0 || a.c > 0 ? a.s : null;
    case 'avg': return a.n > 0 ? a.s / a.n : null;
    case 'min': return a.mn ?? null;
    default: return a.mx ?? null;
  }
}

const num = (x: unknown): number => {
  if (typeof x === 'number') return x;
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
};
/** Chuỗi số do PG trả (numeric / bigint) → số; giữ nguyên chuỗi khác (ngày ISO, text). */
const numish = (x: unknown) => (typeof x === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(x) ? Number(x) : x);

// ── Điều kiện ──────────────────────────────────────────────────────────────────

const isNumericType = (ref: string) => ({ $in: [{ $type: ref }, ['double', 'int', 'long', 'decimal']] });

/**
 * Điều kiện lọc → BIỂU THỨC aggregation (dùng trong `$cond` của `$group`), cùng nghĩa với mongoCond: phủ định giữ
 * cả document thiếu field; so sánh lớn / nhỏ không khớp null / thiếu field (khác thứ tự BSON, nơi null < mọi số).
 */
function mongoExpr(f: JoinFilter): unknown {
  const ref = `$${f.field.trim()}`;
  const v = filterValues(f);
  const present = { $not: [{ $in: [{ $type: ref }, ['missing', 'null']] }] };
  const asList = (x: unknown) => ({ $cond: [{ $isArray: x }, x, [x]] });
  const anyOf = (pred: (x: string) => unknown) => ({ $anyElementTrue: [{ $map: { input: asList(ref), as: 'x', in: pred('$$x') } }] });
  switch (f.op) {
    case 'eq': return anyOf((x) => ({ $eq: [x, v[0]] }));
    case 'ne': return { $not: [anyOf((x) => ({ $eq: [x, v[0]] }))] };
    case 'in': return anyOf((x) => ({ $in: [x, v] }));
    case 'nin': return { $not: [anyOf((x) => ({ $in: [x, v] }))] };
    case 'gt': case 'gte': case 'lt': case 'lte':
      return { $and: [present, anyOf((x) => ({ $and: [{ $ne: [x, null] }, { [`$${f.op}`]: [x, v[0]] }] }))] };
    case 'contains':
      return anyOf((x) => ({ $regexMatch: { input: { $convert: { input: x, to: 'string', onError: '', onNull: '' } }, regex: escRegex(String(v[0])), options: 'i' } }));
    case 'exists': return present;
    default: return { $not: [present] };
  }
}

function esBool(filters: JoinFilter[], extra: unknown[] = []): unknown {
  const conds = filters.map(esCond);
  const must = [...extra, ...conds.filter((c) => c.must).map((c) => c.q)];
  const not = conds.filter((c) => !c.must).map((c) => c.q);
  if (!not.length && must.length === 0) return { match_all: {} };
  return { bool: { filter: must, ...(not.length ? { must_not: not } : {}) } };
}

const andSql = (parts: string[]) => parts.filter(Boolean).join(' AND ');

// ── Nguồn ──────────────────────────────────────────────────────────────────────

/** Nguồn đã giải: bảng thật, hoặc query của biến / tab đã thay biến. */
type Source =
  | { kind: 'es'; connectionId: string; index: string; query: unknown | null }
  | { kind: 'mongo'; connectionId: string; db: string; coll: string; filter: unknown | null }
  | { kind: 'pg'; connectionId: string; db: string; from: string }
  | { kind: 'local'; docs: Record<string, unknown>[] };

async function resolveSource(j: JoinDraft, vars: QueryVar[], onProgress?: (msg: string) => void): Promise<Source> {
  if (!j.varName) {
    if (j.kind === 'es') return { kind: 'es', connectionId: j.connectionId, index: j.object.trim(), query: null };
    if (j.kind === 'mongo') return { kind: 'mongo', connectionId: j.connectionId, db: j.db.trim(), coll: j.object.trim(), filter: null };
    return { kind: 'pg', connectionId: j.connectionId, db: j.db.trim(), from: pgTable(j.object) };
  }
  const { v, query } = await resolveVarQuery(j.varName, vars, { onProgress });
  const q = query.trim();
  if (v.kind === 'es') {
    let body: Record<string, unknown> = {};
    if (q) {
      try { body = JSON.parse(q) as Record<string, unknown>; } catch { throw new Error('body của biến không phải JSON hợp lệ'); }
    }
    return { kind: 'es', connectionId: v.connectionId, index: v.object, query: body.query ?? null };
  }
  if (v.kind === 'mongo') {
    if (q.startsWith('[')) {
      // Pipeline: không ghép $group an toàn được → chạy pipeline (≤ 500 dòng) rồi tính phía client.
      return { kind: 'local', docs: await fetchVarRows(j.varName, vars, null, { onProgress }) };
    }
    let filter: unknown = null;
    if (q && q !== '{}') {
      try { filter = JSON.parse(q); } catch { throw new Error('filter của biến không phải JSON hợp lệ'); }
    }
    return { kind: 'mongo', connectionId: v.connectionId, db: v.db, coll: v.object, filter };
  }
  return { kind: 'pg', connectionId: v.connectionId, db: v.db, from: `(\n${q.replace(/;+\s*$/, '')}\n) __v` };
}

// ── Truy vấn theo lô ───────────────────────────────────────────────────────────

/** Khoá (đã chuẩn hoá) → kết quả của từng chỉ số (cùng thứ tự `metrics`). */
type BatchOut = Map<string, Acc[]>;

function slot(out: BatchOut, key: string, count: number): Acc[] {
  let a = out.get(key);
  if (!a) { a = Array.from({ length: count }, emptyAcc); out.set(key, a); }
  return a;
}

// ES ─────────────────────────────────────────────────────────────────────────────

function esMetricInner(m: JoinMetric, kw: (f: string) => string): Record<string, unknown> {
  const f = m.field.trim();
  switch (m.op) {
    case 'sum': case 'avg': return { s: { sum: { field: f } }, n: { value_count: { field: f } } };
    case 'min': return { mn: { min: { field: f } } };
    case 'max': return { mx: { max: { field: f } } };
    case 'distinct': return { d: { cardinality: { field: kw(f) } } };
    default: return {};
  }
}

function esMetricAgg(m: JoinMetric, kw: (f: string) => string): Record<string, unknown> {
  const inner = esMetricInner(m, kw);
  const body = m.splitBy?.trim()
    ? { sp: { terms: { field: kw(m.splitBy.trim()), size: 200 }, ...(Object.keys(inner).length ? { aggs: inner } : {}) } }
    : inner;
  return { filter: esBool(m.filters), ...(Object.keys(body).length ? { aggs: body } : {}) };
}

type EsNode = Record<string, { value?: unknown; value_as_string?: string; buckets?: EsNode[] } | unknown> & { doc_count?: number; key?: unknown; key_as_string?: string };

function esAcc(node: EsNode): Acc {
  const val = (k: string) => (node[k] as { value?: unknown } | undefined)?.value;
  const a: Acc = { c: num(node.doc_count), s: num(val('s')), n: num(val('n')), mn: val('mn') ?? null, mx: val('mx') ?? null, d: num(val('d')) };
  const sp = (node.sp as { buckets?: EsNode[] } | undefined)?.buckets;
  if (sp) {
    a.split = new Map();
    for (const b of sp) a.split.set(splitKey(b.key_as_string ?? b.key), esAcc(b));
  }
  return a;
}

const isFielddataErr = (e: unknown) => /fielddata|Text fields are not optimi[sz]ed/i.test((e as Error).message ?? '');

/** Chạy một _search size 0 có aggs; field text (không aggs được) → thử lại một lần với `.keyword`. */
async function esAggs(src: Extract<Source, { kind: 'es' }>, build: (kw: (f: string) => string) => { query: unknown; aggs: unknown }): Promise<Record<string, unknown>> {
  const run = async (kw: (f: string) => string) => {
    const b = build(kw);
    const r = await searchEs(src.connectionId, src.index, { body: JSON.stringify({ size: 0, query: b.query, aggs: b.aggs }), aggsFull: true });
    return (r.aggs ? JSON.parse(r.aggs.json) : {}) as Record<string, unknown>;
  };
  try {
    return await run((f) => f);
  } catch (e) {
    if (!isFielddataErr(e)) throw e;
    try {
      return await run((f) => (/\.keyword$/i.test(f) ? f : `${f}.keyword`));
    } catch (e2) {
      throw new Error(`${(e2 as Error).message} — field kiểu text không đếm / nhóm được, chọn field keyword (vd. tên_field.keyword)`);
    }
  }
}

function esCommon(j: JoinDraft, src: Extract<Source, { kind: 'es' }>, now: Date): unknown[] {
  const extra: unknown[] = [];
  if (src.query) extra.push(src.query);
  const tr = timeRange(j, now);
  if (tr) extra.push({ range: { [j.timeField!.trim()]: { ...(tr.from ? { gte: timeVal(tr.from, j.timeKind) } : {}), ...(tr.to ? { lt: timeVal(tr.to, j.timeKind) } : {}) } } });
  return extra;
}

async function esBatch(j: JoinDraft, src: Extract<Source, { kind: 'es' }>, keys: string[], metrics: JoinMetric[], now: Date): Promise<BatchOut> {
  const tf = j.targetField.trim();
  const values = j.keyType === 'number' ? keys.map(Number).filter(Number.isFinite) : keys;
  const aggs = await esAggs(src, (kw) => ({
    query: esBool(j.filters ?? [], [{ terms: { [tf]: values } }, ...esCommon(j, src, now)]),
    aggs: {
      k: {
        // Field khoá của nguồn là list thì một document góp vào nhiều bucket (cả khoá ngoài lô) → chừa thêm chỗ.
        terms: { field: kw(tf), size: Math.min(keys.length * 4 + 20, 10_000) },
        aggs: Object.fromEntries(metrics.map((m, i) => [`m${i}`, esMetricAgg(m, kw)])),
      },
    },
  }));
  const out: BatchOut = new Map();
  const buckets = ((aggs.k as { buckets?: EsNode[] } | undefined)?.buckets) ?? [];
  for (const b of buckets) {
    const key = norm(b.key_as_string ?? b.key);
    const accs = slot(out, key, metrics.length);
    metrics.forEach((_, i) => mergeAcc(accs[i], esAcc((b[`m${i}`] ?? {}) as EsNode)));
  }
  return out;
}

// Mongo ──────────────────────────────────────────────────────────────────────────

function mongoMatch(j: JoinDraft, src: Extract<Source, { kind: 'mongo' }>, now: Date, keyCond: unknown | null): Record<string, unknown> {
  const parts: unknown[] = [];
  if (keyCond) parts.push(keyCond);
  if (src.filter) parts.push(src.filter);
  parts.push(...(j.filters ?? []).map(mongoCond));
  const tr = timeRange(j, now);
  if (tr) {
    const t = (d: Date) => (j.timeKind === 'ms' || j.timeKind === 's' ? timeVal(d, j.timeKind) : { $date: d.toISOString() });
    parts.push({ [j.timeField!.trim()]: { ...(tr.from ? { $gte: t(tr.from) } : {}), ...(tr.to ? { $lt: t(tr.to) } : {}) } });
  }
  return parts.length === 0 ? {} : parts.length === 1 ? (parts[0] as Record<string, unknown>) : { $and: parts };
}

/** Accumulator của chỉ số thứ i trong `$group`. */
function mongoAccs(m: JoinMetric, i: number): { group: Record<string, unknown>; sizes: string[] } {
  const cond = m.filters.length ? (m.filters.length === 1 ? mongoExpr(m.filters[0]) : { $and: m.filters.map(mongoExpr) }) : true;
  const ref = `$${m.field.trim()}`;
  const when = (x: unknown, other: unknown) => (cond === true ? x : { $cond: [cond, x, other] });
  const g: Record<string, unknown> = { [`c${i}`]: { $sum: when(1, 0) } };
  const sizes: string[] = [];
  switch (m.op) {
    case 'sum': case 'avg': {
      const isNum = isNumericType(ref);
      g[`s${i}`] = { $sum: when(ref, 0) };
      g[`n${i}`] = { $sum: { $cond: [cond === true ? isNum : { $and: [cond, isNum] }, 1, 0] } };
      break;
    }
    case 'min': g[`mn${i}`] = { $min: when(ref, '$$REMOVE') }; break;
    case 'max': g[`mx${i}`] = { $max: when(ref, '$$REMOVE') }; break;
    case 'distinct': g[`d${i}`] = { $addToSet: when(ref, '$$REMOVE') }; sizes.push(`d${i}`); break;
    default: break;
  }
  return { group: g, sizes };
}

const mongoAcc = (doc: Record<string, unknown>, i: number): Acc => ({
  c: num(collectByPath(doc, `c${i}`)),
  s: num(collectByPath(doc, `s${i}`)),
  n: num(collectByPath(doc, `n${i}`)),
  mn: doc[`mn${i}`] === undefined ? null : collectByPath(doc, `mn${i}`) ?? null,
  mx: doc[`mx${i}`] === undefined ? null : collectByPath(doc, `mx${i}`) ?? null,
  d: num(doc[`d${i}`]),
});

/** Khoá của một nhóm `$group` (đã gỡ EJSON); nhóm theo field list → nhiều khoá. */
function groupKeys(id: unknown): string[] {
  const raw = collectByPath({ id }, 'id');
  const list = Array.isArray(raw) ? raw.flat(Infinity) : [raw];
  return list.filter((x) => x !== null && x !== undefined && typeof x !== 'object').map(norm).filter(Boolean);
}

async function mongoAggregate(src: Extract<Source, { kind: 'mongo' }>, pipeline: unknown[]): Promise<Record<string, unknown>[]> {
  const r = await aggregateMongo(src.connectionId, src.db, src.coll, JSON.stringify(pipeline));
  if (r.capped) throw new Error('kết quả tổng hợp vượt 500 dòng mỗi lần hỏi — bớt giá trị tách hoặc thu hẹp điều kiện');
  return parseRows(r.docs);
}

async function mongoBatch(j: JoinDraft, src: Extract<Source, { kind: 'mongo' }>, keys: string[], numeric: Set<string>, metrics: JoinMetric[], now: Date): Promise<BatchOut> {
  const tf = sourcePath(j.targetField);
  const keyCond = { [tf]: { $in: mongoKeyValues(j, keys, numeric) } };
  // Field khoá cấp 1 có thể là list → $unwind rồi lọc lại khoá (một document gắn nhiều tenant thì góp cho từng tenant).
  // Field lồng (a.b) không $unwind được an toàn — nhóm theo cả list, chia lại phía client (groupKeys).
  const unwind = tf.includes('.') ? [] : [{ $unwind: `$${tf}` }, { $match: keyCond }];
  const out: BatchOut = new Map();
  const plain = metrics.map((m, i) => ({ m, i })).filter((x) => !x.m.splitBy?.trim());
  if (plain.length) {
    const group: Record<string, unknown> = { _id: `$${tf}` };
    const sizes: string[] = [];
    for (const { m, i } of plain) { const a = mongoAccs(m, i); Object.assign(group, a.group); sizes.push(...a.sizes); }
    const pipeline = [{ $match: mongoMatch(j, src, now, keyCond) }, ...unwind, { $group: group },
      ...(sizes.length ? [{ $addFields: Object.fromEntries(sizes.map((k) => [k, { $size: `$${k}` }])) }] : [])];
    for (const doc of await mongoAggregate(src, pipeline)) {
      for (const key of groupKeys(doc._id)) {
        const accs = slot(out, key, metrics.length);
        for (const { i } of plain) mergeAcc(accs[i], mongoAcc(doc, i));
      }
    }
  }
  for (const [i, m] of metrics.entries()) {
    if (!m.splitBy?.trim()) continue;
    const a = mongoAccs(m, i);
    const sp = `$${m.splitBy.trim()}`;
    for (let at = 0; at < keys.length; at += SPLIT_BATCH_KEYS) {
      const part = keys.slice(at, at + SPLIT_BATCH_KEYS);
      const kc = { [tf]: { $in: mongoKeyValues(j, part, numeric) } };
      const pipeline = [{ $match: mongoMatch(j, src, now, kc) }, ...(tf.includes('.') ? [] : [{ $unwind: `$${tf}` }, { $match: kc }]),
        { $group: { ...a.group, _id: { k: `$${tf}`, s: sp } } },
        ...(a.sizes.length ? [{ $addFields: Object.fromEntries(a.sizes.map((k) => [k, { $size: `$${k}` }])) }] : [])];
      for (const doc of await mongoAggregate(src, pipeline)) {
        const id = (doc._id ?? {}) as Record<string, unknown>;
        const sv = splitKey(collectByPath({ s: id.s }, 's'));
        for (const key of groupKeys(id.k)) {
          const accs = slot(out, key, metrics.length);
          const one = mongoAcc(doc, i);
          const x = emptyAcc(); x.split = new Map([[sv, one]]); x.c = one.c;
          mergeAcc(accs[i], x);
        }
      }
    }
  }
  return out;
}

// PG ─────────────────────────────────────────────────────────────────────────────

function pgAggs(m: JoinMetric, i: number): string[] {
  const cond = andSql(m.filters.map(pgCond));
  const fl = cond ? ` FILTER (WHERE ${cond})` : '';
  const col = m.field.trim() ? pgIdent(m.field.trim()) : '';
  const out = [`COUNT(*)${fl} AS "c${i}"`];
  switch (m.op) {
    case 'sum': case 'avg': out.push(`SUM(${col})${fl} AS "s${i}"`, `COUNT(${col})${fl} AS "n${i}"`); break;
    case 'min': out.push(`MIN(${col})${fl} AS "mn${i}"`); break;
    case 'max': out.push(`MAX(${col})${fl} AS "mx${i}"`); break;
    case 'distinct': out.push(`COUNT(DISTINCT ${col})${fl} AS "d${i}"`); break;
    default: break;
  }
  return out;
}

function pgWhere(j: JoinDraft, now: Date, keyCond: string | null): string {
  const parts = [keyCond ?? '', ...(j.filters ?? []).map(pgCond)];
  const tr = timeRange(j, now);
  if (tr) {
    const col = pgIdent(j.timeField!.trim());
    const lit = (d: Date) => (j.timeKind === 'ms' || j.timeKind === 's' ? String(timeVal(d, j.timeKind)) : `${pgLit(d.toISOString())}::timestamptz`);
    if (tr.from) parts.push(`${col} >= ${lit(tr.from)}`);
    if (tr.to) parts.push(`${col} < ${lit(tr.to)}`);
  }
  const w = andSql(parts);
  return w ? ` WHERE ${w}` : '';
}

const pgAcc = (row: Record<string, unknown>, i: number): Acc => ({
  c: num(row[`c${i}`]), s: num(row[`s${i}`]), n: num(row[`n${i}`]),
  mn: row[`mn${i}`] === undefined ? null : numish(row[`mn${i}`]) ?? null,
  mx: row[`mx${i}`] === undefined ? null : numish(row[`mx${i}`]) ?? null,
  d: num(row[`d${i}`]),
});

async function pgRows(src: Extract<Source, { kind: 'pg' }>, sql: string): Promise<Record<string, unknown>[]> {
  const r = await queryPg(src.connectionId, src.db, sql);
  if (r.capped) throw new Error('kết quả tổng hợp vượt 500 dòng mỗi lần hỏi — bớt giá trị tách hoặc thu hẹp điều kiện');
  return parseRows(r.rows);
}

async function pgBatch(j: JoinDraft, src: Extract<Source, { kind: 'pg' }>, keys: string[], numeric: Set<string>, metrics: JoinMetric[], now: Date): Promise<BatchOut> {
  const keyCol = pgIdent(j.targetField.trim());
  const keyCond = (ks: string[]) => {
    const { asNumber, list } = pgKeyList(j, ks, numeric);
    return list.length ? `${asNumber ? keyCol : `${keyCol}::text`} IN (${list.join(', ')})` : 'FALSE';
  };
  const out: BatchOut = new Map();
  const plain = metrics.map((m, i) => ({ m, i })).filter((x) => !x.m.splitBy?.trim());
  if (plain.length) {
    const sql = `SELECT ${keyCol}::text AS "__k", ${plain.flatMap(({ m, i }) => pgAggs(m, i)).join(', ')} FROM ${src.from}${pgWhere(j, now, keyCond(keys))} GROUP BY 1`;
    for (const row of await pgRows(src, sql)) {
      const accs = slot(out, norm(row.__k), metrics.length);
      for (const { i } of plain) mergeAcc(accs[i], pgAcc(row, i));
    }
  }
  for (const [i, m] of metrics.entries()) {
    if (!m.splitBy?.trim()) continue;
    for (let at = 0; at < keys.length; at += SPLIT_BATCH_KEYS) {
      const part = keys.slice(at, at + SPLIT_BATCH_KEYS);
      const sql = `SELECT ${keyCol}::text AS "__k", (${pgIdent(m.splitBy.trim())})::text AS "__s", ${pgAggs(m, i).join(', ')} FROM ${src.from}${pgWhere(j, now, keyCond(part))} GROUP BY 1, 2`;
      for (const row of await pgRows(src, sql)) {
        const accs = slot(out, norm(row.__k), metrics.length);
        const one = pgAcc(row, i);
        const x = emptyAcc(); x.split = new Map([[splitKey(row.__s), one]]); x.c = one.c;
        mergeAcc(accs[i], x);
      }
    }
  }
  return out;
}

// Phía client (biến Mongo dạng pipeline) ─────────────────────────────────────────

function inTime(doc: unknown, j: JoinDraft, now: Date): boolean {
  const tr = timeRange(j, now);
  if (!tr) return true;
  const raw = collectByPath(doc, sourcePath(j.timeField!));
  const ms = toEpochMs(Array.isArray(raw) ? raw[0] : raw, j.timeKind === 's' ? 'seconds' : j.timeKind === 'ms' ? 'millis' : 'auto');
  if (ms === null) return false;
  return (!tr.from || ms >= tr.from.getTime()) && (!tr.to || ms < tr.to.getTime());
}

const scalars = (x: unknown): unknown[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x.flat(Infinity) : [x]).filter((v) => v !== null && v !== undefined && typeof v !== 'object');

function addLocal(a: Acc, m: JoinMetric, doc: unknown): void {
  a.c++;
  if (!opNeedsField(m.op)) return;
  for (const v of scalars(collectByPath(doc, sourcePath(m.field)))) {
    if (m.op === 'sum' || m.op === 'avg') { const n = typeof v === 'number' ? v : NaN; if (Number.isFinite(n)) { a.s += n; a.n++; } }
    else if (m.op === 'min') a.mn = pickMin(a.mn, v);
    else if (m.op === 'max') a.mx = pickMax(a.mx, v);
    else { (a.set ??= new Set()).add(String(v)); a.d = a.set.size; }
  }
}

function localBatch(j: JoinDraft, docs: Record<string, unknown>[], keys: string[], metrics: JoinMetric[], now: Date): BatchOut {
  const want = new Set(keys);
  const out: BatchOut = new Map();
  const tf = sourcePath(j.targetField);
  for (const doc of docs) {
    if (!(j.filters ?? []).every((f) => matchFilter(doc, f)) || !inTime(doc, j, now)) continue;
    const ks = [...new Set(scalars(collectByPath(doc, tf)).map(norm))].filter((k) => want.has(k));
    if (!ks.length) continue;
    metrics.forEach((m, i) => {
      if (!m.filters.every((f) => matchFilter(doc, f))) return;
      for (const k of ks) {
        const a = slot(out, k, metrics.length)[i];
        if (m.splitBy?.trim()) {
          a.c++;
          a.split ??= new Map();
          const sv = splitKey(scalars(collectByPath(doc, sourcePath(m.splitBy)))[0]);
          let x = a.split.get(sv);
          if (!x) { x = emptyAcc(); a.split.set(sv, x); }
          addLocal(x, m, doc);
        } else addLocal(a, m, doc);
      }
    });
  }
  return out;
}

// ── Gắn vào dòng ───────────────────────────────────────────────────────────────

/**
 * Tính mọi chỉ số của phép nối `j` cho từng dòng và gắn `row['~alias'] = { $tên: giá_trị }`.
 * Ném lỗi có tiền tố "Thống kê <alias>: …" nếu nguồn truy vấn hỏng — không xuất file thiếu cột âm thầm.
 */
export async function enrichStats(
  rows: Record<string, unknown>[],
  j: JoinDraft,
  opts: { onProgress?: (msg: string) => void; vars?: QueryVar[]; now?: Date } = {},
): Promise<JoinStat> {
  const metrics = j.metrics ?? [];
  const label = `Thống kê ${j.varName ? `${j.varName.startsWith('@') ? 'tab' : 'biến'} ${j.varName}` : j.object || j.alias}`;
  const now = opts.now ?? new Date();
  const numeric = new Map<string, boolean>();
  const perRow = rows.map((r) => keysOf(r, j.sourceField, numeric));
  const distinct = [...numeric.keys()];
  const numericSet = new Set([...numeric].filter(([, isNum]) => isNum).map(([k]) => k));
  const batches: string[][] = [];
  for (let i = 0; i < distinct.length; i += BATCH_KEYS) batches.push(distinct.slice(i, i + BATCH_KEYS));

  const index: BatchOut = new Map();
  if (batches.length && metrics.length) {
    let src: Source;
    try { src = await resolveSource(j, opts.vars ?? loadQueryVars(), opts.onProgress); }
    catch (e) { throw new Error(`${label}: ${(e as Error).message}`); }
    const what = `Đang tính ${sourceShort(j)} cho ${distinct.length.toLocaleString('en-US')} khoá`;
    opts.onProgress?.(`${what} — lô 0/${batches.length}`);
    let done = 0;
    try {
      const outs = src.kind === 'local'
        ? batches.map((keys) => localBatch(j, (src as Extract<Source, { kind: 'local' }>).docs, keys, metrics, now))
        : await pool(
          batches.map((keys) => () =>
            src.kind === 'es' ? esBatch(j, src, keys, metrics, now)
            : src.kind === 'mongo' ? mongoBatch(j, src, keys, numericSet, metrics, now)
            : pgBatch(j, src as Extract<Source, { kind: 'pg' }>, keys, numericSet, metrics, now)),
          CONCURRENCY,
          () => opts.onProgress?.(`${what} — lô ${++done}/${batches.length}`),
          () => false,
        );
      for (const o of outs) for (const [k, accs] of o) {
        const into = slot(index, k, metrics.length);
        accs.forEach((a, i) => mergeAcc(into[i], a));
      }
    } catch (e) {
      throw new Error(`${label}: ${(e as Error).message}`);
    }
  }

  const key = joinKeyOf(j.alias);
  let matched = 0;
  const hits: boolean[] = [];
  rows.forEach((row, r) => {
    const ks = [...new Set(perRow[r])];
    const found = ks.map((k) => index.get(k)).filter((x): x is Acc[] => !!x);
    hits.push(found.length > 0);
    if (found.length) matched++;
    const obj: Record<string, unknown> = {};
    metrics.forEach((m, i) => {
      let a: Acc | undefined;
      if (found.length === 1) a = found[0][i];
      else if (found.length > 1) { a = emptyAcc(); for (const f of found) mergeAcc(a, f[i]); }
      if (m.splitBy?.trim()) {
        const o: Record<string, unknown> = {};
        for (const v of m.splitValues ?? []) if (isCountLike(m.op)) o[v] = 0;
        for (const [v, x] of a?.split ?? []) o[v] = finalValue(m.op, x);
        obj[`$${m.name}`] = o;
      } else obj[`$${m.name}`] = finalValue(m.op, a);
    });
    row[key] = obj;
  });
  return { alias: j.alias, keys: distinct.length, matched, truncated: false, hits };
}

// ── Tìm các giá trị để tách cột ────────────────────────────────────────────────

/**
 * Các giá trị (nhiều dòng nhất trước, tối đa SPLIT_MAX_VALUES) của `m.splitBy` trên nguồn — sau điều kiện chung,
 * điều kiện riêng của chỉ số và khoảng thời gian (không giới hạn theo khoá của file).
 */
export async function discoverSplitValues(j: JoinDraft, m: JoinMetric, vars: QueryVar[] = loadQueryVars(), now = new Date()): Promise<{ value: string; count: number }[]> {
  const sb = m.splitBy?.trim();
  if (!sb) return [];
  const src = await resolveSource(j, vars);
  if (src.kind === 'local') {
    const counts = new Map<string, number>();
    for (const doc of src.docs) {
      if (!(j.filters ?? []).every((f) => matchFilter(doc, f)) || !m.filters.every((f) => matchFilter(doc, f)) || !inTime(doc, j, now)) continue;
      const k = splitKey(scalars(collectByPath(doc, sourcePath(sb)))[0]);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, SPLIT_MAX_VALUES).map(([value, count]) => ({ value, count }));
  }
  if (src.kind === 'es') {
    const aggs = await esAggs(src, (kw) => ({
      query: esBool([...(j.filters ?? []), ...m.filters], esCommon(j, src, now)),
      aggs: { sp: { terms: { field: kw(sb), size: SPLIT_MAX_VALUES } } },
    }));
    return (((aggs.sp as { buckets?: EsNode[] } | undefined)?.buckets) ?? []).map((b) => ({ value: splitKey(b.key_as_string ?? b.key), count: num(b.doc_count) }));
  }
  if (src.kind === 'mongo') {
    const match = mongoMatch(j, src, now, null);
    const extra = m.filters.map(mongoCond);
    const pipeline = [{ $match: extra.length ? { $and: [match, ...extra] } : match }, { $group: { _id: `$${sb}`, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: SPLIT_MAX_VALUES }];
    return (await mongoAggregate(src, pipeline)).map((d) => ({ value: splitKey(collectByPath(d, '_id')), count: num(d.n) }));
  }
  const where = pgWhere({ ...j, filters: [...(j.filters ?? []), ...m.filters] }, now, null);
  const sql = `SELECT (${pgIdent(sb)})::text AS "__s", COUNT(*) AS "n" FROM ${src.from}${where} GROUP BY 1 ORDER BY 2 DESC LIMIT ${SPLIT_MAX_VALUES}`;
  return (await pgRows(src, sql)).map((r) => ({ value: splitKey(r.__s), count: num(r.n) }));
}
