// Lịch kiểm tra (Check) — lõi THUẦN (không I/O), port từ vhs-infrastructure-monitor (src/shared/checks.ts + engine).
//
// Theo lịch, đọc dữ liệu từ ES / PG / Mongo → hàm phân tích TĨNH (không I/O) → dữ kiện → LUẬT khai báo (nếu/thì,
// khớp đầu tiên) → sự kiện → sự kiện Automation `infra.metric` / `infra.recovered` (watchId `chk:<id>`) → quy tắc →
// kênh gửi, log, báo cáo sự cố — đi chung đường với watch.
//
// An toàn:
//   - Hàm phân tích nằm trong repo (được review), nhận dữ liệu đã đọc và trả dữ kiện — KHÔNG tự đọc DB.
//   - Mọi lệnh đọc khai báo trong `sources`; server chạy qua đúng các đường truy vấn CHỈ ĐỌC sẵn có
//     (lib/automation/checkSources.ts).
//   - Luật là DỮ LIỆU (cây điều kiện), thông dịch bằng danh sách toán tử cố định — không eval, không regex.
//
// File này dùng chung server (route chạy) ↔ renderer (runner, trình soạn) ↔ scripts/check-checks.ts.

import type { WatchSeverity } from './types';

// ── Nguồn đọc ───────────────────────────────────────────────────────────────

export type CheckSourceKind = 'es' | 'pg' | 'mongo';
export const CHECK_SOURCE_KINDS: CheckSourceKind[] = ['es', 'pg', 'mongo'];

export interface CheckSource {
  /** Tên dùng trong biến `{{<tên>.<field>}}` của nguồn sau và làm khoá đầu vào của hàm phân tích. */
  name: string;
  connectionId: string;
  kind: CheckSourceKind;
  /** ES: index/alias, `a,b*`. */
  index?: string;
  /** ES: `hits` = quét mọi document (scroll); `aggs` = một lần _search, mỗi bucket của aggregation đầu tiên là một dòng. */
  esMode?: 'hits' | 'aggs';
  /** ES: body _search (JSON). Mongo: filter (find) hoặc pipeline (aggregate). PG: câu SQL (SELECT / WITH). */
  query: string;
  /** PG / Mongo: database. */
  db?: string;
  /** Mongo: collection. */
  coll?: string;
  mongoOp?: 'find' | 'aggregate';
}

export const CHECK_MAX_SOURCES = 5;
/** Trần số dòng một nguồn — vượt là LẦN CHẠY LỖI (không cắt bớt âm thầm). */
export const CHECK_ROW_MAX = 50_000;
/** Mongo find lật trang 200 dòng/lần → trần thấp hơn; quá trần nên gom nhóm bằng aggregate. */
export const CHECK_MONGO_FIND_MAX = 20_000;
export const CHECK_SOURCE_TIMEOUT_MS = 60_000;
/** Trần số dữ kiện / số sự kiện một lần chạy. */
export const CHECK_FACT_MAX = 20_000;
export const CHECK_EVENT_MAX = 500;
/** Số sự kiện liệt kê trong tin cảnh báo. */
export const CHECK_EVENTS_IN_ALERT = 20;

// ── Luật ────────────────────────────────────────────────────────────────────

export type RuleOp =
  | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'in' | 'not_in' | 'contains' | 'not_contains' | 'starts_with'
  | 'exists' | 'not_exists' | 'between' | 'is_true' | 'is_false';

export const RULE_OPS: { id: RuleOp; label: string; arity: 0 | 1 | 2; list?: boolean }[] = [
  { id: 'eq', label: '=', arity: 1 },
  { id: 'neq', label: '≠', arity: 1 },
  { id: 'gt', label: '>', arity: 1 },
  { id: 'gte', label: '≥', arity: 1 },
  { id: 'lt', label: '<', arity: 1 },
  { id: 'lte', label: '≤', arity: 1 },
  { id: 'between', label: 'trong khoảng', arity: 2 },
  { id: 'in', label: 'thuộc', arity: 1, list: true },
  { id: 'not_in', label: 'không thuộc', arity: 1, list: true },
  { id: 'contains', label: 'chứa', arity: 1 },
  { id: 'not_contains', label: 'không chứa', arity: 1 },
  { id: 'starts_with', label: 'bắt đầu bằng', arity: 1 },
  { id: 'is_true', label: 'là đúng', arity: 0 },
  { id: 'is_false', label: 'là sai', arity: 0 },
  { id: 'exists', label: 'có giá trị', arity: 0 },
  { id: 'not_exists', label: 'trống', arity: 0 },
];
const OP_IDS = new Set(RULE_OPS.map((o) => o.id));
export const ruleOpDef = (op: RuleOp) => RULE_OPS.find((o) => o.id === op);

