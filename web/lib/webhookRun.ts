// GỬI WEBHOOK: cấu hình (lib/webhookConfigs) + các dòng dữ liệu → request thật, chia batch, thử lại, tạm dừng.
// Không đụng React / DOM; phần gửi được truyền vào (`send`) nên kiểm được bằng scripts/check-webhook.ts.
//
// BATCH: `batchSize` luôn tính theo DÒNG.
//   · mỗi dòng một request (mặc định): batch 20 = 20 request, chạy `concurrency` cái một lúc, rồi nghỉ `sleepMs`.
//   · gộp (`group`): batch 20 = 1 request mang list 20 dòng. URL / params / header có biến theo dòng thì các dòng khác
//     đích được TÁCH thành request riêng — không bao giờ gửi dữ liệu của khách này sang URL của khách kia.

import type { HookConfig, HookKv, HookOptions } from './webhookConfigs';
import { parseTemplate, renderFields, renderTemplate, tagsOf, type RenderCtx, type Template } from './webhookTemplate';
import { fnRefs } from './cellFnCore';
import { isJoinPath, splitJoinPath } from './exportJoin';

export interface HookRequest {
  method: string;
  url: string;
  headers: { key: string; value: string }[];
  body: string;
}

// ── Biên dịch cấu hình ─────────────────────────────────────────────────────────

interface Pair { key: Template; value: Template }

export interface Compiled {
  cfg: HookConfig;
  url: Template;
  params: Pair[];
  headers: Pair[];
  json: Template | null;
  raw: Template | null;
  /** Dòng của bảng field (JSON) hoặc form. */
  rows: Pair[];
  wrapper: Template | null;
  dedupe: Template | null;
  hasContentType: boolean;
}

export const bodyless = (method: string) => method === 'GET' || method === 'HEAD';
export const canGroup = (c: Pick<HookConfig, 'method' | 'bodyType'>) => !bodyless(c.method) && (c.bodyType === 'json' || c.bodyType === 'fields');

const inPlace = <T>(where: string, f: () => T): T => {
  try { return f(); } catch (e) { throw new Error(`${where}: ${(e as Error).message}`); }
};
const pairs = (list: HookKv[], where: string): Pair[] => list
  .filter((r) => r.on !== false && r.key.trim())
  .map((r) => inPlace(`${where} "${r.key.trim()}"`, () => ({ key: parseTemplate(r.key.trim()), value: parseTemplate(r.value) })));

/** Ném lỗi có chỉ rõ chỗ sai ("Header "X-Token": …"). */
export function compileConfig(cfg: HookConfig): Compiled {
  if (!cfg.url.trim()) throw new Error('Chưa nhập URL webhook');
  const type = bodyless(cfg.method) ? 'none' : cfg.bodyType;
  const group = cfg.group && canGroup(cfg);
  const c: Compiled = {
    cfg: { ...cfg, bodyType: type, group },
    url: inPlace('URL', () => parseTemplate(cfg.url.trim())),
    params: pairs(cfg.params, 'Param'),
    headers: pairs(cfg.headers, 'Header'),
    json: type === 'json' && cfg.json.trim() ? inPlace('Body', () => parseTemplate(cfg.json)) : null,
    raw: type === 'raw' ? inPlace('Body', () => parseTemplate(cfg.raw)) : null,
    rows: type === 'fields' ? pairs(cfg.fields, 'Body') : type === 'form' ? pairs(cfg.form, 'Body') : [],
    wrapper: group ? inPlace('Khung bọc', () => parseTemplate(cfg.wrapper.trim() || '{{$items}}')) : null,
    dedupe: cfg.options.dedupe.trim() ? inPlace('Khoá chống trùng', () => parseTemplate(cfg.options.dedupe.trim())) : null,
    hasContentType: cfg.headers.some((h) => h.on !== false && h.key.trim().toLowerCase() === 'content-type'),
  };
  if (group && !tagsOf(c.wrapper!).some((t) => t.ref === '$items')) throw new Error('Khung bọc: phải có {{$items}} để chứa các dòng');
  if (group && !c.json && !c.rows.length) throw new Error('Gộp nhiều dòng cần body của một dòng');
  const outside = (ts: Template[], name: string, where: string) => {
    if (ts.some((t) => tagsOf(t).some((x) => x.ref === name))) throw new Error(`${where}: không dùng được {{${name}}} ở đây`);
  };
  const bodyTpls = [c.json, c.raw, ...c.rows.flatMap((r) => [r.key, r.value])].filter((t): t is Template => !!t);
  outside([...bodyTpls, c.url, ...(c.wrapper ? [c.wrapper] : [])], '$body', 'URL / body');
  outside([...bodyTpls, c.url, ...[...c.params, ...c.headers].flatMap((r) => [r.key, r.value])], '$items', 'Ngoài khung bọc');
  return c;
}

