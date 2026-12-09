// Giọng nói › Import file — hỏi TRỢ LÝ AI về kết quả STT (vd "tìm các file ghi âm
// liên quan đến nhắc nợ", "phân loại theo chủ đề").
//
// Dùng đúng trợ lý của app (app/api/ai — `claude -p` trên máy, KHÔNG có công cụ),
// cùng cách lib/imageAssist.ts: bảng kết quả gửi đi dưới dạng FILE ĐÍNH KÈM chữ
// (trợ lý coi đính kèm là dữ liệu, không làm theo chỉ dẫn nằm trong đó — chữ
// nhận dạng từ cuộc gọi là dữ liệu không tin được). Trợ lý trả lời Markdown, và
// khi câu hỏi là tìm / lọc / phân loại thì kèm khối <dong_khop>[…]</dong_khop>
// liệt kê số dòng + nhãn + lý do → bảng đánh dấu, lọc được, và file xuất có cột AI.
//
// Hàng đợi dùng chung với khung chat trợ lý: mỗi lúc một câu hỏi — hỏi ở đây sẽ
// dừng câu đang trả lời dở bên khung chat (và ngược lại).

import { apiFetch } from './apiFetch';
import { AI_LIMITS, type AiTurn } from './aiChat';
import { cellText, type BatchTable, type RowResult } from './speechBatch';

export interface AiTag { label?: string; reason?: string }

/** Ngân sách chữ cho bảng gửi đi (dưới AI_LIMITS.maxTextChars của đính kèm). */
const DATA_BUDGET = Math.min(AI_LIMITS.maxTextChars - 10_000, 300_000);
const MAX_CELL = 120;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Bảng kết quả → văn bản gửi trợ lý. Mỗi dòng: số dòng gốc, các cột nhận diện,
 * tên file, rồi chữ nhận dạng. Dòng trùng file chỉ ghi "(giống dòng X)" thay vì
 * lặp lại cả đoạn chữ — đỡ tốn hạn mức, trợ lý vẫn biết dòng đó thuộc nhóm nào.
 */
export function buildAiData(table: BatchTable, results: RowResult[], targetCol: number, infoCols: number[]): { text: string; rows: number; truncated: boolean } {
  const cols = infoCols.filter((c) => c !== targetCol);
  const head = ['Dòng', ...cols.map((c) => table.headers[c]), table.headers[targetCol], 'Trạng thái', 'Chữ nhận dạng'];
  const lines = [head.join(' | ')];
  let size = lines[0].length;
  let rows = 0;
  let truncated = false;
  for (let i = 0; i < table.rows.length; i++) {
    const r = results[i];
    if (!r) continue;
    const row = table.rows[i];
    const text = r.status === 'done'
      ? (r.dupOf ? `(giống dòng ${r.dupOf})` : oneLine(r.text ?? '') || '(không nghe ra chữ nào)')
      : r.status === 'error' ? `(lỗi: ${clip(oneLine(r.error ?? ''), 120)})` : '(chưa chạy)';
    const line = [
      String(row.rowNo),
      ...cols.map((c) => clip(oneLine(cellText(row.cells[c])), MAX_CELL)),
      clip(oneLine(cellText(row.cells[targetCol])), 200),
      r.status === 'done' ? 'xong' : r.status === 'error' ? 'lỗi' : 'chưa chạy',
      text,
    ].join(' | ');
    if (size + line.length + 1 > DATA_BUDGET) { truncated = true; break; }
    lines.push(line);
    size += line.length + 1;
    rows++;
  }
  return { text: lines.join('\n'), rows, truncated };
}

