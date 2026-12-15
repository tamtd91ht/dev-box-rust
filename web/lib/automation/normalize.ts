// DevBox Automation — defensive normalization.
//
// The config round-trips through a JSON file the user may hand-edit and through
// a browser form. Anything the engine reads goes through here first, so a
// half-written rule degrades (missing bits get defaults) instead of throwing
// inside the event pipeline. Isomorphic — no Node imports, never throws.

import { DEFAULT_CHANNEL_DOWN_AFTER, FALLBACK_TYPES } from './channelHealth';
import { DEFAULT_NO_DATA_ALERT_MIN } from './rate';
import {
  CHECK_MAX_SOURCES,
  CHECK_MIN_EVERY_SEC,
  CHECK_SOURCE_KINDS,
  DEFAULT_CHECK,
  RULE_MAX,
  checkTypeDef,
  type Check,
  type CheckRule,
  type CheckSource,
  type RuleAction,
} from './checks';
import {
  DEFAULT_AUTOMATION_CONFIG,
  DEFAULT_LOG_STORE,
  DEFAULT_MIN_SAMPLES,
  DEFAULT_RATE,
  DEFAULT_TRACE,
  MAX_WINDOW_SEC,
  MIN_POLLS_PER_WINDOW,
  type ActionType,
  type AutomationAction,
  type AutomationCondition,
  type AutomationConfig,
  type AutomationRule,
  type ConditionOp,
  type EventCategory,
  type HttpMethod,
  type InfraStack,
  type InfraWatch,
  type RateMode,
  type RateWindow,
  type WatchKind,
  type WatchRate,
  type LogStoreConfig,
  type LogTarget,
  type MentionAssignment,
  type RuleLimits,
  type TraceConfig,
  type TriggerType,
  type WatchSeverity,
  type ZaloMentionPerson,
} from './types';

const OPS: ConditionOp[] = [
  'contains',
  'notContains',
  'equals',
  'notEquals',
  'startsWith',
  'endsWith',
  'regex',
  'anyOf',
  'noneOf',
  'empty',
  'notEmpty',
  'gt',
  'gte',
  'lt',
  'lte',
];
const ACTION_TYPES: ActionType[] = ['notify', 'webhook', 'telegram', 'wsSend', 'zaloApiSend', 'log', 'kafka', 'reply'];
const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const CATEGORIES: EventCategory[] = ['social', 'infra', 'system'];
const TRIGGERS: TriggerType[] = ['message.received', 'infra.metric', 'infra.recovered', 'system.test'];
const STACKS: InfraStack[] = ['mongo', 'redis', 'es', 'kafka', 'rabbit', 'pg', 'minio'];
const WATCH_OPS: InfraWatch['op'][] = ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'];
const SEVERITIES: WatchSeverity[] = ['critical', 'warning', 'info'];
const COUNT_BY: RuleLimits['countBy'][] = ['rule', 'watch', 'instance'];

/** Default trigger for a group, used when the stored one doesn't belong to it. */
const DEFAULT_TRIGGER: Record<EventCategory, TriggerType> = {
  social: 'message.received',
  infra: 'infra.metric',
  system: 'system.test',
};
const TRIGGER_CATEGORY: Record<TriggerType, EventCategory> = {
  'message.received': 'social',
  'infra.metric': 'infra',
  'infra.recovered': 'infra',
  'system.test': 'system',
};

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const posInt = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
};
const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
};
/** A hand-editable string→string map (query params, headers). Drops junk keys. */
const strMap = (v: unknown): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k, val]) => k.trim() && typeof val === 'string')
          .map(([k, val]) => [k.trim(), val as string]),
      )
    : {};
/** Field names are open (they resolve against event.fields) but must be tame. */
const fieldName = (v: unknown, fallback = 'text'): string => {
  const s = str(v).trim();
  return /^[A-Za-z0-9_.]{1,40}$/.test(s) ? s : fallback;
};

function normCondition(raw: unknown): AutomationCondition | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const op = OPS.includes(c.op as ConditionOp) ? (c.op as ConditionOp) : 'contains';
  return { field: fieldName(c.field), op, value: str(c.value), caseSensitive: bool(c.caseSensitive) };
}