const templatesOf = (c: Compiled): Template[] => [
  c.url, c.json, c.raw, c.wrapper, c.dedupe, ...[...c.params, ...c.headers, ...c.rows].flatMap((p) => [p.key, p.value]),
].filter((t): t is Template => !!t);

export interface Refs {
  /** Field code của dữ liệu đang gửi và của phép nối ("~a.b"). */
  paths: string[];
  /** Biểu thức {{= …}} khác nhau. */
  exprs: string[];
  /** Cần nguyên dòng ({{$row}} hoặc biểu thức dùng cả `row`). */
  all: boolean;
  /** Field cần của từng phép nối (null = mọi field). */
  joins: Record<string, string[] | null>;
}

/** Cấu hình dùng tới những field nào — để chỉ tải đúng phần cần. */
export function refsOf(c: Compiled, aliases: string[]): Refs {
  const paths = new Set<string>();
  const exprs = new Set<string>();
  const joins: Refs['joins'] = {};
  let all = false;
  const need = (a: string, f: string | null) => {
    if (f === null || joins[a] === null) joins[a] = null;
    else joins[a] = [...new Set([...(joins[a] ?? []), f])];
  };
  for (const t of templatesOf(c).flatMap(tagsOf)) {
    if (t.kind === 'expr') exprs.add(t.ref);
    else if (t.kind === 'path') paths.add(t.ref);
    else if (t.ref === '$row') all = true;
  }
  for (const p of paths) {
    const s = splitJoinPath(p);
    if (s) need(s.alias, s.rest ? s.rest.split('.')[0] : null);
  }
  for (const e of exprs) {
    const r = fnRefs(e, aliases);
    r.fields.forEach((f) => paths.add(f));
    r.unknownAliases.forEach((a) => need(a, null));
    all ||= r.dynamicRow;
    for (const [a, f] of Object.entries(r.joins)) {
      if (f === null) need(a, null); else f.forEach((x) => need(a, x.split('.')[0]));
    }
  }
  return { paths: [...paths], exprs: [...exprs], all, joins };
}

/** Field cấp 1 của dữ liệu đang gửi. */
export const topFields = (paths: string[]): string[] =>
  [...new Set(paths.map((p) => p.trim()).filter((p) => p && !isJoinPath(p)).map((p) => p.split('.')[0]))];

// ── Dựng request ───────────────────────────────────────────────────────────────

export interface HookEnv {
  c: Compiled;
  rows: Record<string, unknown>[];
  /** Biểu thức → giá trị theo từng dòng. */
  exprs: Map<string, unknown[]>;
}

export interface BuiltRequest extends HookRequest { missing: string[]; missingInUrl: boolean }

const uuid = (): string => globalThis.crypto?.randomUUID?.()
  ?? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

function ctxOf(env: HookEnv, i: number, special: (name: string) => unknown): RenderCtx {
  return {
    row: env.rows[i],
    expr: (code) => env.exprs.get(code)?.[i],
    special: (n) => (n === '$index' ? i + 1 : special(n)),
  };
}

interface Head { url: string; headers: HookRequest['headers']; missing: string[]; missingInUrl: boolean }

function renderHead(c: Compiled, ctx: RenderCtx): Head {
  const u = renderTemplate(c.url, ctx, 'url');
  const missing = [...u.missing];
  const text = (t: Template) => { const r = renderTemplate(t, ctx, 'text'); missing.push(...r.missing); return r.text; };
  let url = u.text.trim();
  const query = c.params.map((p) => `${encodeURIComponent(text(p.key))}=${encodeURIComponent(text(p.value))}`).join('&');
  if (query) {
    const hash = url.indexOf('#');
    const base = hash < 0 ? url : url.slice(0, hash);
    url = `${base}${base.includes('?') ? (/[?&]$/.test(base) ? '' : '&') : '?'}${query}${hash < 0 ? '' : url.slice(hash)}`;
  }
  const headers = c.headers.map((h) => ({ key: text(h.key), value: text(h.value) }));
  return { url, headers, missing, missingInUrl: u.missing.length > 0 };
}

