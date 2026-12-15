// scripts/check-checks.ts — lõi Lịch kiểm tra (lib/automation/checks.ts, checkQuery.ts, checkState.ts, sources/checks.ts).
//
//   npm run check:checks
//
// Giữ: thay biến MỘT lượt (dữ liệu đọc được chứa "{{…}}" không kéo thêm biến, không phá chuỗi/literal); luật khớp đầu
// tiên + "ngược lại"; validateRules bắt luật không bao giờ tới; type phân tích; lịch / cửa sổ; máy trạng thái event /
// state (check, key) / lỗi liên tiếp; sự kiện Automation mang watchId chk:, mã sự cố và đủ khoá của sự kiện watch.

import { DEFAULT_CHECK, computeWindow, evaluate, evaluateRules, ipAllowed, nextRunAfter, validateCheck, validateRules, type Check, type CheckRule } from '../lib/automation/checks';
import { chainVars, sqlLiteral, substituteJson, substituteSql, windowVars } from '../lib/automation/checkQuery';
import { applyOutcome, blankRuntime } from '../lib/automation/checkState';
import { normalizeCheck } from '../lib/automation/normalize';
import { checkEvent } from '../lib/automation/sources/checks';

let failures = 0;
const check = (cond: boolean, m: string): void => {
  if (cond) console.log(`✓ ${m}`);
  else {
    failures += 1;
    console.error(`✗ ${m}`);
  }
};
const throws = (fn: () => unknown): boolean => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

// ── 1. Thay biến ──
{
  const vars = { ...windowVars({ from: 0, to: 60_000 }), 'param.min': 3, 'src.ip': ['1.1.1.1', '{{window.to}}'] };
  check(substituteJson('{"gte":"{{window.from}}"}', vars) === '{"gte":"1970-01-01T00:00:00.000Z"}', 'JSON: "{{x}}" đứng nguyên → giá trị JSON');
  check(substituteJson('{"terms":{"ip":{{src.ip}}}}', vars) === '{"terms":{"ip":["1.1.1.1","{{window.to}}"]}}', 'JSON: dữ liệu chứa "{{window.to}}" KHÔNG bị thay lần hai');
  check(substituteJson('{"q":"ip là {{src.ip}} nhé"}', vars) === '{"q":"ip là 1.1.1.1 nhé"}', 'JSON: trong chuỗi dài → chèn chữ đã thoát');
  const evil = { 'src.v': ['a"}, "x": {"$where": "1"'] } as Record<string, (string | number | boolean | null)[]>;
  check(JSON.parse(substituteJson('{"q":"{{src.v}}"}', evil)).q === 'a"}, "x": {"$where": "1"', 'JSON: dấu nháy trong dữ liệu không phá ranh giới chuỗi');
  check(substituteSql("WHERE ip IN ({{src.ip}}) AND n >= {{param.min}}", vars) === "WHERE ip IN ('1.1.1.1', '{{window.to}}') AND n >= 3", 'SQL: mảng → danh sách literal, không quét lại');
  check(substituteSql("WHERE a = '{{src.v}}'", { 'src.v': ["x' OR '1'='1"] }) === "WHERE a = 'x'' OR ''1''=''1'", 'SQL: nháy đơn trong dữ liệu được nhân đôi');
  check(sqlLiteral(null) === 'NULL' && substituteSql('IN ({{src.e}})', { 'src.e': [] }) === 'IN (NULL)', 'SQL: mảng rỗng → NULL');
  check(throws(() => substituteSql('{{nope.x}}', vars)), 'biến chưa có → lỗi rõ ràng (không thay thành rỗng)');
  const cv = chainVars('logs', [{ ip: 'a' }, { ip: 'a' }, { ip: 'b' }], 'x {{logs.ip}}');
  check(JSON.stringify(cv['logs.ip']) === '["a","b"]', 'biến nguồn trước: giá trị khác nhau');
}

