// Kiểm tra biến truy vấn của tab ES → Dữ liệu (lib/esQueryVars): quét placeholder trong/ngoài chuỗi, cách thay
// (mảng / giá trị đầu / dán vào chuỗi / SQL), chuỗi biến, vòng lặp, giới hạn số giá trị.
// Chạy: npm run check:es-vars — fetch được giả lập, không gọi server hay cluster nào.

import assert from 'node:assert/strict';
import { aggPathOptions, collectAggValues, refMistake, varUsers, describeStats, fetchVarRows, findRefs, maskRefs, parsePipes, pipeFnsFor, prettyResolved, resolveVars, varSuggestAt, varUsages, type QueryVar } from '../lib/esQueryVars';
import { enrichRows, filterValue, joinProblem, newVarJoin } from '../lib/exportJoin';

let n = 0;
const ok = (name: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { n++; console.log('  ✓', name); });

/** Dữ liệu giả theo connectionId; ghi lại mọi request để kiểm query đã thay biến. */
const DATA: Record<string, Record<string, unknown>[]> = {
  esTenants: [{ _id: 'a', tenantId: 't1' }, { _id: 'b', tenantId: 't2' }, { _id: 'c', tenantId: 't1' }, { _id: 'd', tags: ['x', 'y'] }],
  mongoUsers: [{ _id: { $oid: '64b000000000000000000001' }, tenantId: 't9', n: 3 }, { _id: { $oid: '64b000000000000000000002' }, tenantId: 't8', n: 4 }],
  pgOrgs: [{ id: 7, code: "o'1" }, { id: 8, code: 'o2' }],
  // tenant_id lưu dạng CHUỖI hex (có bản ghi trùng, viết hoa, và một bản ghi rác) — bảng tenants thì _id là ObjectId.
  mongoOrders: [
    { _id: { $oid: '64c000000000000000000001' }, tenant_id: '64B000000000000000000001', at: { $date: '2026-01-02T03:04:05.000Z' }, qty: '12' },
    { _id: { $oid: '64c000000000000000000002' }, tenant_id: '64b000000000000000000002', qty: ' 7 ' },
    { _id: { $oid: '64c000000000000000000003' }, tenant_id: '64b000000000000000000001', qty: '12' },
  ],
  mongoDirty: [{ _id: 1, tenant_id: '64b000000000000000000001' }, { _id: 2, tenant_id: 'khong-phai-id' }],
  mongoTenants: [{ _id: { $oid: '64b000000000000000000001' }, name: 'A' }],
  // Bảng Y của ca "xuất nhiều thông tin hơn": mỗi dòng mang tenant_id (chuỗi) + apiKey; một tenant có 2 key, một key đã xoá.
  mongoKeys: [
    { _id: 1, tenant_id: '64B000000000000000000001', apiKey: 'k-a1', name: 'A', is_deleted: false },
    { _id: 2, tenant_id: '64b000000000000000000001', apiKey: 'k-a2', name: 'A' },
    { _id: 3, tenant_id: '64b000000000000000000002', apiKey: 'k-b1', name: 'B', is_deleted: true },
  ],
};
/** Kết quả `aggregations` giả theo connectionId (action search). */
const AGGS: Record<string, unknown> = {
  esAggs: {
    by_tenant: {
      buckets: [
        { key: 't1', doc_count: 5, by_user: { buckets: [{ key: 'u1', doc_count: 3 }, { key: 'u2', doc_count: 2 }] } },
        { key: 't2', doc_count: 1, by_user: { buckets: [{ key: 'u1', doc_count: 1 }] } },
      ],
    },
    total: { value: 42 },
    empty_avg: { value: null },
    c: { after_key: { tenant: 't2' }, buckets: [{ key: { tenant: 't1', day: 1 }, doc_count: 1 }, { key: { tenant: 't2', day: 2 }, doc_count: 1 }] },
    by_kind: { buckets: { err: { doc_count: 3 }, ok: { doc_count: 9 } } },
  },
};
const calls: { url: string; body: Record<string, unknown> }[] = [];
const wire = (rows: Record<string, unknown>[]) => rows.map((r) => ({ json: JSON.stringify(r), truncated: false }));