function normAction(raw: unknown): AutomationAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const type = a.type as ActionType;
  if (!ACTION_TYPES.includes(type)) return null;

  switch (type) {
    case 'notify':
      return {
        type,
        level: (['info', 'warn', 'urgent'] as const).includes(a.level as 'info')
          ? (a.level as 'info' | 'warn' | 'urgent')
          : 'info',
        title: str(a.title),
        body: str(a.body),
        sound: bool(a.sound),
      };
    case 'webhook': {
      const auth = (a.auth ?? {}) as Record<string, unknown>;
      const kind = (['none', 'bearer', 'basic', 'header'] as const).includes(auth.kind as 'none')
        ? (auth.kind as 'none' | 'bearer' | 'basic' | 'header')
        : 'none';
      return {
        type,
        url: str(a.url),
        method: HTTP_METHODS.includes(a.method as HttpMethod) ? (a.method as HttpMethod) : 'POST',
        query: strMap(a.query),
        headers: strMap(a.headers),
        // 'none' carries no secret, so it is stored flat rather than as a null.
        auth: { kind, token: str(auth.token), user: str(auth.user), header: str(auth.header) },
        bodyType: (['json', 'text', 'form'] as const).includes(a.bodyType as 'json')
          ? (a.bodyType as 'json' | 'text' | 'form')
          : 'json',
        bodyTemplate: str(a.bodyTemplate),
        // A hand-edited 600s timeout would pin the dispatch open while the poll
        // loop waits behind it — one minute is already generous.
        timeoutSec: Math.min(60, Math.max(1, posInt(a.timeoutSec) ?? 10)),
        captureResponse: bool(a.captureResponse),
      };
    }
    case 'telegram':
      return {
        type,
        tokenSource: a.tokenSource === 'inline' ? 'inline' : 'env',
        botToken: str(a.botToken),
        chatId: str(a.chatId),
        text: str(a.text),
        parseMode: (['none', 'Markdown', 'MarkdownV2', 'HTML'] as const).includes(a.parseMode as 'none')
          ? (a.parseMode as 'none' | 'Markdown' | 'MarkdownV2' | 'HTML')
          : 'none',
        silent: bool(a.silent),
        // Defaults TRUE: an alert whose link unfurls into a preview card buries
        // the next alert.
        noPreview: bool(a.noPreview, true),
        threadId: str(a.threadId),
      };
    case 'log':
      // `file` cũ bị bỏ có chủ đích: log phải về đúng nơi tab Log & báo cáo đọc.
      return { type };
    case 'kafka':
      return {
        type,
        connectionId: str(a.connectionId),
        topic: str(a.topic),
        key: str(a.key),
        valueTemplate: str(a.valueTemplate),
      };
    case 'wsSend':
      return {
        type,
        accountKey: str(a.accountKey),
        targetGroupId: str(a.targetGroupId),
        targetLabel: str(a.targetLabel),
        text: str(a.text),
      };
    case 'zaloApiSend':
      return {
        type,
        accountKey: str(a.accountKey) || 'zaloapi::main',
        threadId: str(a.threadId),
        threadLabel: str(a.threadLabel),
        group: bool(a.group),
        text: str(a.text),
        tagAssignees: bool(a.tagAssignees),
      };
    case 'reply':
      // requireApproval defaults TRUE — an omitted flag must never mean
      // "send silently".
      return { type, text: str(a.text), requireApproval: bool(a.requireApproval, true) };
    default:
      return null;
  }
}

