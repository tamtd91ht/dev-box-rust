'use client';

// Nút "✨ Gợi ý query" + HỘP THOẠI CHAT dùng chung cho màn Dữ liệu của MongoDB, Elasticsearch, PostgreSQL, Redis.
//
// Hộp thoại là một cuộc trò chuyện: mỗi câu trả lời của trợ lý là MỘT THẺ query (đã qua kiểm) kèm lời giải thích và
// nút "Dùng…" — bấm mới điền vào ô query của màn hình rồi đóng hộp thoại. Hỏi tiếp ("thêm điều kiện…", "bỏ sort")
// là sửa trên query trước đó: các lượt cũ được gửi lại cho model. Lịch sử lưu theo kết nối + đối tượng — lý do và
// định dạng ở lib/queryChat.ts.
//
// Phần riêng của từng loại (lấy schema → dựng câu hỏi, kiểm query model viết, điền vào ô) do màn đó truyền vào
// (`buildQuestion` / `parse` / `apply`). Ba điều đừng phá ghi ở đầu lib/mongoAi.ts: chỉ điền không chạy · query của
// model phải qua parse · mặc định chỉ gửi tên field + kiểu.
//
// Hỏi qua /api/ai (ask + poll) như lib/imageAssist.ts — cùng `claude -p` không công cụ của Trợ lý AI. Hệ quả đã
// biết: server chỉ chạy MỘT câu hỏi mỗi lúc, nên gửi ở đây trong lúc bảng Trợ lý đang trả lời sẽ dừng câu đó.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '@/lib/apiFetch';
import { AI_MODELS } from '@/lib/aiChat';
import { fmtRel } from '@/lib/google';
import { aiSamplesOn, extractJson, setAiSamples } from '@/lib/mongoAi';
import { readLocal, writeLocal } from '@/lib/localKeys';
import { convTurns, loadConvs, qid, saveConvs, type QConv, type QMsg, type QStack } from '@/lib/queryChat';

/** Một model cho cả bốn màn — đổi ở màn nào thì màn kia theo. (Khoá giữ tên cũ từ lúc chỉ có Mongo.) */
const MODEL_KEY = 'mongo.ai.model';
const DEFAULT_MODEL = 'haiku';
/** Cỡ hộp thoại người dùng đã kéo + có đang phóng to không — nhớ chung cho bốn màn. */
const SIZE_KEY = 'ai.qchat.size';
const DEFAULT_SIZE = { w: 520, h: 460 };
const MIN_SIZE = { w: 380, h: 320 };
type Size = { w: number; h: number };
const clampSize = (z: Size): Size => ({
  w: Math.round(Math.max(MIN_SIZE.w, Math.min(z.w, window.innerWidth * 0.96))),
  h: Math.round(Math.max(MIN_SIZE.h, Math.min(z.h, window.innerHeight * 0.92))),
});
function loadSize(): { size: Size; max: boolean } {
  try {
    const j = JSON.parse(readLocal(SIZE_KEY) ?? 'null') as { w?: unknown; h?: unknown; max?: unknown } | null;
    if (j && typeof j.w === 'number' && typeof j.h === 'number') return { size: clampSize({ w: j.w, h: j.h }), max: j.max === true };
  } catch { /* dùng cỡ mặc định */ }
  return { size: clampSize(DEFAULT_SIZE), max: false };
}
/** Tay nắm đổi cỡ: [tên, hệ số ngang, hệ số dọc]. Hộp thoại luôn canh giữa nên kéo một cạnh thì cả hai phía cùng nới. */
const GRIPS: [string, number, number][] = [
  ['e', 1, 0], ['w', -1, 0], ['s', 0, 1], ['n', 0, -1], ['se', 1, 1], ['sw', -1, 1], ['ne', 1, -1], ['nw', -1, -1],
];