// ── 2. Luật ──
{
  const rules: CheckRule[] = [
    { id: 'a', when: { field: 'allowed', op: 'is_true' }, then: { action: 'ignore' } },
    { id: 'b', when: { field: 'tenants', op: 'gte', right: { value: 3 } }, then: { action: 'event', severity: 'critical', title: 'IP {{ip}}' } },
    { id: 'c', when: { field: 'tenants', op: 'gte', right: { param: 'min' } }, then: { action: 'event', severity: 'warning', title: 'IP {{ip}}' } },
  ];
  const other = { action: 'ignore' as const };
  check(evaluateRules(rules, other, { allowed: true, tenants: 9 }).rule === 0, 'khớp đầu tiên: ngoại lệ đứng trên chặn mọi luật sau');
  check(evaluateRules(rules, other, { tenants: 5 }).rule === 1, 'luật 2 khớp');
  check(evaluateRules(rules, other, { tenants: 2 }, { min: 2 }).rule === 2, 'vế phải lấy từ tham số');
  check(evaluateRules(rules, other, { tenants: 1 }, { min: 2 }).rule === -1, 'không luật nào → "ngược lại"');
  const dead = validateRules([{ id: 'x', when: { all: [] }, then: { action: 'ignore' } }, rules[1]], other);
  check(dead.some((e) => e.includes('không bao giờ được xét')), 'validateRules: luật sau luật bắt-tất-cả bị báo');
  check(validateRules([{ id: 'x', when: { field: 'a', op: 'gt' }, then: { action: 'event', severity: 'warning', title: '' } }], other).length >= 2, 'validateRules: thiếu vế phải + tiêu đề rỗng');
  check(ipAllowed('10.1.2.3', ['10.0.0.0/8']) && ipAllowed('192.168.1.5', ['192.168.']) && !ipAllowed('8.8.8.8', ['10.0.0.0/8']), 'ipAllowed: CIDR + tiền tố');
}

// ── 3. Type phân tích + evaluate ──
const base: Check = { ...DEFAULT_CHECK, id: 'c1', name: 'IP nhiều tenant', sources: [{ name: 'logs', kind: 'es', connectionId: 'es1', index: 'login-*', esMode: 'hits', query: '{}' }] };
{
  const c: Check = {
    ...base,
    type: 'login.ip-multi-tenant',
    params: { ipField: 'ip', tenantField: 't', minTenants: 2, allowIps: ['10.0.0.0/8'] },
    rules: [
      { id: 'a', when: { field: 'allowed', op: 'is_true' }, then: { action: 'ignore' } },
      { id: 'b', when: { field: 'tenants', op: 'gte', right: { param: 'minTenants' } }, then: { action: 'event', severity: 'warning', title: 'IP {{ip}}: {{tenantList}}' } },
    ],
  };
  const rows = [
    { ip: '1.1.1.1', t: 'A' }, { ip: '1.1.1.1', t: 'B' }, { ip: '1.1.1.1', t: 'B' },
    { ip: '10.0.0.9', t: 'A' }, { ip: '10.0.0.9', t: 'C' },
    { ip: '2.2.2.2', t: 'A' },
  ];
  const ev = evaluate(c, { logs: rows }, { from: 0, to: 1 });
  check(ev.factCount === 2 && ev.events.length === 1, 'IP nhiều tenant: 2 dữ kiện, 1 sự kiện (IP nội bộ bị luật bỏ)');
  check(ev.events[0]?.title === 'IP 1.1.1.1: A, B', 'tiêu đề thay {{field}}, mảng nối bằng ", "');
  check(validateCheck(c).length === 0, 'validateCheck: cấu hình hợp lệ');
  check(validateCheck({ ...c, sources: [] }).some((e) => e.includes('nguồn')), 'validateCheck: thiếu nguồn');
  const g = evaluate({ ...base, type: 'group-count', params: { groupBy: 'ip', distinctField: 't' }, rules: [], otherwise: { action: 'event', severity: 'info', title: '{{key}}={{distinct}}' } }, { logs: rows }, { from: 0, to: 1 });
  check(g.events.map((e) => e.title).sort().join('|') === '1.1.1.1=2|10.0.0.9=2|2.2.2.2=1', 'group-count + "ngược lại" phát sự kiện');
}