function checkHead(h: Head): void {
  let ok = false;
  try { ok = /^https?:$/.test(new URL(h.url).protocol); } catch { /* báo bên dưới */ }
  // URL trống vì thiếu biến thì để nơi gọi báo "thiếu biến" — rõ hơn "URL không hợp lệ".
  if (!ok && !h.missingInUrl) throw new Error(`URL không hợp lệ: ${h.url.slice(0, 120) || '(trống)'}`);
  for (const x of h.headers) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(x.key)) throw new Error(`Tên header không hợp lệ: "${x.key}"`);
    // eslint-disable-next-line no-control-regex
    if (/[^\t\x20-\x7e\x80-\xff]/.test(x.value)) throw new Error(`Header "${x.key}" có ký tự không gửi được (tiếng Việt có dấu, xuống dòng…) — dùng | base64 hoặc đưa vào body`);
  }
}

/** Dựng request cho các dòng `idx` (nhiều dòng chỉ khi gộp). Ném lỗi khi dữ liệu của dòng làm request hỏng. */
export function buildRequest(env: HookEnv, idx: number[], batch = 1): BuiltRequest {
  const { c } = env;
  const now = Date.now();
  const id = uuid();
  const missing: string[] = [];
  let body = '';
  let items = '';
  const special = (n: string): unknown => {
    switch (n) {
      case '$now': return now;
      case '$nowIso': return new Date(now).toISOString();
      case '$uuid': return id;
      case '$batch': return batch;
      case '$count': return idx.length;
      case '$body': return body;
      case '$items': return JSON.parse(items) as unknown;
      default: return undefined;
    }
  };
  const jsonOf = (i: number): string => {
    const ctx = ctxOf(env, i, special);
    if (c.cfg.bodyType === 'fields') {
      const r = renderFields(c.rows, ctx);
      missing.push(...r.missing);
      return c.rows.length ? JSON.stringify(r.value) : '';
    }
    if (!c.json) return '';
    const r = renderTemplate(c.json, ctx, 'json');
    missing.push(...r.missing);
    try { JSON.parse(r.text); } catch (e) { throw new Error(`Body không phải JSON hợp lệ: ${(e as Error).message}`); }
    return r.text;
  };
  const ctx = ctxOf(env, idx[0], special);
  let contentType = '';
  if (c.wrapper) {
    items = `[${idx.map(jsonOf).join(',')}]`;
    const w = renderTemplate(c.wrapper, ctx, 'json');
    missing.push(...w.missing);
    try { JSON.parse(w.text); } catch (e) { throw new Error(`Khung bọc không ra JSON hợp lệ: ${(e as Error).message}`); }
    body = w.text;
    contentType = 'application/json';
  } else if (c.cfg.bodyType === 'json' || c.cfg.bodyType === 'fields') {
    body = jsonOf(idx[0]);
    contentType = body ? 'application/json' : '';
  } else if (c.cfg.bodyType === 'form') {
    const p = new URLSearchParams();
    for (const r of c.rows) {
      const k = renderTemplate(r.key, ctx, 'text');
      const v = renderTemplate(r.value, ctx, 'text');
      missing.push(...k.missing, ...v.missing);
      p.append(k.text, v.text);
    }
    body = p.toString();
    contentType = 'application/x-www-form-urlencoded';
  } else if (c.raw) {
    const r = renderTemplate(c.raw, ctx, 'text');
    missing.push(...r.missing);
    body = r.text;
    contentType = 'text/plain; charset=utf-8';
  }
  const head = renderHead(c, ctx);
  checkHead(head);
  const headers = contentType && !c.hasContentType ? [{ key: 'Content-Type', value: contentType }, ...head.headers] : head.headers;
  return { method: c.cfg.method, url: head.url, headers, body, missing: [...new Set([...head.missing, ...missing])], missingInUrl: head.missingInUrl };
}