globalThis.fetch = (async (url: string, init?: { body?: string }) => {
  const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
  calls.push({ url, body });
  const rows = DATA[String(body.connectionId)] ?? [];
  let result: unknown;
  if (url === '/api/es' && body.action === 'search') {
    const a = AGGS[String(body.connectionId)];
    result = { docs: [], total: 0, totalRelation: 'eq', size: 0, from: 0, tookMs: 1, lastSort: null, aggs: a ? { json: JSON.stringify(a), truncated: false } : null };
  } else if (url === '/api/es') result = body.mode === 'start' ? { docs: wire(rows), tookMs: 1, scrollId: 's1' } : body.mode === 'next' ? { docs: [], tookMs: 1, scrollId: null } : { ok: true };
  else if (url === '/api/mongo') result = { docs: wire(rows), limit: 200, skip: 0, hasMore: false, tookMs: 1 };
  else result = { columns: [], rows: wire(Number(String(body.sql).match(/OFFSET (\d+)/)?.[1] ?? 0) > 0 ? [] : rows), rowCount: rows.length, capped: false, tookMs: 1 };
  return { ok: true, status: 200, json: async () => ({ ok: true, result }) } as Response;
}) as typeof fetch;

const v = (p: Partial<QueryVar> & Pick<QueryVar, 'name' | 'connectionId' | 'kind'>): QueryVar => ({
  id: p.name, db: p.kind === 'es' ? '' : 'db', object: p.kind === 'pg' ? '' : 'obj', query: '', field: '', ...p,
});