/** Vế phải: giá trị gõ tay, một field khác của dữ kiện, hoặc tham số của Check. */
export type RuleOperand = { value: unknown } | { ref: string } | { param: string };

export interface RuleLeaf {
  field: string;
  op: RuleOp;
  right?: RuleOperand;
  /** Chỉ `between`: cận trên. */
  right2?: RuleOperand;
}
export type RuleCond = { all: RuleCond[] } | { any: RuleCond[] } | { not: RuleCond } | RuleLeaf;

export type RuleAction =
  | { action: 'ignore' }
  | { action: 'event'; severity: WatchSeverity; /** `{{field}}` thay bằng giá trị dữ kiện. */ title: string };

export interface CheckRule {
  id: string;
  /** Ghi chú người đọc ("IP nội bộ — bỏ qua"). */
  label?: string;
  when: RuleCond;
  then: RuleAction;
}

export const RULE_MAX = 50;
export const RULE_COND_MAX = 20;
export const RULE_DEPTH_MAX = 5;

export type Fact = Record<string, unknown>;

/** Lấy giá trị theo path chấm `a.b.c` (mảng thì giữ nguyên mảng). */
export function getPath(o: unknown, path: string): unknown {
  if (!path) return undefined;
  if (o && typeof o === 'object' && path in (o as object)) return (o as Record<string, unknown>)[path];
  let cur: unknown = o;
  for (const k of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

function operand(o: RuleOperand | undefined, fact: Fact, params: Record<string, unknown>): unknown {
  if (!o) return undefined;
  if ('ref' in o) return getPath(fact, o.ref);
  if ('param' in o) return params[o.param];
  return o.value;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Số hoặc chuỗi số → số; còn lại null. */
function toNum(v: unknown): number | null {
  if (isNum(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  if (typeof v === 'boolean') return null;
  return null;
}
function toBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 1 || v === '1') return true;
  if (v === 'false' || v === 0 || v === '0') return false;
  return null;
}
const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

function asList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  return v === undefined || v === null ? [] : [v];
}

function looseEq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null) return na === nb;
  const ba = typeof a === 'boolean' ? a : null;
  const bb = typeof b === 'boolean' ? b : null;
  if (ba !== null || bb !== null) return toBool(a) === toBool(b);
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a) === String(b);
}

function compareOrd(a: unknown, b: unknown): number | null {
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null) return na - nb;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

function leafMatch(c: RuleLeaf, fact: Fact, params: Record<string, unknown>): boolean {
  const left = getPath(fact, c.field);
  const right = operand(c.right, fact, params);
  switch (c.op) {
    case 'exists': return !empty(left);
    case 'not_exists': return empty(left);
    case 'is_true': return toBool(left) === true;
    case 'is_false': return toBool(left) === false;
    case 'eq': return Array.isArray(left) ? left.some((x) => looseEq(x, right)) : looseEq(left, right);
    case 'neq': return Array.isArray(left) ? !left.some((x) => looseEq(x, right)) : !looseEq(left, right);
    case 'gt': case 'gte': case 'lt': case 'lte': {
      const d = compareOrd(Array.isArray(left) ? left.length : left, right);
      if (d === null) return false;
      return c.op === 'gt' ? d > 0 : c.op === 'gte' ? d >= 0 : c.op === 'lt' ? d < 0 : d <= 0;
    }
    case 'between': {
      const hi = operand(c.right2, fact, params);
      const v = Array.isArray(left) ? left.length : left;
      const d1 = compareOrd(v, right);
      const d2 = compareOrd(v, hi);
      return d1 !== null && d2 !== null && d1 >= 0 && d2 <= 0;
    }
    case 'in': case 'not_in': {
      const list = asList(right);
      const hit = Array.isArray(left) ? left.some((x) => list.some((y) => looseEq(x, y))) : list.some((y) => looseEq(left, y));
      return c.op === 'in' ? hit : !hit;
    }
    case 'contains': case 'not_contains': {
      const hit = Array.isArray(left)
        ? left.some((x) => looseEq(x, right))
        : typeof left === 'string' && right !== undefined && right !== null && left.toLowerCase().includes(String(right).toLowerCase());
      return c.op === 'contains' ? hit : !hit;
    }
    case 'starts_with':
      return typeof left === 'string' && right !== undefined && right !== null && left.toLowerCase().startsWith(String(right).toLowerCase());
    default:
      return false;
  }
}

export function condMatch(c: RuleCond, fact: Fact, params: Record<string, unknown> = {}, depth = 0): boolean {
  if (depth > RULE_DEPTH_MAX) return false;
  if ('all' in c) return c.all.every((x) => condMatch(x, fact, params, depth + 1));
  if ('any' in c) return c.any.some((x) => condMatch(x, fact, params, depth + 1));
  if ('not' in c) return !condMatch(c.not, fact, params, depth + 1);
  return leafMatch(c, fact, params);
}