/** Đích của một dòng (URL + params + header), với biến đổi theo request được thay bằng hằng — để gộp đúng nhóm. */
export function destinationOf(env: HookEnv, i: number): string {
  const h = renderHead(env.c, { ...ctxOf(env, i, () => 0), special: () => 0 });
  return JSON.stringify([h.url, h.headers]);
}

// ── Kế hoạch gửi ───────────────────────────────────────────────────────────────

export interface HookUnit { rows: number[]; batch: number }

export interface HookPlan {
  batches: HookUnit[][];
  /** Số dòng / số request sẽ gửi. */
  rows: number;
  requests: number;
  skipped: { row: number; reason: string }[];
  /** Biến trống (nhưng vẫn gửi) → số dòng. */
  missing: Record<string, number>;
  /** Host đích → số dòng. */
  hosts: Record<string, number>;
}

const chunk = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_x, i) => a.slice(i * n, i * n + n));

/** Dựng thử MỌI dòng: dòng hỏng bị loại kèm lý do trước khi gửi bất cứ thứ gì. `skip` = dòng loại sẵn (đã gửi rồi…). */
export async function planRun(env: HookEnv, opts: { only?: number[]; skip?: (row: number) => string | null; onProgress?: (n: number) => void } = {}): Promise<HookPlan> {
  const { c, rows } = env;
  const o = c.cfg.options;
  const plan: HookPlan = { batches: [], rows: 0, requests: 0, skipped: [], missing: {}, hosts: {} };
  const seen = new Set<string>();
  const good: number[] = [];
  const list = opts.only ?? rows.map((_r, i) => i);
  for (let n = 0; n < list.length; n++) {
    if (n % 500 === 499) { opts.onProgress?.(n + 1); await new Promise((r) => setTimeout(r, 0)); }
    if (o.limit > 0 && good.length >= o.limit) break;
    const i = list[n];
    const pre = opts.skip?.(i);
    if (pre) { plan.skipped.push({ row: i, reason: pre }); continue; }
    try {
      const r = buildRequest(env, [i]);
      if (r.missingInUrl) throw new Error(`URL thiếu dữ liệu: ${r.missing.map((m) => `{{${m}}}`).join(', ')}`);
      if (r.missing.length && o.onMissing === 'skip') throw new Error(`Thiếu dữ liệu: ${r.missing.map((m) => `{{${m}}}`).join(', ')}`);
      if (c.dedupe) {
        const k = renderTemplate(c.dedupe, ctxOf(env, i, () => ''), 'text').text;
        if (k && seen.has(k)) throw new Error(`Trùng khoá "${k.slice(0, 60)}"`);
        seen.add(k);
      }
      for (const m of r.missing) plan.missing[m] = (plan.missing[m] ?? 0) + 1;
      const host = new URL(r.url).host;
      plan.hosts[host] = (plan.hosts[host] ?? 0) + 1;
      good.push(i);
    } catch (e) { plan.skipped.push({ row: i, reason: (e as Error).message }); }
  }
  plan.rows = good.length;
  plan.batches = chunk(good, Math.max(1, Math.floor(o.batchSize) || 1)).map((part, b) => {
    if (!c.wrapper) return part.map((i) => ({ rows: [i], batch: b + 1 }));
    const by = new Map<string, number[]>();
    for (const i of part) { const k = destinationOf(env, i); by.set(k, [...(by.get(k) ?? []), i]); }
    return [...by.values()].map((r) => ({ rows: r, batch: b + 1 }));
  });
  plan.requests = plan.batches.reduce((n, b) => n + b.length, 0);
  return plan;
}

// ── Gửi ────────────────────────────────────────────────────────────────────────

export type SendReply =
  | { kind: 'response'; status: number; body: string; headers: Record<string, string>; timeMs: number }
  | { kind: 'timeout' | 'network' | 'invalid'; error: string; timeMs: number };
export type Sender = (req: HookRequest, timeoutSec: number) => Promise<SendReply>;

export interface HookResult {
  /** Thứ tự hoàn thành, từ 1. */
  no: number;
  rows: number[];
  batch: number;
  ok: boolean;
  status: number | null;
  attempts: number;
  timeMs: number;
  at: number;
  error?: string;
  response: string;
  request: HookRequest;
}