function normRule(raw: unknown, index: number): AutomationRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id) || `rule-${index + 1}`;
  const match = (r.match ?? {}) as Record<string, unknown>;
  const scope = (r.scope ?? {}) as Record<string, unknown>;
  const win = r.window as Record<string, unknown> | undefined;
  const lim = (r.limits ?? {}) as Record<string, unknown>;

  // Trigger is authoritative: it decides the group. A stored category that
  // disagrees with the trigger is a hand-edit slip, not a new feature group.
  const trigger = TRIGGERS.includes(r.trigger as TriggerType) ? (r.trigger as TriggerType) : undefined;
  const storedCat = CATEGORIES.includes(r.category as EventCategory)
    ? (r.category as EventCategory)
    : undefined;
  const category = trigger ? TRIGGER_CATEGORY[trigger] : storedCat ?? 'social';

  const rule: AutomationRule = {
    id,
    name: str(r.name) || `Quy tắc ${index + 1}`,
    enabled: bool(r.enabled, true),
    dryRun: bool(r.dryRun),
    category,
    trigger: trigger ?? DEFAULT_TRIGGER[category],
    scope: {
      sourceIds: strArr(scope.sourceIds),
      instanceIds: strArr(scope.instanceIds),
      conversations: strArr(scope.conversations)
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter(Boolean),
      watchIds: strArr(scope.watchIds).filter(Boolean),
    },
    match: {
      mode: match.mode === 'any' ? 'any' : 'all',
      conditions: (Array.isArray(match.conditions) ? match.conditions : [])
        .map(normCondition)
        .filter((c): c is AutomationCondition => !!c),
    },
    actions: (Array.isArray(r.actions) ? r.actions : [])
      .map(normAction)
      .filter((a): a is AutomationAction => !!a),
    stopOnMatch: bool(r.stopOnMatch),
    notes: str(r.notes),
  };

  if (win && typeof win === 'object') {
    const days = Array.isArray(win.days)
      ? win.days.filter((d): d is number => typeof d === 'number' && d >= 0 && d <= 6)
      : [];
    rule.window = { days, from: str(win.from), to: str(win.to) };
  }

  const countBy = COUNT_BY.includes(lim.countBy as RuleLimits['countBy'])
    ? (lim.countBy as RuleLimits['countBy'])
    : undefined;
  const limits: RuleLimits = {
    dedupeSec: posInt(lim.dedupeSec),
    cooldownSec: posInt(lim.cooldownSec),
    maxPerHour: posInt(lim.maxPerHour),
    countBy,
  };
  // countBy is kept even with no numeric limit yet: the natural order in the form
  // is to pick the scope first and type the seconds after, and dropping it here
  // silently reverted the select on save.
  if (limits.dedupeSec || limits.cooldownSec || limits.maxPerHour || countBy) rule.limits = limits;

  return rule;
}

/** Never poll faster than this — the probes hit real infrastructure. */
export const MIN_WATCH_INTERVAL_SEC = 15;

const RATE_MODES: RateMode[] = ['points', 'absolute', 'relative', 'eta'];
const WATCH_KINDS: WatchKind[] = ['level', 'rate'];

/**
 * Làm sạch cấu hình đo tốc độ.
 *
 * Hai ràng buộc ở đây không phải để chiều lòng kiểu dữ liệu, mà để chặn hai
 * cách cấu hình làm watch IM LẶNG mà người dùng tưởng nó đang canh:
 *
 *   · cửa sổ ngắn hơn 3 nhịp poll  → không bao giờ đủ mẫu, watch nằm pending
 *                                    vĩnh viễn. Nới cửa sổ ra thay vì bỏ đi.
 *   · cửa sổ dài quá một ngày      → cắt về trần; dài hơn thì là đồ thị, và
 *                                    buffer phình ra vô ích.
 *
 * Cửa sổ rỗng thì lấy mặc định chứ KHÔNG bỏ trống — một rate watch không có
 * cửa sổ nào là một watch không bao giờ kêu.
 */
function normRate(raw: unknown, everySec: number): WatchRate {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mode = RATE_MODES.includes(r.mode as RateMode) ? (r.mode as RateMode) : DEFAULT_RATE.mode;

  const floor = Math.max(MIN_WATCH_INTERVAL_SEC, everySec) * MIN_POLLS_PER_WINDOW;
  const seen = new Set<number>();
  const windows: RateWindow[] = (Array.isArray(r.windows) ? r.windows : [])
    .map((w) => {
      const o = (w && typeof w === 'object' ? w : {}) as Record<string, unknown>;
      const sec = Math.min(MAX_WINDOW_SEC, Math.max(floor, posInt(o.sec) ?? floor));
      return { sec, threshold: num(o.threshold) };
    })
    // Hai cửa sổ cùng độ dài là một cửa sổ — giữ cái đầu, tránh báo trùng.
    .filter((w) => (seen.has(w.sec) ? false : (seen.add(w.sec), true)))
    .sort((a, b) => a.sec - b.sec)
    .slice(0, 6);

  return {
    mode,
    windows: windows.length
      ? windows
      : DEFAULT_RATE.windows.map((w) => ({ ...w, sec: Math.min(MAX_WINDOW_SEC, Math.max(floor, w.sec)) })),
    minSamples: Math.min(50, Math.max(2, posInt(r.minSamples) ?? DEFAULT_MIN_SAMPLES)),
    smooth: bool(r.smooth, true),
    resetOnDrop: bool(r.resetOnDrop, true),
    ...(() => {
      const f = r.minCurrent;
      if (f === undefined || f === null || f === '') return {};
      const n = Number(f);
      return Number.isFinite(n) ? { minCurrent: n } : {};
    })(),
  };
}

