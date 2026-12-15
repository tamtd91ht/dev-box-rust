// Đếm SỰ CỐ từ log Automation (port luật đếm của báo cáo sự cố vhs-infrastructure-monitor, server/repo/report.ts).
//
// Log ghi một dòng mỗi lần một QUY TẮC chạy hành động `log` — nên một sự cố kéo dài 2 giờ với cooldown 5 phút thành
// ~24 dòng, và hai quy tắc cùng bắt một watch thì nhân đôi. Đếm dòng là đếm THÔNG BÁO, không phải sự cố.
//
// Luật:
//   - 1 sự cố = 1 lần watch vượt ngưỡng: mọi sự kiện của cùng lần đó mang chung `incidentId` (= watchId + lúc bắt đầu
//     vượt ngưỡng, do watcher gắn). Dòng log cũ chưa có `incidentId` → mỗi dòng là một sự cố (như trước).
//   - Thời gian ảnh hưởng lấy từ `downSec` của sự kiện hồi phục, gộp theo sự cố (nhiều quy tắc ghi cùng một lần hồi
//     phục chỉ tính một lần).
//   - Nhiễu lúc app khởi động: sự cố bắt đầu VÀ tự hết trong cửa sổ khởi động của watcher (`startupNoise` trên sự
//     kiện hồi phục) → không đếm, không tính thời gian. Báo riêng số đã bỏ.
//   - Sự cố có cảnh báo trong khoảng mà chưa thấy hồi phục → "đang mở / chưa thấy hồi phục".
//
// Thuần (không I/O): logStore.runReport nạp dòng rồi gọi vào đây; scripts/check-incidents.ts kiểm luật đếm.

export interface IncidentRow {
  at: number;
  type: string;
  watchId?: string;
  watch?: string;
  title?: string;
  instance?: string;
  severity?: 'critical' | 'warning' | 'info';
  incidentId?: string;
  downSec?: number;
  startupNoise?: boolean;
  /** Khoá dự phòng cho dòng cũ không có incidentId (vd _id của document). */
  rowKey?: string;
}

export interface IncidentSummary {
  /** Tên watch (hoặc tiêu đề khi thiếu). */
  key: string;
  /** Kết nối. */
  sub: string;
  /** Số sự cố (đã bỏ nhiễu khởi động). */
  incidents: number;
  /** Số dòng cảnh báo đã ghi — tức số lần quy tắc thông báo. */
  notifications: number;
  /** Số sự cố đã thấy hồi phục trong khoảng. */
  recovered: number;
  /** Sự cố có cảnh báo nhưng chưa thấy hồi phục trong khoảng. */
  open: number;
  /** Tổng / trung bình / lâu nhất thời gian ảnh hưởng (giây) của sự cố đã hồi phục. */
  totalSec: number;
  avgSec?: number;
  maxSec?: number;
  critical: number;
  warning: number;
  info: number;
}

export interface IncidentReport {
  rows: IncidentSummary[];
  /** Số sự cố bị bỏ vì là nhiễu lúc app khởi động. */
  startupNoise: number;
}

const keyOf = (r: IncidentRow, i: number): string => (r.incidentId && r.incidentId.trim() ? r.incidentId : `row:${r.rowKey ?? i}`);

/** Gộp dòng log infra thành sự cố theo watch × kết nối. Sắp: nhiều sự cố trước, rồi ảnh hưởng lâu hơn trước. */
export function summarizeIncidents(input: IncidentRow[]): IncidentReport {
  // Sự cố là nhiễu khởi động: chỉ biết được qua sự kiện hồi phục của nó.
  const noise = new Set<string>();
  input.forEach((r, i) => {
    if (r.type === 'infra.recovered' && r.startupNoise && r.incidentId) noise.add(keyOf(r, i));
  });

  interface Inc {
    group: string;
    key: string;
    sub: string;
    breaches: number;
    severity?: IncidentRow['severity'];
    firstAt: number;
    downSec: number | null;
  }
  const incs = new Map<string, Inc>();
  input.forEach((r, i) => {
    if (r.type !== 'infra.metric' && r.type !== 'infra.recovered') return;
    const id = keyOf(r, i);
    if (noise.has(id)) return;
    const key = r.watch || r.title || '—';
    const sub = r.instance || '';
    let inc = incs.get(id);
    if (!inc) {
      inc = { group: `${r.watchId || key}|${sub}`, key, sub, breaches: 0, firstAt: r.at, downSec: null };
      incs.set(id, inc);
    }
    if (r.type === 'infra.metric') {
      inc.breaches += 1;
      if (r.at <= inc.firstAt || !inc.severity) {
        inc.firstAt = Math.min(inc.firstAt, r.at);
        inc.severity = inc.severity ?? r.severity;
      }
    } else if (typeof r.downSec === 'number' && Number.isFinite(r.downSec)) {
      // Nhiều quy tắc ghi cùng một lần hồi phục → cùng downSec; lấy lớn nhất cho chắc.
      inc.downSec = Math.max(inc.downSec ?? 0, r.downSec);
    } else if (inc.downSec === null) {
      inc.downSec = 0;
    }
  });

  const groups = new Map<string, IncidentSummary & { secs: number[] }>();
  for (const inc of incs.values()) {
    // Chỉ thấy hồi phục mà không thấy cảnh báo trong khoảng = sự cố bắt đầu từ kỳ trước: không đếm là sự cố mới,
    // nhưng vẫn tính thời gian ảnh hưởng (như báo cáo bên monitor).
    const g =
      groups.get(inc.group) ??
      { key: inc.key, sub: inc.sub, incidents: 0, notifications: 0, recovered: 0, open: 0, totalSec: 0, critical: 0, warning: 0, info: 0, secs: [] };
    groups.set(inc.group, g);
    if (inc.breaches > 0) {
      g.incidents += 1;
      g.notifications += inc.breaches;
      const sev = inc.severity ?? 'warning';
      g[sev] += 1;
      if (inc.downSec === null) g.open += 1;
    }
    if (inc.downSec !== null) {
      g.recovered += 1;
      g.totalSec += inc.downSec;
      g.secs.push(inc.downSec);
    }
  }

  const rows = [...groups.values()]
    .map(({ secs, ...g }) => ({
      ...g,
      ...(secs.length ? { avgSec: Math.round(secs.reduce((a, b) => a + b, 0) / secs.length), maxSec: Math.max(...secs) } : {}),
    }))
    .sort((a, b) => b.incidents - a.incidents || b.totalSec - a.totalSec || a.key.localeCompare(b.key));
  return { rows, startupNoise: noise.size };
}

/** Cửa sổ khởi động của watcher: sự cố bắt đầu và tự hết trong khoảng này sau khi runner chạy = nhiễu khởi động. */
export const STARTUP_GRACE_MS = 5 * 60_000;

/** Sự cố [start, end] có phải nhiễu lúc runner khởi động không. */
export function isStartupNoise(runnerStartedAt: number, start: number, end: number, graceMs = STARTUP_GRACE_MS): boolean {
  if (!runnerStartedAt || graceMs <= 0) return false;
  return start - runnerStartedAt < graceMs && end - runnerStartedAt <= graceMs;
}

/** Mã sự cố: watch + lúc bắt đầu vượt ngưỡng. */
export const incidentIdOf = (watchId: string, breachSince: number): string => `${watchId}:${breachSince}`;