const KEEP = 4000;
const cut = (s: string) => (s.length > KEEP ? `${s.slice(0, KEEP)}… (${s.length} ký tự)` : s);

/** Gửi một request, thử lại theo cấu hình. */
export async function sendOne(req: HookRequest, o: HookOptions, send: Sender, wait: (ms: number) => Promise<boolean>): Promise<Omit<HookResult, 'no' | 'rows' | 'batch'>> {
  const at = Date.now();
  for (let attempt = 1; ; attempt++) {
    const r = await send(req, o.timeoutSec);
    const base = { attempts: attempt, timeMs: r.timeMs, at, request: { ...req, body: cut(req.body) } };
    let retry: boolean;
    let delay = o.retryDelayMs * 2 ** (attempt - 1);
    let out: Omit<HookResult, 'no' | 'rows' | 'batch'>;
    if (r.kind === 'response') {
      const good = r.status >= 200 && r.status < 300;
      const matched = !o.okContains || r.body.includes(o.okContains);
      const location = r.headers.location ? ` → ${r.headers.location}` : '';
      out = {
        ...base, ok: good && matched, status: r.status, response: cut(r.body),
        error: !good ? `HTTP ${r.status}${location}` : !matched ? `Response không chứa "${o.okContains}"` : undefined,
      };
      retry = r.status === 429 || r.status >= 500;
      const after = Number(r.headers['retry-after']);
      if (retry && after > 0) delay = Math.max(delay, Math.min(after, 300) * 1000);
    } else {
      out = { ...base, ok: false, status: null, response: '', error: r.error };
      retry = r.kind === 'network' || (r.kind === 'timeout' && o.retryTimeout);
    }
    if (out.ok || !retry || attempt > o.retries) return out;
    if (!(await wait(delay))) return out; // người dùng dừng trong lúc chờ thử lại
  }
}

/** Tạm dừng / chạy tiếp / dừng hẳn. Request đang bay luôn được chờ xong để biết chắc kết quả. */
export class RunControl {
  paused: string | null = null;
  stopped = false;
  private wake: (() => void)[] = [];
  private notify() { const w = this.wake; this.wake = []; w.forEach((f) => f()); }
  pause(reason: string) { if (!this.stopped) { this.paused = reason; this.notify(); } }
  resume() { this.paused = null; this.notify(); }
  stop() { this.stopped = true; this.paused = null; this.notify(); }
  /** Chờ hết tạm dừng; false = đã dừng hẳn. */
  async gate(): Promise<boolean> {
    while (this.paused !== null && !this.stopped) await new Promise<void>((r) => this.wake.push(r));
    return !this.stopped;
  }
  /** Nghỉ `ms` (dừng hẳn thì thoát ngay); hết giờ mà đang tạm dừng thì chờ tiếp. */
  async sleep(ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (!this.stopped && Date.now() < end) {
      await new Promise<void>((r) => {
        const early = () => { clearTimeout(t); r(); };
        const t = setTimeout(() => { this.wake = this.wake.filter((f) => f !== early); r(); }, end - Date.now());
        this.wake.push(early);
      });
    }
    return this.gate();
  }
}

