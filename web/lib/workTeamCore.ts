// TEAM (tab con của Công việc) — phần lõi THUẦN: kiểu dữ liệu, ngày làm việc, tải
// theo tuần, dự báo trễ hạn, cảnh báo xung đột, validate. Không đụng fs/Mongo nên
// dùng được ở cả server (lib/workTeam) lẫn client (components/work/TeamPanel) và
// test trực tiếp (scripts/check-work-team.ts).
//
// ĐƠN VỊ là CAM KẾT (người × dự án × mốc), không phải task hằng ngày:
//   · 'task'   — việc có mốc: bắt đầu + số NGÀY CÔNG (bước 0,5) + hạn.
//   · 'sprint' — chiếm một PHẦN thời gian (allocPct) suốt khoảng start..end.
//   · 'due'    — CHỈ CÓ HẠN: phải xong trước một ngày, không ước số ngày công. Vì không
//     biết khối lượng nên KHÔNG tính vào tải theo tuần / dự báo trễ; vẫn hiện trên
//     trục thời gian, vẫn báo quá hạn và mốc dồn.
// Cờ `firm` = cam kết cứng (đã hứa với bên ngoài), `interrupt` = việc chen ngang.
//
// HAI PHÉP TÍNH, hai câu hỏi khác nhau:
//   · TẢI THEO TUẦN (weekLoad) — "còn nhận thêm được không": công còn lại rải đều
//     trên các ngày làm việc còn lại, so với sức chứa ĐÃ TRỪ DỰ PHÒNG. Việc chen
//     ngang ăn vào phần dự phòng trước, vượt dự phòng mới tính vào tải.
//   · DỰ BÁO TRỄ (simulate) — "xếp thực tế thì cái nào trễ": mỗi ngày một người có 1
//     ngày công; sprint lấy phần của nó, rồi việc chen ngang, rồi cam kết cứng, rồi
//     việc dự kiến (hạn gần trước). KHÔNG trừ dự phòng — nếu trừ thì việc 2 ngày xếp
//     khít 2 ngày lúc nào cũng bị báo trễ.
// Mọi phép tính chỉ nhìn TỪ HÔM NAY trở đi: quá khứ không đổi được.
//
// CÔNG CÒN LẠI không được nhập nên phải ước (remaining): chưa làm → nguyên số công;
// đang làm → theo tỉ lệ ngày còn lại trong khoảng (tối thiểu 0,5); đang làm mà đã
// quá hạn → 0,5.

import { addDays, dstr, mondayOf, parseDate } from './workFocusCore';

export { addDays, dstr, mondayOf, parseDate };

export type TeamKind = 'task' | 'sprint' | 'due';
export const TEAM_KINDS: TeamKind[] = ['task', 'sprint', 'due'];
export type TeamStatus = 'todo' | 'doing' | 'done' | 'dropped';
export type TeamPriority = 'normal' | 'high' | 'urgent';
/**
 * Nguồn của cam kết: nhập tay · 'ai' = trợ lý đọc đoạn chữ "Giao việc" · 'focus' = đồng
 * bộ từ Nhiệm vụ trọng tâm. Bước sau thêm 'jira' / 'zalo'.
 */
export type TeamSource = 'manual' | 'ai' | 'focus';

export const TEAM_STATUSES: TeamStatus[] = ['todo', 'doing', 'done', 'dropped'];
export const TEAM_PRIORITIES: TeamPriority[] = ['normal', 'high', 'urgent'];

