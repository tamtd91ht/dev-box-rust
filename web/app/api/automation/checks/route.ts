// /api/automation/checks — Lịch kiểm tra.
//
//   POST { action: 'run', check, window } → CheckRunResult   đọc nguồn (CHỈ ĐỌC) + hàm phân tích + luật. Không ghi gì:
//                                                            trạng thái giữa các lần chạy do runner giữ (checkRunner.ts).
//   GET                                   → { state }        trạng thái đã lưu (mốc quét, chống trùng, sự cố mở…)
//   PUT  { state }                        → { ok }
//
// Cùng quyền với các tab Dữ liệu ES/PG/Mongo: chạy trên máy này, bằng kết nối đã lưu, qua đúng các hàm đọc sẵn có
// (lib/automation/checkSources.ts).

import { NextResponse, type NextRequest } from 'next/server';
import { normalizeCheck } from '@/lib/automation/normalize';
import { FACTS_TO_UI, evaluate, validateCheck, type CheckRunResult, type CheckSourceStat } from '@/lib/automation/checks';
import { paramVars, windowVars } from '@/lib/automation/checkQuery';
import { readSources } from '@/lib/automation/checkSources';
import { readCheckState, writeCheckState } from '@/lib/automation/checkStateStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({ state: await readCheckState() });
}

export async function PUT(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  await writeCheckState(body?.state);
  return NextResponse.json({ ok: true });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (body?.action !== 'run') return NextResponse.json({ error: 'action không hợp lệ' }, { status: 400 });
  const check = normalizeCheck(body.check);
  if (!check) return NextResponse.json({ error: 'check không hợp lệ' }, { status: 400 });
  const w = body.window as { from?: unknown; to?: unknown } | undefined;
  const from = Number(w?.from);
  const to = Number(w?.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) {
    return NextResponse.json({ error: 'window {from, to} (epoch ms) là bắt buộc, from ≤ to' }, { status: 400 });
  }
  const window = { from, to };
  const startedAt = Date.now();
  const stats: CheckSourceStat[] = [];
  const result: CheckRunResult = { status: 'ok', window, startedAt, tookMs: 0, sources: stats, factCount: 0, facts: [], factFields: [], events: [] };
  try {
    const problems = validateCheck(check);
    if (problems.length) throw new Error(problems.slice(0, 3).join(' · '));
    const input = await readSources(check.sources, { ...windowVars(window), ...paramVars(check.params) }, stats);
    const ev = evaluate(check, input, window);
    result.factCount = ev.factCount;
    result.factFields = ev.factFields;
    result.events = ev.events;
    result.facts = ev.facts.slice(0, FACTS_TO_UI);
  } catch (e) {
    result.status = 'error';
    result.error = (e as Error).message;
  }
  result.tookMs = Date.now() - startedAt;
  return NextResponse.json(result);
}
