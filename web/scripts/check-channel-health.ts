// scripts/check-channel-health.ts — sức khoẻ kênh gửi + kênh dự phòng (lib/automation/channelHealth.ts).
//
//   npm run check:channel-health
//
// Luật cần giữ: chỉ lần gửi THẬT (ok/error) mới tính; lỗi liên tiếp ≥ N → hỏng đúng MỘT lần; gửi được → sống lại
// đúng một lần; rule chỉ cần dự phòng khi MỌI hành động gửi được thử của nó đều lỗi; nhãn kênh không lộ query/token.

import {
  channelNoticeText,
  channelOf,
  recordChannelResult,
  rulesNeedingFallback,
  withNoticeText,
  type ChannelHealth,
} from '../lib/automation/channelHealth';
import { normalizeConfig } from '../lib/automation/normalize';
import type { ActionOutcome, ActionPlan, AutomationAction } from '../lib/automation/types';

let failures = 0;
const check = (cond: boolean, m: string): void => {
  if (cond) console.log(`✓ ${m}`);
  else {
    failures += 1;
    console.error(`✗ ${m}`);
  }
};

const tg: AutomationAction = { type: 'telegram', chatId: '-100123', text: 'x' };
const hook: AutomationAction = { type: 'webhook', url: 'https://user:pw@hooks.example.com/alert?token=SECRET', method: 'POST' };
const notify: AutomationAction = { type: 'notify', level: 'info' };

// ── Định danh kênh ──
{
  check(channelOf(tg)?.label === 'Telegram → -100123', 'Telegram: nhãn theo chat id');
  const h = channelOf(hook);
  check(!!h && !h.label.includes('SECRET') && !h.label.includes('pw') && h.label === 'Webhook POST hooks.example.com/alert', `Webhook: nhãn bỏ query + mật khẩu ("${h?.label}")`);
  check(channelOf(notify) === null, 'notify không phải kênh gửi ra ngoài');
  check(channelOf({ type: 'telegram', tokenSource: 'inline', botToken: '777:AAA', chatId: '1' })!.key.includes('bot:777') && !channelOf({ type: 'telegram', tokenSource: 'inline', botToken: '777:AAA', chatId: '1' })!.key.includes('AAA'), 'khoá kênh Telegram inline chỉ giữ id bot, không giữ token');
}

// ── Chuyển trạng thái ──
{
  const map = new Map<string, ChannelHealth>();
  const ch = channelOf(tg)!;
  const t = Date.UTC(2026, 11, 15);
  check(recordChannelResult(map, ch, 'telegram', { ok: false, error: 'HTTP 401' }, 3, t) === null, 'lỗi lần 1 → chưa hỏng');
  check(recordChannelResult(map, ch, 'telegram', { ok: false, error: 'HTTP 401' }, 3, t + 1) === null, 'lỗi lần 2 → chưa hỏng');
  check(recordChannelResult(map, ch, 'telegram', { ok: false, error: 'HTTP 401' }, 3, t + 2) === 'down', 'lỗi lần 3 → HỎNG (báo một lần)');
  check(recordChannelResult(map, ch, 'telegram', { ok: false, error: 'HTTP 401' }, 3, t + 3) === null, 'lỗi tiếp → không báo lại');
  const h = map.get(ch.key)!;
  check(h.down && h.streak === 4 && h.downSince === t + 2 && h.lastError === 'HTTP 401', 'giữ số lỗi liên tiếp, lúc hỏng, lỗi gần nhất');
  check(recordChannelResult(map, ch, 'telegram', { ok: true }, 3, t + 4) === 'up', 'gửi được → báo hoạt động lại');
  check(!h.down && h.streak === 0 && h.lastOkAt === t + 4, 'sống lại: xoá đếm lỗi');
  check(recordChannelResult(map, ch, 'telegram', { ok: true }, 3, t + 5) === null, 'gửi được tiếp → không báo');
  check(channelNoticeText('down', { ...h, streak: 3, lastError: 'HTTP 401' }).includes('HỎNG'), 'tin báo hỏng nêu rõ HỎNG');
}

// ── Rule nào cần kênh dự phòng ──
{
  const plan = (ruleId: string, action: AutomationAction, dryRun = false): ActionPlan => ({ ruleId, ruleName: ruleId, dryRun, action });
  const out = (status: ActionOutcome['status']): ActionOutcome => ({ ruleId: '', ruleName: '', type: 'telegram', status });
  const plans = [plan('a', tg), plan('a', hook), plan('b', tg), plan('b', hook), plan('c', notify), plan('d', tg, true), plan('e', tg)];
  const outs = [out('error'), out('error'), out('error'), out('ok'), out('ok'), out('dry-run'), out('skipped')];
  const need = rulesNeedingFallback(plans, outs);
  check(need.length === 1 && need[0] === 'a', `chỉ rule có MỌI hành động gửi lỗi cần dự phòng (được: ${JSON.stringify(need)})`);
}

// ── Tin báo qua kênh dự phòng ──
{
  const h: ChannelHealth = { key: 'k', label: 'Zalo API → nhóm trực', type: 'zaloApiSend', streak: 3, lastError: 'mất phiên {{x}}', lastFailAt: 1, lastOkAt: null, down: true, downSince: 1 };
  const t = withNoticeText(tg, channelNoticeText('down', h), 'channel.down', h);
  check(t.type === 'telegram' && !!t.text && !t.text.includes('{{') && t.parseMode === 'none', 'Telegram: tin báo chữ thường, bỏ {{ }} từ lỗi bên ngoài');
  const w = withNoticeText(hook, 'x', 'channel.down', h);
  const body = w.type === 'webhook' ? JSON.parse(w.bodyTemplate ?? '{}') : {};
  check(body.alertType === 'channel.down' && body.state === 'firing' && body.channel?.label === h.label, 'Webhook: payload JSON có alertType/state/channel');
}

// ── Cấu hình ──
{
  const c = normalizeConfig({ channelDownAfter: 99, fallbackAction: { type: 'notify', level: 'info' } });
  check(c.channelDownAfter === 20 && c.fallbackAction === undefined, 'normalize: trần 20 lần; notify không làm được kênh dự phòng');
  const d = normalizeConfig({ fallbackAction: { type: 'telegram', chatId: '5' } });
  check(d.channelDownAfter === 3 && d.fallbackAction?.type === 'telegram', 'normalize: mặc định 3 lần; giữ kênh dự phòng Telegram');
}

if (failures) {
  console.error(`\n${failures} kiểm tra thất bại`);
  process.exit(1);
}
console.log('\nTất cả kiểm tra đều đạt');
