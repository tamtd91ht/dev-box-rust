// npm run check:es-aggs-join — phần thuần của nối bảng khi xuất aggregations (lib/esAggsJoin.ts), không gọi database.
import assert from 'node:assert/strict';
import { flattenAggs, mergeRuns } from '../lib/esAggsFlatten';
import { aggJoinProblem, applyAggJoins, joinCell, newAggJoin, type AggJoin, type AggJoinCache } from '../lib/esAggsJoin';

const aggs = {
  by_tenant: {
    buckets: [
      { key: 't1', doc_count: 10, by_status: { buckets: [{ key: 'ok', doc_count: 7 }, { key: 'fail', doc_count: 3 }] } },
      { key: 't2', doc_count: 4, by_status: { buckets: [{ key: 'ok', doc_count: 4 }] } },
      { key: 't9', doc_count: 1, by_status: { buckets: [{ key: 'ok', doc_count: 1 }] } },
    ],
  },
};
const tables = flattenAggs(aggs);
const keyCol = tables[0].columns.find((c) => c.kind === 'key' && c.level === 1)!;
assert.ok(keyCol, 'có cột nhóm cấp 1');

const j: AggJoin = {
  ...newAggJoin([], 'by_tenant', keyCol.id), connectionId: 'c1', db: 'tenant', object: 'tenants', targetField: '_id',
  fields: [{ path: 'email', header: 'Email' }, { path: 'agency.name' }],
};
assert.equal(aggJoinProblem(j), null);
assert.match(aggJoinProblem({ ...j, fields: [] })!, /field cần lấy/);
assert.match(aggJoinProblem({ ...j, connectionId: '' })!, /kết nối/);
assert.equal(aggJoinProblem({ ...j, kind: 'es', db: '' }), null, 'ES không cần database');

const db: Record<string, Record<string, unknown>[]> = {
  t1: [{ _id: 't1', email: 'a@x.vn', agency: { name: 'HN' } }],
  t2: [{ _id: 't2', email: 'b@x.vn', agency: [{ name: 'SG' }, { name: 'DN' }] }],
};
let calls = 0;
const asked: unknown[][] = [];
const fetch = async (_j: AggJoin, keys: unknown[]) => {
  calls++; asked.push(keys);
  return new Map(keys.map((k) => [String(k), db[String(k)] ?? []]));
};

(async () => {
  const cache: AggJoinCache = new Map();
  const r = await applyAggJoins(tables, [j], cache, { fetch });
  const t = r.tables[0];
  const ids = t.columns.map((c) => c.id);
  const at = ids.indexOf(keyCol.id);
  assert.deepEqual(ids.slice(at + 1, at + 3), ['~j1.email', '~j1.agency.name'], 'cột nối đứng ngay sau cột khoá');
  assert.equal(t.columns[at + 1].header, 'Email');
  assert.equal(t.columns[at + 2].header, 'agency.name');
  assert.equal(t.columns[at + 1].level, keyCol.level, 'cùng cấp cột khoá → gộp ô giống nhau');
  assert.deepEqual(mergeRuns(t.rows, t.columns[at + 1].level), mergeRuns(t.rows, keyCol.level));
  assert.deepEqual(asked, [['t1', 't2', 't9']], 'chỉ hỏi các khoá KHÁC NHAU, một lần');
  assert.equal(t.rows[0].cells['~j1.email'], 'a@x.vn');
  assert.equal(t.rows[1].cells['~j1.email'], 'a@x.vn', 'dòng con của cùng tenant nhận cùng giá trị');
  assert.equal(t.rows[2].cells['~j1.agency.name'], 'SG, DN', 'nhiều giá trị nối bằng dấu phẩy');
  assert.equal(t.rows[3].cells['~j1.email'], '', 'khoá không tìm thấy → ô trống');
  assert.deepEqual(r.stats[j.id], { keys: 3, matched: 2 });
  assert.equal(tables[0].columns.length + 2, t.columns.length, 'bảng gốc không bị sửa');
  assert.equal('~j1.email' in tables[0].rows[0].cells, false);

  // Chạy lại (đổi độ sâu / tên cột) không hỏi lại database.
  await applyAggJoins(tables, [{ ...j, fields: [{ path: 'email', header: 'Thư' }, { path: 'agency.name' }] }], cache, { fetch });
  assert.equal(calls, 1, 'đổi tên cột dùng lại kết quả đã tra');
  // Cột khoá bị bỏ khỏi bảng → bỏ qua, có lý do.
  const cut = flattenAggs(aggs, (_t, id) => `${id}#key` === keyCol.id);
  const r2 = await applyAggJoins(cut, [j], cache, { fetch });
  assert.match(r2.skipped[j.id] ?? '', /cột khoá/);
  // Phép nối khai dở → không đụng bảng.
  const r3 = await applyAggJoins(tables, [{ ...j, object: '' }], cache, { fetch });
  assert.equal(r3.tables[0], tables[0]);

  assert.equal(joinCell([{ n: 5 }], 'n'), 5, 'một giá trị số giữ kiểu số');
  assert.equal(joinCell([{ n: 'a' }, { n: 'a' }], 'n'), 'a', 'bỏ trùng');
  assert.equal(joinCell([], 'n'), '');
  console.log('check-es-aggs-join: OK');
})().catch((e) => { console.error(e); process.exit(1); });