/** Thay `{{field}}` bằng giá trị dữ kiện (mảng nối bằng ", "; số giữ nguyên). Chỉ chèn chữ — không có logic. */
export function renderFactText(tpl: string, fact: Fact, params: Record<string, unknown> = {}): string {
  return tpl.replace(/\{\{\s*([\w.$-]+)\s*\}\}/g, (_m, k: string) => {
    const v = k.startsWith('param.') ? params[k.slice(6)] : getPath(fact, k);
    if (v === undefined || v === null) return '';
    if (Array.isArray(v)) return v.slice(0, 20).map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') + (v.length > 20 ? ` …(+${v.length - 20})` : '');
    if (typeof v === 'object') return JSON.stringify(v).slice(0, 300);
    return String(v);
  }).slice(0, 500);
}

export interface RuleOutcome {
  /** Chỉ số luật khớp (0-based); -1 = rơi vào "Ngược lại". */
  rule: number;
  action: RuleAction;
}

/** Xét luật từ trên xuống, khớp đầu tiên thì dừng; không luật nào khớp → `otherwise`. */
export function evaluateRules(rules: CheckRule[], otherwise: RuleAction, fact: Fact, params: Record<string, unknown> = {}): RuleOutcome {
  for (let i = 0; i < rules.length; i++) {
    if (condMatch(rules[i].when, fact, params)) return { rule: i, action: rules[i].then };
  }
  return { rule: -1, action: otherwise };
}

/** Kiểm tra cấu trúc luật (lúc lưu). `fields` = field dữ kiện đã biết (rỗng = không kiểm tên field). */
export function validateRules(rules: unknown, otherwise: unknown, fields: string[] = [], params: string[] = []): string[] {
  const errs: string[] = [];
  if (!Array.isArray(rules)) return ['rules phải là mảng'];
  if (rules.length > RULE_MAX) errs.push(`Tối đa ${RULE_MAX} luật`);
  const known = new Set(fields);
  const checkAction = (a: unknown, where: string) => {
    const x = a as RuleAction | undefined;
    if (!x || (x.action !== 'ignore' && x.action !== 'event')) errs.push(`${where}: hành động phải là "event" hoặc "ignore"`);
    else if (x.action === 'event') {
      if (!['critical', 'warning', 'info'].includes(x.severity)) errs.push(`${where}: mức độ không hợp lệ`);
      if (typeof x.title !== 'string' || !x.title.trim()) errs.push(`${where}: cần tiêu đề sự kiện`);
    }
  };
  const walk = (c: unknown, where: string, depth: number): boolean /* bắt-tất-cả */ => {
    if (depth > RULE_DEPTH_MAX) {
      errs.push(`${where}: lồng quá ${RULE_DEPTH_MAX} cấp`);
      return false;
    }
    if (!c || typeof c !== 'object') {
      errs.push(`${where}: điều kiện rỗng`);
      return false;
    }
    const o = c as Record<string, unknown>;
    if (Array.isArray(o.all) || Array.isArray(o.any)) {
      const list = (o.all ?? o.any) as unknown[];
      if (list.length > RULE_COND_MAX) errs.push(`${where}: tối đa ${RULE_COND_MAX} điều kiện một nhóm`);
      const flags = list.map((x, i) => walk(x, `${where} › điều kiện ${i + 1}`, depth + 1));
      // Nhóm "tất cả" rỗng = luôn đúng.
      return Array.isArray(o.all) ? flags.every(Boolean) : flags.some(Boolean);
    }
    if (o.not) {
      walk(o.not, `${where} › KHÔNG`, depth + 1);
      return false;
    }
    const leaf = o as unknown as RuleLeaf;
    if (typeof leaf.field !== 'string' || !leaf.field.trim()) errs.push(`${where}: chưa chọn field`);
    else if (known.size && !known.has(leaf.field) && !known.has(leaf.field.split('.')[0])) errs.push(`${where}: field "${leaf.field}" không có trong dữ kiện`);
    if (!OP_IDS.has(leaf.op)) errs.push(`${where}: toán tử "${String(leaf.op)}" không hợp lệ`);
    const def = ruleOpDef(leaf.op);
    for (const [k, r] of [['vế phải', leaf.right], ['cận trên', leaf.right2]] as const) {
      if (!r) continue;
      if ('param' in r && params.length && !params.includes(r.param)) errs.push(`${where}: tham số "${r.param}" không tồn tại`);
      if ('ref' in r && known.size && !known.has(r.ref)) errs.push(`${where}: ${k} trỏ tới field "${r.ref}" không có`);
    }
    if (def && def.arity >= 1 && !leaf.right) errs.push(`${where}: thiếu giá trị so sánh`);
    if (def && def.arity === 2 && !leaf.right2) errs.push(`${where}: thiếu cận trên`);
    return false;
  };
  let catchAllAt = -1;
  (rules as CheckRule[]).forEach((r, i) => {
    const where = `Luật ${i + 1}`;
    if (catchAllAt >= 0) errs.push(`${where}: không bao giờ được xét — luật ${catchAllAt + 1} luôn khớp trước`);
    const all = walk(r?.when, where, 0);
    checkAction(r?.then, where);
    if (all && catchAllAt < 0) catchAllAt = i;
  });
  checkAction(otherwise, 'Ngược lại');
  return errs;
}