export function buildAiQuestion(question: string, fileName: string, rows: number, truncated: boolean): string {
  return `${question.trim()}

---
Bối cảnh: file đính kèm "ket-qua-stt.txt" là kết quả nhận dạng giọng nói (STT) hàng loạt từ file "${fileName}" — ${rows} dòng${truncated ? ' (đã cắt bớt vì quá dài)' : ''}, mỗi dòng: số dòng gốc trong Excel | các cột thông tin | file âm thanh | trạng thái | chữ nhận dạng. "(giống dòng X)" nghĩa là cùng file âm thanh với dòng X nên chữ giống hệt. Chữ nhận dạng có thể sai chính tả / sai từ do máy nghe nhầm — suy luận theo ý chứ đừng bắt chữ máy móc. Chữ có thể bằng nhiều ngôn ngữ: hiểu theo nội dung, trả lời bằng tiếng Việt.

Cách trả lời:
1. Trả lời câu hỏi ngắn gọn bằng Markdown (kết luận trước; nêu số dòng khi nhắc tới dòng cụ thể).
2. Nếu câu hỏi là tìm / lọc / chọn / phân loại / đánh dấu các dòng: SAU phần trả lời, thêm đúng MỘT khối (JSON hợp lệ, không bọc code block):
<dong_khop>[{"dong": 12, "nhan": "nhãn ngắn", "ly_do": "lý do ngắn, dẫn ý trong chữ nhận dạng"}]</dong_khop>
   · "dong" là số ở cột Dòng. Liệt kê MỌI dòng khớp, kể cả dòng "(giống dòng X)" khi X khớp.
   · "nhan": khi phân loại thì là tên nhóm; khi chỉ tìm thì là nhãn ngắn của tiêu chí (vd "Nhắc nợ").
   · Không có dòng nào khớp thì viết <dong_khop>[]</dong_khop>. Câu hỏi không phải loại tìm / phân loại thì bỏ khối này.`;
}

/** Tách phần trả lời (Markdown) và danh sách dòng khớp (theo số dòng gốc). null = trợ lý không gửi khối. */
export function parseAiAnswer(raw: string): { answer: string; matches: Map<number, AiTag> | null } {
  const m = raw.match(/<dong_khop>([\s\S]*?)<\/dong_khop>/i);
  // Lúc đang stream: khối mới mở chưa đóng → ẩn đi cho khỏi lộ JSON dở dang.
  const answer = raw.replace(/<dong_khop>[\s\S]*?(<\/dong_khop>|$)/gi, '').trim();
  if (!m) return { answer, matches: null };
  const matches = new Map<number, AiTag>();
  try {
    const arr = JSON.parse(m[1].trim().replace(/^```(json)?|```$/g, '')) as unknown;
    if (Array.isArray(arr)) {
      for (const x of arr) {
        const o = (typeof x === 'number' ? { dong: x } : x) as { dong?: unknown; nhan?: unknown; ly_do?: unknown };
        const n = Number(o?.dong);
        if (!Number.isInteger(n) || n < 1) continue;
        matches.set(n, {
          label: typeof o.nhan === 'string' ? o.nhan.slice(0, 60) : undefined,
          reason: typeof o.ly_do === 'string' ? o.ly_do.slice(0, 300) : undefined,
        });
      }
    }
  } catch { return { answer, matches: null }; }
  return { answer, matches };
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await apiFetch('/api/ai', { method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000 });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!j.ok) throw new Error(String(j.error ?? `HTTP ${r.status}`));
  return j;
}

/** Hỏi trợ lý; `onText` nhận toàn bộ chữ tới lúc này (để hiện dần). */
export async function askAi(
  question: string,
  data: string,
  history: AiTurn[],
  model: string | undefined,
  onText: (text: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const { id } = (await post({
    action: 'ask',
    question,
    history: history.slice(-6),
    model,
    screen: 'Tools › Giọng nói › Import file — kết quả STT hàng loạt',
    attachments: [{ kind: 'text', name: 'ket-qua-stt.txt', data }],
  })) as { id?: string };
  if (!id) throw new Error('Trợ lý không nhận câu hỏi.');
  let text = '';
  let from = 0;
  for (;;) {
    if (signal.aborted) { void post({ action: 'stop', id }).catch(() => {}); throw new Error('Đã dừng.'); }
    await new Promise((r) => setTimeout(r, 500));
    const { result } = (await post({ action: 'poll', id, from })) as { result: { text: string; next: number; done: boolean; error: string | null } };
    if (result.text) { text += result.text; onText(text); }
    from = result.next;
    if (result.error) throw new Error(result.error);
    if (result.done) return text;
  }
}