/** Khoá cho thấy object model trả về LÀ một query (không phải câu hỏi lại). */
const QUERY_KEYS = ['filter', 'pipeline', 'body', 'query', 'sql', 'pattern'];

async function aiPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await apiFetch('/api/ai', { method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000 });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!j.ok) throw new Error(String(j.error ?? `HTTP ${r.status}`));
  return j;
}

async function askAssistant(
  question: string, model: string, screen: string, history: { role: string; content: string }[], signal: AbortSignal,
): Promise<string> {
  const { id } = (await aiPost({ action: 'ask', question, model, history, attachments: [], screen })) as { id?: string };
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

export interface AiApplied {
  /** Đã điền gì, vd "filter (Find)", "câu SQL". */
  what: string;
  /** Sau khi điền thì sao — mặc định "chưa chạy" (Redis: màn hình tự quét theo ô tìm). */
  state?: string;
  /** Trả ô query về đúng trạng thái trước lần điền này. */
  undo: () => void;
}

export interface AiQueryProps<P> {
  stack: QStack;
  connId: string;
  /** Khoá đối tượng đang mở (lib/queryChat.ts — QConv.target). */
  target: string;
  /** Hiện trên đầu hộp thoại, vd "MongoDB · tenant.tenants". */
  title: string;
  /** Tên màn hình gửi kèm câu hỏi. */
  screen: string;
  placeholder: string;
  /** Vài câu mẫu cho cuộc trò chuyện còn trống. */
  examples: string[];
  /** Công tắc "Gửi kèm giá trị mẫu": dòng nói gửi gì đi khi TẮT / BẬT + tooltip. */
  texts: { off: string; on: string; title: string };
  /** Bấm "Dùng…" thì sao, vd "Query được điền vào ô, bạn bấm ▶ để chạy." */
  after: string;
  /** Nhãn nút trên thẻ query, vd "Dùng query này". */
  applyLabel: string;
  /** Lấy schema (+ giá trị mẫu nếu `samples`) rồi dựng câu hỏi gửi model. */
  buildQuestion: (ask: string, samples: boolean) => Promise<string>;
  /** Kiểm object model trả về; ném Error khi sai. `payload` phải là JSON thuần (được lưu vào lịch sử). */
  parse: (obj: unknown) => { code: string; note: string; payload: P };
  /** ĐIỀN vào ô query của màn hình (không chạy). */
  apply: (payload: P) => AiApplied;
  /**
   * Dùng khung chat này cho thứ KHÁC query (vd. cấu hình xuất Excel): chữ trên nút / đầu hộp thoại, danh từ thay cho
   * "query", và các khoá cho thấy object model trả về là KẾT QUẢ chứ không phải câu hỏi lại (mặc định: khoá của query).
   */
  wording?: { button: string; heading: string; noun: string; intro: string; resultKeys: string[] };
}

/** Chữ của công tắc "Gửi kèm giá trị mẫu" cho các màn theo khuôn "tên field / cột + kiểu" (Mongo, ES, PG). */
export function sampleTexts(thing: string, source: string): AiQueryProps<unknown>['texts'] {
  return {
    off: `Chỉ gửi tên ${thing} và kiểu — không gửi dữ liệu.`,
    on: `Đang gửi: tên ${thing}, kiểu và vài giá trị mẫu.`,
    title: `TẮT (mặc định): chỉ gửi cho trợ lý TÊN ${thing.toUpperCase()} và KIỂU.\nBẬT: gửi thêm vài giá trị ngắn lấy từ ${source} (dữ liệu thật) để trợ lý biết "đang hoạt động" là status = 'active' hay is_active = true. ${thing[0].toUpperCase()}${thing.slice(1)} trông như mật khẩu / token và chuỗi dài không được gửi.\nCông tắc dùng chung cho MongoDB, Elasticsearch, PostgreSQL, Redis và cả Trợ lý AI.`,
  };
}

export default function AiQueryButton<P>(props: AiQueryProps<P>) {
  const [open, setOpen] = useState(false);
  /** Mở lần đầu mới dựng hộp thoại; sau đó GIỮ nó (ẩn) để đóng — kể cả lỡ bấm ra ngoài — không mất câu đang gõ và
   *  không huỷ câu trợ lý đang viết. */
  const [mounted, setMounted] = useState(false);
  const [applied, setApplied] = useState<AiApplied | null>(null);
  return (
    <div className="mongo-ai-row qchat-entry">
      <button className="chip-btn qchat-open" onClick={() => { setMounted(true); setOpen(true); }}
        title={`Mô tả bằng lời, trợ lý viết ${props.wording?.noun ?? 'query'} — mở hộp thoại để hỏi, xem lại lịch sử, chọn model`}>
        {props.wording?.button ?? '✨ Gợi ý query'}
      </button>
      {applied && (
        <span className="mongo-ai-done qchat-applied" role="status">
          ✓ Đã điền {applied.what} — {applied.state ?? 'chưa chạy'}.
          <button className="chip-btn" onClick={() => { applied.undo(); setApplied(null); }}
            title="Trả ô query về như trước lần điền này">↶ Hoàn tác</button>
        </span>
      )}
      {mounted && <Dialog {...props} open={open} onClose={() => setOpen(false)} onApplied={(a) => { setApplied(a); setOpen(false); }} />}
    </div>
  );
}

function Dialog<P>({
  stack, connId, target, title, screen, placeholder, examples, texts, after, applyLabel, buildQuestion, parse, apply, wording, open, onClose, onApplied,
}: AiQueryProps<P> & { open: boolean; onClose: () => void; onApplied: (a: AiApplied) => void }) {
  // Hộp thoại chỉ mount ở client (sau một cú bấm) nên đọc localStorage ngay được, không lệch hydrate.
  const [convs, setConvs] = useState<QConv[]>(() => loadConvs(stack, connId));
  /** null = cuộc mới chưa có tin nào. Mở ra là tiếp tục cuộc gần nhất của ĐÚNG đối tượng đang mở. */
  const [convId, setConvId] = useState<string | null>(() => loadConvs(stack, connId).find((c) => c.target === target)?.id ?? null);
  const [view, setView] = useState<'chat' | 'history'>('chat');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ text: string; ask: string } | null>(null);
  const [samples, setSamples] = useState(() => aiSamplesOn());
  const [model, setModel] = useState(() => {
    const m = readLocal(MODEL_KEY);
    return m && AI_MODELS.some((x) => x.id === m) ? m : DEFAULT_MODEL;
  });
  const [copied, setCopied] = useState<string | null>(null);
  const [box, setBox] = useState(loadSize);
  const boxRef = useRef(box);
  boxRef.current = box;
  const saveBox = (b: { size: Size; max: boolean }) => { setBox(b); writeLocal(SIZE_KEY, JSON.stringify({ ...b.size, max: b.max })); };
  /** Kéo cạnh / góc để đổi cỡ. Hộp canh giữa → chuột đi dx thì rộng thêm 2·dx, tay nắm vẫn nằm dưới con trỏ. */
  const startResize = (e: React.PointerEvent, sx: number, sy: number) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const r = el.parentElement!.getBoundingClientRect();
    const x0 = e.clientX; const y0 = e.clientY;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setBox({ max: false, size: clampSize({ w: r.width + 2 * sx * (ev.clientX - x0), h: r.height + 2 * sy * (ev.clientY - y0) }) });
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      saveBox(boxRef.current);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const convsRef = useRef(convs);
  convsRef.current = convs;

  const conv = useMemo(() => convs.find((c) => c.id === convId) ?? null, [convs, convId]);
  const msgs = conv?.msgs ?? [];
  const foreign = conv !== null && conv.target !== target;

  const commit = (next: QConv[]) => { convsRef.current = next; setConvs(next); saveConvs(stack, connId, next); };
  const patchConv = (id: string, fn: (c: QConv) => QConv) => commit(convsRef.current.map((c) => (c.id === id ? fn(c) : c)));

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => { if (open && view === 'chat') inputRef.current?.focus(); }, [open, view, convId]);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs.length, busy, view, err, open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);
  // Ô nhập tự cao theo nội dung (tới max-height trong CSS).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft, view, open]);

  /** `retry` = gửi lại câu vừa lỗi: tin của người dùng đã nằm trong cuộc trò chuyện, không thêm lần nữa. */
  const send = async (raw: string, retry = false) => {
    const text = raw.trim();
    if (!text || busy || foreign) return;
    let id = convId;
    const now = new Date().toISOString();
    if (!id || !convsRef.current.some((c) => c.id === id)) {
      id = qid();
      commit([{ id, target, title: text.replace(/\s+/g, ' ').slice(0, 80), updatedAt: now, msgs: [] }, ...convsRef.current]);
      setConvId(id);
    }
    const cid = id;
    const before = convsRef.current.find((c) => c.id === cid)?.msgs ?? [];
    // Các lượt TRƯỚC câu này (retry: bỏ chính câu đang gửi lại ở cuối).
    const history = convTurns(retry ? before.slice(0, -1) : before);
    if (!retry) patchConv(cid, (c) => ({ ...c, updatedAt: now, msgs: [...c.msgs, { id: qid(), role: 'user', text }] }));
    setDraft(''); setErr(null); setBusy(true);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const answer = await askAssistant(await buildQuestion(text, samples), model, screen, history, ac.signal);
      let obj: unknown = null;
      try { obj = extractJson(answer); } catch { /* model trả lời bằng chữ thường — xử lý bên dưới */ }
      const o = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj as Record<string, unknown> : null;
      let msg: QMsg;
      if (o && typeof o.reply === 'string' && o.reply.trim() && !(wording?.resultKeys ?? QUERY_KEYS).some((k) => k in o)) {
        msg = { id: qid(), role: 'assistant', kind: 'text', text: o.reply.trim().slice(0, 4000) };
      } else if (!o) {
        if (!answer.trim()) throw new Error('Trợ lý không trả lời gì — thử lại giúp.');
        msg = { id: qid(), role: 'assistant', kind: 'text', text: answer.trim().slice(0, 4000) };
      } else {
        const q = parse(o);
        msg = { id: qid(), role: 'assistant', kind: 'query', code: q.code, note: q.note, payload: q.payload };
      }
      patchConv(cid, (c) => ({ ...c, updatedAt: new Date().toISOString(), msgs: [...c.msgs, msg] }));
    } catch (e) {
      const m = (e as Error).message;
      setErr({ text: m === 'Đã dừng.' ? 'Đã dừng.' : m, ask: text });
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  const use = (m: Extract<QMsg, { kind: 'query' }>) => {
    if (!conv || foreign) return;
    const done = apply(m.payload as P);
    patchConv(conv.id, (c) => ({ ...c, msgs: c.msgs.map((x) => (x.id === m.id ? { ...m, used: true } : x)) }));
    onApplied(done);
  };

  const copy = async (m: { id: string; code: string }) => {
    try { await navigator.clipboard.writeText(m.code); setCopied(m.id); setTimeout(() => setCopied(null), 1500); } catch { /* ignore */ }
  };

  const newConv = () => { abortRef.current?.abort(); setConvId(null); setErr(null); setView('chat'); };
  const removeConv = (id: string) => {
    commit(convsRef.current.filter((c) => c.id !== id));
    if (id === convId) setConvId(null);
  };

  // Portal ra <body>: nút nằm sâu trong thanh query (có ô cuộn / nền kính) — `position: fixed` của lớp phủ ở đó có
  // thể bị một tổ tiên có transform / filter giam lại.
  if (!open) return null;
  return createPortal(
    // Bấm ra ngoài = đóng. Dùng mousedown NGAY TRÊN lớp phủ (không phải click): bôi chữ / kéo đổi cỡ rồi thả chuột
    // ở ngoài không được tính là bấm ra ngoài.
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal qchat${box.max ? ' max' : ''}`} role="dialog" aria-modal="true" aria-label={`${wording?.heading ?? 'Gợi ý query'} — ${title}`}
        style={box.max ? undefined : { width: box.size.w, height: box.size.h }}>
        {!box.max && GRIPS.map(([d, sx, sy]) => (
          <span key={d} className={`qchat-grip ${d}`} aria-hidden="true" onPointerDown={(e) => startResize(e, sx, sy)} />
        ))}
        <header className="qchat-head">
          <div className="qchat-title">
            <strong>✨ {wording?.heading ?? 'Gợi ý query'}</strong>
            <span className="qchat-target" title={title}>{title}</span>
          </div>
          <select className="aic-model" value={model} disabled={busy} aria-label="Model viết query"
            title={`${AI_MODELS.find((x) => x.id === model)?.hint ?? ''} — dùng Claude Code CLI đã đăng nhập trên máy, như Trợ lý AI`}
            onChange={(e) => { setModel(e.target.value); writeLocal(MODEL_KEY, e.target.value); }}>
            {AI_MODELS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
          <button className={`chip-btn${view === 'history' ? ' on' : ''}`} onClick={() => setView((v) => (v === 'history' ? 'chat' : 'history'))}
            title="Các cuộc gợi ý query trước đây của kết nối này">
            🕘<span className="qchat-lbl"> Lịch sử</span>{convs.length ? ` (${convs.length})` : ''}
          </button>
          <button className="chip-btn" onClick={newConv} disabled={conv === null && view === 'chat'} title="Bắt đầu cuộc mới (cuộc đang xem vẫn nằm trong Lịch sử)">＋<span className="qchat-lbl"> Cuộc mới</span></button>
          <button className="ghost sm" onClick={() => saveBox({ ...box, max: !box.max })}
            aria-label={box.max ? 'Thu nhỏ' : 'Phóng to'}
            title={box.max ? 'Thu về cỡ bạn đã chọn' : 'Phóng to — hoặc kéo cạnh / góc hộp thoại để đổi cỡ tuỳ ý'}>
            {box.max ? '🗗' : '🗖'}
          </button>
          <button className="ghost sm" onClick={onClose} aria-label="Đóng" title="Đóng (Esc, hoặc bấm ra ngoài) — cuộc trò chuyện và câu đang gõ được giữ lại">✕</button>
        </header>

        {view === 'history' ? (
          <div className="qchat-list">
            {convs.length === 0 ? (
              <p className="qchat-empty-sub">Chưa có cuộc nào. Các cuộc gợi ý query của kết nối này sẽ nằm ở đây.</p>
            ) : convs.map((c) => (
              <div key={c.id} className={`qchat-hist${c.id === convId ? ' on' : ''}`}>
                <button className="qchat-hist-main" onClick={() => { setConvId(c.id); setErr(null); setView('chat'); }}>
                  <span className="qchat-hist-title">{c.title || '(không tên)'}</span>
                  <span className="qchat-hist-sub">
                    {c.target}{c.target === target ? '' : ' · đối tượng khác'} · {c.msgs.filter((m) => m.role === 'assistant' && m.kind === 'query').length} query · {fmtRel(c.updatedAt)}
                  </span>
                </button>
                <button className="aic-del" onClick={() => removeConv(c.id)} aria-label={`Xoá cuộc “${c.title}”`} title="Xoá cuộc này">✕</button>
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="qchat-list" ref={listRef}>
              {foreign && (
                <div className="qchat-foreign">
                  Cuộc này thuộc <b>{conv.target}</b>, không phải đối tượng đang mở — chỉ xem / sao chép được.
                  {' '}<button className="aic-link" onClick={newConv}>Bắt đầu cuộc mới cho {target}</button>
                </div>
              )}
              {msgs.length === 0 && !busy && (
                <div className="qchat-empty">
                  <p className="qchat-empty-title">Bạn cần tìm gì?</p>
                  <p className="qchat-empty-sub">{wording?.intro ?? 'Mô tả bằng lời, trợ lý viết query theo đúng schema đang mở. Hỏi tiếp để sửa — “thêm điều kiện…”, “sắp xếp mới nhất trước”.'}</p>
                  <div className="aic-suggest">
                    {examples.map((s) => (
                      <button key={s} className="aic-suggest-btn" onClick={() => { setDraft(s); inputRef.current?.focus(); }}>{s}</button>
                    ))}
                  </div>
                </div>
              )}
              {msgs.map((m) => (m.role === 'user' ? (
                <div key={m.id} className="aic-msg user"><div className="aic-bubble">{m.text}</div></div>
              ) : m.kind === 'text' ? (
                <div key={m.id} className="aic-msg assistant"><div className="qchat-text">{m.text}</div></div>
              ) : (
                <div key={m.id} className="aic-msg assistant">
                  <div className={`qchat-card${m.used ? ' used' : ''}`}>
                    {m.note && <div className="qchat-note">{m.note}</div>}
                    <pre className="code qchat-code">{m.code}</pre>
                    <div className="qchat-actions">
                      <button className="aic-cta" disabled={foreign || busy} onClick={() => use(m)}
                        title={foreign ? `Query này viết cho ${conv?.target} — mở đúng đối tượng đó để dùng` : after}>
                        {applyLabel}
                      </button>
                      <button className="aic-act" onClick={() => void copy(m)}>{copied === m.id ? '✓ Đã sao chép' : '⧉ Sao chép'}</button>
                      {m.used && <span className="qchat-used">đã dùng</span>}
                    </div>
                  </div>
                </div>
              )))}
              {busy && <div className="aic-msg assistant"><span className="aic-typing" aria-label="Đang viết query"><i /><i /><i /></span></div>}
              {err && (
                <div className="aic-error" role="alert">
                  <span>{err.text}</span>
                  <button className="ghost sm" disabled={busy} onClick={() => void send(err.ask, true)}>Thử lại</button>
                </div>
              )}
            </div>

            <footer className="qchat-foot">
              <div className="aic-box">
                <textarea
                  ref={inputRef}
                  className="aic-input"
                  rows={1}
                  value={draft}
                  maxLength={2000}
                  disabled={foreign}
                  placeholder={foreign ? 'Cuộc này thuộc đối tượng khác — bấm ＋ Cuộc mới để hỏi tiếp' : msgs.length ? 'Hỏi tiếp để sửa query — vd: thêm điều kiện…, chỉ lấy 3 cột…' : placeholder}
                  aria-label="Mô tả query cần viết"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft); }
                  }}
                />
                <div className="aic-bar">
                  <label className="mongo-ai-check" title={texts.title}>
                    <input type="checkbox" checked={samples} disabled={busy}
                      onChange={(e) => { setSamples(e.target.checked); setAiSamples(e.target.checked); }} />
                    Gửi kèm giá trị mẫu
                  </label>
                  <span className="aic-spacer" />
                  {busy
                    ? <button className="aic-send stop" onClick={() => abortRef.current?.abort()} title="Dừng" aria-label="Dừng">■</button>
                    : <button className="aic-send" onClick={() => void send(draft)} disabled={!draft.trim() || foreign} title="Gửi (Enter)" aria-label="Gửi">↑</button>}
                </div>
              </div>
              <p className="qchat-hint">{samples ? texts.on : texts.off} {after} Enter gửi · Shift+Enter xuống dòng.</p>
            </footer>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
