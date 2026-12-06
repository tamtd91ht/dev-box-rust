// Kiểm tra biến truy vấn của tab ES → Dữ liệu (lib/esQueryVars): quét placeholder trong/ngoài chuỗi, cách thay
// (mảng / giá trị đầu / dán vào chuỗi / SQL), chuỗi biến, vòng lặp, giới hạn số giá trị.
// Chạy: npm run check:es-vars — fetch được giả lập, không gọi server hay cluster nào.

import assert from 'node:assert/strict';
import { describeStats, findRefs, maskRefs, parsePipes, pipeFnsFor, prettyResolved, resolveVars, varSuggestAt, type QueryVar } from '../lib/esQueryVars';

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
};
const calls: { url: string; body: Record<string, unknown> }[] = [];
const wire = (rows: Record<string, unknown>[]) => rows.map((r) => ({ json: JSON.stringify(r), truncated: false }));

globalThis.fetch = (async (url: string, init?: { body?: string }) => {
  const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
  calls.push({ url, body });
  const rows = DATA[String(body.connectionId)] ?? [];
  let result: unknown;
  if (url === '/api/es') result = body.mode === 'start' ? { docs: wire(rows), tookMs: 1, scrollId: 's1' } : body.mode === 'next' ? { docs: [], tookMs: 1, scrollId: null } : { ok: true };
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

  console.log(`\n${n} kiểm tra đều qua.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
