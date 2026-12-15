// Lịch kiểm tra — đọc dữ liệu (SERVER-ONLY). CHỈ ĐỌC, đi qua đúng các đường truy vấn sẵn có của DevBox:
//   ES    → esClient.search (aggs) / scrollStart·Next·Clear (hits): forbidScripts ở mọi độ sâu, timeout 15s
//   PG    → pgClient.runReadOnly: BEGIN TRANSACTION READ ONLY + statement_timeout; chỉ nhận SELECT / WITH / VALUES /
//           TABLE, bọc trong subselect LIMIT (câu thứ hai sau dấu ; thành lỗi cú pháp, không chạy được)
//   Mongo → mongoClient.find / aggregateExport: cấm $where/$function/$accumulator, cấm $out/$merge, maxTimeMS
// Không có đường nào khác để Check chạm vào DB. Vượt trần số dòng → LỖI (không cắt bớt âm thầm).

import { scrollClear, scrollNext, scrollStart, search, SEARCH_SIZE_MAX } from '@/lib/esClient';
import { getConnection as getEsConnection } from '@/lib/esConnections';
import { aggregateExport, find as mongoFind } from '@/lib/mongoClient';
import { getConnection as getMongoConnection } from '@/lib/mongoConnections';
import { getPool, runReadOnly } from '@/lib/pgClient';
import { getConnection as getPgConnection } from '@/lib/pgConnections';
import {
  CHECK_MONGO_FIND_MAX,
  CHECK_ROW_MAX,
  CHECK_SOURCE_TIMEOUT_MS,
  type CheckSource,
  type CheckSourceStat,
  type Fact,
} from './checks';
import { bucketRow, chainVars, plainEjson, substituteJson, substituteSql, type VarValue } from './checkQuery';

function parseWire(w: { json: string; truncated: boolean }, src: string): Fact {
  if (w.truncated) throw new Error(`Nguồn "${src}": có dòng quá lớn — giới hạn field cần lấy (_source / projection / SELECT cột)`);
  return JSON.parse(w.json) as Fact;
}

function tooMany(src: string, max: number): never {
  throw new Error(`Nguồn "${src}": quá ${max.toLocaleString('vi-VN')} dòng — thu hẹp truy vấn hoặc gom nhóm ngay trong DB (aggregation / GROUP BY / $group)`);
}

// ── ES ─────────────────────────────────────────────────────────────────────

type EsBucket = Parameters<typeof bucketRow>[0];

async function readEs(s: CheckSource, text: string): Promise<Fact[]> {
  const conn = await getEsConnection(s.connectionId);
  if (!conn) throw new Error('kết nối ES không còn tồn tại');
  const index = (s.index ?? '').trim();
  if (s.esMode === 'aggs') {
    const body = JSON.parse(text || '{}') as Record<string, unknown>;
    const aggKey = body.aggs ? 'aggs' : body.aggregations ? 'aggregations' : null;
    if (!aggKey) throw new Error(`Nguồn "${s.name}": chế độ aggregation cần khoá "aggs" trong body`);
    const aggs = { ...(body[aggKey] as Record<string, Record<string, unknown>>) };
    const name = Object.keys(aggs)[0];
    if (!name) throw new Error(`Nguồn "${s.name}": "aggs" rỗng`);
    const rows: Fact[] = [];
    // Composite: tự lật trang theo after_key (terms thường thì một lần — terms tự cắt ở `size`, nên dùng composite khi nhiều khoá).
    for (let page = 0; page < 1000; page++) {
      const res = await search(conn, index, { body: { ...body, [aggKey]: aggs, size: 0 } });
      if (res.aggs?.truncated) throw new Error(`Nguồn "${s.name}": kết quả aggregation quá lớn — giảm size / số bucket`);
      const parsed = res.aggs ? (JSON.parse(res.aggs.json) as Record<string, { buckets?: EsBucket[] | Record<string, EsBucket>; after_key?: unknown }>) : {};
      const agg = parsed[name];
      if (!agg) throw new Error(`Nguồn "${s.name}": không thấy aggregation "${name}" trong kết quả`);
      const buckets = Array.isArray(agg.buckets) ? agg.buckets : agg.buckets ? Object.entries(agg.buckets).map(([k, b]) => ({ ...b, key: k })) : [];
      for (const b of buckets) rows.push(bucketRow(b));
      if (rows.length > CHECK_ROW_MAX) tooMany(s.name, CHECK_ROW_MAX);
      if (!agg.after_key || !buckets.length || !aggs[name].composite) break;
      aggs[name] = { ...aggs[name], composite: { ...(aggs[name].composite as object), after: agg.after_key } };
    }
    return rows;
  }
  const rows: Fact[] = [];
  let scrollId: string | null = null;
  try {
    let page = await scrollStart(conn, index, { body: text || '{}', size: SEARCH_SIZE_MAX });
    for (;;) {
      scrollId = page.scrollId;
      for (const d of page.docs) rows.push(parseWire(d, s.name));
      if (rows.length > CHECK_ROW_MAX) tooMany(s.name, CHECK_ROW_MAX);
      if (!page.docs.length || !page.scrollId) return rows;
      page = await scrollNext(conn, page.scrollId);
    }
  } finally {
    if (scrollId) void scrollClear(conn, scrollId);
  }
}