export async function runPlan(env: HookEnv, plan: HookPlan, opts: { send: Sender; control: RunControl; onResult: (r: HookResult) => void }): Promise<void> {
  const { control, send, onResult } = opts;
  const o = env.c.cfg.options;
  let no = 0;
  let failsInRow = 0;
  for (let b = 0; b < plan.batches.length; b++) {
    const units = plan.batches[b];
    let next = 0;
    const worker = async () => {
      while (next < units.length) {
        if (!(await control.gate())) return;
        if (next >= units.length) return; // worker khác đã lấy hết trong lúc tạm dừng
        const u = units[next++];
        let r: Omit<HookResult, 'no' | 'rows' | 'batch'>;
        try { r = await sendOne(buildRequest(env, u.rows, u.batch), o, send, (ms) => control.sleep(ms)); }
        catch (e) {
          r = { ok: false, status: null, attempts: 0, timeMs: 0, at: Date.now(), error: (e as Error).message, response: '', request: { method: env.c.cfg.method, url: '', headers: [], body: '' } };
        }
        onResult({ ...r, no: ++no, rows: u.rows, batch: u.batch });
        failsInRow = r.ok ? 0 : failsInRow + 1;
        if (o.stopAfterFails > 0 && failsInRow >= o.stopAfterFails && no < plan.requests) {
          failsInRow = 0;
          control.pause(`${o.stopAfterFails} request lỗi liên tiếp — ${r.error ?? 'lỗi'}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.floor(o.concurrency) || 1), units.length) }, worker));
    if (control.stopped) return;
    if (b < plan.batches.length - 1 && !(await control.sleep(Math.max(0, o.sleepMs)))) return;
  }
}

/**
 * Gửi qua /api/http (server gọi hộ, không vướng CORS). KHÔNG theo redirect: POST gặp 301/302 mà đi theo thì thành GET
 * mất body, trang đích trả 200 → báo "thành công" trong khi webhook chưa hề tới.
 */
export const sendViaProxy: Sender = async (req, timeoutSec) => {
  const t0 = Date.now();
  try {
    const r = await fetch('/api/http', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...req, timeoutSec, follow: false }),
    });
    const d = await r.json().catch(() => null) as { ok?: boolean; error?: string; result?: { status: number; body: string; headers: Record<string, string>; timeMs: number } } | null;
    if (d?.ok && d.result) return { kind: 'response', status: d.result.status, body: d.result.body, headers: d.result.headers, timeMs: d.result.timeMs };
    return { kind: r.status === 504 ? 'timeout' : r.status === 400 ? 'invalid' : 'network', error: d?.error ?? `HTTP ${r.status} từ DevBox`, timeMs: Date.now() - t0 };
  } catch (e) {
    return { kind: 'network', error: `Không gọi được DevBox: ${(e as Error).message}`, timeMs: Date.now() - t0 };
  }
};

/** Danh tính của một dòng — để không gửi lại dòng đã thành công. Tách list thì cùng _id vẫn là các dòng khác nhau. */
export function rowIdentity(row: Record<string, unknown>, explode: string): string {
  const own = Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('~')));
  if (own._id === undefined || own._id === null) return JSON.stringify(own);
  const top = explode.trim().split('.')[0];
  return JSON.stringify(top ? [own._id, own[top]] : [own._id]);
}

/**
 * Khoá "cấu hình này đã gửi thử chưa": mọi thứ quyết định nội dung request và thế nào là thành công. Nhịp gửi (batch,
 * nghỉ, timeout…) không tính — chỉnh chúng không làm request sai đi.
 */
export function testKey(target: string, cfg: HookConfig): string {
  const { options, ...content } = cfg;
  return JSON.stringify([target, content, options.okContains, options.onMissing]);
}

/** Mã dòng để người đọc nhận ra: `_id` (Mongo / ES), không có thì cột `id` (PostgreSQL). */
export function idText(row: Record<string, unknown> | undefined): string {
  const id = row?._id ?? row?.id;
  if (id === undefined || id === null) return '';
  return typeof id === 'object' ? String((id as { $oid?: string }).$oid ?? JSON.stringify(id)) : String(id);
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Nhật ký CSV: mỗi DÒNG dữ liệu một dòng, kể cả dòng bị bỏ qua / chưa gửi. */
export function resultsCsv(env: HookEnv, plan: HookPlan, results: HookResult[]): string {
  const idOf = (i: number) => idText(env.rows[i]);
  const lines: unknown[][] = [['dong', '_id', 'ket_qua', 'http', 'so_lan_thu', 'ms', 'thoi_diem', 'url', 'loi', 'response']];
  const done = new Set<number>();
  for (const r of results) for (const i of r.rows) {
    done.add(i);
    lines.push([i + 1, idOf(i), r.ok ? 'thanh_cong' : 'loi', r.status ?? '', r.attempts, r.timeMs, new Date(r.at).toISOString(), r.request.url, r.error ?? '', r.response]);
  }
  for (const u of plan.batches.flat()) for (const i of u.rows) if (!done.has(i)) lines.push([i + 1, idOf(i), 'chua_gui', '', '', '', '', '', '', '']);
  for (const s of plan.skipped) lines.push([s.row + 1, idOf(s.row), 'bo_qua', '', '', '', '', '', s.reason, '']);
  return `\ufeff${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}`;
}
