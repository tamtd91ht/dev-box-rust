// NỐI BẢNG khi xuất AGGREGATIONS của Elasticsearch ra Excel (components/es/AggsExportModal.tsx).
//
// Ca điển hình: agg `terms` theo tenantId ra một cột toàn id — muốn file có thêm email / nation / agency của tenant,
// nằm ở bảng `tenants` (Mongo · ES · PG, cùng hoặc khác kết nối). Khai một phép nối: CỘT NHÓM nào của agg là khoá →
// bảng nào, field nào khớp → lấy field nào. Mỗi field lấy về thành một cột đứng NGAY SAU cột khoá và cùng cấp với
// nó, nên "gộp ô theo nhóm cha" gộp cột nối đúng như gộp cột khoá.
//
// Việc hỏi bảng kia dùng lại nguyên enrichRows của lib/exportJoin (gom khoá khác nhau, hỏi theo lô `$in` / `terms` /
// `IN`, tự nhận ObjectId ↔ chuỗi) — ở đây chỉ lo phần riêng của agg: lấy khoá từ ô, chèn cột, ghi giá trị.
// Kết quả tra được giữ trong `AggJoinCache` suốt lúc hộp thoại mở: đổi độ sâu / bật tắt cột không hỏi lại database.

import { enrichRows, joinKeyOf, norm, type JoinDraft, type JoinKeyType, type JoinKind } from './exportJoin';
import { collectByPath } from './mongoReport';
import type { AggColumn, AggTable } from './esAggsFlatten';

export interface AggJoinField {
  /** Field của bảng nối, vd "email" hoặc "agency.name". */
  path: string;
  /** Tên cột trong file; trống = dùng `path`. */
  header?: string;
}

