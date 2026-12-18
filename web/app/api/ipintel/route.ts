// /api/ipintel — Tools › 🛡 Tra cứu IP (components/IpIntelPanel.tsx). Server: lib/ipIntelServer.ts.
//
//   POST { action:'lookup', ip, force? }  → { ok, result: IpLookup }   (thu thập THỤ ĐỘNG từ nhiều nguồn, cache 30 phút)
//   POST { action:'config.get' }          → { ok, result: IpIntelConfigPublic }   (không bao giờ trả khoá)
//   POST { action:'config.save', config } → { ok, result: IpIntelConfigPublic }
//
// Phân tích AI KHÔNG đi qua route này: trang gửi báo cáo sang /api/ai (Trợ lý, `claude -p` không công
// cụ), /api/claude hoặc /api/openai (cấu hình API sẵn có) — xem components/IpIntelPanel.tsx.
// Đừng thêm action quét cổng / ping / kết nối tới IP được tra: tính năng chỉ thu thập thụ động.

import { NextResponse, type NextRequest } from 'next/server';
import { configGet, configSave, lookup } from '@/lib/ipIntelServer';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const action = String(body?.action ?? '');
  try {
    switch (action) {
      case 'lookup':
        return NextResponse.json({ ok: true, result: await lookup(body?.ip, body?.force) });
      case 'config.get':
        return NextResponse.json({ ok: true, result: await configGet() });
      case 'config.save':
        return NextResponse.json({ ok: true, result: await configSave(body?.config) });
      default:
        return NextResponse.json({ ok: false, error: `action không hợp lệ: ${action}` }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 400 });
  }
}
