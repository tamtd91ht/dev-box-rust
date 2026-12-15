// Sức khoẻ kênh gửi + kênh dự phòng (port từ vhs-infrastructure-monitor, monitor/channelHealth.ts).
//
// Vấn đề: một hành động gửi lỗi chỉ để lại một dòng "error" trong tab Hoạt động. Kênh chết hẳn (token Telegram bị
// thu hồi, Zalo mất phiên, webhook đổi địa chỉ) thì MỌI cảnh báo đi qua nó âm thầm không tới ai — và không ai biết
// cho tới khi có sự cố thật mà không ai được báo.
//
// Giờ:
//   - "Kênh" = đích gửi cụ thể của một hành động (bot + chat Telegram, URL webhook, tài khoản + đích Zalo, topic
//     Kafka). Mỗi lần gửi thật (không dry-run, không bị chặn bởi công tắc) ghi kết quả vào kênh đó.
//   - Lỗi liên tiếp ≥ `channelDownAfter` → kênh "hỏng": toast khẩn + gửi tin báo qua KÊNH DỰ PHÒNG
//     (config.fallbackAction). Gửi được lại → báo đã hoạt động lại.
//   - Một rule có hành động gửi mà MỌI hành động gửi đều lỗi → gửi cùng sự kiện qua kênh dự phòng, để cảnh báo vẫn
//     tới được ai đó.
// Trạng thái nằm trong RAM của cửa sổ: mở lại app là đếm lại từ đầu (lần gửi lỗi kế tiếp sẽ phát hiện lại).
//
// File này thuần (không I/O) để scripts/check-channel-health.ts kiểm được; runtime.ts lo phần gửi.

import type { ActionOutcome, ActionPlan, ActionType, AutomationAction } from './types';

/** Loại hành động dùng được làm kênh dự phòng — đều là gửi tin ra ngoài. */
export const FALLBACK_TYPES: ActionType[] = ['telegram', 'webhook', 'zaloApiSend', 'wsSend'];

/** Lỗi liên tiếp mặc định trước khi coi kênh là hỏng. */
export const DEFAULT_CHANNEL_DOWN_AFTER = 3;

export interface ChannelHealth {
  key: string;
  /** Nhãn cho người đọc: "Telegram → -100123", "Webhook POST hooks.example.com/alert". */
  label: string;
  type: ActionType;
  /** Số lần lỗi liên tiếp. */
  streak: number;
  lastError: string;
  lastFailAt: number | null;
  lastOkAt: number | null;
  down: boolean;
  downSince: number | null;
}

/** Bỏ query + thông tin đăng nhập khỏi URL — nhãn kênh hiện trên UI và đi vào tin báo. */
function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return url.split('?')[0].slice(0, 120);
  }
}

/**
 * Kênh của một hành động ĐÃ render (template đã thay). null = không phải hành động gửi ra ngoài (notify, log, reply)
 * hoặc chưa đủ thông tin để định danh đích.
 */
