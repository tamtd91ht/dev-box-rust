// lib/queryChat.ts — lịch sử các cuộc "gợi ý query" (components/AiQueryChat.tsx).
//
// LƯU THEO KẾT NỐI + ĐỐI TƯỢNG (collection / index / bảng / DB Redis), KHÔNG theo tab query:
//   · tab đổi sang collection khác thì cuộc trò chuyện cũ (viết theo field của collection trước) thành sai ngữ cảnh;
//   · đóng tab không nên làm mất các query đã nhờ viết — mở lại đúng bảng đó là thấy lại.
// Mở hộp thoại ở đối tượng nào thì tiếp tục cuộc GẦN NHẤT của đối tượng đó; các cuộc khác của cùng kết nối nằm
// trong danh sách Lịch sử (xem lại / sao chép được, nhưng chỉ "Dùng" được khi đang đứng đúng đối tượng).
//
// Chỉ lưu Ý ĐỊNH: câu người dùng gõ + query trợ lý viết + lời giải thích. Không có dữ liệu trả về nào ở đây (trợ lý
// không chạy query) — cùng ranh giới với lib/sessionHistory.ts.

import { readLocal, writeLocal } from './localKeys';

export type QStack = 'mongo' | 'es' | 'pg' | 'redis';

export type QMsg =
  | { id: string; role: 'user'; text: string }
  /** Một query đã qua kiểm (parse…): `code` để hiện, `payload` để điền lại vào ô. */
  | { id: string; role: 'assistant'; kind: 'query'; code: string; note: string; payload: unknown; used?: boolean }
  /** Trợ lý hỏi lại / trả lời bằng chữ. */
  | { id: string; role: 'assistant'; kind: 'text'; text: string };

export interface QConv {
  id: string;
  /** Khoá đối tượng, vd "tenant.tenants" (Mongo), "logs-*" (ES), "shop/public.orders" (PG), "db0" (Redis). */
  target: string;
  /** Câu hỏi đầu tiên — làm tiêu đề trong danh sách. */
  title: string;
  updatedAt: string;
  msgs: QMsg[];
}

const MAX_CONVS = 20;
const MAX_MSGS = 60;
const MAX_CODE = 20_000;
const storeKey = (stack: QStack, connId: string) => `ai.qchat.${stack}.${connId}`;
export const qid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

function validMsg(m: unknown): m is QMsg {
  const x = m as Record<string, unknown> | null;
  if (!x || typeof x.id !== 'string') return false;
  if (x.role === 'user') return typeof x.text === 'string';
  if (x.role !== 'assistant') return false;
  if (x.kind === 'text') return typeof x.text === 'string';
  return x.kind === 'query' && typeof x.code === 'string' && typeof x.note === 'string' && 'payload' in x;
}

/** Mới nhất trước. Đọc phòng thủ: dữ liệu từ localStorage, có thể do bản app cũ ghi. */
export function loadConvs(stack: QStack, connId: string): QConv[] {
  try {
    const raw = JSON.parse(readLocal(storeKey(stack, connId)) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((c): QConv[] => {
      const x = c as Partial<QConv> | null;
      if (!x || typeof x.id !== 'string' || typeof x.target !== 'string' || !Array.isArray(x.msgs)) return [];
      const msgs = x.msgs.filter(validMsg);
      return msgs.length ? [{ id: x.id, target: x.target, title: typeof x.title === 'string' ? x.title : '', updatedAt: typeof x.updatedAt === 'string' ? x.updatedAt : '', msgs }] : [];
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch { return []; }
}

export function saveConvs(stack: QStack, connId: string, convs: QConv[]): void {
  const slim = [...convs]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_CONVS)
    .map((c) => ({
      ...c,
      msgs: c.msgs.slice(-MAX_MSGS).map((m) => (m.role === 'assistant' && m.kind === 'query' ? { ...m, code: m.code.slice(0, MAX_CODE) } : m)),
    }));
  writeLocal(storeKey(stack, connId), JSON.stringify(slim));
}

/** Các lượt trước gửi lại cho model (lượt gần nhất ở cuối) — query cũ là nguyên văn `code`. */
export function convTurns(msgs: QMsg[], max = 12): { role: 'user' | 'assistant'; content: string }[] {
  return msgs.slice(-max).map((m) => ({
    role: m.role,
    content: m.role === 'user' ? m.text : m.kind === 'query' ? `${m.code}${m.note ? `\n(${m.note})` : ''}` : m.text,
  }));
}
