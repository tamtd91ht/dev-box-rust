// NỐI BẢNG khi xuất AGGREGATIONS của Elasticsearch ra Excel (components/es/AggsExportModal.tsx).
//
// Ca điển hình: agg `terms` theo tenantId ra một cột toàn id — muốn file có thêm email / nation / agency của tenant,
// nằm ở bảng `tenants` (Mongo · ES · PG, cùng hoặc khác kết nối). Khai một phép nối: CỘT NHÓM nào của agg là khoá →
// bảng nào, field nào khớp → lấy field nào. Mỗi field lấy về thành một cột đứng NGAY SAU cột khoá và cùng cấp với
// nó, nên "gộp ô theo nhóm cha" gộp cột nối đúng như gộp cột khoá.
//
// Việc hỏi bảng kia dùng lại nguyên enrichRows của lib/exportJoin (gom khoá khác nhau, hỏi theo lô `$in` / `terms` /
// `IN`, tự nhận ObjectId ↔ chuỗi) — ở đây chỉ lo phần riêng của agg: lấy khoá từ ô, chèn cột, ghi giá trị.
//
// Ba thứ mượn nguyên từ hộp xuất Excel thường, cùng cách khai và cùng nghĩa:
//   · LỌC BẢNG NỐI (`filters`, lib/exportJoin JoinFilter): chỉ nhận document thoả điều kiện, vd. is_deleted ≠ true.
//   · NỐI CHUỖI (`parent` + `parentField`): khoá không lấy từ cột của agg mà từ một field của PHÉP NỐI KHÁC —
//     tenantId → tenants (lấy agency_id) → agencies (lấy name). Cột của phép nối con vẫn đứng sau cột khoá gốc.
//     Mô hình phẳng như exportJoin: một dòng khớp nhiều document cha thì document con của chúng gộp chung.
//   · ĐỔI GIÁ TRỊ (`map` của từng field, lib/mongoReport ValueMap): true → "Đang hoạt động", còn lại → "Ngừng…".
//     Field thiếu / null tính là ô trống nên rơi vào luật "ô trống" hoặc "Còn lại"; khoá KHÔNG tìm thấy bên bảng
//     nối thì ô vẫn để trống (không bịa trạng thái cho thứ không tồn tại).
//
// Kết quả tra được giữ trong `AggJoinCache` suốt lúc hộp thoại mở: đổi độ sâu / bật tắt cột không hỏi lại database.

import { enrichRows, filtersProblem, joinKeyOf, norm, type JoinDraft, type JoinFilter, type JoinKeyType, type JoinKind } from './exportJoin';
import { applyValueMap, collectByPath, DEFAULT_TIME_PATTERN, formatTimePattern, hasValueMap, isValidTimeZone, toEpochMs, type TimeOpts, type ValueMap } from './mongoReport';
import type { AggColumn, AggTable } from './esAggsFlatten';
import type { CellFnJob, CellFnReply } from './cellFnCore';

export interface AggJoinField {
  /** Field của bảng nối, vd "email" hoặc "agency.name". */
  path: string;
  /** Tên cột trong file; trống = dùng `path`. */
  header?: string;
  /** Đổi giá trị trước khi ghi ra ô (true → Đang hoạt động…). */
  map?: ValueMap;
}

export interface AggJoin {
  id: string;
  /** Tên ngắn nội bộ (j1, j2…) — làm id cột `~j1.email`. */
  alias: string;
  /** Agg cấp ngoài cùng chứa cột khoá. */
  agg: string;
  /** Id cột NHÓM làm khoá (AggColumn.id, kind 'key'). Bỏ qua khi nối chuỗi (`parent`). */
  keyCol: string;
  /** NỐI CHUỖI: id của phép nối cha — khoá lấy từ `parentField` của các document cha đã gắn vào dòng. */
  parent?: string;
  parentField?: string;
  /** Chỉ nhận document của bảng nối thoả các điều kiện này (AND). */
  filters?: JoinFilter[];
  kind: JoinKind;
  connectionId: string;
  /** Mongo / PG: database. ES: trống. */
  db: string;
  /** Mongo: collection · ES: index · PG: schema.table. */
  object: string;
  /** Field của bảng nối khớp với giá trị cột khoá. */
  targetField: string;
  keyType: JoinKeyType;
  fields: AggJoinField[];
}

export const joinColId = (j: Pick<AggJoin, 'alias'>, path: string) => `~${j.alias}.${path.trim()}`;