// ── Check ───────────────────────────────────────────────────────────────────

export type CheckMode = 'event' | 'state';

/**
 * Lịch chạy. `every`: mỗi N giây. `daily`: giờ cố định trong ngày (giờ MÁY này), lọc theo thứ (0 = CN … 6 = T7;
 * rỗng = mọi ngày). Không dùng cron: DevBox không kéo thêm thư viện cho một ô ít ai cần, và hai dạng này phủ gần hết.
 */
export interface CheckSchedule {
  kind: 'every' | 'daily';
  everySec?: number;
  /** "HH:mm". */
  at?: string;
  days?: number[];
}
export const CHECK_MIN_EVERY_SEC = 60;

export interface CheckWindow {
  /** since-last: quét từ mốc lần chạy trước (không hở, không chồng). sliding: luôn quét `slidingSec` gần nhất. */
  mode: 'since-last' | 'sliding';
  slidingSec: number;
  /** Lùi mốc cuối để chờ dữ liệu ghi vào DB chậm (giây). */
  lagSec: number;
  /** Lỡ nhịp lâu: chạy bù một lần, tối đa chừng này giây. */
  maxCatchupSec: number;
}

export interface Check {
  id: string;
  name: string;
  enabled: boolean;
  tags: string[];
  note: string;
  type: string;
  params: Record<string, unknown>;
  sources: CheckSource[];
  rules: CheckRule[];
  otherwise: RuleAction;
  schedule: CheckSchedule;
  window: CheckWindow;
  mode: CheckMode;
  /** event: cùng key không báo lại trong khoảng này (giây). */
  dedupSec: number;
  /** state: `check` = một cảnh báo cho cả Check; `key` = mỗi key một cảnh báo (tối đa CHECK_STATE_KEY_MAX). */
  groupBy: 'check' | 'key';
  /** state: số lần chạy liên tiếp không còn vi phạm mới coi là hồi phục. */
  recoverRuns: number;
  notifyRecovery: boolean;
  /** Lỗi liên tiếp N lần → cảnh báo "Lịch kiểm tra không chạy được". 0 = tắt. */
  failAlertAfter: number;
}
export const CHECK_STATE_KEY_MAX = 50;

/** watchId của sự kiện sinh từ Check — quy tắc chọn Check qua id này (điều kiện `watchId` / `checkId`). */
export const CHECK_WATCH_PREFIX = 'chk:';
export const checkWatchId = (checkId: string) => `${CHECK_WATCH_PREFIX}${checkId}`;
export const CHECK_METRIC_EVENTS = 'checkEvents';
export const CHECK_METRIC_ERROR = 'checkError';

// ── Kết quả chạy ────────────────────────────────────────────────────────────

export interface CheckEventOut {
  key: string;
  severity: WatchSeverity;
  title: string;
  rule: number;
  fact: Fact;
}

export interface CheckSourceStat {
  name: string;
  rows: number;
  tookMs: number;
  error?: string;
}

export interface CheckFactOut {
  key: string;
  fact: Fact;
  rule: number;
  action: RuleAction['action'];
  severity?: WatchSeverity;
  title?: string;
  /** Sự kiện bị bỏ vì đã báo trong dedupSec. */
  dropped?: 'dedup';
}

export type CheckRunStatus = 'ok' | 'error';

export interface CheckRunResult {
  status: CheckRunStatus;
  error?: string;
  window: { from: number; to: number };
  startedAt: number;
  tookMs: number;
  sources: CheckSourceStat[];
  factCount: number;
  /** Dữ kiện kèm luật khớp (cắt ở FACTS_TO_UI dòng đầu). */
  facts: CheckFactOut[];
  /** Field dữ kiện quan sát được (gợi ý cho trình soạn luật). */
  factFields: string[];
  events: CheckEventOut[];
}
export const FACTS_TO_UI = 500;