export function channelOf(action: AutomationAction): { key: string; label: string } | null {
  switch (action.type) {
    case 'telegram': {
      const src = action.tokenSource === 'inline' ? `bot:${(action.botToken ?? '').split(':')[0]}` : 'env';
      const chat = (action.chatId ?? '').trim() || '(chat mặc định)';
      return { key: `telegram|${src}|${chat}|${action.threadId ?? ''}`, label: `Telegram → ${chat}${action.threadId ? ` #${action.threadId}` : ''}` };
    }
    case 'webhook': {
      if (!action.url) return null;
      const u = safeUrl(action.url);
      return { key: `webhook|${action.method}|${u}`, label: `Webhook ${action.method} ${u}` };
    }
    case 'wsSend':
      if (!action.accountKey || !action.targetGroupId) return null;
      return { key: `wsSend|${action.accountKey}|${action.targetGroupId}`, label: `Zalo (DOM) ${action.targetLabel || action.targetGroupId}` };
    case 'zaloApiSend':
      if (!action.accountKey) return null;
      return {
        key: `zaloApiSend|${action.accountKey}|${action.threadId ?? ''}`,
        label: `Zalo API → ${action.threadLabel || action.threadId || 'chính mình'}`,
      };
    case 'kafka':
      if (!action.connectionId || !action.topic) return null;
      return { key: `kafka|${action.connectionId}|${action.topic}`, label: `Kafka ${action.topic}` };
    default:
      return null;
  }
}

/**
 * Ghi nhận một lần gửi vào bảng sức khoẻ; trả 'down' / 'up' khi kênh vừa đổi trạng thái (để báo), null nếu không đổi.
 */
export function recordChannelResult(
  map: Map<string, ChannelHealth>,
  ch: { key: string; label: string },
  type: ActionType,
  res: { ok: boolean; error?: string },
  downAfter: number,
  now = Date.now(),
): 'down' | 'up' | null {
  const h = map.get(ch.key) ?? {
    key: ch.key,
    label: ch.label,
    type,
    streak: 0,
    lastError: '',
    lastFailAt: null,
    lastOkAt: null,
    down: false,
    downSince: null,
  };
  h.label = ch.label;
  map.set(ch.key, h);
  if (res.ok) {
    const wasDown = h.down;
    h.streak = 0;
    h.lastOkAt = now;
    h.down = false;
    h.downSince = null;
    return wasDown ? 'up' : null;
  }
  h.streak += 1;
  h.lastFailAt = now;
  h.lastError = (res.error || 'lỗi không rõ').slice(0, 300);
  if (!h.down && h.streak >= Math.max(1, downAfter)) {
    h.down = true;
    h.downSince = now;
    return 'down';
  }
  return null;
}

/** Kết quả gửi có tính vào sức khoẻ kênh không: chỉ lần gửi THẬT (ok / error). dry-run, skipped, chờ duyệt thì không. */
export function countsForHealth(o: ActionOutcome | undefined): o is ActionOutcome & { status: 'ok' | 'error' } {
  return !!o && (o.status === 'ok' || o.status === 'error');
}

/**
 * Rule cần gửi qua kênh dự phòng: có ít nhất một hành động gửi ra ngoài được thử thật, và MỌI hành động đó đều lỗi.
 * `outcomes[i]` ứng với `plans[i]`. Trả ruleId theo thứ tự gặp.
 */
export function rulesNeedingFallback(plans: ActionPlan[], outcomes: (ActionOutcome | undefined)[]): string[] {
  const tried = new Map<string, { n: number; ok: number }>();
  plans.forEach((p, i) => {
    if (p.dryRun || !channelOf(p.action)) return;
    const o = outcomes[i];
    if (!countsForHealth(o)) return;
    const t = tried.get(p.ruleId) ?? { n: 0, ok: 0 };
    t.n += 1;
    if (o.status === 'ok') t.ok += 1;
    tried.set(p.ruleId, t);
  });
  return [...tried.entries()].filter(([, t]) => t.n > 0 && t.ok === 0).map(([id]) => id);
}

/** Tin báo kênh hỏng / hoạt động lại. */
export function channelNoticeText(change: 'down' | 'up', h: ChannelHealth): string {
  return change === 'down'
    ? `⚠️ VHS DevBox: kênh gửi "${h.label}" đang HỎNG — gửi lỗi ${h.streak} lần liên tiếp. Lỗi gần nhất: ${h.lastError}. Cảnh báo của các quy tắc chỉ dùng kênh này sẽ được gửi qua kênh dự phòng.`
    : `✅ VHS DevBox: kênh gửi "${h.label}" đã gửi được trở lại.`;
}

/** Bỏ {{ }} khỏi chữ lấy từ lỗi bên ngoài trước khi đưa vào tin (không để bị hiểu là biến mẫu tin). */
export const plainNotice = (s: string): string => s.replace(/\{\{|\}\}/g, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ');

/** Thay nội dung của hành động dự phòng bằng một tin báo cố định (không theo sự kiện). */
export function withNoticeText(action: AutomationAction, text: string, kind: 'channel.down' | 'channel.up', h: ChannelHealth): AutomationAction {
  const t = plainNotice(text);
  switch (action.type) {
    case 'telegram':
      return { ...action, text: t, parseMode: 'none' };
    case 'zaloApiSend':
    case 'wsSend':
      return { ...action, text: t };
    case 'webhook':
      return {
        ...action,
        bodyType: 'json',
        bodyTemplate: JSON.stringify({
          source: 'vhs-devbox',
          alertType: kind,
          state: kind === 'channel.down' ? 'firing' : 'resolved',
          text: t,
          channel: { key: h.key, label: h.label },
          ...(kind === 'channel.down' ? { error: plainNotice(h.lastError) } : {}),
          at: new Date().toISOString(),
        }),
      };
    default:
      return action;
  }
}