// ── 4. Lịch + cửa sổ ──
{
  const at = new Date(2026, 11, 15, 9, 30).getTime(); // thứ Ba
  const n = new Date(nextRunAfter({ kind: 'daily', at: '08:00', days: [1, 2, 3, 4, 5] }, at));
  check(n.getDate() === 16 && n.getHours() === 8 && n.getMinutes() === 0, 'daily 08:00 T2–T6: sau 9:30 thứ Ba → 8:00 thứ Tư');
  const s = new Date(nextRunAfter({ kind: 'daily', at: '08:00', days: [1] }, new Date(2026, 11, 18, 9).getTime())); // thứ Sáu → thứ Hai
  check(s.getDay() === 1 && s.getDate() === 21, 'daily chỉ T2: từ thứ Sáu nhảy sang thứ Hai');
  check(nextRunAfter({ kind: 'every', everySec: 10 }, 0) === 60_000, 'every: không dưới 60 giây');
  const w1 = computeWindow(base, null, 10_000_000);
  check(w1.to === 10_000_000 - 60_000 && w1.from === w1.to - 3600_000, 'since-last lần đầu: lùi lagSec, quét một chu kỳ');
  const w2 = computeWindow(base, 5_000_000, 10_000_000);
  check(w2.from === 5_000_000, 'since-last: nối tiếp mốc lần trước (không hở, không chồng)');
  const w3 = computeWindow({ ...base, window: { ...base.window, maxCatchupSec: 600 } }, 0, 10_000_000);
  check(w3.to - w3.from === 600_000, 'lỡ nhịp lâu: chạy bù tối đa maxCatchupSec');
}

// ── 5. Máy trạng thái ──
const evOf = (keys: string[], sev: 'warning' | 'critical' = 'warning') => ({
  ok: true as const,
  ev: { facts: keys.map((k) => ({ key: k, fact: {}, rule: 0, action: 'event' as const })), factFields: [], factCount: keys.length, events: keys.map((k) => ({ key: k, severity: sev, title: `t ${k}`, rule: 0, fact: {} })) },
});
{
  const c: Check = { ...base, mode: 'event', dedupSec: 3600 };
  const rt = blankRuntime();
  const r1 = applyOutcome(c, rt, evOf(['a', 'b']), 0);
  check(r1.emits.length === 1 && r1.emits[0].kind === 'breach' && r1.emits[0].total === 2, 'event: 2 key mới → 1 sự kiện liệt kê 2');
  const r2 = applyOutcome(c, rt, evOf(['a', 'c']), 60_000);
  check(r2.kept.length === 1 && r2.kept[0].key === 'c', 'event: key đã báo trong dedupSec bị bỏ');
  const r3 = applyOutcome(c, rt, evOf(['a']), 3_700_000);
  check(r3.kept.length === 1, 'event: hết dedupSec → báo lại');
}
{
  const c: Check = { ...base, mode: 'state', groupBy: 'check', recoverRuns: 2 };
  const rt = blankRuntime();
  const a = applyOutcome(c, rt, evOf(['x']), 1000);
  const b = applyOutcome(c, rt, evOf(['x', 'y'], 'critical'), 2000);
  check(a.emits[0]?.kind === 'breach' && b.emits[0]?.kind === 'breach' && (b.emits[0] as { since: number }).since === 1000, 'state/check: còn vi phạm vẫn phát, cùng mốc bắt đầu (một sự cố)');
  const c1 = applyOutcome(c, rt, evOf([]), 3000);
  check(c1.emits.length === 0, 'state/check: một lần sạch chưa đủ recoverRuns=2');
  const c2 = applyOutcome(c, rt, evOf([]), 61_000);
  check(c2.emits[0]?.kind === 'recovered' && (c2.emits[0] as { downSec: number }).downSec === 60, 'state/check: đủ 2 lần sạch → hồi phục, thời lượng 60s');
}
{
  const c: Check = { ...base, mode: 'state', groupBy: 'key', recoverRuns: 1 };
  const rt = blankRuntime();
  applyOutcome(c, rt, evOf(['x', 'y']), 0);
  const r = applyOutcome(c, rt, evOf(['y']), 10_000);
  check(r.emits.filter((e) => e.kind === 'breach').length === 1 && r.emits.some((e) => e.kind === 'recovered' && e.key === 'x'), 'state/key: x hồi phục riêng, y vẫn vi phạm');
}
{
  const c: Check = { ...base, failAlertAfter: 2 };
  const rt = blankRuntime();
  const e1 = applyOutcome(c, rt, { ok: false, error: 'mất kết nối' }, 0);
  const e2 = applyOutcome(c, rt, { ok: false, error: 'mất kết nối' }, 1000);
  const e3 = applyOutcome(c, rt, { ok: false, error: 'mất kết nối' }, 2000);
  check(!e1.emits.length && e2.emits[0]?.kind === 'error' && !e3.emits.length, 'lỗi 2 lần liên tiếp → báo MỘT lần cho cả đợt');
  const ok = applyOutcome(c, rt, evOf([]), 5000);
  check(ok.emits[0]?.kind === 'errorBack' && rt.failStreak === 0, 'chạy lại được → báo đã chạy lại, xoá chuỗi lỗi');
}