function normWatch(raw: unknown, index: number): InfraWatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  const stack = STACKS.includes(w.stack as InfraStack) ? (w.stack as InfraStack) : 'redis';
  return {
    id: str(w.id) || `watch-${index + 1}`,
    name: str(w.name) || `Theo dõi ${index + 1}`,
    enabled: bool(w.enabled),
    stack,
    connectionId: str(w.connectionId),
    connectionLabel: str(w.connectionLabel),
    metric: fieldName(w.metric, 'up'),
    // Danh sách consumer group giới hạn phép đo (chỉ Kafka lag). Giữ nguyên
    // groupId, bỏ trùng/rỗng, cắt trần cho an toàn. Rỗng → bỏ hẳn field.
    ...(() => {
      const gf = strArr(w.groupFilter).map((g) => g.trim()).filter(Boolean);
      const uniq = [...new Set(gf)].slice(0, 200);
      return uniq.length ? { groupFilter: uniq } : {};
    })(),
    op: WATCH_OPS.includes(w.op as InfraWatch['op']) ? (w.op as InfraWatch['op']) : 'gt',
    threshold: num(w.threshold),
    everySec: Math.max(MIN_WATCH_INTERVAL_SEC, posInt(w.everySec) ?? 60),
    forSec: Math.max(0, Math.floor(num(w.forSec))),
    severity: SEVERITIES.includes(w.severity as WatchSeverity)
      ? (w.severity as WatchSeverity)
      : 'warning',
    tags: strArr(w.tags)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 12),
    notifyRecovery: bool(w.notifyRecovery, true),
    // Clamped: description tự sinh phải giữ được dưới độ dài một tin nhắn Zalo.
    note: str(w.note).slice(0, 280),
    // Watch cũ không khai `kind` → 'level', và không mang theo khối `rate` nào
    // cả: cấu hình đã lưu từ trước giữ nguyên byte-for-byte.
    ...(() => {
      const kind = WATCH_KINDS.includes(w.kind as WatchKind) ? (w.kind as WatchKind) : 'level';
      if (kind !== 'rate') return {};
      const every = Math.max(MIN_WATCH_INTERVAL_SEC, posInt(w.everySec) ?? 60);
      return { kind, rate: normRate(w.rate, every) };
    })(),
  };
}

/** Collection / database names: Mongo rejects the exotic ones, so do we. */
const mongoName = (v: unknown, fallback: string): string => {
  const s = str(v).trim();
  return /^[A-Za-z0-9_.-]{1,120}$/.test(s) ? s : fallback;
};

function normLogStore(raw: unknown): LogStoreConfig {
  const d = DEFAULT_LOG_STORE;
  if (!raw || typeof raw !== 'object') return { ...d };
  const s = raw as Record<string, unknown>;
  const target: LogTarget = s.target === 'mongo' ? 'mongo' : 'local';
  return {
    // Defaults FALSE: an omitted flag must not start writing records nobody asked for.
    enabled: bool(s.enabled, false),
    target,
    file: str(s.file),
    // Clamped: 0 days would delete every line as it is written, and an unbounded
    // value defeats the point of having retention at all.
    retentionDays: Math.min(365, Math.max(1, posInt(s.retentionDays) ?? 7)),
    connectionId: str(s.connectionId),
    connectionLabel: str(s.connectionLabel),
    database: mongoName(s.database, 'devbox'),
    collection: mongoName(s.collection, 'automation_log'),
    // Only a real successful write sets this; a hand-edited value is honoured but
    // the UI re-verifies before it lets the target change.
    verifiedAt: posInt(s.verifiedAt),
  };
}

