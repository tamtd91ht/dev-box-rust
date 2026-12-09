// POST /api/speech/save  (multipart: dir, sub, name, file) → { ok, result: { path } }
// Lưu một file âm thanh TTS hàng loạt xuống máy (lib/speechSaveServer.ts).
//
// Bắt buộc header `x-devbox-save: 1`: form multipart là "simple request" nên trang
// ở origin khác gửi được mà không cần preflight; header tự đặt buộc phải qua
// preflight CORS (route không trả header CORS) → trang web lạ không ghi được file.

import { NextResponse, type NextRequest } from 'next/server';
import { saveSpeechAudio } from '@/lib/speechSaveServer';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  if (req.headers.get('x-devbox-save') !== '1') {
    return NextResponse.json({ ok: false, error: 'thiếu header x-devbox-save' }, { status: 403 });
  }
  try {
    const form = await req.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') throw new Error('thiếu file');
    const result = await saveSpeechAudio(form.get('dir'), form.get('sub'), form.get('name'), Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 400 });
  }
}
