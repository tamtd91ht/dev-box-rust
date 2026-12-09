// POST /api/speech/source  { source, baseDir? }  → byte của file âm thanh (STT hàng loạt)
//
// `source` là đường dẫn trên máy (tuyệt đối, hoặc tương đối theo `baseDir`) hay URL
// http(s). Lỗi trả JSON { ok:false, error } kèm status 400. Giới hạn: lib/speechSourceServer.ts.
//
// Bắt buộc Content-Type application/json: trang ở origin khác không gửi được kiểu
// này nếu không qua preflight CORS (mà route không trả header CORS), nên trang web
// lạ không đọc được file trên máy qua đây.

import { NextResponse, type NextRequest } from 'next/server';
import { readSpeechSource } from '@/lib/speechSourceServer';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  if (!(req.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) {
    return NextResponse.json({ ok: false, error: 'cần Content-Type: application/json' }, { status: 415 });
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    const src = await readSpeechSource(body?.source, body?.baseDir);
    return new Response(new Uint8Array(src.data), {
      headers: {
        'content-type': src.mime,
        'content-length': String(src.data.length),
        'x-source-name': encodeURIComponent(src.name),
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 400 });
  }
}