export function newAggJoin(existing: AggJoin[], agg: string, keyCol: string): AggJoin {
  let n = existing.length + 1;
  while (existing.some((j) => j.alias === `j${n}`)) n++;
  return {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    alias: `j${n}`, agg, keyCol, kind: 'mongo', connectionId: '', db: '', object: '', targetField: '', keyType: 'auto', fields: [],
  };
}

/** Tên hiển thị của bảng nối, vd "tenant.tenants". */
export const joinLabel = (j: Pick<AggJoin, 'kind' | 'db' | 'object' | 'alias'>) =>
  j.object.trim() ? (j.kind === 'mongo' && j.db.trim() ? `${j.db.trim()}.${j.object.trim()}` : j.object.trim()) : j.alias;

/** Lần ngược chuỗi nối về cột khoá gốc của agg; null = cha không còn / vòng lặp. */
export function joinRoot(j: AggJoin, all: AggJoin[]): { agg: string; keyCol: string } | null {
  const seen = new Set<string>();
  let cur: AggJoin | undefined = j;
  while (cur?.parent) {
    if (seen.has(cur.id)) return null;
    seen.add(cur.id);
    const pid: string = cur.parent;
    cur = all.find((x) => x.id === pid);
  }
  return cur ? { agg: cur.agg, keyCol: cur.keyCol } : null;
}

const childrenOf = (j: AggJoin, all: AggJoin[]) => all.filter((x) => x.parent === j.id);

/** Còn thiếu gì thì chưa chạy được; null = đủ. `all` để kiểm nối chuỗi. */
export function aggJoinProblem(j: AggJoin, all: AggJoin[] = [j]): string | null {
  if (j.parent) {
    const parent = all.find((x) => x.id === j.parent);
    if (!parent) return 'phép nối cha không còn — chọn lại khoá';
    if (!joinRoot(j, all)) return 'nối chuỗi bị vòng lặp — chọn lại khoá';
    if (!j.parentField?.trim()) return `chọn field của ${joinLabel(parent)} làm khoá`;
    const up = aggJoinProblem(parent, all);
    if (up) return `phép nối cha (${joinLabel(parent)}) chưa khai xong`;
  } else if (!j.agg || !j.keyCol) return 'chọn cột khoá của agg';
  if (!j.connectionId) return 'chọn kết nối của bảng cần nối';
  if (j.kind !== 'es' && !j.db.trim()) return 'chọn database';
  if (!j.object.trim()) return j.kind === 'es' ? 'chọn index' : j.kind === 'mongo' ? 'chọn collection' : 'chọn bảng';
  if (!j.targetField.trim()) return 'chọn field khớp với khoá';
  const bad = filtersProblem(j.filters ?? [], 'điều kiện lọc');
  if (bad) return bad;
  // Phép nối chỉ làm cầu cho phép nối con (tenants → agencies) thì không buộc phải lấy cột nào.
  if (!j.fields.some((f) => f.path.trim()) && !childrenOf(j, all).length) return 'thêm ít nhất một field cần lấy';
  return null;
}

type Doc = Record<string, unknown>;
/** Tra `keys` (giá trị ô, chưa chuẩn hoá) sang bảng nối → các document khớp của từng khoá. */
export type AggJoinFetch = (j: AggJoin, keys: unknown[], ctx: { tops: string[]; onProgress?: (m: string) => void }) => Promise<Map<string, Doc[]>>;
/** chữ ký phép nối → (khoá đã chuẩn hoá → document khớp; mảng rỗng = đã hỏi, không có). */
export type AggJoinCache = Map<string, Map<string, Doc[]>>;

const fieldsOf = (j: AggJoin) => j.fields.map((f) => ({ ...f, path: f.path.trim() })).filter((f) => f.path);
/** Field cấp 1 của bảng nối cần kéo về: cột của chính nó + field làm khoá cho các phép nối con. */
const topsOf = (j: AggJoin, all: AggJoin[]) => [...new Set([
  ...fieldsOf(j).map((f) => f.path.split('.')[0]),
  ...childrenOf(j, all).map((c) => (c.parentField ?? '').trim().split('.')[0]),
].filter(Boolean))].sort();
const signature = (j: AggJoin, tops: string[]) => JSON.stringify([
  j.kind, j.connectionId, j.db.trim(), j.object.trim(), j.targetField.trim(), j.keyType, tops, j.filters ?? [],
]);

const usableKey = (v: unknown) => v !== null && v !== undefined && typeof v !== 'object' && String(v).trim() !== '';

