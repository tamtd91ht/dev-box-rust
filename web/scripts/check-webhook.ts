// scripts/check-webhook.ts — kiểm lõi Gửi webhook: map biến, chia batch, thử lại, tạm dừng, chống gửi nhầm đích.
//
// VÌ SAO CÓ FILE NÀY: sai ở đây là gửi SAI DỮ LIỆU sang hệ thống của khách, không gọi lại được.
//   npx tsx scripts/check-webhook.ts

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { emptyConfig, normalizeConfig, type HookConfig, type HookOptions } from '../lib/webhookConfigs';
import { buildRequest, compileConfig, planRun, refsOf, resultsCsv, testKey, rowIdentity, runPlan, RunControl, sendViaProxy, type HookEnv, type HookRequest, type HookResult, type SendReply } from '../lib/webhookRun';
import { runCellFnJob } from '../lib/cellFnCore';
import { openTag } from '../components/export/webhook/VarInput';
import { POST } from '../app/api/http/route';

let failures = 0;
const eq = (name: string, got: unknown, want: unknown): void => {
  if (JSON.stringify(got) === JSON.stringify(want)) console.log(`✓ ${name}`);
  else { failures += 1; console.error(`✗ ${name}\n    kỳ vọng ${JSON.stringify(want)}\n    nhận về ${JSON.stringify(got)}`); }
};
const throws = (name: string, f: () => unknown, re: RegExp): void => {
  try { f(); failures += 1; console.error(`✗ ${name}: không ném lỗi`); }
  catch (e) { eq(name, re.test((e as Error).message) || (e as Error).message, true); }
};

type Row = Record<string, unknown>;
type Patch = Partial<Omit<HookConfig, 'options'>> & { options?: Partial<HookOptions> };
const cfgOf = (p: Patch): HookConfig => {
  const d = emptyConfig();
  return { ...d, url: 'https://a.com/hook', ...p, options: { ...d.options, sleepMs: 0, retryDelayMs: 0, ...p.options } };
};
const envOf = (p: Patch, rows: Row[]): HookEnv => {
  const c = compileConfig(cfgOf(p));
  const { exprs } = refsOf(c, ['t']);
  const r = runCellFnJob({ cols: exprs.map((code, id) => ({ id, label: code, code, onEmpty: true, values: rows.map(() => null) })), rows, aliases: ['t'], perRow: true });
  if (!r.ok) throw new Error(r.error);
  return { c, rows, exprs: new Map(r.out.map((o) => [exprs[o.id], o.values])) };
};
const row: Row = {
  _id: { $oid: '65f000000000000000000001' }, phone_number: '0912', name: 'Nguyễn "A"\nB', age: 7, ok: false, tags: ['x', 'y'],
  created_at: { $date: '2026-12-01T00:00:00Z' }, profile: { at: { $date: '2026-12-01T00:00:00Z' } }, items: [{ sku: 'a' }, { sku: 'b' }],
  '~t': [{ name: 'VIHAT', url: 'https://t.vn/cb?x=1' }],
};
const body = (json: string) => buildRequest(envOf({ json }, [row]), [0]).body;

