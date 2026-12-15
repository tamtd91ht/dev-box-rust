// Lịch kiểm tra → sự kiện Automation. Đi chung `infra.metric` / `infra.recovered` với watch (watchId `chk:<id>`),
// nên quy tắc, kênh dự phòng, log và báo cáo sự cố dùng lại nguyên vẹn. Quy tắc nhắm riêng một Check bằng điều kiện
// `checkId` (hoặc `watchId` = chk:<id>); quy tắc không giới hạn watch thì nhận cả sự kiện của Check.
//
// Fields giữ đúng bộ khoá của sự kiện watch (stack, metric, value, threshold, op, watch, watchId, severity, alertType,
// incidentId…) để template viết cho watch không vỡ, cộng vài khoá riêng: checkId, checkType, checkKey, checkEvents,
// checkWindow.

import { humanizeSec } from '../meta';
import {
  CHECK_EVENTS_IN_ALERT,
  CHECK_METRIC_ERROR,
  CHECK_METRIC_EVENTS,
  checkTypeDef,
  checkWatchId,
  scheduleText,
  type Check,
} from '../checks';
import type { CheckEmit } from '../checkState';
import { incidentIdOf } from '../incidents';
import type { AutomationEvent, WatchSeverity } from '../types';

const SEVERITY_LABEL: Record<WatchSeverity, string> = {
  critical: '🔴 NGHIÊM TRỌNG',
  warning: '🟠 CẢNH BÁO',
  info: '🔵 THÔNG TIN',
};
const STACK_LABEL: Record<string, string> = { es: 'Elasticsearch', pg: 'PostgreSQL', mongo: 'MongoDB' };

const fmtTime = (ms: number) => new Date(ms).toLocaleString('vi-VN', { hour12: false });

/** Dòng liệt kê sự kiện (tối đa CHECK_EVENTS_IN_ALERT, phần còn lại ghi "+N"). */
export function checkEventLines(events: { title: string; severity: WatchSeverity }[], total: number): string {
  const icon: Record<WatchSeverity, string> = { critical: '🔴', warning: '🟠', info: '🔵' };
  const lines = events.slice(0, CHECK_EVENTS_IN_ALERT).map((e) => `${icon[e.severity]} ${e.title}`);
  if (total > lines.length) lines.push(`… và ${total - lines.length} sự kiện nữa`);
  return lines.join('\n');
}

export interface CheckEventContext {
  /** Nhãn kết nối của nguồn đầu tiên. */
  connectionLabel: string;
  window: { from: number; to: number };
  /** Sự kiện hồi phục của sự cố là nhiễu lúc khởi động runner (incidents.ts). */
  startupNoise?: boolean;
}

