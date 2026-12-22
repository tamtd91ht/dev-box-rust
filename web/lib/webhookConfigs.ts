// Cấu hình Gửi webhook: kiểu dữ liệu, giá trị mặc định, lưu theo tên + bản nháp gần nhất của từng nguồn.
// Lưu ở localStorage của máy này (header có thể chứa token — không đồng bộ đi đâu, không ghi vào repo).

import { readLocal, writeLocal } from './localKeys';
import type { JoinDraft } from './exportJoin';

export interface HookKv { key: string; value: string; on?: boolean }

export type HookBodyType = 'json' | 'fields' | 'form' | 'raw' | 'none';

export interface HookOptions {
  /** Số DÒNG mỗi batch. */
  batchSize: number;
  /** Nghỉ giữa hai batch (ms). */
  sleepMs: number;
  /** Số request chạy cùng lúc trong một batch. */
  concurrency: number;
  timeoutSec: number;
  /** Số lần thử LẠI khi lỗi kết nối / 429 / 5xx. */
  retries: number;
  retryDelayMs: number;
  /** Thử lại cả khi hết giờ — bên nhận có thể đã xử lý rồi nên mặc định tắt. */
  retryTimeout: boolean;
  /** Tự tạm dừng sau N request lỗi liên tiếp (0 = không). */
  stopAfterFails: number;
  /** Response phải chứa chuỗi này mới tính là thành công (trống = chỉ xét mã 2xx). */
  okContains: string;
  /** Dòng có biến trống ở params / header / body: vẫn gửi hay bỏ qua. Trống ở URL thì luôn bỏ qua. */
  onMissing: 'send' | 'skip';
  /** Khoá chống trùng (khuôn có biến): các dòng cùng khoá chỉ gửi dòng đầu. */
  dedupe: string;
  /** Chỉ gửi N dòng đầu (0 = tất cả). */
  limit: number;
}

export interface HookConfig {
  method: string;
  url: string;
  params: HookKv[];
  headers: HookKv[];
  bodyType: HookBodyType;
  json: string;
  raw: string;
  fields: HookKv[];
  form: HookKv[];
  /** Gộp cả batch vào một request (body là list) thay vì mỗi dòng một request. */
  group: boolean;
  /** Khung bọc body khi gộp; `{{$items}}` là list các dòng. */
  wrapper: string;
  /** Field list cần tách: mỗi phần tử thành một dòng. */
  explode: string;
  joins: JoinDraft[];
  options: HookOptions;
}

export const DEFAULT_OPTIONS: HookOptions = {
  batchSize: 20, sleepMs: 1000, concurrency: 1, timeoutSec: 30, retries: 2, retryDelayMs: 1000, retryTimeout: false,
  stopAfterFails: 5, okContains: '', onMissing: 'send', dedupe: '', limit: 0,
};

export const emptyConfig = (): HookConfig => ({
  method: 'POST', url: '', params: [], headers: [], bodyType: 'json', json: '', raw: '', fields: [], form: [],
  group: false, wrapper: '{{$items}}', explode: '', joins: [], options: { ...DEFAULT_OPTIONS },
});

const kvs = (v: unknown): HookKv[] => (Array.isArray(v) ? v : [])
  .filter((x): x is HookKv => !!x && typeof x === 'object')
  .map((x) => ({ key: String(x.key ?? ''), value: String(x.value ?? ''), ...(x.on === false ? { on: false } : {}) }));

/** Dữ liệu đọc từ localStorage → cấu hình đủ trường (bản cũ thiếu trường mới thì lấy mặc định). */
export function normalizeConfig(v: unknown): HookConfig {
  const d = emptyConfig();
  if (!v || typeof v !== 'object') return d;
  const c = v as Partial<HookConfig>;
  const str = (x: unknown, def: string) => (typeof x === 'string' ? x : def);
  const o = (c.options ?? {}) as unknown as Record<string, unknown>;
  const options = Object.fromEntries(Object.entries(DEFAULT_OPTIONS)
    .map(([k, def]) => [k, typeof o[k] === typeof def ? o[k] : def])) as unknown as HookOptions;
  return {
    method: str(c.method, d.method), url: str(c.url, ''), params: kvs(c.params), headers: kvs(c.headers),
    bodyType: (['json', 'fields', 'form', 'raw', 'none'] as const).find((b) => b === c.bodyType) ?? 'json',
    json: str(c.json, ''), raw: str(c.raw, ''), fields: kvs(c.fields), form: kvs(c.form),
    group: !!c.group, wrapper: str(c.wrapper, d.wrapper), explode: str(c.explode, ''),
    joins: Array.isArray(c.joins) ? c.joins : [], options,
  };
}

// ── Lưu theo tên ───────────────────────────────────────────────────────────────

export interface SavedHook { id: string; name: string; target: string; config: HookConfig; usedAt: number }

const CONFIGS = 'webhook.configs';
const DRAFTS = 'webhook.drafts';
const MAX_DRAFTS = 20;

export function loadHooks(): SavedHook[] {
  try {
    const v = JSON.parse(readLocal(CONFIGS) ?? '[]') as unknown;
    return (Array.isArray(v) ? v as SavedHook[] : [])
      .filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string')
      .map((x) => ({ ...x, target: String(x.target ?? ''), usedAt: Number(x.usedAt) || 0, config: normalizeConfig(x.config) }));
  } catch { return []; }
}

const saveHooks = (l: SavedHook[]) => writeLocal(CONFIGS, JSON.stringify(l));

/** Lưu theo tên trong cùng nguồn: trùng tên thì ghi đè. */
export function saveHook(name: string, target: string, config: HookConfig): { list: SavedHook[]; id: string } {
  const list = loadHooks();
  const old = list.find((x) => x.name === name && x.target === target);
  const id = old?.id ?? `wh_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const item: SavedHook = { id, name, target, config, usedAt: Date.now() };
  const next = old ? list.map((x) => (x.id === id ? item : x)) : [...list, item];
  saveHooks(next);
  return { list: next, id };
}

export function removeHook(id: string): SavedHook[] {
  const next = loadHooks().filter((x) => x.id !== id);
  saveHooks(next);
  return next;
}

export function restoreHook(h: SavedHook): SavedHook[] {
  const list = loadHooks();
  const next = list.some((x) => x.id === h.id) ? list : [...list, h];
  saveHooks(next);
  return next;
}

// ── Bản nháp: cấu hình gần nhất của từng nguồn ─────────────────────────────────

type Drafts = Record<string, { config: HookConfig; at: number }>;

function loadDrafts(): Drafts {
  try {
    const v = JSON.parse(readLocal(DRAFTS) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Drafts : {};
  } catch { return {}; }
}

export function loadHookDraft(target: string): HookConfig | null {
  const d = loadDrafts()[target];
  return d ? normalizeConfig(d.config) : null;
}

export function saveHookDraft(target: string, config: HookConfig): void {
  const all = { ...loadDrafts(), [target]: { config, at: Date.now() } };
  writeLocal(DRAFTS, JSON.stringify(Object.fromEntries(
    Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_DRAFTS),
  )));
}
