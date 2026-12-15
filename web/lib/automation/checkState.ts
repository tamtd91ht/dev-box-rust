// Lịch kiểm tra — máy trạng thái giữa các lần chạy (THUẦN, không I/O). Port phần applyEvents / applyError của
// vhs-infrastructure-monitor (src/server/checks/engine.ts), đổi "Alert + chính sách gửi" thành sự kiện Automation:
//
//   event: mỗi key báo một lần trong `dedupSec`; lần chạy có key mới → MỘT sự kiện liệt kê các key đó.
//   state: còn vi phạm là còn phát (mỗi lần chạy, như watch — nhắc lại do cooldown của quy tắc quyết); hết vi phạm
//          `recoverRuns` lần liên tiếp → hồi phục. `groupBy: 'key'` = mỗi key một sự cố riêng (tối đa
//          CHECK_STATE_KEY_MAX).
//   Lỗi chạy `failAlertAfter` lần liên tiếp → "Lịch kiểm tra không chạy được" (một lần mỗi đợt lỗi); chạy lại
//   được → báo đã chạy lại được.
//
// Cửa sổ `since-last`: lần chạy lỗi KHÔNG tiến mốc → lần sau quét lại phần đó (runner lo, xem checkRunner.ts).

import {
  CHECK_STATE_KEY_MAX,
  maxSeverity,
  type Check,
  type CheckEventOut,
  type CheckFactOut,
  type CheckRunStatus,
  type Evaluated,
} from './checks';
import type { WatchSeverity } from './types';

/** Tóm tắt một lần chạy — giữ RUNS_KEPT lần gần nhất cho màn hình. */
export interface CheckRunSummary {
  at: number;
  tookMs: number;
  trigger: 'schedule' | 'manual';
  status: CheckRunStatus;
  error?: string;
  window: { from: number; to: number };
  rows: number;
  factCount: number;
  /** Sự kiện luật sinh ra (trước chống trùng). */
  eventCount: number;
  /** Sự kiện Automation đã phát (breach / hồi phục / lỗi). */
  emitted: number;
  /** Vài tiêu đề sự kiện đầu — để nhìn lướt lịch sử. */
  titles?: string[];
}
export const RUNS_KEPT = 20;
const NOTIFIED_MAX = 20_000;

export interface CheckRuntime {
  /** Mốc cuối của lần chạy THÀNH CÔNG trước (since-last). */
  watermark: number | null;
  nextDueAt: number | null;
  failStreak: number;
  /** Đã phát "không chạy được" cho đợt lỗi này — lúc bắt đầu đợt; null = chưa phát. */
  errorSince: number | null;
  /** event: key → lúc báo gần nhất (chống trùng). */
  notified: Record<string, number>;
  /** state/check: đang vi phạm từ lúc nào; số lần liên tiếp đã hết vi phạm. */
  firingSince: number | null;
  okStreak: number;
  /** state: key đang vi phạm (hiển thị). */
  firingKeys: string[];
  /** state/key: key → sự cố đang mở. */
  keys: Record<string, { since: number; ok: number }>;
  runs: CheckRunSummary[];
}

export const blankRuntime = (): CheckRuntime => ({
  watermark: null,
  nextDueAt: null,
  failStreak: 0,
  errorSince: null,
  notified: {},
  firingSince: null,
  okStreak: 0,
  firingKeys: [],
  keys: {},
  runs: [],
});

/** Một việc runner cần phát thành sự kiện Automation. */
export type CheckEmit =
  | { kind: 'breach'; key?: string; severity: WatchSeverity; events: CheckEventOut[]; total: number; since: number }
  | { kind: 'recovered'; key?: string; since: number; downSec: number }
  | { kind: 'error'; error: string; failStreak: number; since: number }
  | { kind: 'errorBack'; since: number; downSec: number };

export type CheckOutcome =
  | { ok: true; ev: Evaluated }
  | { ok: false; error: string };

const secs = (from: number, to: number) => Math.max(0, Math.round((to - from) / 1000));

/**
 * Áp kết quả một lần chạy lên trạng thái (SỬA `rt` tại chỗ). Trả việc cần phát và sự kiện đã giữ lại (sau chống trùng).
 * Đánh dấu `dropped: 'dedup'` lên dữ kiện bị chống trùng để màn hình nói rõ vì sao không báo.
 */