/** Hỏi thật qua enrichRows: mỗi khoá một "dòng" { k }, phép nối đọc khoá ở field `k`. */
export const fetchAggJoin: AggJoinFetch = async (j, keys, { tops, onProgress }) => {
  const rows: Doc[] = keys.map((k) => ({ k }));
  const draft: JoinDraft = {
    id: j.id, alias: j.alias, connectionId: j.connectionId, kind: j.kind, db: j.db.trim(), object: j.object.trim(),
    sourceField: 'k', targetField: j.targetField.trim(), keyType: j.keyType, filters: j.filters ?? [],
  };
  await enrichRows(rows, [draft], { [j.alias]: tops }, { onProgress });
  const out = new Map<string, Doc[]>();
  rows.forEach((r, i) => out.set(norm(keys[i]), (r[joinKeyOf(j.alias)] as Doc[] | undefined) ?? []));
  return out;
};

/** Mọi giá trị đơn của `path` trên các document (đi xuyên list). */
function valuesAt(docs: Doc[], path: string): unknown[] {
  const v = collectByPath({ d: docs }, `d.${path}`);
  return (Array.isArray(v) ? v.flat(Infinity) : v === undefined || v === null ? [] : [v]).filter((x) => x !== undefined && x !== null && x !== '');
}

/**
 * Giá trị ghi vào ô: một giá trị thì giữ nguyên kiểu (số vẫn là số); nhiều giá trị khác nhau thì nối ", ".
 * Có bảng đổi giá trị thì đổi TỪNG giá trị rồi mới bỏ trùng / nối; document có mà field trống thì đổi như ô trống.
 */
export function joinCell(docs: Doc[], path: string, map?: ValueMap): unknown {
  let flat = valuesAt(docs, path);
  if (hasValueMap(map)) {
    if (!docs.length) return '';
    flat = (flat.length ? flat : ['']).map((x) => applyValueMap(typeof x === 'object' ? JSON.stringify(x) : x, map)).filter((x) => x !== undefined && x !== null && x !== '');
  }
  const scalars = flat.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x as string | number | boolean));
  const uniq = [...new Map(scalars.map((x) => [String(x), x])).values()];
  return uniq.length === 0 ? '' : uniq.length === 1 ? uniq[0] : uniq.join(', ');
}

/**
 * ĐỔI SANG THỜI GIAN của một cột bất kỳ (cột của agg lẫn cột nối): epoch giây / mili giây / … hoặc chuỗi ISO → chuỗi
 * theo pattern (cùng TimeOpts và cùng hàm với cột "Thời gian theo pattern" của hộp xuất Excel). Giá trị không phải
 * thời gian thì GIỮ NGUYÊN — không xoá dữ liệu vì chọn nhầm cột. Ô nhiều giá trị ("a, b") đổi từng giá trị.
 */
export function timeCell(v: unknown, opts: TimeOpts): unknown {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return v;
  const pattern = opts.pattern?.trim() || DEFAULT_TIME_PATTERN;
  const tz = opts.tz && isValidTimeZone(opts.tz) ? opts.tz.trim() : '';
  const one = (x: unknown): unknown => {
    const ms = toEpochMs(x, opts.unit ?? 'auto');
    return ms === null ? x : formatTimePattern(ms, pattern, tz);
  };
  if (typeof v === 'string' && v.includes(', ')) return v.split(', ').map((x) => String(one(x))).join(', ');
  return one(v);
}

/** Bản sao của bảng với các cột trong `times` đã đổi sang chuỗi thời gian; không có cột nào thì trả nguyên bảng. */
export function applyTimeCols(table: AggTable, times: Record<string, TimeOpts | undefined>): AggTable {
  const ids = table.columns.map((c) => c.id).filter((id) => times[id]);
  if (!ids.length) return table;
  return { ...table, rows: table.rows.map((r) => {
    const cells = { ...r.cells };
    for (const id of ids) cells[id] = timeCell(cells[id], times[id]!);
    return { ...r, cells };
  }) };
}

/** Hàm tự viết của một cột (kiểu Java — lib/cellFnCore): `code` + có chạy cả với ô trống không. */
export interface AggColFn { code: string; onEmpty?: boolean }