function normTrace(raw: unknown): TraceConfig {
  const d = DEFAULT_TRACE;
  if (!raw || typeof raw !== 'object') return { ...d };
  const t = raw as Record<string, unknown>;
  return {
    // Both default FALSE: tracing is debug volume, and a hand-edited file that
    // forgot the flag must not start writing ~150 lines a minute.
    console: bool(t.console, false),
    file: bool(t.file, false),
    fileName: str(t.fileName),
    // Capped at a week: this is a "is it running right now" trace, not history.
    retentionHours: Math.min(168, Math.max(1, posInt(t.retentionHours) ?? 24)),
    verbosity: t.verbosity === 'all' ? 'all' : 'changes',
  };
}

/** Ids key the engine's firing history / watch state — they must be unique. */
function dedupeIds<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  for (const it of items) {
    while (seen.has(it.id)) it.id = `${it.id}-${seen.size}`;
    seen.add(it.id);
  }
  return items;
}

/**
 * One-way migration: `watch.cooldownSec` → `rule.limits.cooldownSec`.
 *
 * Watches used to ration their own alerts (default 600s). That moved to the rules
 * so a rule can decide the policy, but a config written before the move has
 * watches carrying a cooldown and rules carrying none — and a breaching watch now
 * emits every poll. Left alone, upgrading would silently turn a once-per-10-minute
 * Redis alert into one every 30 seconds.
 *
 * Applied only to infra rules that have no rate limit of their own, so a rule the
 * user already tuned is never overwritten. Uses the largest cooldown among the
 * old watches (the quiet end) and counts per watch, which is what a per-watch
 * cooldown meant.
 */
function migrateWatchCooldown(rawWatches: unknown[], rules: AutomationRule[]): void {
  const cooldowns = rawWatches
    .map((w) => (w && typeof w === 'object' ? posInt((w as Record<string, unknown>).cooldownSec) : undefined))
    .filter((n): n is number => !!n);
  if (!cooldowns.length) return;
  const cooldownSec = Math.max(...cooldowns);
  for (const r of rules) {
    if (r.category !== 'infra') continue;
    const lim = r.limits;
    if (lim?.cooldownSec || lim?.maxPerHour) continue; // already tuned — leave it
    r.limits = { ...lim, cooldownSec, countBy: lim?.countBy ?? 'watch' };
  }
}

/** Danh bạ mention: alias + uid là bắt buộc; dòng thiếu thì bỏ, không đoán. */
function normMentionPerson(raw: unknown): ZaloMentionPerson | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const alias = str(p.alias).trim();
  const uid = str(p.uid).trim();
  if (!alias || !uid) return null;
  return { alias, name: str(p.name).trim() || alias, uid };
}

const MENTION_KINDS: MentionAssignment['kind'][] = ['topic', 'infra', 'custom'];

/** Một dòng bảng phân công. Dòng không tag ai thì vô nghĩa — bỏ. */
function normMentionAssignment(raw: unknown, index: number): MentionAssignment | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const tag = strArr(a.tag).map((s) => s.trim()).filter(Boolean);
  if (!tag.length) return null;
  const kind = MENTION_KINDS.includes(a.kind as MentionAssignment['kind'])
    ? (a.kind as MentionAssignment['kind'])
    : 'topic';
  // Khung giờ được phép tag — cùng khuôn window của rule.
  let window: MentionAssignment['window'];
  if (a.window && typeof a.window === 'object') {
    const w = a.window as Record<string, unknown>;
    const days = Array.isArray(w.days)
      ? w.days.filter((d): d is number => typeof d === 'number' && d >= 0 && d <= 6)
      : [];
    window = { days, from: str(w.from), to: str(w.to) };
  }
  return {
    window,
    id: str(a.id) || `mention-${index + 1}`,
    enabled: bool(a.enabled, true),
    kind,
    values: strArr(a.values).map((s) => s.trim()).filter(Boolean),
    excludes: strArr(a.excludes).map((s) => s.trim()).filter(Boolean),
    conditions: (Array.isArray(a.conditions) ? a.conditions : [])
      .map(normCondition)
      .filter((c): c is AutomationCondition => !!c),
    tag,
    note: str(a.note),
  };
}

/** Merge anything into a valid AutomationConfig. Never throws. */
// ── Lịch kiểm tra ────────────────────────────────────────────────────────────

const clampInt = (v: unknown, def: number, min: number, max: number): number => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