export function applyOutcome(c: Check, rt: CheckRuntime, out: CheckOutcome, now: number): { emits: CheckEmit[]; kept: CheckEventOut[] } {
  const emits: CheckEmit[] = [];
  if (!out.ok) {
    rt.failStreak += 1;
    if (c.failAlertAfter > 0 && rt.failStreak >= c.failAlertAfter && rt.errorSince === null) {
      rt.errorSince = now;
      emits.push({ kind: 'error', error: out.error, failStreak: rt.failStreak, since: now });
    }
    return { emits, kept: [] };
  }

  if (rt.errorSince !== null) emits.push({ kind: 'errorBack', since: rt.errorSince, downSec: secs(rt.errorSince, now) });
  rt.failStreak = 0;
  rt.errorSince = null;

  const ev = out.ev;
  const byKey = new Map<string, CheckFactOut>(ev.facts.map((f) => [f.key, f]));

  if (c.mode === 'event') {
    const dedup = c.dedupSec * 1000;
    for (const [k, at] of Object.entries(rt.notified)) if (now - at >= dedup) delete rt.notified[k];
    const kept: CheckEventOut[] = [];
    for (const e of ev.events) {
      if (dedup > 0 && rt.notified[e.key] !== undefined && now - rt.notified[e.key] < dedup) {
        const f = byKey.get(e.key);
        if (f) f.dropped = 'dedup';
        continue;
      }
      kept.push(e);
      if (dedup > 0) rt.notified[e.key] = now;
    }
    const keys = Object.keys(rt.notified);
    if (keys.length > NOTIFIED_MAX) {
      keys.sort((a, b) => rt.notified[a] - rt.notified[b]).slice(0, keys.length - NOTIFIED_MAX).forEach((k) => delete rt.notified[k]);
    }
    if (kept.length) emits.push({ kind: 'breach', severity: maxSeverity(kept.map((e) => e.severity)), events: kept, total: kept.length, since: now });
    return { emits, kept };
  }

  // state — một key chỉ một sự kiện (luật có thể sinh trùng key nếu hàm phân tích trả trùng).
  const current = new Map<string, CheckEventOut>();
  for (const e of ev.events) if (!current.has(e.key)) current.set(e.key, e);
  const kept = [...current.values()];
  rt.firingKeys = [...current.keys()].slice(0, 1000);

  if (c.groupBy === 'check') {
    if (kept.length) {
      rt.okStreak = 0;
      if (rt.firingSince === null) rt.firingSince = now;
      emits.push({ kind: 'breach', severity: maxSeverity(kept.map((e) => e.severity)), events: kept, total: kept.length, since: rt.firingSince });
    } else if (rt.firingSince !== null) {
      rt.okStreak += 1;
      if (rt.okStreak >= c.recoverRuns) {
        emits.push({ kind: 'recovered', since: rt.firingSince, downSec: secs(rt.firingSince, now) });
        rt.firingSince = null;
        rt.okStreak = 0;
      }
    }
    return { emits, kept };
  }

  // state, mỗi key một sự cố
  for (const e of kept) {
    let k = rt.keys[e.key];
    if (!k) {
      if (Object.keys(rt.keys).length >= CHECK_STATE_KEY_MAX) continue;
      k = rt.keys[e.key] = { since: now, ok: 0 };
    }
    k.ok = 0;
    emits.push({ kind: 'breach', key: e.key, severity: e.severity, events: [e], total: 1, since: k.since });
  }
  for (const [key, k] of Object.entries(rt.keys)) {
    if (current.has(key)) continue;
    k.ok += 1;
    if (k.ok >= c.recoverRuns) {
      emits.push({ kind: 'recovered', key, since: k.since, downSec: secs(k.since, now) });
      delete rt.keys[key];
    }
  }
  return { emits, kept };
}

/**
 * Check bị tắt / đổi cách báo / bị xoá: đóng mọi sự cố đang mở (không phát hồi phục — không có gì "hết lỗi" cả, chỉ là
 * thôi canh). Trả true nếu có gì bị đóng.
 */
export function resetIncidents(rt: CheckRuntime): boolean {
  const had = rt.firingSince !== null || Object.keys(rt.keys).length > 0 || rt.errorSince !== null;
  rt.firingSince = null;
  rt.okStreak = 0;
  rt.keys = {};
  rt.firingKeys = [];
  rt.errorSince = null;
  rt.failStreak = 0;
  return had;
}

/** Chữ ký phần cấu hình quyết định CÁCH BÁO — đổi thì sự cố đang mở không còn ý nghĩa. */
export const reportShape = (c: Check): string => JSON.stringify([c.mode, c.groupBy, c.type]);

/** Số sự cố đang mở (hiển thị). */
export const openIncidents = (c: Check, rt: CheckRuntime): number =>
  c.mode !== 'state' ? 0 : c.groupBy === 'check' ? (rt.firingSince !== null ? 1 : 0) : Object.keys(rt.keys).length;
