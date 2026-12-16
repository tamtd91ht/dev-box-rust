// Kiểm cột "Σ Thống kê từ nguồn khác" khi xuất Excel (lib/exportStats): truy vấn gửi đi (ES aggs, Mongo aggregate,
// PG GROUP BY), cách đọc kết quả, gắn vào dòng (0 / trống khi không khớp, dòng nhiều khoá tính lại), khoảng thời
// gian, tách theo giá trị, nguồn là biến / tab, cấu hình cũ (không có `mode`) vẫn là phép nối thường.
// Chạy: npm run check:export-stats — fetch được giả lập, không gọi server hay database nào.

import assert from 'node:assert/strict';
import { enrichRows, joinChain, joinProblem, newJoin, withJoinParents, type JoinDraft } from '../lib/exportJoin';
import {
  autoMetricHeader, autoMetricName, discoverSplitValues, enrichStats, metricFormat, metricPath, newMetric, statsProblem, timeRange,
  type JoinMetric,
} from '../lib/exportStats';
import { typeCell } from '../lib/mongoReport';
import type { QueryVar } from '../lib/esQueryVars';

let n = 0;
const ok = (name: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { n++; console.log('  ✓', name); });

type Handler = (url: string, body: Record<string, unknown>) => unknown;
let handler: Handler = () => { throw new Error('chưa đặt handler'); };
const calls: { url: string; body: Record<string, unknown> }[] = [];
const wire = (rows: unknown[]) => rows.map((r) => ({ json: JSON.stringify(r), truncated: false }));

globalThis.fetch = (async (url: string, init?: { body?: string }) => {
  const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
  calls.push({ url, body });
  try {
    const result = handler(url, body);
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) } as Response;
  } catch (e) {
    return { ok: false, status: 400, json: async () => ({ ok: false, error: (e as Error).message }) } as Response;
  }
}) as typeof fetch;

const NOW = new Date(2026, 11, 10, 15, 30); // 10/12/2026 15:30 giờ máy

const metric = (p: Partial<JoinMetric> & Pick<JoinMetric, 'op'>): JoinMetric => {
  const m: JoinMetric = { id: Math.random().toString(36).slice(2), name: '', field: '', filters: [], ...p };
  return { ...m, name: p.name ?? autoMetricName(m, []) };
};
const statsJoin = (p: Partial<JoinDraft>): JoinDraft => ({
  ...newJoin([]), alias: 'calls', mode: 'stats', connectionId: 'c1', kind: 'es', db: '', object: 'calls', sourceField: '_id', targetField: 'tenant_id',
  keyType: 'auto', filters: [], metrics: [], ...p,
});
const esAggResult = (aggs: unknown) => ({ docs: [], total: 0, totalRelation: 'eq', size: 0, from: 0, tookMs: 1, lastSort: null, aggs: { json: JSON.stringify(aggs), truncated: false } });