export interface TeamMember {
  id: string;
  name: string;
  /** Vai trò tự do: BE, FE, QA… */
  role: string;
  /** Tên gọi khác — để bước nhập bằng câu chữ khớp được người. */
  aliases: string[];
  /** Số ngày làm việc mỗi tuần, tính từ Thứ 2 (5 = T2–T6). */
  daysPerWeek: number;
  /** % thời gian để dành cho việc chen ngang (0–80). */
  bufferPct: number;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TeamCommit {
  id: string;
  memberId: string;
  title: string;
  project: string;
  kind: TeamKind;
  /** 'YYYY-MM-DD' */
  start: string;
  /** Hạn — ngày cuối (tính cả ngày này). */
  end: string;
  /** Ngày công ('task'); 'sprint' / 'due' = 0. */
  effort: number;
  /** % thời gian ('sprint'); 'task' / 'due' = 0. */
  allocPct: number;
  firm: boolean;
  interrupt: boolean;
  priority: TeamPriority;
  status: TeamStatus;
  note: string;
  source: TeamSource;
  /** id nhiệm vụ trọng tâm mà cam kết này được đồng bộ từ đó ('' = không). */
  focusId: string;
  /** Hạn lúc tạo — không đổi khi dời. */
  origEnd: string;
  /** Số lần hạn bị dời ra sau. */
  moved: number;
  createdAt: number;
  updatedAt: number;
}

export const TEAM_LIMITS = { name: 80, role: 40, alias: 40, aliases: 10, title: 200, project: 80, note: 5000, effort: 365 };
export const DEFAULT_DAYS = 5;
export const DEFAULT_BUFFER = 20;

const EPS = 1e-6;
const r2 = (n: number) => Math.round(n * 100) / 100;
export const isOpen = (c: { status: TeamStatus }) => c.status === 'todo' || c.status === 'doing';

// ── Ngày làm việc ───────────────────────────────────────────────────────────

const dowMon = (s: string): number => {
  const d = parseDate(s);
  if (!d) throw new Error(`Ngày không hợp lệ: ${s}`);
  return (d.getDay() + 6) % 7;
};
const clampDpw = (n: number) => Math.min(7, Math.max(1, Math.round(n) || DEFAULT_DAYS));

export function isWorkday(s: string, dpw = DEFAULT_DAYS): boolean {
  return dowMon(s) < clampDpw(dpw);
}

/** Ngày làm việc đầu tiên kể từ `s` (chính nó nếu là ngày làm việc). */
export function toWorkday(s: string, dpw = DEFAULT_DAYS): string {
  let cur = s;
  while (!isWorkday(cur, dpw)) cur = addDays(cur, 1);
  return cur;
}

/** Các ngày làm việc trong [a, b]. Chặn 800 ngày để dữ liệu hỏng không treo vòng lặp. */
export function workdays(a: string, b: string, dpw = DEFAULT_DAYS): string[] {
  const out: string[] = [];
  let cur = a;
  for (let i = 0; i < 800 && cur <= b; i++) {
    if (isWorkday(cur, dpw)) out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

/**
 * Ngày KẾT THÚC của việc `effort` ngày công bắt đầu từ `start` — tính cả ngày đầu:
 * "2 ngày từ ngày 11" = hết ngày 12. Bắt đầu rơi vào ngày nghỉ thì dời sang ngày làm
 * việc kế tiếp; nửa ngày lẻ vẫn chiếm trọn một ngày lịch.
 */
export function addWorkdays(start: string, effort: number, dpw = DEFAULT_DAYS): string {
  const n = Math.max(1, Math.ceil(effort - EPS));
  let cur = toWorkday(start, dpw);
  for (let done = 1; done < n;) {
    cur = addDays(cur, 1);
    if (isWorkday(cur, dpw)) done++;
  }
  return cur;
}

// ── Công còn lại + khoảng còn phải làm ──────────────────────────────────────

/** Ước số ngày công CÒN LẠI của một việc có mốc (xem đầu file). */
export function remaining(c: TeamCommit, today: string, dpw = DEFAULT_DAYS): number {
  if (c.kind !== 'task' || !isOpen(c)) return 0;
  if (c.status === 'todo' || c.start >= today) return c.effort;
  if (c.end < today) return Math.min(c.effort, 0.5);
  const total = workdays(c.start, c.end, dpw).length;
  const left = workdays(today, c.end, dpw).length;
  if (!total) return c.effort;
  return Math.min(c.effort, Math.max(0.5, r2((c.effort * left) / total)));
}

/** Khoảng ngày (từ hôm nay trở đi) mà công còn lại của việc được rải vào. */
function demandWindow(c: TeamCommit, today: string, dpw: number): { from: string; to: string; rem: number } {
  const rem = remaining(c, today, dpw);
  const from = toWorkday(c.start > today ? c.start : today, dpw);
  // Quá hạn (hoặc hạn rơi trước ngày làm việc kế tiếp): coi như làm lại từ hôm nay.
  const to = c.end >= from ? c.end : addWorkdays(from, rem, dpw);
  return { from, to, rem };
}

// ── Tải theo ngày / tuần ────────────────────────────────────────────────────

export interface DayDemand { planned: number; interrupt: number }

/** Nhu cầu ngày công theo từng ngày làm việc (≥ hôm nay) của MỘT người. */
export function dayDemand(member: TeamMember, commits: TeamCommit[], today: string): Map<string, DayDemand> {
  const dpw = member.daysPerWeek;
  const map = new Map<string, DayDemand>();
  const add = (d: string, planned: number, interrupt: number) => {
    const cur = map.get(d) ?? { planned: 0, interrupt: 0 };
    cur.planned += planned; cur.interrupt += interrupt;
    map.set(d, cur);
  };
  for (const c of commits) {
    if (c.memberId !== member.id || !isOpen(c)) continue;
    if (c.kind === 'sprint') {
      if (c.end < today) continue;
      for (const d of workdays(c.start > today ? c.start : today, c.end, dpw)) add(d, c.allocPct / 100, 0);
      continue;
    }
    if (c.kind !== 'task') continue; // 'due': không biết khối lượng → không tính tải
    const w = demandWindow(c, today, dpw);
    const days = workdays(w.from, w.to, dpw);
    if (!days.length || w.rem <= 0) continue;
    const per = w.rem / days.length;
    for (const d of days) add(d, c.interrupt ? 0 : per, c.interrupt ? per : 0);
  }
  return map;
}

export interface WeekLoad {
  /** Thứ 2 của tuần. */
  week: string;
  /** Tải so với sức chứa đã trừ dự phòng (100 = vừa khít). */
  pct: number;
  /** Ngày công đã xếp (không tính chen ngang). */
  planned: number;
  /** Ngày công việc chen ngang. */
  interrupt: number;
  /** Số ngày làm việc còn lại của tuần (từ hôm nay). */
  days: number;
  /** Sức chứa xếp kế hoạch = days − buffer. */
  cap: number;
  /** Ngày công dự phòng cho việc chen ngang. */
  buffer: number;
}

/** Tải một tuần. `null` khi tuần đã qua hẳn (không còn ngày làm việc nào từ hôm nay). */
export function weekLoad(member: TeamMember, demand: Map<string, DayDemand>, week: string, today: string): WeekLoad | null {
  const from = week > today ? week : today;
  const days = workdays(from, addDays(week, 6), member.daysPerWeek);
  if (!days.length) return null;
  let planned = 0; let interrupt = 0;
  for (const d of days) { const x = demand.get(d); if (x) { planned += x.planned; interrupt += x.interrupt; } }
  const buffer = (days.length * member.bufferPct) / 100;
  const cap = days.length - buffer;
  const eff = planned + Math.max(0, interrupt - buffer);
  const pct = cap > EPS ? Math.round((eff / cap) * 100) : eff > EPS ? 999 : 0;
  return { week, pct, planned: r2(planned), interrupt: r2(interrupt), days: days.length, cap: r2(cap), buffer: r2(buffer) };
}

export type LoadLevel = 'ok' | 'tight' | 'over';
/** ≤85% thoải mái · 85–100% sát · >100% vượt phần xếp kế hoạch (đang ăn vào dự phòng). */
export const loadLevel = (pct: number): LoadLevel => (pct > 100 ? 'over' : pct > 85 ? 'tight' : 'ok');

// ── Dự báo trễ hạn ──────────────────────────────────────────────────────────

const PRI_RANK: Record<TeamPriority, number> = { urgent: 0, high: 1, normal: 2 };

/** Thứ tự một người làm việc: chen ngang → cam kết cứng → hạn gần → ưu tiên → tạo trước. */
function workOrder(a: TeamCommit, b: TeamCommit): number {
  return Number(b.interrupt) - Number(a.interrupt)
    || Number(b.firm) - Number(a.firm)
    || a.end.localeCompare(b.end)
    || PRI_RANK[a.priority] - PRI_RANK[b.priority]
    || a.createdAt - b.createdAt;
}

export const SIM_HORIZON = 180;

/**
 * Xếp lịch thử cho MỘT người từ hôm nay: trả về ngày xong dự kiến của từng việc có
 * mốc còn mở (`null` = không xếp nổi trong SIM_HORIZON ngày, vd sprint chiếm 100%).
 */
export function simulate(member: TeamMember, commits: TeamCommit[], today: string): Map<string, string | null> {
  const dpw = member.daysPerWeek;
  const mine = commits.filter((c) => c.memberId === member.id && isOpen(c));
  const sprints = mine.filter((c) => c.kind === 'sprint');
  const tasks = mine.filter((c) => c.kind === 'task').sort(workOrder)
    .map((c) => ({ c, rem: remaining(c, today, dpw) }));
  const out = new Map<string, string | null>();
  for (const t of tasks) out.set(t.c.id, null);
  let left = tasks.filter((t) => t.rem > EPS).length;
  for (const t of tasks) if (t.rem <= EPS) out.set(t.c.id, today);
  let d = today;
  for (let i = 0; i < SIM_HORIZON && left > 0; i++, d = addDays(d, 1)) {
    if (!isWorkday(d, dpw)) continue;
    let free = 1;
    for (const s of sprints) if (s.start <= d && d <= s.end) free -= s.allocPct / 100;
    if (free <= EPS) continue;
    for (const t of tasks) {
      if (t.rem <= EPS || t.c.start > d) continue;
      const use = Math.min(free, t.rem);
      t.rem -= use; free -= use;
      if (t.rem <= EPS) { out.set(t.c.id, d); left--; }
      if (free <= EPS) break;
    }
  }
  return out;
}

/** Số ngày LÀM VIỆC trễ so với hạn (0 = kịp; -1 = không xếp nổi). */
export function slipDays(c: TeamCommit, finish: string | null | undefined, dpw = DEFAULT_DAYS): number {
  if (finish === null || finish === undefined) return -1;
  if (finish <= c.end) return 0;
  return workdays(addDays(c.end, 1), finish, dpw).length;
}

// ── Cảnh báo ────────────────────────────────────────────────────────────────

export type TeamWarning =
  /** Xếp thực tế thì việc này xong sau hạn (`days` = -1: không xếp nổi). */
  | { type: 'slip'; commitId: string; days: number; finish: string | null }
  /** Tuần có tải vượt sức chứa xếp kế hoạch. */
  | { type: 'overload'; week: string; pct: number }
  /** Nhiều mốc dồn vào cùng ngày / hai ngày làm việc liền nhau. */
  | { type: 'dense'; commitIds: string[]; from: string; to: string }
  /** Hạn đã qua mà việc chưa xong. */
  | { type: 'overdue'; commitId: string; days: number };

export const WARN_WEEKS = 8;

export function warnings(member: TeamMember, commits: TeamCommit[], today: string): TeamWarning[] {
  const dpw = member.daysPerWeek;
  const mine = commits.filter((c) => c.memberId === member.id && isOpen(c));
  const out: TeamWarning[] = [];

  for (const c of mine) {
    if (c.end < today) out.push({ type: 'overdue', commitId: c.id, days: workdays(addDays(c.end, 1), today, dpw).length });
  }

  const sim = simulate(member, commits, today);
  for (const c of mine) {
    if (c.kind !== 'task' || c.end < today) continue; // quá hạn đã báo ở trên
    const finish = sim.get(c.id);
    const days = slipDays(c, finish, dpw);
    if (days !== 0) out.push({ type: 'slip', commitId: c.id, days, finish: finish ?? null });
  }

  const demand = dayDemand(member, commits, today);
  let wk = mondayOf(today);
  for (let i = 0; i < WARN_WEEKS; i++, wk = addDays(wk, 7)) {
    const l = weekLoad(member, demand, wk, today);
    if (l && l.pct > 100) out.push({ type: 'overload', week: wk, pct: l.pct });
  }

  // Mốc dồn: gom các hạn cách nhau không quá một ngày làm việc thành cụm ≥ 2.
  const ends = mine.filter((c) => c.kind !== 'sprint' && c.end >= today).sort((a, b) => a.end.localeCompare(b.end));
  let cluster: TeamCommit[] = [];
  const flush = () => {
    if (cluster.length >= 2) out.push({ type: 'dense', commitIds: cluster.map((c) => c.id), from: cluster[0].end, to: cluster[cluster.length - 1].end });
    cluster = [];
  };
  for (const c of ends) {
    const last = cluster[cluster.length - 1];
    if (last && workdays(last.end, c.end, dpw).length > 2) flush();
    cluster.push(c);
  }
  flush();
  return out;
}

// ── Thử nhận việc (what-if) ─────────────────────────────────────────────────

export interface TeamImpact {
  /** Chính việc đang nhập: ngày xong dự kiến + số ngày trễ (task). */
  self: { finish: string | null; days: number } | null;
  /** Các việc KHÁC bị đẩy trễ thêm vì việc đang nhập. */
  pushed: { commit: TeamCommit; before: number; after: number; finish: string | null }[];
  /** Tải các tuần mà việc đang nhập chạm tới: trước → sau. */
  weeks: { week: string; before: number; after: number; days: number }[];
}

/**
 * Hệ quả của việc thêm / sửa `draft` (cùng id thì thay bản cũ). App chỉ TÍNH và
 * hiện ra — không tự dời hạn việc nào.
 */
export function impact(member: TeamMember, commits: TeamCommit[], draft: TeamCommit, today: string): TeamImpact {
  const dpw = member.daysPerWeek;
  const base = commits.filter((c) => c.id !== draft.id);
  const next = [...base, draft];
  const simA = simulate(member, base, today);
  const simB = simulate(member, next, today);

  let self: TeamImpact['self'] = null;
  if (draft.kind === 'task' && isOpen(draft) && draft.memberId === member.id) {
    const finish = simB.get(draft.id) ?? null;
    self = { finish, days: slipDays(draft, finish, dpw) };
  }

  const pushed: TeamImpact['pushed'] = [];
  for (const c of base) {
    if (c.memberId !== member.id || c.kind !== 'task' || !isOpen(c)) continue;
    const before = slipDays(c, simA.get(c.id), dpw);
    const after = slipDays(c, simB.get(c.id), dpw);
    const worse = after === -1 ? before !== -1 : before !== -1 && after > before;
    if (worse) pushed.push({ commit: c, before, after, finish: simB.get(c.id) ?? null });
  }
  pushed.sort((a, b) => Number(b.commit.firm) - Number(a.commit.firm) || a.commit.end.localeCompare(b.commit.end));

  const weeks: TeamImpact['weeks'] = [];
  if (isOpen(draft) && draft.memberId === member.id) {
    const dA = dayDemand(member, base, today);
    const dB = dayDemand(member, next, today);
    const first = mondayOf(draft.start > today ? draft.start : today);
    const lastDay = draft.end >= today ? draft.end : (self?.finish ?? today);
    let wk = first;
    for (let i = 0; i < 26 && wk <= lastDay; i++, wk = addDays(wk, 7)) {
      const a = weekLoad(member, dA, wk, today);
      const b = weekLoad(member, dB, wk, today);
      if (a && b) weeks.push({ week: wk, before: a.pct, after: b.pct, days: b.days });
    }
  }
  return { self, pushed, weeks };
}

// ── Validate / chuẩn hoá ────────────────────────────────────────────────────

const pickEnum = <T extends string>(v: unknown, all: readonly T[], fallback: T): T =>
  (all as readonly string[]).includes(String(v)) ? (v as T) : fallback;

function cleanText(raw: unknown, max: number, label: string, required = false): string {
  const s = String(raw ?? '').trim();
  if (required && !s) throw new Error(`${label} là bắt buộc.`);
  if (s.length > max) throw new Error(`${label} quá dài (tối đa ${max} ký tự).`);
  return s;
}

function cleanDate(raw: unknown, label: string): string {
  const s = String(raw ?? '');
  if (!parseDate(s)) throw new Error(`${label} không hợp lệ (cần dạng YYYY-MM-DD).`);
  return s;
}

function cleanNum(raw: unknown, min: number, max: number, label: string): number {
  const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} phải từ ${min} đến ${max}.`);
  return n;
}

export function cleanAliases(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(',');
  const out: string[] = [];
  for (const p of parts) {
    const a = p.trim().slice(0, TEAM_LIMITS.alias);
    if (a && !out.some((x) => x.toLowerCase() === a.toLowerCase())) out.push(a);
    if (out.length >= TEAM_LIMITS.aliases) break;
  }
  return out;
}

export function buildMember(raw: Record<string, unknown>, now = Date.now()): TeamMember {
  return {
    id: globalThis.crypto.randomUUID(),
    name: cleanText(raw.name, TEAM_LIMITS.name, 'Tên thành viên', true),
    role: cleanText(raw.role, TEAM_LIMITS.role, 'Vai trò'),
    aliases: cleanAliases(raw.aliases),
    daysPerWeek: 'daysPerWeek' in raw ? Math.round(cleanNum(raw.daysPerWeek, 1, 7, 'Số ngày làm việc mỗi tuần')) : DEFAULT_DAYS,
    bufferPct: 'bufferPct' in raw ? Math.round(cleanNum(raw.bufferPct, 0, 80, 'Tỉ lệ dự phòng')) : DEFAULT_BUFFER,
    active: raw.active !== false,
    createdAt: now,
    updatedAt: now,
  };
}

export function patchMember(cur: TeamMember, raw: Record<string, unknown>, now = Date.now()): TeamMember {
  const next: TeamMember = { ...cur, aliases: [...cur.aliases] };
  if ('name' in raw) next.name = cleanText(raw.name, TEAM_LIMITS.name, 'Tên thành viên', true);
  if ('role' in raw) next.role = cleanText(raw.role, TEAM_LIMITS.role, 'Vai trò');
  if ('aliases' in raw) next.aliases = cleanAliases(raw.aliases);
  if ('daysPerWeek' in raw) next.daysPerWeek = Math.round(cleanNum(raw.daysPerWeek, 1, 7, 'Số ngày làm việc mỗi tuần'));
  if ('bufferPct' in raw) next.bufferPct = Math.round(cleanNum(raw.bufferPct, 0, 80, 'Tỉ lệ dự phòng'));
  if ('active' in raw) next.active = raw.active !== false;
  next.updatedAt = now;
  return next;
}

/** Số ngày công: 0,5 … 365, làm tròn về bước 0,5. */
function cleanEffort(raw: unknown): number {
  const n = cleanNum(raw, 0.5, TEAM_LIMITS.effort, 'Số ngày công');
  return Math.round(n * 2) / 2;
}

/** Khoảng thời gian + khối lượng theo loại — dùng chung cho tạo mới và sửa. */
function shape(kind: TeamKind, raw: Record<string, unknown>, dpw: number): Pick<TeamCommit, 'start' | 'end' | 'effort' | 'allocPct'> {
  const start = cleanDate(raw.start, 'Ngày bắt đầu');
  if (kind === 'sprint') {
    const end = cleanDate(raw.end, 'Ngày kết thúc sprint');
    if (end < start) throw new Error('Ngày kết thúc sprint phải từ ngày bắt đầu trở đi.');
    return { start, end, effort: 0, allocPct: Math.round(cleanNum(raw.allocPct, 5, 100, '% phân bổ')) };
  }
  if (kind === 'due') {
    const end = cleanDate(raw.end, 'Hạn');
    if (end < start) throw new Error('Hạn phải từ ngày bắt đầu trở đi.');
    return { start, end, effort: 0, allocPct: 0 };
  }
  const effort = cleanEffort(raw.effort);
  // Không gửi hạn → tự tính từ ngày bắt đầu + số ngày công.
  const end = raw.end === undefined || raw.end === null || raw.end === '' ? addWorkdays(start, effort, dpw) : cleanDate(raw.end, 'Hạn');
  if (end < start) throw new Error('Hạn phải từ ngày bắt đầu trở đi.');
  return { start, end, effort, allocPct: 0 };
}

/** Tạo cam kết mới. `dpw` = số ngày làm việc/tuần của người nhận (để tự tính hạn). */
export function buildCommit(raw: Record<string, unknown>, dpw = DEFAULT_DAYS, now = Date.now()): TeamCommit {
  const kind = pickEnum(raw.kind, TEAM_KINDS, 'task');
  const s = shape(kind, raw, dpw);
  return {
    id: globalThis.crypto.randomUUID(),
    memberId: cleanText(raw.memberId, 80, 'Người nhận', true),
    title: cleanText(raw.title, TEAM_LIMITS.title, 'Tên việc', true),
    project: cleanText(raw.project, TEAM_LIMITS.project, 'Dự án'),
    kind,
    ...s,
    firm: raw.firm === true,
    interrupt: kind === 'task' && raw.interrupt === true,
    priority: pickEnum(raw.priority, TEAM_PRIORITIES, 'normal'),
    status: pickEnum(raw.status, TEAM_STATUSES, 'todo'),
    note: cleanText(raw.note, TEAM_LIMITS.note, 'Ghi chú'),
    source: raw.source === 'ai' ? 'ai' : 'manual', // 'focus' chỉ do server gán khi đồng bộ
    focusId: '',
    origEnd: s.end,
    moved: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** Áp các field CÓ MẶT trong `raw`. Hạn bị đẩy ra sau thì đếm thêm một lần dời. */
export function patchCommit(cur: TeamCommit, raw: Record<string, unknown>, dpw = DEFAULT_DAYS, now = Date.now()): TeamCommit {
  const next: TeamCommit = { ...cur };
  if ('memberId' in raw) next.memberId = cleanText(raw.memberId, 80, 'Người nhận', true);
  if ('title' in raw) next.title = cleanText(raw.title, TEAM_LIMITS.title, 'Tên việc', true);
  if ('project' in raw) next.project = cleanText(raw.project, TEAM_LIMITS.project, 'Dự án');
  if ('kind' in raw) next.kind = pickEnum(raw.kind, TEAM_KINDS, 'task');
  if (['kind', 'start', 'end', 'effort', 'allocPct'].some((k) => k in raw)) {
    Object.assign(next, shape(next.kind, {
      start: 'start' in raw ? raw.start : cur.start,
      end: 'end' in raw ? raw.end : cur.end,
      effort: 'effort' in raw ? raw.effort : cur.effort,
      allocPct: 'allocPct' in raw ? raw.allocPct : cur.allocPct,
    }, dpw));
    if (next.end > cur.end) next.moved = cur.moved + 1;
  }
  if ('firm' in raw) next.firm = raw.firm === true;
  if ('interrupt' in raw) next.interrupt = raw.interrupt === true;
  if (next.kind !== 'task') next.interrupt = false;
  if ('priority' in raw) next.priority = pickEnum(raw.priority, TEAM_PRIORITIES, cur.priority);
  if ('status' in raw) next.status = pickEnum(raw.status, TEAM_STATUSES, cur.status);
  if ('note' in raw) next.note = cleanText(raw.note, TEAM_LIMITS.note, 'Ghi chú');
  next.updatedAt = now;
  return next;
}

/** Chuẩn hoá khi ĐỌC kho (dữ liệu cũ / sửa tay không làm UI vỡ). `null` = bỏ dòng hỏng. */
export function normalizeMember(x: Partial<TeamMember>): TeamMember | null {
  const id = String(x.id ?? ''); const name = String(x.name ?? '').trim();
  if (!id || !name) return null;
  const num = (v: unknown, min: number, max: number, dflt: number) => (typeof v === 'number' && v >= min && v <= max ? Math.round(v) : dflt);
  return {
    id, name,
    role: String(x.role ?? ''),
    aliases: Array.isArray(x.aliases) ? x.aliases.map(String) : [],
    daysPerWeek: num(x.daysPerWeek, 1, 7, DEFAULT_DAYS),
    bufferPct: num(x.bufferPct, 0, 80, DEFAULT_BUFFER),
    active: x.active !== false,
    createdAt: typeof x.createdAt === 'number' ? x.createdAt : 0,
    updatedAt: typeof x.updatedAt === 'number' ? x.updatedAt : 0,
  };
}

export function normalizeCommit(x: Partial<TeamCommit>): TeamCommit | null {
  const id = String(x.id ?? '');
  const start = String(x.start ?? ''); const end = String(x.end ?? '');
  if (!id || !parseDate(start) || !parseDate(end) || end < start) return null;
  const kind = pickEnum(x.kind, TEAM_KINDS, 'task');
  const effort = typeof x.effort === 'number' && x.effort > 0 ? x.effort : 0;
  const alloc = typeof x.allocPct === 'number' && x.allocPct > 0 ? Math.min(100, x.allocPct) : 0;
  return {
    id,
    memberId: String(x.memberId ?? ''),
    title: String(x.title ?? ''),
    project: String(x.project ?? ''),
    kind, start, end,
    effort: kind === 'task' ? effort || 1 : 0,
    allocPct: kind === 'sprint' ? alloc || 100 : 0,
    firm: x.firm === true,
    interrupt: kind === 'task' && x.interrupt === true,
    priority: pickEnum(x.priority, TEAM_PRIORITIES, 'normal'),
    status: pickEnum(x.status, TEAM_STATUSES, 'todo'),
    note: String(x.note ?? ''),
    source: pickEnum(x.source, ['manual', 'ai', 'focus'] as const, 'manual'),
    focusId: typeof x.focusId === 'string' ? x.focusId : '',
    origEnd: typeof x.origEnd === 'string' && parseDate(x.origEnd) ? x.origEnd : end,
    moved: typeof x.moved === 'number' ? x.moved : 0,
    createdAt: typeof x.createdAt === 'number' ? x.createdAt : 0,
    updatedAt: typeof x.updatedAt === 'number' ? x.updatedAt : 0,
  };
}
