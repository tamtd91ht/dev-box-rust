// Lịch kiểm tra — lưu trạng thái giữa các lần chạy (SERVER-ONLY): mốc quét, chống trùng, sự cố đang mở, lịch sử
// vài lần chạy gần nhất. Cùng lý do với rateHistoryStore.ts: phải sống qua đóng/mở app và ĐỔI LEADER — mất mốc
// `since-last` là quét lại (báo trùng) hoặc bỏ sót một quãng.

import { promises as fs } from 'fs';
import path from 'path';
import { configPath } from '../configDir';
import { RUNS_KEPT, type CheckRuntime } from './checkState';

const STATE_FILE = process.env.AUTOMATION_CHECKS_STATE_PATH
  ? path.resolve(process.cwd(), process.env.AUTOMATION_CHECKS_STATE_PATH)
  : configPath('automation-checks-state.json', ['.automation-checks-state.json']);

export type CheckStateMap = Record<string, CheckRuntime>;

const MAX_CHECKS = 500;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Gột một bản ghi về đúng hình — file hỏng một phần không được làm vỡ runner. */
function sane(raw: unknown): CheckRuntime | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const notified: Record<string, number> = {};
  if (o.notified && typeof o.notified === 'object') {
    for (const [k, v] of Object.entries(o.notified as Record<string, unknown>)) if (num(v) !== null) notified[k] = v as number;
  }
  const keys: CheckRuntime['keys'] = {};
  if (o.keys && typeof o.keys === 'object') {
    for (const [k, v] of Object.entries(o.keys as Record<string, unknown>)) {
      const x = v as Record<string, unknown> | null;
      if (x && num(x.since) !== null) keys[k] = { since: x.since as number, ok: num(x.ok) ?? 0 };
    }
  }
  return {
    watermark: num(o.watermark),
    nextDueAt: num(o.nextDueAt),
    failStreak: num(o.failStreak) ?? 0,
    errorSince: num(o.errorSince),
    notified,
    firingSince: num(o.firingSince),
    okStreak: num(o.okStreak) ?? 0,
    firingKeys: Array.isArray(o.firingKeys) ? o.firingKeys.map(String).slice(0, 1000) : [],
    keys,
    runs: Array.isArray(o.runs) ? (o.runs as CheckRuntime['runs']).filter((r) => r && num(r.at) !== null).slice(-RUNS_KEPT) : [],
  };
}

function clean(raw: unknown): CheckStateMap {
  const out: CheckStateMap = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_CHECKS)) {
    const s = sane(v);
    if (s) out[id] = s;
  }
  return out;
}

/** Đọc trạng thái. File thiếu/hỏng → rỗng, KHÔNG ném (runner coi như lần chạy đầu). */
export async function readCheckState(): Promise<CheckStateMap> {
  try {
    return clean(JSON.parse(await fs.readFile(STATE_FILE, 'utf8')));
  } catch {
    return {};
  }
}

/** Ghi đè. Never throws — runner giữ bản trong RAM, lần sau ghi lại. */
export async function writeCheckState(raw: unknown): Promise<void> {
  try {
    await fs.writeFile(STATE_FILE, JSON.stringify(clean(raw)), 'utf8');
  } catch {
    /* xem docstring */
  }
}