function normCheckAction(raw: unknown): RuleAction {
  const a = (raw ?? {}) as Record<string, unknown>;
  if (a.action === 'event') {
    return {
      action: 'event',
      severity: SEVERITIES.includes(a.severity as WatchSeverity) ? (a.severity as WatchSeverity) : 'warning',
      title: str(a.title).slice(0, 300),
    };
  }
  return { action: 'ignore' };
}

function normCheckSource(raw: unknown, i: number): CheckSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const kind = CHECK_SOURCE_KINDS.includes(s.kind as CheckSource['kind']) ? (s.kind as CheckSource['kind']) : 'es';
  return {
    name: str(s.name, `src${i + 1}`).trim().slice(0, 40) || `src${i + 1}`,
    connectionId: str(s.connectionId),
    kind,
    ...(kind === 'es' ? { index: str(s.index).trim(), esMode: s.esMode === 'aggs' ? ('aggs' as const) : ('hits' as const) } : {}),
    query: str(s.query).slice(0, 50_000),
    ...(kind !== 'es' ? { db: str(s.db).trim() } : {}),
    ...(kind === 'mongo' ? { coll: str(s.coll).trim(), mongoOp: s.mongoOp === 'aggregate' ? ('aggregate' as const) : ('find' as const) } : {}),
  };
}

/**
 * Một Check từ JSON. Lỏng tay như phần còn lại của file: thiếu thì lấy mặc định, sai kiểu thì bỏ — KHÔNG kiểm luật
 * (validateCheck trong checks.ts lo, để trình soạn hiện lỗi thay vì âm thầm xoá luật người dùng đang viết dở).
 */
export function normalizeCheck(raw: unknown, index = 0): Check | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const d = DEFAULT_CHECK;
  const type = checkTypeDef(str(c.type)) ? str(c.type) : d.type;
  const def = checkTypeDef(type)!;
  const rawParams = (c.params && typeof c.params === 'object' ? c.params : {}) as Record<string, unknown>;
  const params: Record<string, unknown> = {};
  for (const p of def.params) {
    const v = rawParams[p.key];
    if (v === undefined || v === null) params[p.key] = p.default;
    else if (p.kind === 'number') params[p.key] = Number.isFinite(Number(v)) && v !== '' ? Number(v) : p.default;
    else if (p.kind === 'boolean') params[p.key] = v === true || v === 'true';
    else if (p.kind === 'string[]') params[p.key] = (Array.isArray(v) ? v.map(String) : String(v).split(/[\n,]/)).map((x) => x.trim()).filter(Boolean).slice(0, 1000);
    else params[p.key] = String(v).slice(0, 300);
  }
  const sch = (c.schedule ?? {}) as Record<string, unknown>;
  const w = (c.window ?? {}) as Record<string, unknown>;
  return {
    id: str(c.id) || `chk_${index + 1}`,
    name: str(c.name).slice(0, 120),
    enabled: bool(c.enabled, d.enabled),
    tags: strArr(c.tags).map((t) => t.trim()).filter(Boolean).slice(0, 20),
    note: str(c.note).slice(0, 1000),
    type,
    params,
    sources: (Array.isArray(c.sources) ? c.sources : [])
      .slice(0, CHECK_MAX_SOURCES)
      .map(normCheckSource)
      .filter((s): s is CheckSource => !!s),
    rules: (Array.isArray(c.rules) ? c.rules : [])
      .slice(0, RULE_MAX)
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .map((r, i) => ({
        id: str(r.id) || `r${i + 1}`,
        ...(str(r.label) ? { label: str(r.label).slice(0, 200) } : {}),
        when: (r.when && typeof r.when === 'object' ? r.when : { all: [] }) as CheckRule['when'],
        then: normCheckAction(r.then),
      })),
    otherwise: normCheckAction(c.otherwise),
    schedule:
      sch.kind === 'daily'
        ? {
            kind: 'daily',
            at: str(sch.at, '08:00'),
            days: (Array.isArray(sch.days) ? sch.days : []).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6),
          }
        : { kind: 'every', everySec: clampInt(sch.everySec, 3600, CHECK_MIN_EVERY_SEC, 30 * 86400) },
    window: {
      mode: w.mode === 'sliding' ? 'sliding' : 'since-last',
      slidingSec: clampInt(w.slidingSec, d.window.slidingSec, 60, 31 * 86400),
      lagSec: clampInt(w.lagSec, d.window.lagSec, 0, 6 * 3600),
      maxCatchupSec: clampInt(w.maxCatchupSec, d.window.maxCatchupSec, 60, 31 * 86400),
    },
    mode: c.mode === 'state' ? 'state' : 'event',
    dedupSec: clampInt(c.dedupSec, d.dedupSec, 0, 90 * 86400),
    groupBy: c.groupBy === 'key' ? 'key' : 'check',
    recoverRuns: clampInt(c.recoverRuns, d.recoverRuns, 1, 100),
    notifyRecovery: bool(c.notifyRecovery, d.notifyRecovery),
    failAlertAfter: clampInt(c.failAlertAfter, d.failAlertAfter, 0, 100),
  };
}