/**
 * Chạy HÀM của các cột (`fns` theo id cột) trên bảng — cùng bộ máy với cột hàm "ƒ" của hộp xuất Excel:
 *   · `v` = giá trị đang có của ô (sau nối bảng, sau đổi giá trị, sau đổi thời gian);
 *   · `[Tên cột]` = ô cùng dòng của cột khác (theo tên cột trong file); `row` = cả dòng, khoá là tên cột;
 *   · cột có hàm chạy theo thứ tự cột, nên hàm sau thấy kết quả của hàm trước.
 * `run` truyền từ ngoài (runCellFns chạy trong Web Worker có hạn giờ; script kiểm dùng runCellFnJob). Hàm lỗi thì NÉM
 * lỗi có tên cột + dòng — không xuất file sai âm thầm.
 */
export async function applyFnCols(
  table: AggTable, headers: Record<string, string>, fns: Record<string, AggColFn | undefined>,
  run: (job: CellFnJob) => Promise<CellFnReply> | CellFnReply,
): Promise<AggTable> {
  const withFn = table.columns.filter((c) => fns[c.id]?.code.trim());
  if (!withFn.length) return table;
  const nameOf = (c: AggColumn) => headers[c.id] ?? c.header;
  const colValues: Record<string, unknown[]> = {};
  for (const c of table.columns) if (!fns[c.id]?.code.trim()) colValues[nameOf(c)] = table.rows.map((r) => r.cells[c.id] ?? null);
  const reply = await run({
    cols: withFn.map((c, i) => ({ id: i, label: nameOf(c), code: fns[c.id]!.code, onEmpty: !!fns[c.id]!.onEmpty, values: table.rows.map((r) => r.cells[c.id] ?? null) })),
    rows: table.rows.map((r) => Object.fromEntries(table.columns.map((c) => [nameOf(c), r.cells[c.id] ?? null]))),
    headers: table.columns.map(nameOf),
    colValues,
  });
  if (!reply.ok) throw new Error(reply.error);
  const rows = table.rows.map((r) => ({ ...r, cells: { ...r.cells } }));
  for (const o of reply.out) {
    const id = withFn[o.id].id;
    o.values.forEach((v, i) => { rows[i].cells[id] = v instanceof Date ? v.toISOString() : v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
  }
  return { ...table, rows };
}

/** Cột TÍNH TOÁN người dùng chèn thêm (vd. Thành tiền = [Đơn giá] * [Số lượng]). Tên cột và hàm nằm ở cấu hình cột. */
export interface AggCalc {
  id: string;
  /** Đứng ngay sau cột có id này; không khai / không còn cột đó = cuối bảng. */
  after?: string;
}
export const calcColId = (id: string) => `calc:${id}`;
export const CALC_HEADER = 'Cột tính toán';

/**
 * Chèn các cột tính toán vào bảng (ô để trống — `applyFnCols` chạy hàm của chúng ngay sau đó, như mọi cột có hàm).
 * `names`: tên hiện tại của mọi cột theo id (kể cả cột tính toán), `codes`: hàm của cột tính toán theo id cột.
 * CẤP của cột tính toán = cấp sâu nhất trong các cột mà hàm nhắc tới qua [Tên cột] — nhờ vậy cột tính từ số liệu của
 * nhóm cha được gộp ô và cộng tổng đúng như nhóm cha; không nhắc cột nào thì mỗi dòng một giá trị.
 */
export function addCalcCols(table: AggTable, calcs: AggCalc[], names: Record<string, string>, codes: Record<string, string | undefined>): AggTable {
  if (!calcs.length) return table;
  const columns = [...table.columns];
  const deepest = Math.max(0, ...table.columns.map((c) => c.level));
  const lastFor = new Map<string, string>();
  for (const calc of calcs) {
    const id = calcColId(calc.id);
    if (columns.some((c) => c.id === id)) continue;
    const code = codes[id] ?? '';
    const used = table.columns.filter((c) => code.includes(`[${names[c.id] ?? c.header}]`));
    const col: AggColumn = { id, header: CALC_HEADER, kind: 'calc', level: used.length ? Math.max(...used.map((c) => c.level)) : deepest };
    const anchor = calc.after ? lastFor.get(calc.after) ?? calc.after : undefined;
    const at = anchor ? columns.findIndex((c) => c.id === anchor) : -1;
    if (at >= 0) columns.splice(at + 1, 0, col); else columns.push(col);
    if (calc.after) lastFor.set(calc.after, id);
  }
  return { ...table, columns };
}

export interface AggJoinResult {
  tables: AggTable[];
  /** Theo id phép nối: số khoá khác nhau đã tra và số khoá tìm thấy. */
  stats: Record<string, { keys: number; matched: number }>;
  /** Phép nối không áp dụng được vào bảng hiện tại (vd. cột khoá nằm ở cấp đang bị bỏ). */
  skipped: Record<string, string>;
}

/**
 * Trả bản sao của `tables` có thêm cột nối. Phép nối còn thiếu khai báo thì bỏ qua (chỗ gọi tự báo). Bảng nối truy
 * vấn hỏng thì NÉM lỗi — không xuất file thiếu cột âm thầm.
 */
export async function applyAggJoins(
  tables: AggTable[], joins: AggJoin[], cache: AggJoinCache,
  opts: { fetch?: AggJoinFetch; onProgress?: (m: string) => void } = {},
): Promise<AggJoinResult> {
  const fetch = opts.fetch ?? fetchAggJoin;
  const stats: AggJoinResult['stats'] = {};
  const skipped: AggJoinResult['skipped'] = {};
  const out: AggTable[] = [];
  // Cha trước con (nối chuỗi); phép nối khai dở bỏ qua.
  const ok = joins.filter((j) => !aggJoinProblem(j, joins));
  const depth = (j: AggJoin): number => { let d = 0; let c: AggJoin | undefined = j; while (c?.parent && d < 50) { const pid: string = c.parent; c = joins.find((x) => x.id === pid); d++; } return d; };
  const ordered = ok.map((j, i) => ({ j, i, d: depth(j) })).sort((a, b) => a.d - b.d || a.i - b.i).map((x) => x.j);

  for (const table of tables) {
    const mine = ordered.filter((j) => joinRoot(j, joins)?.agg === table.name);
    if (!mine.length) { out.push(table); continue; }
    const columns: AggColumn[] = [...table.columns];
    const rows = table.rows.map((r) => ({ ...r, cells: { ...r.cells } }));
    /** Document đã gắn vào từng dòng, theo id phép nối — khoá của phép nối con đọc từ đây. */
    const rowDocs = new Map<string, Doc[][]>();
    for (const j of mine) {
      const root = joinRoot(j, joins)!;
      const keyIdx = columns.findIndex((c) => c.id === root.keyCol);
      if (keyIdx < 0) { skipped[j.id] = 'cột khoá không có trong bảng sẽ xuất (cấp đó đang bị bỏ ở "Lấy sâu tới")'; continue; }
      const parentDocs = j.parent ? rowDocs.get(j.parent) : undefined;
      if (j.parent && !parentDocs) { skipped[j.id] = 'phép nối cha chưa áp dụng được'; continue; }
      const perRow: unknown[][] = parentDocs
        ? parentDocs.map((docs) => valuesAt(docs, j.parentField!.trim()).filter(usableKey))
        : rows.map((r) => [r.cells[root.keyCol]].filter(usableKey));

      const tops = topsOf(j, joins);
      const sig = signature(j, tops);
      let known = cache.get(sig);
      if (!known) { known = new Map(); cache.set(sig, known); }
      const distinct = new Map<string, unknown>();
      for (const keys of perRow) for (const v of keys) distinct.set(norm(v), v);
      const missing = [...distinct].filter(([k]) => !known.has(k)).map(([, v]) => v);
      if (missing.length) for (const [k, docs] of await fetch(j, missing, { tops, onProgress: opts.onProgress })) known.set(k, docs);

      const docsPerRow = perRow.map((keys) => {
        const seen = new Set<Doc>();
        for (const v of keys) for (const d of known.get(norm(v)) ?? []) seen.add(d);
        return [...seen];
      });
      rowDocs.set(j.id, docsPerRow);

      const fields = fieldsOf(j);
      const level = columns[keyIdx].level;
      // Chèn sau cột khoá gốc và sau các cột nối đã chèn cho chính cột khoá đó (giữ thứ tự khai báo, cha trước con).
      let at = keyIdx + 1;
      while (at < columns.length && columns[at].kind === 'join') at++;
      const added = fields
        .map((f): AggColumn => ({ id: joinColId(j, f.path), header: f.header?.trim() || f.path, kind: 'join', level }))
        .filter((c, i, all) => all.findIndex((x) => x.id === c.id) === i && !columns.some((x) => x.id === c.id));
      columns.splice(at, 0, ...added);
      rows.forEach((r, i) => { for (const f of fields) r.cells[joinColId(j, f.path)] = joinCell(docsPerRow[i], f.path, f.map); });
      stats[j.id] = { keys: distinct.size, matched: [...distinct.keys()].filter((k) => (known.get(k)?.length ?? 0) > 0).length };
    }
    out.push({ ...table, columns, rows });
  }
  return { tables: out, stats, skipped };
}
