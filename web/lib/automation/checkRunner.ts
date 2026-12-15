'use client';

// Lịch kiểm tra — runner phía renderer. Tick 5s: Check nào tới hạn thì gọi /api/automation/checks (đọc nguồn CHỈ ĐỌC +
// phân tích + luật ở server), áp máy trạng thái (checkState.ts) rồi phát sự kiện vào automation như watch.
//
// Chỉ cửa sổ giữ lease runner mới chạy theo lịch (dùng chung lease với watcher — hai cửa sổ không chạy trùng, không
// báo đôi). Trạng thái (mốc quét, chống trùng, sự cố đang mở) ghi ở server sau mỗi lần chạy để đổi leader / mở lại app
// không quét lại hay bỏ sót.

import { listConnections } from './connections';
import {
  computeWindow,
  nextRunAfter,
  type Check,
  type CheckRunResult,
} from './checks';
import {
  applyOutcome,
  blankRuntime,
  reportShape,
  resetIncidents,
  RUNS_KEPT,
  type CheckRuntime,
} from './checkState';
import { isStartupNoise } from './incidents';
import { automation } from './runtime';
import { checkEvent } from './sources/checks';
import { watcher } from './watcher';

const TICK_MS = 5000;
const CONCURRENCY = 3;

export interface CheckRunnerSnapshot {
  rev: number;
  leader: boolean;
  state: Record<string, CheckRuntime>;
  running: string[];
  /** Kết quả lần chạy gần nhất (của phiên này) — để xem dữ kiện / luật khớp. */
  last: Record<string, CheckRunResult>;
}

async function postRun(check: Check, window: { from: number; to: number }): Promise<CheckRunResult> {
  const r = await fetch('/api/automation/checks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'run', check, window }),
  });
  const j = (await r.json().catch(() => ({}))) as CheckRunResult & { error?: string };
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

class CheckRunner {
  private state: Record<string, CheckRuntime> = {};
  private loaded = false;
  private running = new Set<string>();
  private last: Record<string, CheckRunResult> = {};
  private shapes = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private leader = false;
  private startedAt = 0;
  private listeners = new Set<() => void>();
  private snap: CheckRunnerSnapshot = { rev: 0, leader: false, state: {}, running: [], last: {} };

  getSnapshot = (): CheckRunnerSnapshot => this.snap;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private emit(): void {
    this.snap = { rev: this.snap.rev + 1, leader: this.leader, state: { ...this.state }, running: [...this.running], last: { ...this.last } };
    for (const l of this.listeners) l();
  }