export function normalizeConfig(raw: unknown): AutomationConfig {
  const d = DEFAULT_AUTOMATION_CONFIG;
  if (!raw || typeof raw !== 'object') return { ...d, rules: [], watches: [] };
  const c = raw as Record<string, unknown>;

  const rules = dedupeIds(
    (Array.isArray(c.rules) ? c.rules : []).map(normRule).filter((r): r is AutomationRule => !!r),
  );
  const watches = dedupeIds(
    (Array.isArray(c.watches) ? c.watches : []).map(normWatch).filter((w): w is InfraWatch => !!w),
  );
  migrateWatchCooldown(Array.isArray(c.watches) ? c.watches : [], rules);

  return {
    version: 1,
    enabled: bool(c.enabled, d.enabled),
    captureEnabled: bool(c.captureEnabled, d.captureEnabled),
    storeMessageText: bool(c.storeMessageText, d.storeMessageText),
    allowSend: bool(c.allowSend, d.allowSend),
    watchEnabled: bool(c.watchEnabled, d.watchEnabled),
    // Defaults TRUE: an omitted flag in a hand-edited file must not silently
    // remove the only thing standing between two linked accounts and a
    // ping-pong loop.
    loopGuard: bool(c.loopGuard, d.loopGuard),
    // Cũng mặc định TRUE: file cấu hình cũ (chưa có khoá này) mà rơi về false
    // là lặng lẽ trả lại đúng cái lỗi trùng cảnh báo mà nó sinh ra để chặn.
    dedupeLadder: bool(c.dedupeLadder, d.dedupeLadder ?? true),
    // Unknown/missing → no group gets OS pop-ups. Opting IN must be explicit.
    osNotify: strArr(c.osNotify).filter((g): g is EventCategory =>
      CATEGORIES.includes(g as EventCategory),
    ),
    activityLimit: Math.min(2000, posInt(c.activityLimit) ?? d.activityLimit),
    logStore: normLogStore(c.logStore),
    trace: normTrace(c.trace),
    channelDownAfter: Math.min(20, posInt(c.channelDownAfter) ?? DEFAULT_CHANNEL_DOWN_AFTER),
    // 0 = tắt là lựa chọn hợp lệ → không dùng posInt (nó coi 0 là "không có").
    noDataAlertMin: (() => {
      const n = Number(c.noDataAlertMin);
      return c.noDataAlertMin === undefined || c.noDataAlertMin === null || !Number.isFinite(n) ? DEFAULT_NO_DATA_ALERT_MIN : Math.min(1440, Math.max(0, Math.round(n)));
    })(),
    ...(() => {
      const fb = normAction(c.fallbackAction);
      return fb && FALLBACK_TYPES.includes(fb.type) ? { fallbackAction: fb } : {};
    })(),
    rules,
    watches,
    checksEnabled: bool(c.checksEnabled, false),
    checks: dedupeIds(
      (Array.isArray(c.checks) ? c.checks : []).map((x, i) => normalizeCheck(x, i)).filter((x): x is Check => !!x),
    ),
    mentionPeople: (Array.isArray(c.mentionPeople) ? c.mentionPeople : [])
      .map(normMentionPerson)
      .filter((p): p is ZaloMentionPerson => !!p),
    mentionAssignments: dedupeIds(
      (Array.isArray(c.mentionAssignments) ? c.mentionAssignments : [])
        .map(normMentionAssignment)
        .filter((a): a is MentionAssignment => !!a),
    ),
  };
}