// ── Lịch + cửa sổ ───────────────────────────────────────────────────────────

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** Lần chạy kế tiếp SAU `after` (epoch ms). `daily` tính theo giờ địa phương của máy. */
export function nextRunAfter(s: CheckSchedule, after: number): number {
  if (s.kind === 'daily') {
    const m = HHMM.exec(s.at ?? '');
    if (!m) return after + 3600_000;
    const days = (s.days ?? []).filter((d) => d >= 0 && d <= 6);
    const d = new Date(after);
    d.setSeconds(0, 0);
    d.setHours(Number(m[1]), Number(m[2]));
    for (let i = 0; i < 8; i++) {
      const t = new Date(d);
      t.setDate(d.getDate() + i);
      t.setHours(Number(m[1]), Number(m[2]), 0, 0);
      if (t.getTime() > after && (!days.length || days.includes(t.getDay()))) return t.getTime();
    }
    return after + 86400_000;
  }
  return after + Math.max(CHECK_MIN_EVERY_SEC, s.everySec ?? 3600) * 1000;
}

/** Khoảng giữa hai lần chạy (để đoán cửa sổ lần chạy đầu của since-last). */
export function periodMs(s: CheckSchedule, now: number): number {
  if (s.kind === 'every') return Math.max(CHECK_MIN_EVERY_SEC, s.everySec ?? 3600) * 1000;
  const a = nextRunAfter(s, now);
  return Math.max(60_000, nextRunAfter(s, a) - a);
}

export function computeWindow(c: Pick<Check, 'schedule' | 'window'>, watermark: number | null, now: number): { from: number; to: number } {
  const to = now - c.window.lagSec * 1000;
  let from = c.window.mode === 'sliding' ? to - c.window.slidingSec * 1000 : (watermark ?? to - periodMs(c.schedule, now));
  from = Math.max(from, to - c.window.maxCatchupSec * 1000);
  return { from: Math.min(from, to), to };
}

const DAY_NAMES = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

export function scheduleText(s: CheckSchedule): string {
  if (s.kind === 'every') {
    const sec = s.everySec ?? 3600;
    if (sec % 86400 === 0) return sec === 86400 ? 'Mỗi ngày' : `Mỗi ${sec / 86400} ngày`;
    if (sec % 3600 === 0) return sec === 3600 ? 'Mỗi giờ' : `Mỗi ${sec / 3600} giờ`;
    if (sec % 60 === 0) return `Mỗi ${sec / 60} phút`;
    return `Mỗi ${sec} giây`;
  }
  const days = (s.days ?? []).slice().sort();
  const when = !days.length || days.length === 7 ? 'hằng ngày' : days.join(',') === '1,2,3,4,5' ? 'T2 – T6' : days.map((d) => DAY_NAMES[d]).join(', ');
  return `${s.at ?? '??:??'} ${when}`;
}

// ── Type phân tích ──────────────────────────────────────────────────────────

export type ParamKind = 'string' | 'number' | 'boolean' | 'string[]' | 'source' | 'field';

export interface ParamDef {
  key: string;
  label: string;
  kind: ParamKind;
  default: unknown;
  hint?: string;
  required?: boolean;
}

export interface CheckTypeDef {
  type: string;
  label: string;
  description: string;
  params: ParamDef[];
  /** Field dữ kiện cố định (rỗng = lấy theo dữ liệu, vd passthrough). */
  facts: { key: string; type: 'string' | 'number' | 'boolean' | 'string[]'; label: string }[];
  /** Nguồn mẫu khi chọn type (sửa được). */
  sampleSources?: Omit<CheckSource, 'connectionId'>[];
  /** Luật mẫu khi chọn type. */
  sampleRules?: CheckRule[];
  analyze: (input: Record<string, Fact[]>, ctx: AnalyzeContext) => { key: string; fact: Fact }[];
}

export interface AnalyzeContext {
  window: { from: number; to: number };
  params: Record<string, unknown>;
  /** Tên nguồn đầu tiên — mặc định cho tham số kiểu `source`. */
  firstSource: string;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const pickSource = (input: Record<string, Fact[]>, ctx: AnalyzeContext): Fact[] => {
  const name = String(ctx.params.source ?? '') || ctx.firstSource;
  const rows = input[name];
  if (!rows) throw new Error(`Không có nguồn "${name}"`);
  return rows;
};

/** IP dạng a.b.c.d khớp danh sách ngoại lệ: IP chính xác, CIDR a.b.c.d/n, hoặc tiền tố "10.0.". */
export function ipAllowed(ip: string, list: string[]): boolean {
  const toInt = (s: string) => {
    const p = s.split('.').map(Number);
    return p.length === 4 && p.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) ? ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3] : null;
  };
  const n = toInt(ip);
  for (const raw of list) {
    const e = raw.trim();
    if (!e) continue;
    if (e === ip) return true;
    const m = /^([\d.]+)\/(\d{1,2})$/.exec(e);
    if (m && n !== null) {
      const base = toInt(m[1]);
      const bits = Number(m[2]);
      if (base !== null && bits >= 0 && bits <= 32) {
        const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
        if (((n & mask) >>> 0) === ((base & mask) >>> 0)) return true;
      }
      continue;
    }
    if (e.endsWith('.') && ip.startsWith(e)) return true;
  }
  return false;
}