async function main() {
  await ok('findRefs phân biệt trần / nguyên chuỗi / một phần chuỗi', () => {
    const t = '{"a": {{q1.x}}, "b": "{{q1}}", "c": "p-{{q2.y}}", "d": "\\"{{q3}}"}';
    const refs = findRefs(t, '"');
    assert.deepEqual(refs.map((r) => [r.name, r.path, r.inString]), [
      ['q1', 'x', null], ['q1', '', 'whole'], ['q2', 'y', 'part'], ['q3', '', 'part'],
    ]);
    assert.equal(t.slice(refs[1].start, refs[1].end), '"{{q1}}"');
  });

  await ok('maskRefs → JSON hợp lệ, restore trả lại nguyên placeholder', () => {
    const t = '{"terms": {"tenantId": {{q1.tenantId}}}}';
    const { masked, restore } = maskRefs(t);
    const pretty = JSON.stringify(JSON.parse(masked), null, 2);
    assert.match(restore(pretty), /"tenantId": \{\{q1\.tenantId\}\}/);
  });

  const vars = [
    v({ name: 'q1', connectionId: 'esTenants', kind: 'es', field: 'tenantId' }),
    v({ name: 'm', connectionId: 'mongoUsers', kind: 'mongo', query: '{"tenantId": {"$in": {{q1}}}}' }),
    v({ name: 'p', connectionId: 'pgOrgs', kind: 'pg', query: 'SELECT * FROM orgs WHERE tenant IN ({{q1}}) AND x = \'{{m.tenantId}}\'' }),
  ];

  await ok('trần → mảng bỏ trùng; nguyên chuỗi → giá trị đầu giữ kiểu; một phần → dán vào chuỗi', async () => {
    const r = await resolveVars('{"a": {{q1}}, "b": "{{m.n}}", "c": "x-{{p.code}}", "t": {{q1.tags}}}', vars);
    assert.deepEqual(JSON.parse(r.text), { a: ['t1', 't2'], b: 3, c: "x-o'1", t: ['x', 'y'] });
    assert.equal(r.stats.find((s) => s.name === 'q1' && s.path === 'tenantId')?.count, 2);
  });

  await ok('chuỗi biến: query của m / p được thay trước khi chạy, mỗi biến chạy một lần', async () => {
    calls.length = 0;
    await resolveVars('{"a": {{p.id}}, "b": {{m.tenantId}}}', vars);
    const mongo = calls.find((c) => c.url === '/api/mongo');
    assert.deepEqual(JSON.parse(String(mongo?.body.filter)), { tenantId: { $in: ['t1', 't2'] } });
    const pg = calls.find((c) => c.url === '/api/pg');
    assert.match(String(pg?.body.sql), /tenant IN \('t1', 't2'\) AND x = 't9'/);
    assert.equal(calls.filter((c) => c.url === '/api/es' && c.body.mode === 'start').length, 1);
  });

  await ok('SQL: danh sách rỗng → NULL, chuỗi có nháy đơn được thoát', async () => {
    const empty = [...vars, v({ name: 'z', connectionId: 'none', kind: 'es', field: 'k' }), v({ name: 'w', connectionId: 'pgOrgs', kind: 'pg', query: 'SELECT 1 WHERE a IN ({{z}}) OR b IN ({{p.code}})' })];
    calls.length = 0;
    await resolveVars('{{w.id}}', empty);
    assert.match(String(calls.find((c) => String(c.body.sql).includes('SELECT 1'))?.body.sql), /a IN \(NULL\) OR b IN \('o''1', 'o2'\)/);
  });

  await ok('lỗi rõ ràng: biến chưa khai, vòng lặp, thiếu field, chuỗi rỗng, vượt tối đa', async () => {
    await assert.rejects(resolveVars('{{nope}}', vars), /chưa được khai báo/);
    const loop = [v({ name: 'a', connectionId: 'esTenants', kind: 'es', field: 'x', query: '{{b}}' }), v({ name: 'b', connectionId: 'esTenants', kind: 'es', field: 'x', query: '{{a}}' })];
    await assert.rejects(resolveVars('{{a}}', loop), /vòng: a → b → a/);
    await assert.rejects(resolveVars('{{m}}', vars), /field mặc định/);
    await assert.rejects(resolveVars('"{{q1.missing}}"', vars), /không có giá trị nào/);
    const small = [v({ name: 'q1', connectionId: 'esTenants', kind: 'es', field: 'tenantId', max: 1 })];
    await assert.rejects(resolveVars('{{q1}}', small), /hơn 1 giá trị/);
  });

  await ok('prettyResolved: mảng giá trị một dòng, object vẫn thụt lề, không đụng vào chuỗi', () => {
    const src = JSON.stringify({ query: { bool: { filter: [{ terms: { t: ['a]b', 'c  d', 1, true] } }] } }, size: 5 });
    const out = prettyResolved(src);
    assert.deepEqual(JSON.parse(out), JSON.parse(src));
    assert.match(out, /"t": \["a]b", "c {2}d", 1, true\]/);
    assert.match(out, /\n {2}"size": 5/);
    assert.equal(prettyResolved('không phải json'), 'không phải json');
  });

  await ok('không có placeholder → giữ nguyên, không gọi gì', async () => {
    calls.length = 0;
    const r = await resolveVars('{"size": 5}', vars);
    assert.equal(r.text, '{"size": 5}');
    assert.equal(calls.length, 0);
  });

  const ov = [
    v({ name: 'o', connectionId: 'mongoOrders', kind: 'mongo', field: 'tenant_id' }),
    v({ name: 'd', connectionId: 'mongoDirty', kind: 'mongo', field: 'tenant_id' }),
    v({ name: 't', connectionId: 'mongoTenants', kind: 'mongo', field: 'name', query: '{"_id": {"$in": {{o.tenant_id | oid}}}}' }),
    v({ name: 't1', connectionId: 'mongoTenants', kind: 'mongo', field: 'name', query: '{"_id": "{{o | oid}}", "at": {"$gte": "{{o.at | date}}"}}' }),
    v({ name: 'tl', connectionId: 'mongoTenants', kind: 'mongo', field: 'name', query: '{"_id": {"$in": {{d | oid?}}}}' }),
    v({ name: 'ts', connectionId: 'mongoTenants', kind: 'mongo', field: 'name', query: '{"_id": {"$in": {{d | oid}}}}' }),
    v({ name: 'tp', connectionId: 'mongoTenants', kind: 'mongo', field: 'name', query: '{"k": "x-{{o | oid}}"}' }),
    v({ name: 'pq', connectionId: 'pgOrgs', kind: 'pg', query: "SELECT * FROM t WHERE qty IN ({{o.qty | num}}) AND code = '{{o.tenant_id | lower | prefix:t-}}'" }),
  ];
  const mongoFilter = () => JSON.parse(String(calls.find((c) => c.url === '/api/mongo' && c.body.connectionId === 'mongoTenants')?.body.filter));

  await ok('findRefs đọc phần sau `|`; không ghi thì pipe rỗng (hàm xử lý không bắt buộc)', () => {
    const refs = findRefs('{"a": {{q1.x | oid}}, "b": "{{q1|trim|lower}}", "c": {{q1.x}}, "d": {{q1 | }}}', '"');
    assert.deepEqual(refs.map((r) => [r.name, r.path, r.pipe.trim(), r.inString]), [
      ['q1', 'x', 'oid', null], ['q1', '', 'trim|lower', 'whole'], ['q1', 'x', '', null], ['q1', '', '', null],
    ]);
    assert.deepEqual(parsePipes(' ').length, 0);
    assert.deepEqual(parsePipes("trim | prefix:'a b ' | oid?").map((c) => [c.fn.name, c.arg, c.lenient]), [['trim', '', false], ['prefix', 'a b ', false], ['oid', '', true]]);
  });

  await ok('| oid: $in nhận ObjectId, bỏ trùng sau khi đổi (hoa/thường); không ghi | thì vẫn là chuỗi gốc', async () => {
    calls.length = 0;
    const r = await resolveVars('{"a": {{t}}, "raw": {{o.tenant_id}}}', ov);
    assert.deepEqual(mongoFilter(), { _id: { $in: [{ $oid: '64b000000000000000000001' }, { $oid: '64b000000000000000000002' }] } });
    assert.deepEqual(JSON.parse(r.text).raw, ['64B000000000000000000001', '64b000000000000000000002', '64b000000000000000000001']);
  });

  await ok('nguyên chuỗi ở chỗ bắt buộc là mảng ($in / $nin / $all, terms của ES) → vẫn ra mảng', async () => {
    const lv = [...ov, v({ name: 'tq', connectionId: 'mongoTenants', kind: 'mongo', field: 'name', query: '{"_id": {"$in": "{{o | oid}}"}, "x": {"$nin" : "{{o.qty}}"}, "y": "{{o.qty}}"}' })];
    calls.length = 0;
    const r = await resolveVars('{"terms": {"tenantId": "{{tq}}"}, "term": {"n": "{{tq}}"}}', lv);
    assert.deepEqual(mongoFilter(), {
      _id: { $in: [{ $oid: '64b000000000000000000001' }, { $oid: '64b000000000000000000002' }] },
      x: { $nin: ['12', ' 7 '] }, y: '12',
    });
    assert.deepEqual(JSON.parse(r.text), { terms: { tenantId: ['A'] }, term: { n: 'A' } });
  });

  await ok('nguyên chuỗi + oid / date → một giá trị EJSON', async () => {
    calls.length = 0;
    await resolveVars('{{t1}}', ov);
    assert.deepEqual(mongoFilter(), { _id: { $oid: '64b000000000000000000001' }, at: { $gte: { $date: '2026-01-02T03:04:05.000Z' } } });
  });

  await ok('giá trị sai: báo lỗi kèm giá trị; dạng nới oid? bỏ qua và ghi số đã bỏ', async () => {
    await assert.rejects(resolveVars('{{ts}}', ov), /Biến ts: \{\{d \| oid\}\}: giá trị "khong-phai-id" không phải ObjectId/);
    calls.length = 0;
    const r = await resolveVars('{{tl}}', ov);
    assert.deepEqual(mongoFilter(), { _id: { $in: [{ $oid: '64b000000000000000000001' }] } });
    assert.equal(r.stats.find((s) => s.name === 'd')?.skipped, 1);
    assert.match(describeStats(r.stats), /bỏ 1 giá trị sai kiểu/);
  });

  await ok('chặn chỗ vô nghĩa TRƯỚC khi chạy query: oid ngoài Mongo, oid lẫn trong chuỗi, hàm lạ, thiếu đối số', async () => {
    calls.length = 0;
    await assert.rejects(resolveVars('{"terms": {"t": {{o | oid}}}}', ov), /chỉ dùng được trong query MongoDB/);
    await assert.rejects(resolveVars('{{tp}}', ov), /không dán lẫn vào chuỗi/);
    await assert.rejects(resolveVars('{{o | objectid}}', ov), /không có hàm xử lý "objectid"/);
    await assert.rejects(resolveVars('{{o | prefix}}', ov), /cần đối số/);
    await assert.rejects(resolveVars('{{o | oid | lower}}', ov, { target: 'mongo' }), /phải đứng cuối chuỗi hàm/);
    assert.equal(calls.length, 0);
  });

  await ok('hàm thường dùng được ở ES / PG: num, lower, prefix nối chuỗi', async () => {
    calls.length = 0;
    const r = await resolveVars('{"n": {{o.qty | num}}, "s": {{o.qty | trim | suffix:-x}}, "p": {{pq.id}}}', ov);
    assert.deepEqual(JSON.parse(r.text), { n: [12, 7], s: ['12-x', '7-x'], p: [7, 8] });
    assert.match(String(calls.find((c) => c.url === '/api/pg')?.body.sql), /qty IN \(12, 7\) AND code = 't-64b000000000000000000001'/);
  });

  await ok('varSuggestAt: ngay sau | hiện hàm theo loại query, gõ tiếp thì lọc, tự đóng }} khi chưa có', () => {
    const at = (t: string, kind: 'es' | 'mongo' = 'mongo') => varSuggestAt(t, t.length, [{ name: 'q1', detail: 'd' }, { name: 'zz', detail: 'd' }], kind);
    const bar = at('{"_id": {"$in": {{q1.tenantId |');
    assert.equal(bar?.kind, 'pipe');
    assert.deepEqual(bar?.items.map((i) => i.label), pipeFnsFor('mongo').map((f) => f.name));
    assert.equal(bar?.items[0].insert, ' oid}}');
    assert.ok(!at('{{q1.tenantId |', 'es')?.items.some((i) => i.label === 'oid'));
    const typed = at('{{q1.tenantId | o');
    assert.deepEqual([typed?.word, typed?.items.map((i) => i.label)], ['o', ['oid', 'oid?']]);
    assert.equal(typed?.items[0].insert, 'oid}}');
    assert.equal(at('{{q1 | pre')?.items[0].insert, 'prefix:');
    // đã có }} phía sau → không chèn thêm
    const mid = '{{q1.x | }}';
    assert.equal(varSuggestAt(mid, mid.length - 2, [], 'mongo')?.items[0].insert, 'oid');
    assert.deepEqual(at('{{q')?.items.map((i) => i.insert), ['q1}}']);
    assert.equal(at('{{q1.ten'), null);          // field: người dùng tự gõ
    assert.equal(at('{{q1 | prefix:ab'), null);  // đối số: người dùng tự gõ
    assert.equal(at('{"a": 1 |'), null);         // ngoài placeholder
  });

  // ── Xuất Excel: lấy thêm cột từ biến ──
  const kv = [v({ name: 'y', connectionId: 'mongoKeys', kind: 'mongo', field: 'tenant_id', query: '{"active": true}' })];

  await ok('varUsages: đoán cặp field từ chỗ biến đứng trong query (Mongo $in, ES terms / term)', () => {
    assert.deepEqual(varUsages('{"_id": {"$in": {{y.tenant_id | oid}}}, "status": "ok"}', kv), [{ name: 'y', path: 'tenant_id', key: '_id' }]);
    assert.deepEqual(varUsages('{"query": {"terms": {"tenantId.keyword": {{y}}}}}', kv), [{ name: 'y', path: 'tenant_id', key: 'tenantId' }]);
    assert.deepEqual(varUsages('{"name": "{{y.name}}"}', kv), [{ name: 'y', path: 'name', key: 'name' }]);
    assert.deepEqual(varUsages('{"a": {{khac}}}', kv), []);
  });

  await ok('fetchVarRows: trả nguyên dòng của biến, chỉ kéo field cần', async () => {
    calls.length = 0;
    const rows = await fetchVarRows('y', kv, ['tenant_id', 'apiKey']);
    assert.equal(rows.length, 3);
    const c = calls.find((x) => x.url === '/api/mongo');
    assert.deepEqual(JSON.parse(String(c?.body.filter)), { active: true });
    assert.deepEqual(JSON.parse(String(c?.body.projection)), { tenant_id: 1, apiKey: 1 });
    await assert.rejects(fetchVarRows('khong_co', kv, null), /không còn trong danh sách biến/);
  });

  await ok('nối từ biến: X._id (ObjectId) = y.tenant_id (chuỗi, hoa/thường), gom nhiều dòng khớp; lọc thêm phía client', async () => {
    const X = () => [
      { _id: { $oid: '64b000000000000000000001' }, name: 'A' },
      { _id: { $oid: '64b000000000000000000002' }, name: 'B' },
      { _id: { $oid: '64b000000000000000000009' }, name: 'Z' },
    ] as Record<string, unknown>[];
    const keys = (row: Record<string, unknown>) => ((row['~y'] ?? []) as { apiKey: string }[]).map((d) => d.apiKey);
    const j = newVarJoin([], kv[0], { sourceField: '_id', targetField: 'tenant_id' });
    assert.equal(j.alias, 'y');
    assert.equal(joinProblem(j, [j]), null);
    assert.match(String(joinProblem({ ...j, sourceField: '' }, [j])), /field của dữ liệu đang xuất/);
    // Lọc kiểu true/false: ô chọn hiện "true" khi value chưa đặt (chọn field từ gợi ý) → không được báo "thiếu giá trị".
    const bf = (value: string, op: 'eq' | 'ne' | 'in' = 'eq') => ({ field: 'is_owner', op, value, type: 'boolean' as const });
    assert.equal(joinProblem({ ...j, filters: [{ ...bf('false'), field: 'is_deleted' }, bf('')] }, [j]), null);
    assert.equal(filterValue(bf('')), 'true');
    assert.equal(filterValue(bf(' FALSE ')), 'false');
    assert.equal(filterValue(bf('', 'in')), '');
    assert.match(String(joinProblem({ ...j, filters: [bf('', 'in')] }, [j])), /thiếu giá trị/);
    assert.match(String(joinProblem({ ...j, filters: [{ field: 'name', op: 'eq', value: ' ', type: 'text' }] }, [j])), /thiếu giá trị/);

    let rows = X();
    calls.length = 0;
    let stats = await enrichRows(rows, [j], { y: ['apiKey'] }, { vars: kv });
    assert.deepEqual(rows.map(keys), [['k-a1', 'k-a2'], ['k-b1'], []]);
    assert.deepEqual([stats[0].keys, stats[0].matched], [3, 2]);
    assert.equal(calls.filter((c) => c.url === '/api/mongo').length, 1); // một lần chạy query của biến, không hỏi theo lô

    // điều kiện thêm: is_deleted ≠ true (giữ cả dòng chưa có field) + tối đa 1 dòng / dòng
    rows = X();
    stats = await enrichRows(rows, [{ ...j, maxPerRow: 1, filters: [{ field: 'is_deleted', op: 'ne', value: 'true', type: 'boolean' }] }], { y: ['apiKey'] }, { vars: kv });
    assert.deepEqual(rows.map(keys), [['k-a1'], [], []]);
    assert.equal(stats[0].matched, 1);
    // field của điều kiện lọc cũng phải nằm trong projection
    assert.ok('is_deleted' in JSON.parse(String(calls[calls.length - 1].body.projection)));

    // nối theo tên: X.name = y.name
    rows = X();
    await enrichRows(rows, [{ ...j, sourceField: 'name', targetField: 'name' }], { y: ['apiKey'] }, { vars: kv });
    assert.deepEqual(rows.map(keys), [['k-a1', 'k-a2'], ['k-b1'], []]);

    await assert.rejects(enrichRows(X(), [{ ...j, varName: 'mat' }], { y: null }, { vars: kv }), /Lấy cột từ biến mat: biến "mat" không còn/);
  });

  await ok('aggs: collectAggValues đi xuyên buckets (mảng / keyed), agg con, metric, composite; sai tên agg báo rõ', () => {
    const a = AGGS.esAggs;
    assert.deepEqual(collectAggValues(a, 'aggs.by_tenant.key'), ['t1', 't2']);
    assert.deepEqual(collectAggValues(a, 'aggregations.by_tenant.buckets.key'), ['t1', 't2']);
    assert.deepEqual(collectAggValues(a, 'aggs.by_tenant.by_user.key'), ['u1', 'u2', 'u1']);
    assert.deepEqual(collectAggValues(a, 'aggs.by_tenant.doc_count'), [5, 1]);
    assert.deepEqual(collectAggValues(a, 'aggs.total.value'), [42]);
    assert.deepEqual(collectAggValues(a, 'aggs.c.key.tenant'), ['t1', 't2']);
    assert.deepEqual(collectAggValues(a, 'aggs.by_kind.doc_count'), [3, 9]);
    assert.throws(() => collectAggValues(a, 'aggs.by_tenat.key'), /không có agg "by_tenat" — đang có: by_tenant, total/);
  });

  await ok('aggs: biến ES lấy giá trị từ aggregations (một lần search, không scroll), trộn được với field của hit', async () => {
    const body = '{"size":0,"aggs":{"by_tenant":{"terms":{"field":"tenantId"},"aggs":{"by_user":{"terms":{"field":"u"}}}},"total":{"sum":{"field":"n"}},"empty_avg":{"avg":{"field":"x"}}}}';
    const vars = [v({ name: 'a', connectionId: 'esAggs', kind: 'es', query: body, field: 'aggs.by_tenant.key' })];
    calls.length = 0;
    let r = await resolveVars('{"terms":{"tenantId":{{a}}},"x":{{a.aggs.by_tenant.by_user.key}},"t":"{{a.aggs.total.value}}","n":{{a.aggs.empty_avg.value}}}', vars);
    assert.deepEqual(JSON.parse(r.text), { terms: { tenantId: ['t1', 't2'] }, x: ['u1', 'u2'], t: 42, n: [] });
    assert.equal(calls.length, 1); // bốn path aggs → MỘT lần search, không scroll
    assert.equal(calls[0].body.action, 'search');
    assert.equal(calls[0].body.aggsFull, true);

    // trộn: field của hit đi đường scroll như cũ (source chỉ có field hit), aggs đi đường search
    const mixed = [v({ name: 'm', connectionId: 'esAggs', kind: 'es', query: body })];
    DATA.esAggs = [{ _id: 'z', tenantId: 't7' }];
    calls.length = 0;
    r = await resolveVars('[{{m.tenantId}}, {{m.aggs.by_tenant.key}}]', mixed);
    assert.deepEqual(JSON.parse(r.text), [['t7'], ['t1', 't2']]);
    const start = calls.find((c) => c.body.mode === 'start');
    assert.equal(start?.body.source, '["tenantId"]');
    assert.equal(calls.filter((c) => c.body.action === 'search').length, 1);
    delete DATA.esAggs;

    // body không có aggs → lỗi rõ, không gửi gì
    calls.length = 0;
    await assert.rejects(
      resolveVars('{{b.aggs.x.key}}', [v({ name: 'b', connectionId: 'esAggs', kind: 'es', query: '{"query":{"match_all":{}}}' })]),
      /Biến b: field "aggs.x.key" lấy từ kết quả aggs nhưng body của biến không có "aggs"/,
    );
    assert.equal(calls.length, 0);
  });

  await ok('aggs: aggPathOptions suy field chọn được từ phần aggs của body (kể cả body có placeholder)', () => {
    const opts = aggPathOptions(`{"query":{"terms":{"t":{{q0}}}},"aggs":{
      "by_day":{"date_histogram":{"field":"at","calendar_interval":"day"},"aggs":{"u":{"cardinality":{"field":"user"}}}},
      "c":{"composite":{"sources":[{"tenant":{"terms":{"field":"t"}}}]}},
      "st":{"stats":{"field":"n"}},
      "f":{"filter":{"term":{"a":1}},"aggs":{"top":{"terms":{"field":"b"}}}}}}`).map((o) => o.path);
    assert.deepEqual(opts, [
      'aggs.by_day.key', 'aggs.by_day.key_as_string', 'aggs.by_day.doc_count', 'aggs.by_day.u.value',
      'aggs.c.key.tenant', 'aggs.c.doc_count',
      'aggs.st.min', 'aggs.st.max', 'aggs.st.avg', 'aggs.st.sum', 'aggs.st.count',
      'aggs.f.doc_count', 'aggs.f.top.key', 'aggs.f.top.doc_count',
    ]);
    assert.deepEqual(aggPathOptions('{"query":{}}'), []);
    assert.deepEqual(aggPathOptions('{ hỏng'), []);
  });

  await ok('lỗi hay gặp: $oid ghép trước placeholder, [ ] bọc placeholder, .value trên agg bucket → báo kèm cách viết đúng', async () => {
    const body = '{"size":0,"aggs":{"tenant":{"terms":{"field":"tenant_id"}}}}';
    const vars = [v({ name: 'q1', connectionId: 'esAggs', kind: 'es', query: body })];
    const mongo = { target: 'mongo' as const };
    calls.length = 0;
    // đúng ca người dùng gõ: [$oid{{q1.aggs.tenant.value}}]
    await assert.rejects(resolveVars('{"_id": {"$in": [$oid{{q1.aggs.tenant.value}}]}}', vars, mongo),
      /không ghép "\$oid" với placeholder — .*\{\{q1\.aggs\.tenant\.value \| oid\}\}/);
    await assert.rejects(resolveVars('{"_id": {"$oid": "{{q1.aggs.tenant.key}}"}}', vars, mongo), /kiểu \{"\$oid": …\}/);
    await assert.rejects(resolveVars('{"_id": {"$in": [ {{q1.aggs.tenant.key | oid}} ]}}', vars, mongo), /bỏ cặp \[ \] bao quanh/);
    assert.equal(calls.length, 0); // báo trước khi chạy query nào
    // [ ] quanh placeholder trong chuỗi, hoặc mảng có phần tử khác: không phải lỗi này
    assert.equal(refMistake('["{{q1}}"]', findRefs('["{{q1}}"]', '"')[0]), null);
    assert.equal(refMistake('["x", {{q1}}]', findRefs('["x", {{q1}}]', '"')[0]), null);

    // .value trên agg terms → chỉ sang .key; sai tên field con → liệt kê field có
    const aggs = { tenant: { buckets: [{ key: '64b000000000000000000001', doc_count: 2 }] } };
    assert.throws(() => collectAggValues(aggs, 'aggs.tenant.value'), /trong "aggs\.tenant" không có "value" — có: key, doc_count — agg chia bucket .* aggs\.tenant\.key/);
    assert.deepEqual(collectAggValues({ tenant: { buckets: [] } }, 'aggs.tenant.key'), []); // không có bucket: rỗng hợp lệ
    // terms bị cắt (mặc định 10 bucket) → lỗi, không lấy thiếu âm thầm
    assert.throws(() => collectAggValues({ tenant: { sum_other_doc_count: 37, buckets: [{ key: 'a', doc_count: 1 }] } }, 'aggs.tenant.key'),
      /agg "tenant" chỉ trả 1 bucket, còn 37 doc .* "size": 10000/);

    // viết đúng thì chạy
    AGGS.esAggs2 = aggs;
    const ok2 = await resolveVars('{"_id": {"$in": {{q1.aggs.tenant.key | oid}}}}', [v({ name: 'q1', connectionId: 'esAggs2', kind: 'es', query: body })], mongo);
    assert.deepEqual(JSON.parse(ok2.text), { _id: { $in: [{ $oid: '64b000000000000000000001' }] } });
  });

  await ok('varUsers: tìm biến khác đang dùng một biến (để cảnh báo khi xoá / đổi tên)', () => {
    const q = (name: string, query: string) => v({ name, connectionId: 'x', kind: 'es', query });
    const others = [
      q('a', '{"terms":{"x":{{q1}}}}'),
      q('b', '{"x": "{{ q1.tenant | str }}"}'),
      q('c', '{"x": {{q10}}}'),
      q('d', '{"x": "q1"}'),
    ];
    assert.deepEqual(varUsers('q1', others), ['a', 'b']);
    assert.deepEqual(varUsers('q10', others), ['c']);
    assert.deepEqual(varUsers('bad name', others), []);
  });

  console.log(`\n${n} kiểm tra đều qua.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