  start(): void {
    if (this.timer) return;
    this.startedAt = Date.now();
    void this.load();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  private async load(): Promise<void> {
    try {
      const r = await fetch('/api/automation/checks');
      if (r.ok) this.state = ((await r.json()) as { state?: Record<string, CheckRuntime> }).state ?? {};
    } catch {
      /* rỗng = lần chạy đầu */
    }
    this.loaded = true;
    this.emit();
  }

  private async save(): Promise<void> {
    try {
      await fetch('/api/automation/checks', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ state: this.state }),
      });
    } catch {
      /* lần sau ghi lại */
    }
  }

  private rt(id: string): CheckRuntime {
    return (this.state[id] ??= blankRuntime());
  }

  /** Check bị xoá / tắt / đổi cách báo: đóng sự cố đang mở, dọn trạng thái. */
  private reconcile(checks: Check[], active: boolean): boolean {
    let changed = false;
    const ids = new Set(checks.map((c) => c.id));
    for (const id of Object.keys(this.state)) {
      if (!ids.has(id)) {
        delete this.state[id];
        this.shapes.delete(id);
        changed = true;
      }
    }
    for (const c of checks) {
      const rt = this.state[c.id];
      if (!rt) continue;
      const shape = reportShape(c);
      const before = this.shapes.get(c.id);
      this.shapes.set(c.id, shape);
      if ((!c.enabled || !active || (before !== undefined && before !== shape)) && resetIncidents(rt)) changed = true;
      if (!c.enabled && rt.nextDueAt !== null) {
        rt.nextDueAt = null;
        changed = true;
      }
    }
    return changed;
  }

  private async tick(): Promise<void> {
    if (!this.loaded) return;
    const cfg = automation.current;
    const checks = cfg.checks ?? [];
    const active = cfg.enabled && !!cfg.checksEnabled;
    const changed = this.reconcile(checks, active);
    if (!active || !checks.some((c) => c.enabled)) {
      if (changed) {
        void this.save();
        this.emit();
      }
      return;
    }
    const lead = await watcher.ensureLeader();
    if (lead !== this.leader) {
      this.leader = lead;
      this.emit();
    }
    if (!lead) return;
    const now = Date.now();
    let dirty = changed;
    for (const c of checks) {
      if (!c.enabled) continue;
      const rt = this.rt(c.id);
      if (rt.nextDueAt === null) {
        rt.nextDueAt = nextRunAfter(c.schedule, now);
        dirty = true;
      }
      if (rt.nextDueAt > now || this.running.has(c.id)) continue;
      if (this.running.size >= CONCURRENCY) break;
      rt.nextDueAt = nextRunAfter(c.schedule, now);
      dirty = true;
      void this.run(c, 'schedule');
    }
    if (dirty) {
      void this.save();
      this.emit();
    }
  }

  /** Chạy THẬT (theo lịch hoặc "Chạy ngay"): tiến mốc, phát sự kiện. */
  async run(c: Check, trigger: 'schedule' | 'manual'): Promise<CheckRunResult | null> {
    if (this.running.has(c.id)) return null;
    this.running.add(c.id);
    this.emit();
    const rt = this.rt(c.id);
    const now = Date.now();
    const window = computeWindow(c, rt.watermark, now);
    let res: CheckRunResult;
    try {
      res = await postRun(c, window);
    } catch (e) {
      res = { status: 'error', error: (e as Error).message, window, startedAt: now, tookMs: Date.now() - now, sources: [], factCount: 0, facts: [], factFields: [], events: [] };
    }
    try {
      const done = Date.now();
      const { emits, kept } = applyOutcome(
        c,
        rt,
        res.status === 'ok'
          ? { ok: true, ev: { facts: res.facts, factFields: res.factFields, events: res.events, factCount: res.factCount } }
          : { ok: false, error: res.error ?? 'lỗi không rõ' },
        done,
      );
      if (res.status === 'ok') rt.watermark = window.to;
      let label = '';
      if (emits.length && c.sources[0]) {
        const opts = await listConnections(c.sources[0].kind).catch(() => []);
        label = opts.find((o) => o.id === c.sources[0].connectionId)?.name ?? '';
      }
      for (const em of emits) {
        // Hồi phục của vi phạm: tôn trọng "báo hồi phục". "Chạy lại được" sau lỗi thì luôn báo — đã báo lỗi thì phải báo hết.
        if (em.kind === 'recovered' && !c.notifyRecovery) continue;
        const noise = (em.kind === 'recovered' || em.kind === 'errorBack') && isStartupNoise(this.startedAt, em.since, done);
        void automation.submit(checkEvent(c, em, done, { connectionLabel: label, window, startupNoise: noise }));
      }
      rt.runs = [
        ...rt.runs,
        {
          at: now,
          tookMs: res.tookMs,
          trigger,
          status: res.status,
          ...(res.error ? { error: res.error.slice(0, 500) } : {}),
          window,
          rows: res.sources.reduce((a, s) => a + s.rows, 0),
          factCount: res.factCount,
          eventCount: res.events.length,
          emitted: emits.length,
          ...(kept.length ? { titles: kept.slice(0, 5).map((e) => e.title) } : {}),
        },
      ].slice(-RUNS_KEPT);
      this.last[c.id] = res;
      await this.save();
      return res;
    } finally {
      this.running.delete(c.id);
      this.emit();
    }
  }

  /** Thử chạy: đọc + phân tích + luật, KHÔNG tiến mốc, KHÔNG phát sự kiện. Cửa sổ mặc định = như lần chạy thật kế tiếp. */
  async test(c: Check, window?: { from: number; to: number }): Promise<CheckRunResult> {
    const w = window ?? computeWindow(c, this.state[c.id]?.watermark ?? null, Date.now());
    try {
      return await postRun(c, w);
    } catch (e) {
      return { status: 'error', error: (e as Error).message, window: w, startedAt: Date.now(), tookMs: 0, sources: [], factCount: 0, facts: [], factFields: [], events: [] };
    }
  }

  /** Quên mốc quét + chống trùng (lần chạy sau quét lại từ đầu cửa sổ mặc định). */
  async resetCheck(id: string): Promise<void> {
    const rt = this.state[id];
    if (!rt) return;
    rt.watermark = null;
    rt.notified = {};
    resetIncidents(rt);
    await this.save();
    this.emit();
  }
}

export const checkRunner = new CheckRunner();