const RULE_IGNORE_ALLOWED: CheckRule = {
  id: 'r_allow',
  label: 'IP nằm trong ngoại lệ — bỏ qua',
  when: { field: 'allowed', op: 'is_true' },
  then: { action: 'ignore' },
};

export const CHECK_TYPES: CheckTypeDef[] = [
  {
    type: 'passthrough',
    label: 'Mỗi dòng là một dữ kiện',
    description: 'Không phân tích thêm: mỗi dòng truy vấn trả về là một dữ kiện. Hợp với truy vấn đã tự gom nhóm (GROUP BY, $group, aggregation).',
    params: [
      { key: 'source', label: 'Nguồn', kind: 'source', default: '', hint: 'Trống = nguồn đầu tiên' },
      { key: 'keyField', label: 'Field làm khoá chống trùng', kind: 'field', default: '', hint: 'Trống = cả dòng' },
    ],
    facts: [],
    analyze: (input, ctx) => {
      const rows = pickSource(input, ctx);
      const kf = String(ctx.params.keyField ?? '');
      return rows.map((r, i) => ({ key: kf ? str(getPath(r, kf)) || `#${i + 1}` : JSON.stringify(r).slice(0, 200), fact: r }));
    },
  },
  {
    type: 'group-count',
    label: 'Gom nhóm và đếm',
    description: 'Gom các dòng theo một field, đếm số dòng và số giá trị khác nhau của một field khác. Ví dụ: theo IP, đếm số tenant khác nhau.',
    params: [
      { key: 'source', label: 'Nguồn', kind: 'source', default: '', hint: 'Trống = nguồn đầu tiên' },
      { key: 'groupBy', label: 'Gom theo field', kind: 'field', default: '', required: true },
      { key: 'distinctField', label: 'Đếm giá trị khác nhau của field', kind: 'field', default: '' },
    ],
    facts: [
      { key: 'key', type: 'string', label: 'Giá trị gom nhóm' },
      { key: 'count', type: 'number', label: 'Số dòng' },
      { key: 'distinct', type: 'number', label: 'Số giá trị khác nhau' },
      { key: 'values', type: 'string[]', label: 'Các giá trị khác nhau (tối đa 50)' },
    ],
    analyze: (input, ctx) => {
      const rows = pickSource(input, ctx);
      const g = String(ctx.params.groupBy ?? '');
      if (!g) throw new Error('Chưa chọn field gom nhóm');
      const d = String(ctx.params.distinctField ?? '');
      const groups = new Map<string, { count: number; vals: Set<string> }>();
      for (const r of rows) {
        const k = str(getPath(r, g));
        if (!k) continue;
        let e = groups.get(k);
        if (!e) groups.set(k, (e = { count: 0, vals: new Set() }));
        e.count += 1;
        if (d) {
          const v = getPath(r, d);
          for (const x of Array.isArray(v) ? v : [v]) if (x !== null && x !== undefined && x !== '') e.vals.add(str(x));
        }
      }
      return [...groups].map(([k, e]) => ({ key: k, fact: { key: k, count: e.count, distinct: e.vals.size, values: [...e.vals].sort().slice(0, 50) } }));
    },
  },
  {
    type: 'login.ip-multi-tenant',
    label: 'IP đăng nhập nhiều tenant',
    description: 'Từ log đăng nhập, tìm IP đăng nhập vào nhiều tenant trong cửa sổ quét. Có danh sách IP ngoại lệ (NAT văn phòng, VPN, IP đội hỗ trợ).',
    params: [
      { key: 'source', label: 'Nguồn log đăng nhập', kind: 'source', default: '', hint: 'Trống = nguồn đầu tiên' },
      { key: 'ipField', label: 'Field IP', kind: 'field', default: 'ip', required: true },
      { key: 'tenantField', label: 'Field tenant', kind: 'field', default: 'tenantId', required: true },
      { key: 'userField', label: 'Field người dùng', kind: 'field', default: '', hint: 'Tuỳ chọn — để biết IP dùng những tài khoản nào' },
      { key: 'minTenants', label: 'Số tenant tối thiểu', kind: 'number', default: 2 },
      { key: 'allowIps', label: 'IP ngoại lệ', kind: 'string[]', default: [], hint: 'IP, CIDR (10.0.0.0/8) hoặc tiền tố (192.168.)' },
    ],
    facts: [
      { key: 'ip', type: 'string', label: 'IP' },
      { key: 'tenants', type: 'number', label: 'Số tenant' },
      { key: 'tenantList', type: 'string[]', label: 'Danh sách tenant' },
      { key: 'users', type: 'number', label: 'Số tài khoản' },
      { key: 'userList', type: 'string[]', label: 'Danh sách tài khoản' },
      { key: 'logins', type: 'number', label: 'Số lần đăng nhập' },
      { key: 'allowed', type: 'boolean', label: 'Nằm trong IP ngoại lệ' },
    ],
    sampleSources: [
      {
        name: 'logins',
        kind: 'es',
        index: 'login-*',
        esMode: 'hits',
        query: JSON.stringify(
          {
            query: { bool: { filter: [{ term: { action: 'login' } }, { range: { '@timestamp': { gte: '{{window.from}}', lt: '{{window.to}}' } } }] } },
            _source: ['ip', 'tenantId', 'username'],
          },
          null,
          2,
        ),
      },
    ],
    sampleRules: [
      RULE_IGNORE_ALLOWED,
      {
        id: 'r_crit',
        label: 'Từ 3 tenant trở lên',
        when: { field: 'tenants', op: 'gte', right: { value: 3 } },
        then: { action: 'event', severity: 'critical', title: 'IP {{ip}} đăng nhập {{tenants}} tenant: {{tenantList}}' },
      },
      {
        id: 'r_warn',
        label: 'Đạt ngưỡng tham số',
        when: { field: 'tenants', op: 'gte', right: { param: 'minTenants' } },
        then: { action: 'event', severity: 'warning', title: 'IP {{ip}} đăng nhập {{tenants}} tenant: {{tenantList}}' },
      },
    ],
    analyze: (input, ctx) => {
      const rows = pickSource(input, ctx);
      const ipF = String(ctx.params.ipField || 'ip');
      const tF = String(ctx.params.tenantField || 'tenantId');
      const uF = String(ctx.params.userField || '');
      const allow = Array.isArray(ctx.params.allowIps) ? ctx.params.allowIps.map(String) : [];
      const by = new Map<string, { t: Set<string>; u: Set<string>; n: number }>();
      for (const r of rows) {
        const ip = str(getPath(r, ipF));
        const t = str(getPath(r, tF));
        if (!ip || !t) continue;
        let e = by.get(ip);
        if (!e) by.set(ip, (e = { t: new Set(), u: new Set(), n: 0 }));
        e.t.add(t);
        e.n += 1;
        if (uF) {
          const u = str(getPath(r, uF));
          if (u) e.u.add(u);
        }
      }
      const min = Math.max(2, Number(ctx.params.minTenants) || 2);
      const out: { key: string; fact: Fact }[] = [];
      for (const [ip, e] of by) {
        // Chỉ đưa lên dữ kiện IP đã vào ≥ 2 tenant (nhỏ hơn thì không thể là "nhiều tenant") — luật quyết định mức báo.
        if (e.t.size < Math.min(min, 2)) continue;
        out.push({
          key: ip,
          fact: {
            ip,
            tenants: e.t.size,
            tenantList: [...e.t].sort().slice(0, 50),
            users: e.u.size,
            userList: [...e.u].sort().slice(0, 50),
            logins: e.n,
            allowed: ipAllowed(ip, allow),
          },
        });
      }
      return out.sort((a, b) => Number(b.fact.tenants) - Number(a.fact.tenants));
    },
  },
];

