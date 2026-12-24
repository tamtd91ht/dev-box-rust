// Kiểm phần thuần logic của "mô tả → query" cho Mongo (lib/mongoAi.ts), Elasticsearch và PostgreSQL (lib/queryAi.ts): chạy `npm run check:mongo-ai`.
// Không cần Mongo, không gọi model.
import assert from 'node:assert/strict';
import { convTurns } from '../lib/queryChat';
import { aiQueryCode, buildSuggestQuestion, describeAiQuery, extractJson, fieldsText, matchName, parseAiQuery, sampleValuesText } from '../lib/mongoAi';
import { parseAction } from '../lib/aiScreen';
import {
  buildEsQuestion, buildPgQuestion, buildRedisQuestion, parseEsBody, parsePgSql, parseRedisPattern, pgIdent, redisKeyShapes, redisShapesText,
} from '../lib/queryAi';

// ── extractJson ──
assert.deepEqual(extractJson('```json\n{"mode":"find","filter":{"a":1}}\n```'), { mode: 'find', filter: { a: 1 } });
assert.deepEqual(extractJson('Đây là query:\n{"mode":"find","filter":{}} xong'), { mode: 'find', filter: {} });
assert.throws(() => extractJson('không có gì'), /không trả về JSON/);

// ── parseAiQuery: find ──
const f = parseAiQuery({ mode: 'find', filter: { status: 'active' }, sort: { createdAt: -1 }, projection: {}, limit: 9999, note: ' giả định  status ' });
assert.equal(f.mode, 'find');
assert.deepEqual(JSON.parse(f.filter), { status: 'active' });
assert.equal(f.sort, '{"createdAt":-1}');
assert.equal(f.projection, '');
assert.equal(f.limit, 200, 'limit bị kẹp ở 200');
assert.equal(f.note, 'giả định status');
assert.equal(parseAiQuery({}).filter, '{}', 'thiếu filter → {}');
assert.equal(parseAiQuery({ filter: '{"a":{"$oid":"5f"}}' }).mode, 'find', 'filter là chuỗi JSON cũng nhận');
assert.throws(() => parseAiQuery({ filter: [1] }), /filter phải là một object/);
assert.throws(() => parseAiQuery({ filter: 'ObjectId("x")' }), /không phải JSON/);
assert.throws(() => parseAiQuery({ filter: { $where: 'sleep(1)' } }), /\$where/);
assert.throws(() => parseAiQuery({ filter: { $and: [{ $expr: { $function: {} } }] } }), /\$function/);
assert.throws(() => parseAiQuery({ filter: {}, sort: { a: 'desc' } }), /sort\.a/);
assert.throws(() => parseAiQuery('x'), /object JSON/);

