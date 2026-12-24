'use client';

// Ô ✨ "mô tả bằng lời → query điền sẵn" dùng chung cho màn Dữ liệu của MongoDB, Elasticsearch, PostgreSQL.
//
// Phần riêng của từng loại (lấy schema, dựng câu hỏi, kiểm query model viết, điền vào ô) nằm ở `suggest` do màn
// đó truyền vào; ở đây chỉ có giao diện + cách hỏi trợ lý. Ba điều đừng phá ghi ở đầu lib/mongoAi.ts — riêng ô
// này GHI ĐÈ ô query của tab đang xem nên `suggest` phải trả kèm `undo`.
//
// Hỏi qua /api/ai (ask + poll) như lib/imageAssist.ts — cùng `claude -p` không công cụ của Trợ lý AI. Hệ quả đã
// biết: server chỉ chạy MỘT câu hỏi mỗi lúc, nên bấm Gợi ý trong lúc bảng Trợ lý đang trả lời sẽ dừng câu đó.

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { aiSamplesOn, setAiSamples } from '@/lib/mongoAi';
import { readLocal, writeLocal } from '@/lib/localKeys';

/** Một model cho cả ba màn — đổi ở màn nào thì màn kia theo. (Khoá giữ tên cũ từ lúc chỉ có Mongo.) */
const MODEL_KEY = 'mongo.ai.model';
const MODELS = [
  { id: 'haiku', label: 'Haiku — nhanh' },
  { id: 'sonnet', label: 'Sonnet — kỹ hơn' },
];

async function aiPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await apiFetch('/api/ai', { method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000 });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!j.ok) throw new Error(String(j.error ?? `HTTP ${r.status}`));
  return j;
}

async function askAssistant(question: string, model: string, screen: string, signal: AbortSignal): Promise<string> {
  const { id } = (await aiPost({ action: 'ask', question, model, attachments: [], screen })) as { id?: string };
  if (!id) throw new Error('Trợ lý không nhận câu hỏi.');
  let text = '';
  let from = 0;
  for (;;) {
    if (signal.aborted) { void aiPost({ action: 'stop', id }).catch(() => {}); throw new Error('Đã dừng.'); }
    await new Promise((r) => setTimeout(r, 400));
    const { result } = (await aiPost({ action: 'poll', id, from })) as { result: { text: string; next: number; done: boolean; error: string | null } };
    text += result.text;
    from = result.next;
    if (result.error) throw new Error(result.error);
    if (result.done) return text;
  }
}

export interface AiSuggestTools {
  /** Người dùng đang bật "Gửi kèm giá trị mẫu". */
  samples: boolean;
  /** Gửi câu hỏi đã dựng cho trợ lý, nhận nguyên văn câu trả lời. */
  askModel: (question: string) => Promise<string>;
}

export interface AiSuggestDone {
  /** Đã điền gì, vd "filter (Find)", "câu SQL". */
  what: string;
  /** Giải thích / giả định của model. */
  note: string;
  /** Trả ô query về đúng trạng thái trước lần gợi ý này. */
  undo: () => void;
}

export default function AiAskBar({ screen, placeholder, thing, sampleSource, suggest }: {
  /** Tên màn hình gửi kèm câu hỏi, vd "MongoDB › Dữ liệu — gợi ý query". */
  screen: string;
  placeholder: string;
  /** "field" (Mongo, ES) hay "cột" (PG) — cho dòng nói rõ gửi gì đi. */
  thing: string;
  /** Giá trị mẫu lấy từ đâu, vd "20 document đầu". */
  sampleSource: string;
  /** Lấy schema → hỏi model → kiểm → ĐIỀN (không chạy). Ném Error để hiện cho người dùng. */
  suggest: (ask: string, tools: AiSuggestTools) => Promise<AiSuggestDone>;
}) {
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [applied, setApplied] = useState<AiSuggestDone | null>(null);
  const [samples, setSamples] = useState(false);
  const [model, setModel] = useState(MODELS[0].id);
  const abortRef = useRef<AbortController | null>(null);

  // localStorage chỉ có ở trình duyệt → nạp sau khi mount (tránh lệch hydrate).
  useEffect(() => {
    setSamples(aiSamplesOn());
    const m = readLocal(MODEL_KEY);
    if (m && MODELS.some((x) => x.id === m)) setModel(m);
  }, []);
  useEffect(() => () => abortRef.current?.abort(), []);

  const run = async () => {
    const text = ask.trim();
    if (!text || busy) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true); setErr(null); setApplied(null);
    try {
      setApplied(await suggest(text, { samples, askModel: (q) => askAssistant(q, model, screen, ac.signal) }));
    } catch (e) {
      const m = (e as Error).message;
      if (m !== 'Đã dừng.') setErr(m);
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  return (
    <div className="mongo-ai">
      <div className="mongo-ai-row">
        <span className="mongo-ai-ico" aria-hidden>✨</span>
        <input
          className="input"
          value={ask}
          disabled={busy}
          maxLength={1000}
          placeholder={placeholder}
          aria-label="Mô tả query cần viết cho trợ lý"
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void run(); } }}
        />
        <select className="input mongo-ai-model" value={model} disabled={busy} aria-label="Model viết query"
          title="Model viết query (dùng Claude Code CLI đã đăng nhập trên máy, như Trợ lý AI)"
          onChange={(e) => { setModel(e.target.value); writeLocal(MODEL_KEY, e.target.value); }}>
          {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        {busy
          ? <button className="ghost sm" onClick={() => abortRef.current?.abort()}><span className="spinner" aria-hidden /> Dừng</button>
          : <button className="sm" disabled={!ask.trim()} onClick={() => void run()} title="Trợ lý viết query rồi ĐIỀN vào ô bên dưới — không tự chạy">Gợi ý query</button>}
      </div>
      <div className="mongo-ai-row mongo-ai-sub">
        <label className="mongo-ai-check"
          title={`TẮT (mặc định): chỉ gửi cho trợ lý TÊN ${thing.toUpperCase()} và KIỂU.\nBẬT: gửi thêm vài giá trị ngắn lấy từ ${sampleSource} (dữ liệu thật) để trợ lý biết "đang hoạt động" là status = 'active' hay is_active = true. ${thing[0].toUpperCase()}${thing.slice(1)} trông như mật khẩu / token và chuỗi dài không được gửi. Công tắc dùng chung cho MongoDB, Elasticsearch, PostgreSQL và cả Trợ lý AI.`}>
          <input type="checkbox" checked={samples} disabled={busy}
            onChange={(e) => { setSamples(e.target.checked); setAiSamples(e.target.checked); }} />
          Gửi kèm giá trị mẫu
        </label>
        <span className="xhint">
          {samples ? `Đang gửi: tên ${thing}, kiểu và vài giá trị mẫu.` : `Chỉ gửi tên ${thing} và kiểu — không gửi dữ liệu.`}
          {' '}Query được điền sẵn, bạn bấm ▶ để chạy.
        </span>
      </div>
      {err && <div className="mongo-json-err" role="alert">{err}</div>}
      {applied && (
        <div className="mongo-ai-row mongo-ai-done" role="status">
          <span>✓ Đã điền {applied.what} — chưa chạy.{applied.note ? ` ${applied.note}` : ''}</span>
          <button className="chip-btn" onClick={() => { applied.undo(); setApplied(null); }}
            title="Trả ô query về như trước lần gợi ý này">↶ Hoàn tác</button>
        </div>
      )}
    </div>
  );
}