export const checkTypeDef = (type: string) => CHECK_TYPES.find((t) => t.type === type);

/** Thông tin type gửi cho portal (bỏ hàm). */
export type CheckTypeInfo = Omit<CheckTypeDef, 'analyze'>;
export const checkTypeInfos = (): CheckTypeInfo[] => CHECK_TYPES.map(({ analyze: _a, ...rest }) => rest);

export const DEFAULT_CHECK: Omit<Check, 'id'> = {
  name: '',
  enabled: true,
  tags: [],
  note: '',
  type: 'group-count',
  params: {},
  sources: [],
  rules: [],
  otherwise: { action: 'ignore' },
  schedule: { kind: 'every', everySec: 3600 },
  window: { mode: 'since-last', slidingSec: 3600, lagSec: 60, maxCatchupSec: 86400 },
  mode: 'event',
  dedupSec: 86400,
  groupBy: 'check',
  recoverRuns: 1,
  notifyRecovery: true,
  failAlertAfter: 3,
};

// ── Đánh giá ────────────────────────────────────────────────────────────────

export interface Evaluated {
  facts: CheckFactOut[];
  factFields: string[];
  events: CheckEventOut[];
  factCount: number;
}

/** Hàm phân tích + luật trên đầu vào đã đọc. Thuần — dùng cho chạy thật, thử chạy và script kiểm. */
export function evaluate(c: Pick<Check, 'type' | 'params' | 'sources' | 'rules' | 'otherwise'>, input: Record<string, Fact[]>, window: { from: number; to: number }): Evaluated {
  const def = checkTypeDef(c.type);
  if (!def) throw new Error(`Type "${c.type}" không tồn tại`);
  let analyzed: { key: string; fact: Fact }[];
  try {
    analyzed = def.analyze(input, { window, params: c.params, firstSource: c.sources[0]?.name ?? '' });
  } catch (e) {
    throw new Error(`Hàm phân tích "${def.label}": ${(e as Error).message}`);
  }
  if (analyzed.length > CHECK_FACT_MAX) throw new Error(`Hàm phân tích trả ${analyzed.length.toLocaleString('vi-VN')} dữ kiện (trần ${CHECK_FACT_MAX.toLocaleString('vi-VN')}) — thu hẹp truy vấn`);
  const fields = new Set<string>(def.facts.map((f) => f.key));
  const facts: CheckFactOut[] = [];
  const events: CheckEventOut[] = [];
  for (const { key, fact } of analyzed) {
    if (!def.facts.length && facts.length < 200) for (const k of Object.keys(fact)) if (fields.size < 300) fields.add(k);
    const o = evaluateRules(c.rules, c.otherwise, fact, c.params);
    const out: CheckFactOut = { key, fact, rule: o.rule, action: o.action.action };
    if (o.action.action === 'event') {
      out.severity = o.action.severity;
      out.title = renderFactText(o.action.title, fact, c.params) || key;
      events.push({ key, severity: out.severity, title: out.title, rule: o.rule, fact });
    }
    facts.push(out);
  }
  if (events.length > CHECK_EVENT_MAX) throw new Error(`Luật sinh ${events.length.toLocaleString('vi-VN')} sự kiện (trần ${CHECK_EVENT_MAX}) — luật đang quá rộng, kiểm tra lại điều kiện`);
  // Sự kiện lên trước để trình soạn thấy ngay.
  facts.sort((a, b) => (a.action === b.action ? 0 : a.action === 'event' ? -1 : 1));
  return { facts, factFields: [...fields], events, factCount: analyzed.length };
}