export interface AggJoin {
  id: string;
  /** Tên ngắn nội bộ (j1, j2…) — làm id cột `~j1.email`. */
  alias: string;
  /** Agg cấp ngoài cùng chứa cột khoá. */
  agg: string;
  /** Id cột NHÓM làm khoá (AggColumn.id, kind 'key'). */
  keyCol: string;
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

/** Còn thiếu gì thì chưa chạy được; null = đủ. */
export function aggJoinProblem(j: AggJoin): string | null {
  if (!j.agg || !j.keyCol) return 'chọn cột khoá của agg';
  if (!j.connectionId) return 'chọn kết nối của bảng cần nối';
  if (j.kind !== 'es' && !j.db.trim()) return 'chọn database';
  if (!j.object.trim()) return j.kind === 'es' ? 'chọn index' : j.kind === 'mongo' ? 'chọn collection' : 'chọn bảng';
  if (!j.targetField.trim()) return 'chọn field khớp với cột khoá';
  if (!j.fields.some((f) => f.path.trim())) return 'thêm ít nhất một field cần lấy';
  return null;
}

type Doc = Record<string, unknown>;
/** Tra `keys` (giá trị ô, chưa chuẩn hoá) sang bảng nối → các document khớp của từng khoá. */
export type AggJoinFetch = (j: AggJoin, keys: unknown[], onProgress?: (m: string) => void) => Promise<Map<string, Doc[]>>;
/** chữ ký phép nối → (khoá đã chuẩn hoá → document khớp; mảng rỗng = đã hỏi, không có). */
export type AggJoinCache = Map<string, Map<string, Doc[]>>;

const fieldsOf = (j: AggJoin) => j.fields.map((f) => ({ ...f, path: f.path.trim() })).filter((f) => f.path);
const signature = (j: AggJoin) => JSON.stringify([
  j.kind, j.connectionId, j.db.trim(), j.object.trim(), j.targetField.trim(), j.keyType,
  [...new Set(fieldsOf(j).map((f) => f.path.split('.')[0]))].sort(),
]);

const usableKey = (v: unknown) => v !== null && v !== undefined && typeof v !== 'object' && String(v).trim() !== '';

/** Hỏi thật qua enrichRows: mỗi khoá một "dòng" { k }, phép nối đọc khoá ở field `k`. */
export const fetchAggJoin: AggJoinFetch = async (j, keys, onProgress) => {
  const rows: Doc[] = keys.map((k) => ({ k }));
  const draft: JoinDraft = {
    id: j.id, alias: j.alias, connectionId: j.connectionId, kind: j.kind, db: j.db.trim(), object: j.object.trim(),
    sourceField: 'k', targetField: j.targetField.trim(), keyType: j.keyType,
  };
  await enrichRows(rows, [draft], { [j.alias]: [...new Set(fieldsOf(j).map((f) => f.path.split('.')[0]))] }, { onProgress });
  const out = new Map<string, Doc[]>();
  rows.forEach((r, i) => out.set(norm(keys[i]), (r[joinKeyOf(j.alias)] as Doc[] | undefined) ?? []));
  return out;
};

/** Giá trị ghi vào ô: một giá trị thì giữ nguyên kiểu (số vẫn là số); nhiều giá trị khác nhau thì nối ", ". */
export function joinCell(docs: Doc[], path: string): unknown {
  const v = collectByPath({ d: docs }, `d.${path}`);
  const flat = (Array.isArray(v) ? v.flat(Infinity) : v === undefined || v === null ? [] : [v])
    .filter((x) => x !== undefined && x !== null && x !== '')
    .map((x) => (typeof x === 'object' ? JSON.stringify(x) : x as string | number | boolean));
  const uniq = [...new Map(flat.map((x) => [String(x), x])).values()];
  return uniq.length === 0 ? '' : uniq.length === 1 ? uniq[0] : uniq.join(', ');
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
  for (const table of tables) {
    const mine = joins.filter((j) => j.agg === table.name && !aggJoinProblem(j));
    if (!mine.length) { out.push(table); continue; }
    const columns: AggColumn[] = [...table.columns];
    const rows = table.rows.map((r) => ({ ...r, cells: { ...r.cells } }));
    for (const j of mine) {
      const keyIdx = columns.findIndex((c) => c.id === j.keyCol);
      if (keyIdx < 0) { skipped[j.id] = 'cột khoá không có trong bảng sẽ xuất (cấp đó đang bị bỏ ở "Lấy sâu tới")'; continue; }
      const sig = signature(j);
      let known = cache.get(sig);
      if (!known) { known = new Map(); cache.set(sig, known); }
      const distinct = new Map<string, unknown>();
      for (const r of rows) { const v = r.cells[j.keyCol]; if (usableKey(v)) distinct.set(norm(v), v); }
      const missing = [...distinct].filter(([k]) => !known.has(k)).map(([, v]) => v);
      if (missing.length) for (const [k, docs] of await fetch(j, missing, opts.onProgress)) known.set(k, docs);

      const fields = fieldsOf(j);
      const level = columns[keyIdx].level;
      // Chèn sau cột khoá và sau các cột nối đã chèn cho chính cột khoá đó (giữ thứ tự khai báo).
      let at = keyIdx + 1;
      while (at < columns.length && columns[at].kind === 'join') at++;
      const added = fields
        .map((f): AggColumn => ({ id: joinColId(j, f.path), header: f.header?.trim() || f.path, kind: 'join', level }))
        .filter((c, i, all) => all.findIndex((x) => x.id === c.id) === i && !columns.some((x) => x.id === c.id));
      columns.splice(at, 0, ...added);
      for (const r of rows) {
        const v = r.cells[j.keyCol];
        const docs = usableKey(v) ? known.get(norm(v)) ?? [] : [];
        for (const f of fields) r.cells[joinColId(j, f.path)] = joinCell(docs, f.path);
      }
      stats[j.id] = { keys: distinct.size, matched: [...distinct.keys()].filter((k) => (known.get(k)?.length ?? 0) > 0).length };
    }
    out.push({ ...table, columns, rows });
  }
  return { tables: out, stats, skipped };
}
