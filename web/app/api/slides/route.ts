// /api/slides — single dispatch route for the PowerPoint editor (Office tab).
//
//   POST { action, ... }  where action is one of:
//     'flags'  {}                              → { ok, result: PptxFlags }
//     'open'   { path }                        → { ok, result: PptxOpenResult }
//     'create' { dir, name }                   → { ok, result: PptxOpenResult }   (file trắng 16:9, không ghi đè)
//     'save'   { path, mtimeMs, slides }       → { ok, result: { doc: PptxOpenResult } }
//     'stat'   { path }                        → { ok, result: { mtimeMs, sizeBytes } }
//     'openExternal' { path }                  → { ok, result: { path } }
//
// Gated by OFFICE_TOOL_ENABLED (403 when off); create / save also by
// OFFICE_ALLOW_WRITE. Audit-logged (PPTX_AUDIT). See lib/pptxClient.ts.

import { NextResponse, type NextRequest } from 'next/server';
import {
  SLIDES_ENABLED, SLIDES_ALLOW_WRITE, MAX_PPTX_BYTES,
  openPptx, createPptx, savePptx, statPptx, openPptxExternal,
} from '@/lib/pptxClient';

export const runtime = 'nodejs';

const fail = (err: unknown, fallback: string) => {
  const msg = (err as Error)?.message || fallback;
  return NextResponse.json({ ok: false, error: msg }, { status: msg.includes('ALLOW_WRITE') ? 403 : 400 });
};

export async function POST(req: NextRequest) {
  if (!SLIDES_ENABLED) {
    return NextResponse.json(
      { ok: false, error: 'Office tool is disabled. Set OFFICE_TOOL_ENABLED=true (local dev only).' },
      { status: 403 },
    );
  }
  const body = await req.json().catch(() => null);
  const action = body?.action as string | undefined;
  if (!action) return NextResponse.json({ ok: false, error: 'Missing action' }, { status: 400 });

  try {
    switch (action) {
      case 'flags':
        return NextResponse.json({ ok: true, result: { allowWrite: SLIDES_ALLOW_WRITE, maxFileBytes: MAX_PPTX_BYTES } });
      case 'open':
        return NextResponse.json({ ok: true, result: await openPptx(body.path) });
      case 'stat':
        return NextResponse.json({ ok: true, result: await statPptx(body.path) });
      case 'openExternal':
        return NextResponse.json({ ok: true, result: await openPptxExternal(body.path) });
      case 'create':
        return NextResponse.json({ ok: true, result: await createPptx({ dir: body.dir, name: body.name }) });
      case 'save':
        return NextResponse.json({ ok: true, result: await savePptx({ path: body.path, mtimeMs: body.mtimeMs, slides: body.slides }) });
      default:
        return NextResponse.json({ ok: false, error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (err) {
    return fail(err, 'PowerPoint operation failed');
  }
}