// ── 6. Sự kiện Automation ──
{
  const ev = checkEvent(base, { kind: 'breach', severity: 'critical', events: [{ key: 'k', severity: 'critical', title: 'IP 1.1.1.1', rule: 0, fact: {} }], total: 1, since: 1000 }, 2000, { connectionLabel: 'es-prod', window: { from: 0, to: 1000 } });
  const f = ev.fields;
  check(ev.type === 'infra.metric' && f.watchId === 'chk:c1' && f.checkId === 'c1' && f.severity === 'critical', 'breach → infra.metric, watchId chk:<id>, mức độ theo luật');
  check(f.incidentId === 'chk:c1:1000', 'mã sự cố = Check + lúc bắt đầu vi phạm');
  for (const k of ['stack', 'metric', 'value', 'threshold', 'op', 'watch', 'severityLabel', 'alertType', 'description', 'startupNoise']) {
    if (!(k in f)) check(false, `thiếu khoá ${k} của sự kiện watch`);
  }
  check(true, 'đủ khoá chung với sự kiện watch (template watch dùng lại được)');
  const err = checkEvent(base, { kind: 'error', error: 'x', failStreak: 3, since: 5 }, 6, { connectionLabel: '', window: { from: 0, to: 1 } });
  check(err.fields.incidentId === 'chk:c1:error:5' && err.fields.alertType === 'check.error', 'lỗi chạy: mã sự cố riêng, alertType check.error');
}

// ── 7. normalize ──
{
  const n = normalizeCheck({ name: 'x', type: 'không-có', schedule: { kind: 'every', everySec: 5 }, sources: [{ kind: 'mongo', name: 's', db: 'd', coll: 'c' }], params: { foo: 1 } });
  check(n?.type === DEFAULT_CHECK.type && n.schedule.everySec === 60 && n.sources[0].mongoOp === 'find', 'normalize: type lạ → mặc định, lịch kẹp ≥60s, mongo mặc định find');
}

if (failures) {
  console.error(`\n${failures} kiểm tra thất bại`);
  process.exit(1);
}
console.log('\nTất cả kiểm tra đều đạt');