// ── parseAiQuery: aggregate ──
const a = parseAiQuery({ pipeline: [{ $match: { active: true } }, { $group: { _id: '$plan', n: { $sum: 1 } } }] });
assert.equal(a.mode, 'aggregate', 'có pipeline, không nêu mode → aggregate');
assert.equal(JSON.parse(a.pipeline).length, 2);
assert.throws(() => parseAiQuery({ mode: 'aggregate' }), /pipeline/);
assert.throws(() => parseAiQuery({ mode: 'aggregate', pipeline: [{ $match: {} }, { $out: 'x' }] }), /\$out/);
assert.throws(() => parseAiQuery({ mode: 'aggregate', pipeline: [{ $lookup: { from: 'a', pipeline: [{ $merge: 'x' }] } }] }), /\$merge/);
assert.throws(() => parseAiQuery({ mode: 'aggregate', pipeline: [{ $match: {}, $sort: {} }] }), /đúng một stage/);
assert.throws(() => parseAiQuery({ mode: 'aggregate', pipeline: ['x'] }), /đúng một stage/);
assert.match(describeAiQuery(f), /^find .* limit 200$/);
assert.match(describeAiQuery(a), /^aggregate \[/);

// ── matchName ──
const conns = ['mongocluster 1', 'mongocluster 2', 'Staging'];
assert.equal(matchName('mongocluster 1', conns), 'mongocluster 1');
assert.equal(matchName('MongoCluster-1', conns), 'mongocluster 1');
assert.equal(matchName('staging', conns), 'Staging');
assert.equal(matchName('mongocluster', conns), null, 'khớp hai cụm → không đoán');
assert.equal(matchName('mongo-1', ['mongo-1', 'mongo-10']), 'mongo-1', 'trùng nguyên văn thắng chứa-nhau');
assert.equal(matchName('cluster 2', conns), 'mongocluster 2');
assert.equal(matchName('prod', conns), null);
assert.equal(matchName('mongo-1', conns), 'mongocluster 1', 'gọi tắt: cụm chữ + cụm số');
assert.equal(matchName('mongo 1', ['mongocluster 10', 'mongocluster 11']), null, 'số 1 không khớp 10 / 11');
assert.equal(matchName('', conns), null);
assert.equal(matchName('tenant', ['tenants', 'tenant_logs']), null);
assert.equal(matchName('tenants', ['tenants', 'tenant_logs']), 'tenants');

// ── schema text ──
assert.match(fieldsText([]), /đừng bịa/);
assert.equal(fieldsText([{ path: 'a', type: 'string' }]), 'a: string');
const samples = sampleValuesText([
  { json: JSON.stringify({ _id: { $oid: 'x' }, status: 'active', password: 'hunter2', plan: { tier: 'pro', apiKey: 'k' }, bio: 'x'.repeat(80), createdAt: { $date: '2026-01-01' }, n: 3 }) },
  { json: JSON.stringify({ status: 'suspended', active: true }) },
  { json: '{"cut' },
]);
assert.match(samples, /status: "active" \| "suspended"/);
assert.match(samples, /plan\.tier: "pro"/);
assert.match(samples, /active: true/);
assert.doesNotMatch(samples, /hunter2|apiKey|bio|createdAt|_id/, 'bí mật, chuỗi dài, EJSON, _id không được gửi');

// ── câu hỏi gửi model ──
const q = buildSuggestQuestion('tenant đang hoạt động', {
  db: 'tenant', coll: 'tenants', fields: [{ path: 'status', type: 'string' }], samples: '',
  current: { mode: 'find', filter: '{}', projection: '', sort: '', pipeline: '' },
});
assert.match(q, /Collection: tenant\.tenants/);
assert.match(q, /status: string/);
assert.doesNotMatch(q, /Giá trị mẫu của/, 'không bật mẫu thì không có mục giá trị mẫu');
assert.doesNotMatch(q, /Query đang có trong ô/, 'filter {} coi như ô trống');
assert.ok(q.length < 12000);

// ── khối hành động của trợ lý ──
const act = parseAction('Mở nhé.\n<hanh_dong>{"type":"mongo_query","conn":"mongo-1","db":"tenant","coll":"tenants","mode":"find","filter":{"status":{"$in":["active"]}},"limit":50}</hanh_dong>');
assert.ok(act && act.type === 'mongo_query');
assert.equal(act.conn, 'mongo-1');
assert.deepEqual(parseAiQuery(act.query).limit, 50);
assert.deepEqual(JSON.parse(parseAiQuery(act.query).filter), { status: { $in: ['active'] } });
assert.deepEqual(parseAction('<hanh_dong>{"type":"mongo_schema","conn":"mongo-1"}</hanh_dong>'), { type: 'mongo_schema', conn: 'mongo-1' });

// ── Elasticsearch (lib/queryAi.ts) ──
const es = parseEsBody({ body: { query: { term: { status: 'active' } }, size: 5000 }, note: 'x' });
assert.equal(JSON.parse(es.body).size, 200, 'size bị kẹp ở 200');
assert.equal(es.note, 'x');
assert.deepEqual(JSON.parse(parseEsBody({ query: { match_all: {} }, note: 'phẳng' }).body), { query: { match_all: {} } }, 'body đặt phẳng cũng nhận, note không lọt vào body');
assert.deepEqual(JSON.parse(parseEsBody({ body: '{"size":0,"aggs":{"a":{"terms":{"field":"s"}}}}' }).body).size, 0);
assert.throws(() => parseEsBody({ body: { query: { script: { source: 'x' } } } }), /script/);
assert.throws(() => parseEsBody({ body: { aggs: { a: { scripted_metric: {} } } } }), /scripted_metric/);
assert.throws(() => parseEsBody({ body: { runtime_mappings: {} } }), /runtime_mappings|khoá lạ/);
assert.throws(() => parseEsBody({ body: { querry: {} } }), /khoá lạ: querry/);
assert.throws(() => parseEsBody({ body: [1] }), /object JSON/);
assert.throws(() => parseEsBody({ body: '{oops' }), /không phải JSON/);
const esQ = buildEsQuestion('log lỗi', { index: 'logs-*', fields: [{ path: 'level', type: 'keyword' }], samples: '', current: '' });
assert.match(esQ, /Đích truy vấn \(index \/ alias\): logs-\*/);
assert.match(esQ, /level: keyword/);
assert.ok(sampleValuesText([{ json: JSON.stringify({ _index: 'a', _id: '1', _source: { level: 'error', token: 'zzz' } }) }]) === 'level: "error"', 'hit ES: lấy trong _source, bỏ field bí mật');

// ── PostgreSQL (lib/queryAi.ts) ──
assert.equal(parsePgSql({ sql: ' SELECT * FROM "public"."orders" WHERE note = \'a;b\' LIMIT 50; ' }).sql, 'SELECT * FROM "public"."orders" WHERE note = \'a;b\' LIMIT 50');
assert.ok(parsePgSql({ sql: 'WITH x AS (SELECT 1) SELECT * FROM x' }));
assert.ok(parsePgSql({ sql: 'SELECT "update", comment, set FROM t WHERE s = \'delete me\' -- drop\n' }), 'từ khoá trong nháy / literal / chú thích / tên cột thường gặp không bị chặn');
assert.throws(() => parsePgSql({ sql: 'SELECT 1; DROP TABLE t' }), /MỘT câu/);
assert.throws(() => parsePgSql({ sql: 'DELETE FROM t' }), /Chỉ nhận câu đọc/);
assert.throws(() => parsePgSql({ sql: 'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d' }), /DELETE/);
assert.throws(() => parsePgSql({ sql: 'SELECT * INTO backup FROM t' }), /INTO/);
assert.throws(() => parsePgSql({ sql: 'SELECT * FROM t FOR UPDATE' }), /UPDATE/);
assert.throws(() => parsePgSql({ sql: '' }), /trống/);
assert.throws(() => parsePgSql({}), /Thiếu "sql"/);
assert.equal(pgIdent('we"ird'), '"we""ird"');
const pgQ = buildPgQuestion('đơn chưa thanh toán', {
  db: 'shop', schema: 'public', table: 'orders', columns: [{ name: 'id', dataType: 'bigint', pk: true }, { name: 'status', dataType: 'text', nullable: false }],
  otherTables: ['public.users'], samples: '', current: 'SELECT * FROM "public"."orders" LIMIT 50',
});
assert.match(pgQ, /id: bigint \(khoá chính\)/);
assert.match(pgQ, /status: text NOT NULL/);
assert.match(pgQ, /public\.users/);
assert.doesNotMatch(pgQ, /Câu SQL đang có trong ô/, 'câu SELECT * mặc định coi như ô trống');

// ── khối hành động ES / PG ──
const esAct = parseAction('<hanh_dong>{"type":"es_query","conn":"es-prod","index":"logs-*","body":{"query":{"term":{"level":"error"}},"size":20}}</hanh_dong>');
assert.ok(esAct && esAct.type === 'es_query' && esAct.index === 'logs-*');
assert.equal(JSON.parse(parseEsBody(esAct.query).body).size, 20);
const pgAct = parseAction('<hanh_dong>{"type":"pg_query","conn":"pg-1","db":"shop","table":"public.orders","sql":"SELECT count(*) FROM \\"public\\".\\"orders\\""}</hanh_dong>');
assert.ok(pgAct && pgAct.type === 'pg_query' && pgAct.table === 'public.orders');
assert.equal(parsePgSql(pgAct.query).sql, 'SELECT count(*) FROM "public"."orders"');
assert.deepEqual(parseAction('<hanh_dong>{"type":"pg_schema","conn":"pg-1"}</hanh_dong>'), { type: 'pg_schema', conn: 'pg-1' });
assert.deepEqual(parseAction('<hanh_dong>{"type":"es_schema","conn":"es","index":"users"}</hanh_dong>'), { type: 'es_schema', conn: 'es', index: 'users' });

// ── Redis (lib/queryAi.ts) ──
assert.deepEqual(parseRedisPattern({ pattern: ' session:acme:* ', db: 3, note: 'n' }), { pattern: 'session:acme:*', exact: false, db: 3, note: 'n' });
assert.equal(parseRedisPattern({ pattern: 'config:app' }).exact, true, 'không wildcard → tra đúng key');
assert.equal(parseRedisPattern({ pattern: 'a\\*b' }).exact, true, 'dấu sao đã escape không phải wildcard');
assert.equal(parseRedisPattern({ pattern: 'x:*', db: 99 }).db, null, 'db ngoài 0–15 bị bỏ');
assert.equal(parseRedisPattern({ pattern: 'x:*' }).db, null);
assert.throws(() => parseRedisPattern({ pattern: 'KEYS *' }), /không phải lệnh/);
assert.throws(() => parseRedisPattern({ pattern: 'a\nb' }), /ký tự điều khiển/);
assert.throws(() => parseRedisPattern({ pattern: '  ' }), /trống/);
assert.throws(() => parseRedisPattern({}), /Thiếu "pattern"/);
const tenants = ['acme', 'globex', 'initech', 'umbrella', 'hooli', 'stark', 'wayne', 'wonka'];
const shapes = redisKeyShapes([
  ...tenants.map((t, i) => ({ key: `session:${t}:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b${i}`, type: 'string', ttl: 60 })),
  { key: 'user:12345:profile', type: 'hash', ttl: -1 },
  { key: 'user:67890:profile', type: 'hash', ttl: -1 },
  { key: 'user:67890:settings', type: 'hash', ttl: -1 },
  { key: 'config:app', type: 'string', ttl: -1 },
  { key: 'otp:someone@example.com', type: 'string', ttl: 30 },
]);
const byShape = Object.fromEntries(shapes.map((x) => [x.shape, x]));
assert.equal(byShape['session:*:*']?.count, 8, 'token dài → *, và 8 tên tenant khác nhau cũng gộp thành *');
assert.equal(byShape['session:*:*']?.ttl, true);
assert.equal(byShape['user:*:profile']?.count, 2, 'id số → *, đoạn chữ ít giá trị giữ nguyên');
assert.ok(byShape['user:*:settings'] && byShape['config:app'] && byShape['otp:*']);
const shapeText = redisShapesText(shapes, 14, false);
assert.doesNotMatch(shapeText, /acme|9f86d0|12345|someone@/, 'mặc định không lộ tên key thật');
assert.match(shapeText, /session:\*:\* — string, có TTL, ×8/);
assert.match(redisShapesText(shapes, 14, true), /vd: session:acme:/, 'bật giá trị mẫu → kèm một tên key thật');
assert.match(redisShapesText([], 0, false), /đừng bịa/);
assert.match(buildRedisQuestion('session của acme', { db: 2, cluster: false, shapes: shapeText, current: '*' }), /Đang xem DB 2/);
assert.deepEqual(parseAction('<hanh_dong>{"type":"redis_schema","conn":"redis-1","db":2}</hanh_dong>'), { type: 'redis_schema', conn: 'redis-1', db: 2 });
const rAct = parseAction('<hanh_dong>{"type":"redis_query","conn":"redis-1","pattern":"session:acme:*","db":2}</hanh_dong>');
assert.ok(rAct && rAct.type === 'redis_query' && rAct.conn === 'redis-1');
assert.deepEqual(parseRedisPattern(rAct.query), { pattern: 'session:acme:*', exact: false, db: 2, note: '' });

// ── hộp thoại chat: quy tắc hội thoại có trong mọi câu hỏi, lịch sử gửi lại cho model ──
for (const text of [q, esQ, pgQ, buildRedisQuestion('x', { db: 0, cluster: true, shapes: '', current: '*' })]) {
  assert.match(text, /hoi_thoai_truoc/, 'câu hỏi phải nói cách nối tiếp hội thoại');
  assert.match(text, /"reply"/, 'và cho phép hỏi lại');
}
assert.match(aiQueryCode(f), /^\/\/ Find — filter\n\{[\s\S]*\/\/ sort\n\{"createdAt":-1\}\n\/\/ limit\n200$/);
assert.match(aiQueryCode(a), /^\/\/ Aggregate — pipeline\n\[/);
const turns = convTurns([
  { id: '1', role: 'user', text: 'tenant đang hoạt động' },
  { id: '2', role: 'assistant', kind: 'query', code: '{"status":"active"}', note: 'giả định status', payload: {} },
  { id: '3', role: 'assistant', kind: 'text', text: 'Bạn muốn lọc theo field nào?' },
]);
assert.deepEqual(turns, [
  { role: 'user', content: 'tenant đang hoạt động' },
  { role: 'assistant', content: '{"status":"active"}\n(giả định status)' },
  { role: 'assistant', content: 'Bạn muốn lọc theo field nào?' },
]);
assert.equal(convTurns(Array.from({ length: 30 }, (_, i) => ({ id: String(i), role: 'user' as const, text: String(i) }))).length, 12, 'chỉ gửi lại 12 lượt gần nhất');

console.log('check-mongo-ai: OK');