async function main(): Promise<void> {
  // ── Biến trong body JSON ──
  eq('không nháy: giữ kiểu gốc', JSON.parse(body('{"p": {{phone_number}}, "a": {{age}}, "o": {{ok}}, "t": {{tags}}, "z": {{nope}}}')), { p: '0912', a: 7, o: false, t: ['x', 'y'], z: null });
  eq('trong nháy: luôn chuỗi + escape', JSON.parse(body('{"n": "Anh {{name}}!", "a": "{{age}}", "z": "{{nope}}"}')), { n: 'Anh Nguyễn "A"\nB!', a: '7', z: '' });
  eq('ObjectId / phép nối / list object', JSON.parse(body('{"id": {{_id}}, "t": {{~t.name}}, "s": {{items.sku}}}')), { id: '65f000000000000000000001', t: 'VIHAT', s: ['a', 'b'] });
  eq('bộ lọc', JSON.parse(body('[{{created_at | iso}}, {{created_at | epoch}}, "{{created_at | date "yyyy-MM-dd HH:mm" "Asia/Ho_Chi_Minh"}}", {{nope | default 0}}, {{age | string}}, {{tags | first}}, {{phone_number | replace "09" "+849" }}]')),
    ['2026-12-01T00:00:00.000Z', 1796083200, '2026-12-01 07:00', 0, '7', 'x', '+84912']);
  eq('biểu thức', JSON.parse(body('[{{= phone_number.replace("09", "849") + "|" + ~t.name }}, {{= age > 5 ? "lớn" : "nhỏ" }}]')), ['84912|VIHAT', 'lớn']);
  const whole = JSON.parse(body('{{$row}}')) as Row;
  eq('$row: bỏ vỏ EJSON mọi tầng, không kèm phần nối', [whole._id, whole.profile, '~t' in whole], ['65f000000000000000000001', { at: 1796083200000 }, false]);
  throws('JSON hỏng thì báo', () => body('{"a": {{age}},}'), /JSON hợp lệ/);
  throws('bộ lọc lạ', () => body('{{age | foo}}'), /foo/);
  throws('thiếu }}', () => body('{"a": {{age}'), /đóng/);
  throws('number trên chữ', () => body('{"a": {{name | number}}}'), /không phải số/);

  // ── URL · params · header ──
  const r1 = buildRequest(envOf({
    url: '{{~t.url}}', params: [{ key: 'q', value: '{{name}}' }, { key: 'off', value: '1', on: false }],
    headers: [{ key: 'X-Id', value: '{{_id}}' }, { key: 'X-Sign', value: '{{$body | hmac "k"}}' }], json: '{"a":1}',
  }, [row]), [0]);
  eq('URL lấy từ dữ liệu không bị encode, param thì có', r1.url, `https://t.vn/cb?x=1&q=${encodeURIComponent('Nguyễn "A"\nB')}`);
  eq('Content-Type tự đặt', r1.headers[0], { key: 'Content-Type', value: 'application/json' });
  eq('ký HMAC trên đúng body', r1.headers[2].value, (await import('node:crypto')).createHmac('sha256', 'k').update('{"a":1}').digest('hex'));
  eq('biến trong path được encode', buildRequest(envOf({ url: 'https://a.com/u/{{x}}/z', bodyType: 'none' }, [{ x: 'a/b?c' }]), [0]).url, 'https://a.com/u/a%2Fb%3Fc/z');
  throws('header có dấu bị chặn', () => buildRequest(envOf({ headers: [{ key: 'X', value: 'Nguyễn' }] }, [row]), [0]), /Header "X"/);
  eq('bảng field: lồng nhau, giữ kiểu', JSON.parse(buildRequest(envOf({ bodyType: 'fields', fields: [{ key: 'u.phone', value: '{{phone_number}}' }, { key: 'u.age', value: '{{age}}' }, { key: 'src', value: 'x-{{age}}' }] }, [row]), [0]).body), { u: { phone: '0912', age: 7 }, src: 'x-7' });
  eq('form', buildRequest(envOf({ bodyType: 'form', form: [{ key: 'p', value: '{{phone_number}} &' }] }, [row]), [0]).body, 'p=0912+%26');

  // ── Field cần tải ──
  const refs = refsOf(compileConfig(cfgOf({ url: 'https://a.com/{{a.b}}', json: '{"x": {{~t.k.z}}, "y": {{= c.d + ~t.q }}}' })), ['t']);
  eq('field cần tải', [refs.paths.filter((p) => !p.startsWith('~')).sort(), refs.joins.t?.sort(), refs.all], [['a.b', 'c.d'], ['k', 'q'], false]);

  // ── Kế hoạch ──
  const rows: Row[] = Array.from({ length: 5 }, (_x, i) => ({ _id: i, k: i === 3 ? 0 : i, u: i % 2 ? 'https://b.vn/h' : 'https://a.vn/h', v: i === 4 ? undefined : i }));
  const p1 = await planRun(envOf({ json: '{"v": {{v}}}', options: { batchSize: 2 } }, rows));
  eq('chia batch', [p1.rows, p1.requests, p1.batches.map((b) => b.length), p1.missing], [5, 5, [2, 2, 1], { v: 1 }]);
  const p2 = await planRun(envOf({ json: '{"v": {{v}}}', options: { onMissing: 'skip', dedupe: '{{k}}', limit: 3 } }, rows));
  eq('bỏ dòng thiếu + trùng khoá + giới hạn', [p2.rows, p2.skipped.map((s) => s.row)], [3, []]);
  const p3 = await planRun(envOf({ json: '{"v": {{v}}}', options: { onMissing: 'skip', dedupe: '{{k}}' } }, rows));
  eq('dòng bị bỏ có lý do', p3.skipped.map((s) => s.row), [3, 4]);
  eq('URL trống thì luôn bỏ', (await planRun(envOf({ url: '{{nope}}' }, rows))).rows, 0);
  const gEnv = envOf({ url: '{{u}}', json: '{"v": {{k}}}', group: true, wrapper: '{"n": {{$count}}, "d": {{$items}}}', headers: [{ key: 'X-R', value: '{{$uuid}}' }], options: { batchSize: 10 } }, rows);
  const p4 = await planRun(gEnv);
  eq('gộp: khác URL thì tách request', p4.batches[0].map((u) => u.rows), [[0, 2, 4], [1, 3]]);
  const g = buildRequest(gEnv, [1, 3]);
  eq('gộp: body', [g.url, JSON.parse(g.body)], ['https://b.vn/h', { n: 2, d: [{ v: 1 }, { v: 0 }] }]);
  throws('gộp phải có $items', () => compileConfig(cfgOf({ json: '{}', group: true, wrapper: '{}' })), /items/);

  // ── Chạy ──
  const reply = (status: number, b = ''): SendReply => ({ kind: 'response', status, body: b, headers: {}, timeMs: 1 });
  const go = async (env: HookEnv, send: (r: HookRequest, n: number) => SendReply, ctl = new RunControl(), onResult?: (r: HookResult) => void) => {
    const out: HookResult[] = [];
    let n = 0;
    await runPlan(env, await planRun(env), { send: async (r) => send(r, ++n), control: ctl, onResult: (r) => { out.push(r); onResult?.(r); } });
    return { out, calls: n };
  };
  const simple = (options: Partial<HookOptions>) => envOf({ json: '{"v": {{k}}}', options }, rows);
  const a = await go(simple({ retries: 2 }), (_r, n) => reply(n < 3 ? 503 : 200));
  eq('5xx được thử lại', [a.calls, a.out[0].attempts, a.out.every((r) => r.ok)], [7, 3, true]);
  eq('4xx không thử lại', (await go(simple({ retries: 2, stopAfterFails: 0 }), () => reply(400))).calls, 5);
  eq('3xx là lỗi', (await go(simple({ stopAfterFails: 0 }), () => reply(302))).out[0].ok, false);
  eq('timeout mặc định không thử lại', (await go(simple({ retries: 2, stopAfterFails: 0 }), () => ({ kind: 'timeout', error: 't', timeMs: 1 }))).calls, 5);
  eq('200 nhưng thiếu dấu hiệu thành công', (await go(simple({ okContains: '"ok":true', stopAfterFails: 0 }), () => reply(200, '{"ok":false}'))).out.filter((r) => r.ok).length, 0);
  const ctl = new RunControl();
  let pausedAt = -1;
  const paused = go(simple({ stopAfterFails: 2 }), () => reply(400), ctl, (r) => { if (r.no === 2) setTimeout(() => { pausedAt = ctl.paused ? r.no : -1; ctl.stop(); }, 20); });
  eq('tự dừng sau N lỗi liên tiếp', [(await paused).calls, pausedAt], [2, 2]);
  const t0 = Date.now();
  await go(simple({ batchSize: 2, sleepMs: 60 }), () => reply(200));
  eq('nghỉ giữa batch (2 lần × 60ms)', Date.now() - t0 >= 115, true);
  let flying = 0; let peak = 0;
  const cEnv = simple({ concurrency: 3 });
  await runPlan(cEnv, await planRun(cEnv), { control: new RunControl(), onResult: () => {}, send: async () => { peak = Math.max(peak, ++flying); await new Promise((r) => setTimeout(r, 5)); flying--; return reply(200); } });
  eq('gửi cùng lúc đúng trần', peak, 3);

  // ── Danh tính dòng, nhật ký, cấu hình cũ, gợi ý ──
  eq('tách list: cùng _id vẫn khác dòng', rowIdentity({ _id: 1, items: 'a' }, 'items') === rowIdentity({ _id: 1, items: 'b' }, 'items'), false);
  eq('danh tính không phụ thuộc field tải về', rowIdentity({ _id: 1, a: 1 }, ''), rowIdentity({ _id: 1, '~t': [] }, ''));
  const lEnv = simple({});
  const cf = emptyConfig();
  const sameTest = (p: Partial<typeof cf>) => testKey('t', { ...cf, ...p }) === testKey('t', cf);
  eq('nhắc gửi thử: đổi nhịp gửi không tính, đổi nội dung / đích thì phải thử lại',
    [sameTest({ options: { ...cf.options, batchSize: 99, sleepMs: 5 } }), sameTest({ json: '{"x":1}' }), sameTest({ url: 'http://a' }), sameTest({ options: { ...cf.options, okContains: 'ok' } })],
    [true, false, false, false]);
  eq('CSV có dòng chưa gửi', resultsCsv(lEnv, await planRun(lEnv), []).split('\r\n').filter((l) => l.includes('chua_gui')).length, 5);
  eq('cấu hình hỏng → mặc định', normalizeConfig({ url: 1, options: { batchSize: 'x', retries: 9 } }).options, { ...emptyConfig().options, retries: 9 });
  eq('gợi ý khi gõ {{', openTag('{"a": {{pho', 11), { from: 8, q: 'pho', filter: false });
  eq('gợi ý bộ lọc sau |', openTag('{{a | da', 8), { from: 6, q: 'da', filter: true });
  eq('thẻ đã đóng thì thôi', openTag('{{a}} ', 6), null);

  // ── Trọn luồng: sendViaProxy → route /api/http thật → server nhận tại chỗ ──
  const got: { method?: string; url?: string; type?: string; body: string }[] = [];
  const server = http.createServer((q, s) => {
    let b = '';
    q.on('data', (d) => { b += d; });
    q.on('end', () => {
      if (q.url === '/slow') return void setTimeout(() => s.end('late'), 1500);
      got.push({ method: q.method, url: q.url, type: q.headers['content-type'], body: b });
      if (q.url === '/move') { s.writeHead(302, { location: '/login' }); return s.end(); }
      s.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((u: string | URL | Request, init?: RequestInit) => (u === '/api/http'
    ? POST(new Request('http://x/api/http', init) as never)
    : realFetch(u, init))) as typeof fetch;
  const call = async (p: Patch, timeout = 5) => sendViaProxy(buildRequest(envOf(p, [row]), [0]), timeout);
  const ok = await call({ url: `${origin}/cb/{{phone_number}}`, json: '{"n": {{name}}}' });
  eq('server nhận đúng', [ok.kind, got[0]], ['response', { method: 'POST', url: '/cb/0912', type: 'application/json', body: '{"n": "Nguyễn \\"A\\"\\nB"}' }]);
  await call({ url: `${origin}/f`, bodyType: 'form', form: [{ key: 'p', value: '{{phone_number}}' }] });
  eq('form tới nơi', [got[1].type, got[1].body], ['application/x-www-form-urlencoded', 'p=0912']);
  const mv = await call({ url: `${origin}/move`, json: '{}' });
  eq('không đi theo redirect', [mv.kind === 'response' && mv.status, got.length], [302, 3]);
  eq('hết giờ nhận ra là timeout', (await call({ url: `${origin}/slow`, json: '{}' }, 1)).kind, 'timeout');
  eq('không kết nối được', (await call({ url: 'http://127.0.0.1:1/x', json: '{}' })).kind, 'network');
  globalThis.fetch = realFetch;
  server.closeAllConnections();
  server.close();

  console.log(failures ? `\n${failures} ca hỏng` : '\nTất cả đạt');
  process.exit(failures ? 1 : 0);
}
void main();