/** Kiểm cấu hình một Check (lúc lưu / trước khi chạy). Rỗng = hợp lệ. */
export function validateCheck(c: Check): string[] {
  const errs: string[] = [];
  if (!c.name.trim()) errs.push('Chưa đặt tên');
  const def = checkTypeDef(c.type);
  if (!def) return [...errs, `Type "${c.type}" không tồn tại`];
  if (!c.sources.length) errs.push('Cần ít nhất một nguồn đọc');
  if (c.sources.length > CHECK_MAX_SOURCES) errs.push(`Tối đa ${CHECK_MAX_SOURCES} nguồn đọc`);
  const names = new Set<string>();
  c.sources.forEach((s, i) => {
    const where = `Nguồn ${i + 1}`;
    if (!/^[A-Za-z_]\w*$/.test(s.name)) errs.push(`${where}: tên chỉ gồm chữ, số, _ và không bắt đầu bằng số`);
    else if (names.has(s.name)) errs.push(`${where}: tên "${s.name}" bị trùng`);
    names.add(s.name);
    if (!s.connectionId) errs.push(`${where}: chưa chọn kết nối`);
    if (s.kind === 'es' && !s.index?.trim()) errs.push(`${where}: chưa nhập index`);
    if (s.kind === 'mongo' && (!s.db?.trim() || !s.coll?.trim())) errs.push(`${where}: Mongo cần database và collection`);
    if (s.kind === 'pg' && !s.query.trim()) errs.push(`${where}: chưa nhập SQL`);
  });
  for (const p of def.params) {
    const v = c.params[p.key];
    if (p.required && (v === undefined || v === null || v === '')) errs.push(`Tham số "${p.label}": bắt buộc`);
    if (p.kind === 'source' && v && !names.has(String(v))) errs.push(`Tham số "${p.label}": không có nguồn "${String(v)}"`);
  }
  if (c.schedule.kind === 'daily' && !HHMM.test(c.schedule.at ?? '')) errs.push('Giờ chạy phải dạng HH:mm');
  errs.push(...validateRules(c.rules, c.otherwise, [], def.params.map((p) => p.key)));
  return errs;
}

const SEV_RANK: Record<WatchSeverity, number> = { info: 0, warning: 1, critical: 2 };
export const maxSeverity = (list: WatchSeverity[]): WatchSeverity => list.reduce<WatchSeverity>((m, s) => (SEV_RANK[s] > SEV_RANK[m] ? s : m), 'info');