async function main() {
  await ok('khoảng thời gian tính lúc xuất theo giờ máy', () => {
    const r = (p: JoinDraft['timePreset'], extra: Partial<JoinDraft> = {}) => timeRange({ timeField: 'created_at', timePreset: p, ...extra }, NOW);
    assert.equal(r('all'), null);
    assert.equal(timeRange({ timePreset: 'thisMonth' }, NOW), null, 'chưa chọn field thời gian thì không lọc');
    assert.deepEqual(r('today'), { from: new Date(2026, 11, 10), to: new Date(2026, 11, 11) });
    assert.deepEqual(r('7d'), { from: new Date(2026, 11, 4), to: new Date(2026, 11, 11) });
    assert.deepEqual(r('thisMonth'), { from: new Date(2026, 11, 1), to: new Date(2027, 0, 1) });
    assert.deepEqual(r('lastMonth'), { from: new Date(2026, 10, 1), to: new Date(2026, 11, 1) });
    assert.deepEqual(r('custom', { timeFrom: '2026-01-05', timeTo: '2026-01-05' }), { from: new Date(2026, 0, 5), to: new Date(2026, 0, 6) });
    assert.deepEqual(r('custom', { timeFrom: '2026-01-05' }), { from: new Date(2026, 0, 5), to: null });
  });

  await ok('tên / tiêu đề / định dạng tự đặt của chỉ số', () => {
    const failed = metric({ op: 'count', filters: [{ field: 'status', op: 'eq', value: 'failed', type: 'text' }] });
    assert.equal(failed.name, 'count_status_failed');
    assert.equal(metric({ op: 'sum', field: 'duration' }).name, 'sum_duration');
    const m1 = newMetric([]);
    assert.equal(m1.name, 'count');
    assert.equal(newMetric([m1]).name, 'count2', 'trùng tên thì thêm số');
    const j = statsJoin({ timeField: 'created_at', timePreset: 'thisMonth' });
    assert.equal(autoMetricHeader(failed, j), 'Số dòng calls (status = failed) · Tháng này');
    assert.equal(autoMetricHeader(metric({ op: 'max', field: 'created_at' }), statsJoin({}), 'date'), 'Gần nhất created_at');
    assert.equal(metricFormat('count'), 'int');
    assert.equal(metricFormat('avg'), 'dec2');
    assert.equal(metricFormat('max', 'date'), 'datetime');
    assert.equal(metricPath('calls', failed), '~calls.$count_status_failed');
    assert.equal(metricPath('calls', failed, 'x'), '~calls.$count_status_failed.x');
  });

  await ok('kiểm cấu hình: thiếu chỉ số / field / ngày; cấu hình cũ không có mode vẫn là nối thường', () => {
    assert.match(statsProblem(statsJoin({ metrics: [] }))!, /chưa có chỉ số/);
    assert.match(statsProblem(statsJoin({ metrics: [metric({ op: 'sum' })] }))!, /chưa chọn field/);
    assert.match(statsProblem(statsJoin({ metrics: [metric({ op: 'count' })], timePreset: 'thisMonth' }))!, /chưa chọn field thời gian/);
    assert.match(statsProblem(statsJoin({ metrics: [metric({ op: 'count' })], timeField: 't', timePreset: 'custom', timeFrom: '2026-02-01', timeTo: '2026-01-01' }))!, /bắt đầu sau/);
    assert.match(joinProblem(statsJoin({ metrics: [metric({ op: 'count', name: 'a' }), metric({ op: 'count', name: 'a' })] }), [])!, /trùng tên chỉ số/);
    assert.equal(joinProblem(statsJoin({ metrics: [metric({ op: 'count' })] }), []), null);
    // Cấu hình cũ: không có mode, không có metrics → vẫn hợp lệ như phép nối thường.
    const old = { ...statsJoin({}), mode: undefined, metrics: undefined };
    assert.equal(joinProblem(old, []), null);
  });

  await ok('ES: một _search size 0 mỗi lô — terms khoá + điều kiện chung + thời gian, mỗi chỉ số một filter agg', async () => {
    calls.length = 0;
    const ms = [
      metric({ op: 'count' }),
      metric({ op: 'count', filters: [{ field: 'status', op: 'eq', value: 'failed', type: 'text' }] }),
      metric({ op: 'sum', field: 'duration' }),
      metric({ op: 'avg', field: 'duration' }),
      metric({ op: 'max', field: 'created_at' }),
    ];
    handler = () => esAggResult({
      k: { buckets: [{
        key: 't1', doc_count: 12,
        m0: { doc_count: 12 }, m1: { doc_count: 2 }, m2: { doc_count: 12, s: { value: 3400 }, n: { value: 10 } },
        m3: { doc_count: 12, s: { value: 3400 }, n: { value: 10 } }, m4: { doc_count: 12, mx: { value: 1765000000000 } },
      }] },
    });
    const j = statsJoin({ metrics: ms, filters: [{ field: 'is_deleted', op: 'ne', value: 'true', type: 'boolean' }], timeField: 'created_at', timePreset: 'thisMonth', timeKind: 'ms' });
    const rows: Record<string, unknown>[] = [{ _id: 't1', name: 'VIHAT' }, { _id: 't2', name: 'ABC' }, { name: 'không khoá' }];
    const st = await enrichStats(rows, j, { vars: [], now: NOW });
    assert.equal(calls.length, 1);
    const sent = calls[0].body;
    assert.equal(sent.aggsFull, true);
    const b = JSON.parse(String(sent.body));
    assert.equal(b.size, 0);
    assert.deepEqual(b.query.bool.filter[0], { terms: { tenant_id: ['t1', 't2'] } });
    assert.deepEqual(b.query.bool.filter[1], { range: { created_at: { gte: new Date(2026, 11, 1).getTime(), lt: new Date(2027, 0, 1).getTime() } } });
    assert.deepEqual(b.query.bool.must_not, [{ term: { is_deleted: true } }]);
    assert.equal(b.aggs.k.terms.field, 'tenant_id');
    assert.deepEqual(b.aggs.k.aggs.m1.filter, { bool: { filter: [{ term: { status: 'failed' } }] } });
    assert.deepEqual(b.aggs.k.aggs.m0.filter, { match_all: {} });
    assert.deepEqual(b.aggs.k.aggs.m2.aggs, { s: { sum: { field: 'duration' } }, n: { value_count: { field: 'duration' } } });
    assert.deepEqual(rows[0]['~calls'], { $count: 12, $count_status_failed: 2, $sum_duration: 3400, $avg_duration: 340, $max_created_at: 1765000000000 });
    // Không khớp: đếm 0, còn lại trống.
    assert.deepEqual(rows[1]['~calls'], { $count: 0, $count_status_failed: 0, $sum_duration: null, $avg_duration: null, $max_created_at: null });
    assert.deepEqual(st.hits, [true, false, false]);
    assert.equal(st.matched, 1);
  });

  await ok('ES: field khoá kiểu text (fielddata) → tự thử lại với .keyword', async () => {
    calls.length = 0;
    handler = (_u, body) => {
      const b = JSON.parse(String(body.body));
      if (b.aggs.k.terms.field === 'tenant_id') throw new Error('Text fields are not optimised for operations that require per-document field data');
      return esAggResult({ k: { buckets: [{ key: 't1', doc_count: 3, m0: { doc_count: 3 } }] } });
    };
    const rows: Record<string, unknown>[] = [{ _id: 't1' }];
    await enrichStats(rows, statsJoin({ metrics: [metric({ op: 'count' })] }), { vars: [], now: NOW });
    assert.equal(calls.length, 2);
    assert.equal(JSON.parse(String(calls[1].body.body)).aggs.k.terms.field, 'tenant_id.keyword');
    assert.deepEqual(rows[0]['~calls'], { $count: 3 });
  });

  await ok('Mongo: aggregate $match khoá (mọi dạng) → $unwind → $group có $cond; _id ObjectId khớp chuỗi hex', async () => {
    calls.length = 0;
    handler = () => ({
      docs: wire([{ _id: { $oid: '64b000000000000000000001' }, c0: 5, c1: 2, s1: 90, n1: 2, d2: 3, c2: 5 }]),
      capped: false, tookMs: 1,
    });
    const ms = [
      metric({ op: 'count' }),
      metric({ op: 'avg', field: 'duration', filters: [{ field: 'status', op: 'eq', value: 'ok', type: 'text' }] }),
      metric({ op: 'distinct', field: 'agent' }),
    ];
    const j = statsJoin({ kind: 'mongo', db: 'app', object: 'calls', metrics: ms, timeField: 'at', timePreset: 'today' });
    const rows: Record<string, unknown>[] = [{ _id: '64B000000000000000000001' }];
    await enrichStats(rows, j, { vars: [], now: NOW });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.action, 'aggregate');
    const p = JSON.parse(String(calls[0].body.pipeline));
    const keyIn = p[0].$match.$and[0].tenant_id.$in;
    assert.deepEqual(keyIn, ['64b000000000000000000001', { $oid: '64b000000000000000000001' }]);
    assert.deepEqual(p[0].$match.$and[1], { at: { $gte: { $date: new Date(2026, 11, 10).toISOString() }, $lt: { $date: new Date(2026, 11, 11).toISOString() } } });
    assert.deepEqual(p[1], { $unwind: '$tenant_id' });
    assert.equal(p[3].$group._id, '$tenant_id');
    assert.deepEqual(p[3].$group.c0, { $sum: 1 });
    assert.ok(JSON.stringify(p[3].$group.s1).includes('$cond'), 'chỉ số có điều kiện riêng dùng $cond');
    assert.deepEqual(p[4], { $addFields: { d2: { $size: '$d2' } } });
    assert.deepEqual(rows[0]['~calls'], { $count: 5, $avg_duration_status_ok: 45, $distinct_agent: 3 });
  });

  await ok('dòng có nhiều khoá: đếm / tổng cộng dồn, trung bình tính lại, nhỏ nhất lấy nhỏ nhất', async () => {
    handler = () => ({ docs: wire([
      { _id: 'a', c0: 2, c1: 2, s1: 10, n1: 2, c2: 2, mn2: 5 },
      { _id: 'b', c0: 3, c1: 3, s1: 60, n1: 3, c2: 3, mn2: 1 },
    ]), capped: false, tookMs: 1 });
    const ms = [metric({ op: 'count' }), metric({ op: 'avg', field: 'x' }), metric({ op: 'min', field: 'x' })];
    const rows: Record<string, unknown>[] = [{ ids: ['a', 'b'] }, { ids: ['a'] }];
    await enrichStats(rows, statsJoin({ kind: 'mongo', db: 'd', object: 'o', sourceField: 'ids', targetField: 'k', metrics: ms }), { vars: [], now: NOW });
    assert.deepEqual(rows[0]['~calls'], { $count: 5, $avg_x: 14, $min_x: 1 });
    assert.deepEqual(rows[1]['~calls'], { $count: 2, $avg_x: 5, $min_x: 5 });
  });

  await ok('PG: SELECT … COUNT(*) FILTER (WHERE …) … GROUP BY 1; số dạng chuỗi đổi về số', async () => {
    calls.length = 0;
    handler = () => ({ columns: [], rows: wire([{ __k: '7', c0: '4', c1: '1', s1: '12.50', n1: '1' }]), rowCount: 1, capped: false, tookMs: 1 });
    const ms = [metric({ op: 'count' }), metric({ op: 'sum', field: 'amount', filters: [{ field: 'paid', op: 'eq', value: 'true', type: 'boolean' }] })];
    const rows: Record<string, unknown>[] = [{ id: 7 }, { id: 8 }];
    await enrichStats(rows, statsJoin({ kind: 'pg', db: 'billing', object: 'public.invoices', sourceField: 'id', targetField: 'org_id', metrics: ms, timeField: 'created', timePreset: 'today' }), { vars: [], now: NOW });
    const sql = String(calls[0].body.sql);
    assert.match(sql, /^SELECT "org_id"::text AS "__k", COUNT\(\*\) AS "c0", COUNT\(\*\) FILTER \(WHERE "paid" = TRUE\) AS "c1", SUM\("amount"\) FILTER \(WHERE "paid" = TRUE\) AS "s1"/);
    assert.match(sql, /FROM "public"\."invoices" WHERE "org_id" IN \(7, 8\) AND "created" >= '.*'::timestamptz AND "created" < '.*'::timestamptz GROUP BY 1$/);
    assert.deepEqual(rows[0]['~calls'], { $count: 4, $sum_amount_paid_true: 12.5 });
    assert.deepEqual(rows[1]['~calls'], { $count: 0, $sum_amount_paid_true: null });
  });

  await ok('tách theo giá trị: Mongo nhóm theo {khoá, giá trị}; giá trị không có dòng vẫn ra 0', async () => {
    calls.length = 0;
    handler = () => ({ docs: wire([
      { _id: { k: 't1', s: 'success' }, c0: 10 },
      { _id: { k: 't1', s: 'failed' }, c0: 2 },
      { _id: { k: 't2', s: 'a.b' }, c0: 1 },
    ]), capped: false, tookMs: 1 });
    const m = metric({ op: 'count', name: 'by_status', splitBy: 'status', splitValues: ['success', 'failed', 'busy'] });
    const rows: Record<string, unknown>[] = [{ _id: 't1' }, { _id: 't2' }];
    await enrichStats(rows, statsJoin({ kind: 'mongo', db: 'd', object: 'calls', metrics: [m] }), { vars: [], now: NOW });
    assert.equal(calls.length, 1, 'chỉ số tách chạy pipeline riêng, không có pipeline gộp thừa');
    const p = JSON.parse(String(calls[0].body.pipeline));
    assert.deepEqual(p[3].$group._id, { k: '$tenant_id', s: '$status' });
    assert.deepEqual(rows[0]['~calls'], { $by_status: { success: 10, failed: 2, busy: 0 } });
    assert.deepEqual(rows[1]['~calls'], { $by_status: { success: 0, failed: 0, busy: 0, a_b: 1 } }, 'dấu chấm trong giá trị → _');
  });

  await ok('tìm giá trị để tách cột (PG): GROUP BY giá trị, nhiều dòng nhất trước', async () => {
    calls.length = 0;
    handler = () => ({ columns: [], rows: wire([{ __s: 'success', n: '90' }, { __s: null, n: '3' }]), rowCount: 2, capped: false, tookMs: 1 });
    const m = metric({ op: 'count', splitBy: 'status' });
    const got = await discoverSplitValues(statsJoin({ kind: 'pg', db: 'd', object: 'calls', metrics: [m] }), m, [], NOW);
    assert.deepEqual(got, [{ value: 'success', count: 90 }, { value: '(trống)', count: 3 }]);
    assert.match(String(calls[0].body.sql), /SELECT \("status"\)::text AS "__s", COUNT\(\*\) AS "n" FROM "public"\."calls" GROUP BY 1 ORDER BY 2 DESC LIMIT 50/);
  });

  const vars: QueryVar[] = [
    { id: 'q', name: 'q1', connectionId: 'c9', kind: 'es', db: '', object: 'calls-*', query: '{"query": {"term": {"type": "in"}}, "size": 5}', field: '' },
    { id: 'p', name: 'p1', connectionId: 'c8', kind: 'mongo', db: 'd', object: 'calls', query: '[{"$match": {"x": 1}}]', field: '' },
    { id: 's', name: 's1', connectionId: 'c7', kind: 'pg', db: 'd', object: '', query: 'SELECT * FROM calls WHERE ok;', field: '' },
  ];

  await ok('nguồn là biến ES: bọc query của biến vào bool.filter, dùng index của biến', async () => {
    calls.length = 0;
    handler = () => esAggResult({ k: { buckets: [] } });
    await enrichStats([{ _id: 't1' }], statsJoin({ varName: 'q1', metrics: [metric({ op: 'count' })] }), { vars, now: NOW });
    assert.equal(calls[0].body.connectionId, 'c9');
    assert.equal(calls[0].body.index, 'calls-*');
    const b = JSON.parse(String(calls[0].body.body));
    assert.deepEqual(b.query.bool.filter, [{ terms: { tenant_id: ['t1'] } }, { term: { type: 'in' } }]);
  });

  await ok('nguồn là biến PG: SQL của biến thành subquery', async () => {
    calls.length = 0;
    handler = () => ({ columns: [], rows: [], rowCount: 0, capped: false, tookMs: 1 });
    await enrichStats([{ _id: 't1' }], statsJoin({ varName: 's1', kind: 'pg', metrics: [metric({ op: 'count' })] }), { vars, now: NOW });
    assert.match(String(calls[0].body.sql), /FROM \(\nSELECT \* FROM calls WHERE ok\n\) __v WHERE "tenant_id"::text IN \('t1'\)/);
  });

  await ok('nguồn là biến Mongo dạng pipeline: chạy pipeline một lần rồi tính phía client', async () => {
    calls.length = 0;
    handler = () => ({ docs: wire([
      { tenant_id: 't1', status: 'ok', d: 4, at: { $date: '2026-12-10T01:00:00Z' } },
      { tenant_id: 't1', status: 'failed', d: 6, at: { $date: '2026-12-10T02:00:00Z' } },
      { tenant_id: ['t1', 't2'], status: 'ok', d: 'x', at: { $date: '2026-11-01T00:00:00Z' } },
    ]), capped: false, tookMs: 1 });
    const ms = [metric({ op: 'count' }), metric({ op: 'sum', field: 'd' }), metric({ op: 'count', filters: [{ field: 'status', op: 'eq', value: 'ok', type: 'text' }] })];
    const rows: Record<string, unknown>[] = [{ _id: 't1' }, { _id: 't2' }];
    await enrichStats(rows, statsJoin({ varName: 'p1', kind: 'mongo', metrics: ms }), { vars, now: NOW });
    assert.equal(calls.length, 1, 'chỉ một lần aggregate (pipeline của biến)');
    assert.deepEqual(rows[0]['~calls'], { $count: 3, $sum_d: 10, $count_status_ok: 2 });
    assert.deepEqual(rows[1]['~calls'], { $count: 1, $sum_d: 0, $count_status_ok: 1 });
    // Có lọc thời gian (Tháng này) → dòng tháng 11 bị loại.
    const rows2: Record<string, unknown>[] = [{ _id: 't2' }];
    await enrichStats(rows2, statsJoin({ varName: 'p1', kind: 'mongo', metrics: ms, timeField: 'at', timePreset: 'thisMonth' }), { vars, now: NOW });
    assert.deepEqual(rows2[0]['~calls'], { $count: 0, $sum_d: null, $count_status_ok: 0 });
  });

  await ok('enrichRows rẽ nhánh theo mode; lỗi nguồn có tiền tố "Thống kê …"', async () => {
    handler = () => { throw new Error('index_not_found_exception'); };
    const rows: Record<string, unknown>[] = [{ _id: 't1' }];
    await assert.rejects(enrichRows(rows, [statsJoin({ metrics: [metric({ op: 'count' })] })], {}, { vars: [] }), /^Error: Thống kê calls: index_not_found_exception/);
    // Không có khoá nào → không request, mọi dòng vẫn nhận 0.
    calls.length = 0;
    const empty: Record<string, unknown>[] = [{ name: 'x' }];
    await enrichRows(empty, [statsJoin({ metrics: [metric({ op: 'count' })] })], {}, { vars: [] });
    assert.equal(calls.length, 0);
    assert.deepEqual(empty[0]['~calls'], { $count: 0 });
  });

  await ok('định dạng cột "Số nguyên" / "Số 2 chữ số lẻ" có phân cách nghìn', () => {
    assert.deepEqual(typeCell(1250, 'int'), { value: 1250, numFmt: '#,##0', align: 'right' });
    assert.deepEqual(typeCell('12.345', 'dec2'), { value: 12.345, numFmt: '#,##0.00', align: 'right' });
    assert.deepEqual(typeCell('abc', 'int'), { value: 'abc', align: 'left' });
  });

  // ── Nối chuỗi A → B → C ────────────────────────────────────────────────────
  const rowsJoin = (p: Partial<JoinDraft>): JoinDraft => ({ ...newJoin([]), connectionId: 'c1', kind: 'mongo', db: 'd', targetField: '_id', keyType: 'text', ...p });
  const jb = rowsJoin({ id: 'B', alias: 'b', object: 'customers', sourceField: 'customerId' });
  const jc = rowsJoin({ id: 'C', alias: 'c', object: 'companies', sourceField: '~b.companyId' });
  const jd = rowsJoin({ id: 'D', alias: 'd', object: 'countries', sourceField: '~c.country' });

  await ok('nối chuỗi: thứ tự chạy, tự kéo phép nối cho khoá, đường đi', () => {
    assert.deepEqual(withJoinParents([jd, jc, jb], [jb, jc, jd]).map((j) => j.alias), ['b', 'c', 'd'], 'khai ngược vẫn chạy b → c → d');
    assert.deepEqual(withJoinParents([jd], [jb, jc, jd]).map((j) => j.alias), ['b', 'c', 'd'], 'chỉ dùng cột của d vẫn kéo b, c');
    const plain = rowsJoin({ id: 'P', alias: 'p', object: 'x', sourceField: 'k' });
    assert.deepEqual(withJoinParents([plain, jb], [plain, jb, jc]).map((j) => j.alias), ['p', 'b'], 'không dính chuỗi thì giữ thứ tự, không kéo thừa');
    assert.deepEqual(joinChain(jd, [jb, jc, jd]), ['b', 'c', 'd']);
    assert.deepEqual(joinChain(jb, [jb, jc, jd]), ['b']);
  });

  await ok('nối chuỗi: lỗi cấu hình — chưa khai, tự trỏ, thiếu field, lấy từ Σ, nối vòng', () => {
    assert.equal(joinProblem(jc, [jb, jc]), null);
    assert.match(joinProblem(jc, [jc])!, /"~b" chưa khai/);
    assert.match(joinProblem({ ...jc, sourceField: '~c.x' }, [jb, jc])!, /chính phép nối này/);
    assert.match(joinProblem({ ...jc, sourceField: '~b' }, [jb, jc])!, /thiếu tên field/);
    assert.match(joinProblem(jc, [statsJoin({ id: 'S', alias: 'b', metrics: [metric({ op: 'count' })] }), jc])!, /thống kê/);
    const b2 = { ...jb, sourceField: '~c.x' };
    assert.match(joinProblem(jc, [b2, jc])!, /nối vòng/);
    assert.deepEqual(withJoinParents([b2, jc], [b2, jc]).length, 2, 'có vòng không lặp vô hạn');
  });

  await ok('nối chuỗi: C lấy khoá từ document B, field khoá của B tự được tải, gom khoá bỏ trùng', async () => {
    calls.length = 0;
    const customers = [{ _id: 'u1', name: 'An', companyId: 'co1' }, { _id: 'u2', name: 'Bình', companyId: 'co1' }, { _id: 'u3', name: 'Chi', companyId: ['co2', 'co3'] }];
    const companies = [{ _id: 'co1', title: 'VIHAT' }, { _id: 'co2', title: 'ABC' }, { _id: 'co3', title: 'XYZ' }];
    handler = (_url, body) => {
      const src = body.coll === 'customers' ? customers : companies;
      const ids = (Object.values(JSON.parse(String(body.filter)))[0] as { $in: string[] }).$in;
      return { docs: wire(src.filter((d) => ids.includes(d._id))), hasMore: false };
    };
    const rows: Record<string, unknown>[] = [{ customerId: 'u1' }, { customerId: 'u2' }, { customerId: ['u1', 'u3'] }, { customerId: 'u9' }, {}];
    // Khai ngược (c trước b), cột chỉ dùng ~c.title và ~b.name.
    const st = await enrichRows(rows, [jc, jb], { b: ['name'], c: ['title'] }, { vars: [] });
    assert.deepEqual(calls.map((c) => c.body.coll), ['customers', 'companies'], 'b chạy trước c, mỗi phép nối một lô');
    assert.deepEqual(Object.keys(JSON.parse(String(calls[0].body.projection))).sort(), ['_id', 'companyId', 'name'], 'companyId (khoá của c) được kéo về dù không có cột');
    assert.deepEqual((Object.values(JSON.parse(String(calls[1].body.filter)))[0] as { $in: string[] }).$in.sort(), ['co1', 'co2', 'co3'], 'khoá của c bỏ trùng, list được trải');
    const titles = (r: Record<string, unknown>) => ((r['~c'] ?? []) as { title: string }[]).map((d) => d.title).sort();
    assert.deepEqual(titles(rows[0]), ['VIHAT']);
    assert.deepEqual(titles(rows[1]), ['VIHAT']);
    assert.deepEqual(titles(rows[2]), ['ABC', 'VIHAT', 'XYZ'], 'dòng khớp nhiều B → C của chúng gộp chung');
    assert.equal(rows[3]['~b'], undefined);
    assert.equal(rows[3]['~c'], undefined, 'B không khớp thì C cũng trống, không lỗi');
    assert.deepEqual(st.map((s) => [s.alias, s.matched]), [['b', 3], ['c', 3]]);
  });

  await ok('nối chuỗi: B không khớp dòng nào → C không gửi request', async () => {
    calls.length = 0;
    handler = () => ({ docs: [], hasMore: false });
    const rows: Record<string, unknown>[] = [{ customerId: 'u1' }];
    await enrichRows(rows, [jb, jc], { b: [], c: null }, { vars: [] });
    assert.deepEqual(calls.map((c) => c.body.coll), ['customers']);
  });

  console.log(`\n${n} ca đạt.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