// ── PG ─────────────────────────────────────────────────────────────────────

/** Câu đọc một-câu được nhận (đầu câu, sau comment). */
export function pgReadable(sql: string): boolean {
  const head = sql.replace(/^(\s+|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/, '');
  return /^(select|with|values|table)\b/i.test(head);
}

async function readPg(s: CheckSource, rawSql: string): Promise<Fact[]> {
  const conn = await getPgConnection(s.connectionId);
  if (!conn) throw new Error('kết nối PostgreSQL không còn tồn tại');
  const sql = rawSql.trim().replace(/;+\s*$/, '');
  if (!sql) throw new Error('SQL trống');
  if (!pgReadable(sql)) throw new Error('chỉ nhận một câu SELECT / WITH / VALUES / TABLE');
  const pool = await getPool(conn, s.db || undefined);
  const res = await runReadOnly(pool, (q) => q(`SELECT * FROM (\n${sql}\n) __chk LIMIT ${CHECK_ROW_MAX + 1}`));
  const rows = (res.rows ?? []) as Record<string, unknown>[];
  if (rows.length > CHECK_ROW_MAX) tooMany(s.name, CHECK_ROW_MAX);
  // Date → ISO, Buffer → object… như mọi chỗ khác trả dữ liệu PG ra JSON.
  return rows.map((r) => JSON.parse(JSON.stringify(r)) as Fact);
}

// ── Mongo ──────────────────────────────────────────────────────────────────

async function readMongo(s: CheckSource, text: string): Promise<Fact[]> {
  const conn = await getMongoConnection(s.connectionId);
  if (!conn) throw new Error('kết nối MongoDB không còn tồn tại');
  const db = s.db ?? '';
  const coll = s.coll ?? '';
  if (s.mongoOp === 'aggregate') {
    const res = await aggregateExport(conn, db, coll, text || '[]', CHECK_ROW_MAX);
    if (res.capped) tooMany(s.name, CHECK_ROW_MAX);
    return res.docs.map((d) => plainEjson(parseWire(d, s.name)) as Fact);
  }
  const rows: Fact[] = [];
  for (let skip = 0; ; skip += 200) {
    const res = await mongoFind(conn, db, coll, { filter: text || '{}', sort: '{"_id":1}', limit: 200, skip });
    for (const d of res.docs) rows.push(plainEjson(parseWire(d, s.name)) as Fact);
    if (rows.length > CHECK_MONGO_FIND_MAX) tooMany(s.name, CHECK_MONGO_FIND_MAX);
    if (!res.hasMore) return rows;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_r, rej) => {
      t = setTimeout(() => rej(new Error(`${what}: quá ${Math.round(ms / 1000)}s`)), ms);
    }),
  ]);
}

/**
 * Chạy lần lượt các nguồn; nguồn sau dùng được giá trị của nguồn trước. Lỗi ở nguồn nào → ném lỗi có tên nguồn
 * (lần chạy coi là lỗi, không đánh giá luật trên dữ liệu thiếu).
 */
export async function readSources(
  sources: CheckSource[],
  base: Record<string, VarValue>,
  stats: CheckSourceStat[],
): Promise<Record<string, Fact[]>> {
  const input: Record<string, Fact[]> = {};
  let vars: Record<string, VarValue> = { ...base };
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    const stat: CheckSourceStat = { name: s.name, rows: 0, tookMs: 0 };
    stats.push(stat);
    const t0 = Date.now();
    try {
      const text = s.kind === 'pg' ? substituteSql(s.query, vars) : substituteJson(s.query, vars);
      if (s.kind !== 'pg' && text.trim()) {
        try {
          JSON.parse(text);
        } catch (e) {
          throw new Error(`truy vấn không phải JSON hợp lệ sau khi thay biến: ${(e as Error).message}`);
        }
      }
      const reader = s.kind === 'es' ? readEs : s.kind === 'pg' ? readPg : readMongo;
      const rows = await withTimeout(reader(s, text), CHECK_SOURCE_TIMEOUT_MS, 'Hết thời gian đọc');
      input[s.name] = rows;
      stat.rows = rows.length;
      // Biến cho các nguồn sau.
      const rest = sources.slice(i + 1).map((x) => x.query).join('\n');
      if (rest.includes('{{')) vars = { ...vars, ...chainVars(s.name, rows, rest) };
    } catch (e) {
      const msg = (e as Error).message.replace(`Nguồn "${s.name}": `, '');
      stat.error = msg;
      throw new Error(`Nguồn "${s.name}": ${msg}`);
    } finally {
      stat.tookMs = Date.now() - t0;
    }
  }
  return input;
}