/** Một việc của máy trạng thái → một sự kiện Automation. */
export function checkEvent(c: Check, emit: CheckEmit, at: number, ctx: CheckEventContext): AutomationEvent {
  const first = c.sources[0];
  const stack = first?.kind ?? 'es';
  const isError = emit.kind === 'error' || emit.kind === 'errorBack';
  const key = 'key' in emit ? emit.key : undefined;
  const watchName = key ? `${c.name} · ${key}` : c.name;
  // Mã sự cố riêng cho từng key / cho lỗi chạy — không lẫn vào sự cố "vi phạm" của cả Check.
  const incidentWatch = `${checkWatchId(c.id)}${isError ? ':error' : key ? `:${key}` : ''}`;
  const severity: WatchSeverity = emit.kind === 'breach' ? emit.severity : 'warning';
  const value = emit.kind === 'breach' ? emit.total : emit.kind === 'error' ? emit.failStreak : 0;
  const winText = `${fmtTime(ctx.window.from)} → ${fmtTime(ctx.window.to)}`;
  const typeLabel = checkTypeDef(c.type)?.label ?? c.type;
  const base: Omit<AutomationEvent, 'id' | 'type' | 'title' | 'text'> = {
    ts: at,
    category: 'infra',
    sourceId: stack,
    instanceId: first?.connectionId ?? '',
    instanceLabel: ctx.connectionLabel || first?.connectionId || '',
    fields: {
      stack,
      stackLabel: STACK_LABEL[stack] ?? stack,
      metric: isError ? CHECK_METRIC_ERROR : CHECK_METRIC_EVENTS,
      metricLabel: isError ? 'Lịch kiểm tra lỗi liên tiếp' : 'Số sự kiện của lịch kiểm tra',
      value,
      threshold: 0,
      op: 'gt',
      opText: '>',
      unit: '',
      watch: watchName,
      watchId: checkWatchId(c.id),
      severity,
      severityLabel: SEVERITY_LABEL[severity],
      tags: c.tags.join(','),
      address: '',
      alertType: isError ? 'check.error' : `check.${c.type}`,
      everySec: c.schedule.kind === 'every' ? (c.schedule.everySec ?? 3600) : 0,
      forSec: 0,
      note: c.note,
      description: `Lịch kiểm tra "${c.name}" (${typeLabel}, ${scheduleText(c.schedule)}): đọc ${c.sources.map((s) => `${s.name} (${STACK_LABEL[s.kind] ?? s.kind})`).join(', ')}, áp luật lên từng dữ kiện; ${c.mode === 'event' ? 'mỗi key báo một lần trong khoảng chống trùng' : 'còn vi phạm là còn báo, hết vi phạm thì báo hồi phục'}.`,
      incidentId: incidentIdOf(incidentWatch, 'since' in emit ? emit.since : at),
      startupNoise: ctx.startupNoise ? 1 : 0,
      checkId: c.id,
      checkType: c.type,
      checkKey: key ?? '',
      checkWindow: winText,
      checkEvents: '',
    },
  };

  switch (emit.kind) {
    case 'breach': {
      const lines = checkEventLines(emit.events, emit.total);
      const head = emit.total === 1 ? emit.events[0]?.title ?? '1 sự kiện' : `${emit.total} sự kiện`;
      return {
        ...base,
        id: `check:${c.id}:${key ?? ''}:${at}`,
        type: 'infra.metric',
        title: `${watchName} — ${head}`,
        text: `Lịch kiểm tra "${c.name}" · cửa sổ ${winText}\n${lines}`,
        fields: { ...base.fields, checkEvents: lines },
      };
    }
    case 'recovered':
      return {
        ...base,
        id: `check:${c.id}:${key ?? ''}:rec:${at}`,
        type: 'infra.recovered',
        title: `${watchName} — hết vi phạm`,
        text: `Lịch kiểm tra "${c.name}": ${key ? `key ${key} ` : ''}không còn vi phạm sau ${humanizeSec(emit.downSec)} (${c.recoverRuns} lần chạy liên tiếp sạch).`,
        fields: { ...base.fields, downSec: emit.downSec },
      };
    case 'error':
      return {
        ...base,
        id: `check:${c.id}:err:${at}`,
        type: 'infra.metric',
        title: `${c.name} — lịch kiểm tra KHÔNG chạy được`,
        text: `Lịch kiểm tra "${c.name}" lỗi ${emit.failStreak} lần liên tiếp: ${emit.error.slice(0, 500)}. Trong lúc này điều nó canh đang KHÔNG được canh.`,
        fields: { ...base.fields, checkEvents: emit.error.slice(0, 500) },
      };
    case 'errorBack':
      return {
        ...base,
        id: `check:${c.id}:errback:${at}`,
        type: 'infra.recovered',
        title: `${c.name} — lịch kiểm tra đã chạy lại được`,
        text: `Lịch kiểm tra "${c.name}" chạy lại được sau ${humanizeSec(emit.downSec)} lỗi.`,
        fields: { ...base.fields, downSec: emit.downSec },
      };
  }
}
