'use client';

// Hai hộp thoại "đưa việc vào Team không cần nhập từng ô" (components/work/TeamPanel):
//
//   · AssignModal ("🤖 Giao việc") — gõ / dán một đoạn chữ giao việc, trợ lý AI của Dev
//     Box (app/api/ai — cùng hàng đợi với khung chat: hỏi ở đây sẽ dừng câu đang trả lời
//     dở bên đó) tách thành từng việc cho từng người. Trợ lý CHỈ ĐỀ XUẤT: danh sách hiện
//     ra để xem / sửa / bỏ tick, kèm cảnh báo đụng cam kết, bấm "Thêm" mới lưu. Câu trả
//     lời của model đi qua lib/workTeamAssign.parseAssign, lúc lưu server validate lại.
//   · FocusSyncModal ("🎯 Đồng bộ Trọng tâm") — chọn người nhận rồi đưa Nhiệm vụ trọng
//     tâm sang thành cam kết "chỉ có hạn" (lib/workTeam.syncFocus, một chiều).

import { useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import {
  buildCommit, impact, DEFAULT_DAYS, TEAM_KINDS,
  type TeamCommit, type TeamKind, type TeamMember,
} from '@/lib/workTeamCore';
import { assignBody, assignQuestion, parseAssign, ASSIGN_MAX_TEXT, type AssignItem } from '@/lib/workTeamAssign';
import { ProjectSelect, useWorkProjects } from './projects';
import { dayLabel, slipText } from './TeamModals';

export const KIND_LABEL: Record<TeamKind, string> = { task: '◆ Có số ngày công', due: '⏰ Chỉ có hạn', sprint: '▤ Sprint' };

// ── Hỏi trợ lý (ask + poll, như lib/imageAssist) ────────────────────────────

async function aiPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await apiFetch('/api/ai', { method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000 });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!j.ok) throw new Error(String(j.error ?? `HTTP ${r.status}`));
  return j;
}

async function askAssistant(question: string, signal: AbortSignal): Promise<string> {
  const { id } = (await aiPost({ action: 'ask', question, attachments: [], screen: 'Công việc — Team — Giao việc' })) as { id?: string };
  if (!id) throw new Error('Trợ lý không nhận câu hỏi.');
  let text = '';
  let from = 0;
  for (;;) {
    if (signal.aborted) { void aiPost({ action: 'stop', id }).catch(() => {}); throw new Error('Đã dừng.'); }
    await new Promise((r) => setTimeout(r, 600));
    const { result } = (await aiPost({ action: 'poll', id, from })) as { result: { text: string; next: number; done: boolean; error: string | null } };
    text += result.text;
    from = result.next;
    if (result.error) throw new Error(result.error);
    if (result.done) return text;
  }
}

// ── Giao việc ───────────────────────────────────────────────────────────────

interface Row { it: AssignItem; on: boolean; saved: boolean; err: string | null }

/** Lý do chưa lưu được (null = hợp lệ) + bản nháp TeamCommit để tính ảnh hưởng. */
function check(it: AssignItem, members: TeamMember[]): { problem: string | null; draft: TeamCommit | null } {
  const m = members.find((x) => x.id === it.memberId);
  if (!m) return { problem: it.who ? `Chọn người nhận (trong đoạn chữ: “${it.who}”).` : 'Chọn người nhận.', draft: null };
  if (it.kind !== 'task' && !it.end) return { problem: it.kind === 'sprint' ? 'Chọn ngày kết thúc sprint.' : 'Chọn hạn.', draft: null };
  try {
    return { problem: null, draft: buildCommit(assignBody(it), m.daysPerWeek || DEFAULT_DAYS) };
  } catch (e) { return { problem: (e as Error).message, draft: null }; }
}

export function AssignModal({ members, commits, today, onAdd, onClose }: {
  members: TeamMember[];
  commits: TeamCommit[];
  today: string;
  /** Lưu MỘT việc (team-commit-add) — ném Error khi server từ chối. */
  onAdd: (body: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}) {
  const { projects } = useWorkProjects();
  const active = useMemo(() => members.filter((m) => m.active).sort((a, b) => a.name.localeCompare(b.name, 'vi')), [members]);
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<'input' | 'asking' | 'review' | 'saving'>('input');
  const [rows, setRows] = useState<Row[]>([]);
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const working = phase === 'asking' || phase === 'saving';

  const analyze = async () => {
    const ac = new AbortController();
    abort.current = ac;
    setPhase('asking'); setErr(null);
    try {
      const names = projects.map((p) => p.name);
      const plan = parseAssign(await askAssistant(assignQuestion(text, active, names, today), ac.signal), active, names, today);
      if (plan.items.length === 0) {
        setErr(`Trợ lý không tìm thấy việc nào trong đoạn chữ.${plan.notes ? ` ${plan.notes}` : ''}`);
        setPhase('input');
        return;
      }
      setRows(plan.items.map((it) => ({ it, on: true, saved: false, err: null })));
      setNotes(plan.notes);
      setPhase('review');
    } catch (e) { setErr((e as Error).message); setPhase('input'); }
  };

  const setRow = (i: number, patch: Partial<AssignItem>) =>
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, it: { ...r.it, ...patch }, err: null } : r)));

  const checks = useMemo(() => rows.map((r) => check(r.it, members)), [rows, members]);
  const ready = rows.filter((r, i) => r.on && !r.saved && !checks[i].problem).length;
  const blocked = rows.filter((r, i) => r.on && !r.saved && checks[i].problem).length;
  const savedCount = rows.filter((r) => r.saved).length;

  /** Lưu lần lượt các việc đang tick và hợp lệ; việc lỗi ở lại để sửa rồi bấm lại. */
  const save = async () => {
    setPhase('saving'); setErr(null);
    let failed = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.on || r.saved || checks[i].problem) continue;
      try {
        await onAdd(assignBody(r.it));
        setRows((rs) => rs.map((x, k) => (k === i ? { ...x, saved: true, err: null } : x)));
      } catch (e) {
        failed++;
        setRows((rs) => rs.map((x, k) => (k === i ? { ...x, err: (e as Error).message } : x)));
      }
    }
    setPhase('review');
    if (failed === 0 && blocked === 0) onClose();
  };

  const close = () => { abort.current?.abort(); onClose(); };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !working && close()}>
      <div className="modal fc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(860px, 96vw)' }}>
        <div className="status-line" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0, flex: 1 }}>🤖 Giao việc</h3>
          <button className="ghost sm" onClick={close} disabled={phase === 'saving'}>✕</button>
        </div>

        {phase === 'input' || phase === 'asking' ? (
          <div className="fc-form">
            <span className="small">
              Gõ hoặc dán nội dung giao việc bằng câu chữ bình thường. Trợ lý AI sẽ tách thành từng việc cho từng người trong team;
              bạn xem lại danh sách rồi mới thêm.
            </span>
            <textarea className="input tm-assign-text" autoFocus rows={8} value={text} maxLength={ASSIGN_MAX_TEXT} disabled={phase === 'asking'}
              placeholder={'Ví dụ:\nThức làm API thanh toán 3 ngày từ thứ 2, hạn 25/12.\nAn với Bình xong màn báo cáo trước 20/12.\nChi dành 50% thời gian cho dự án CRM đến hết tháng.'}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim() && phase === 'input') void analyze(); }} />
            {active.length === 0 && <span className="tm-flag err">Chưa có thành viên đang hoạt động — thêm thành viên trước.</span>}
            {phase === 'asking' && <span className="small"><span className="spinner" aria-hidden /> Trợ lý đang đọc và phân tích… (có thể mất vài chục giây)</span>}
          </div>
        ) : (
          <div className="fc-form">
            <span className="small">
              Trợ lý đề xuất <b>{rows.length}</b> việc. Kiểm tra người nhận, loại và ngày — sửa ngay tại chỗ, bỏ tick việc không muốn thêm.
            </span>
            {notes && <div className="fc-banner">🤖 {notes}</div>}
            <div className="tm-assign-list">
              {rows.map((r, i) => {
                const { it } = r;
                const { problem, draft } = checks[i];
                const m = members.find((x) => x.id === it.memberId);
                const imp = draft && m && !r.saved ? impact(m, commits, { ...draft, id: `__assign_${i}__` }, today) : null;
                const lock = r.saved || phase === 'saving';
                return (
                  <div key={i} className={`tm-assign-item${r.saved ? ' saved' : ''}${!r.on ? ' off' : ''}`}>
                    <div className="tm-assign-head">
                      <input type="checkbox" checked={r.on || r.saved} disabled={lock} aria-label={`Thêm việc ${it.title}`}
                        onChange={(e) => setRows((rs) => rs.map((x, k) => (k === i ? { ...x, on: e.target.checked } : x)))} />
                      <select className="input" value={it.memberId} disabled={lock} aria-label="Người nhận"
                        onChange={(e) => setRow(i, { memberId: e.target.value })}>
                        {!m && <option value="">{it.who ? `? ${it.who}` : '— chọn người —'}</option>}
                        {members.filter((x) => x.active || x.id === it.memberId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select>
                      <input className="input tm-assign-title" value={it.title} maxLength={200} disabled={lock} aria-label="Tên việc"
                        onChange={(e) => setRow(i, { title: e.target.value })} />
                    </div>
                    <div className="tm-assign-fields">
                      <label className="fc-fld"><span>Loại</span>
                        <select className="input" value={it.kind} disabled={lock}
                          onChange={(e) => setRow(i, { kind: e.target.value as TeamKind, ...(e.target.value !== 'task' ? { interrupt: false } : {}) })}>
                          {TEAM_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                        </select>
                      </label>
                      <label className="fc-fld"><span>Bắt đầu</span>
                        <input className="input" type="date" value={it.start} disabled={lock} onChange={(e) => setRow(i, { start: e.target.value })} />
                      </label>
                      {it.kind === 'task' && (
                        <label className="fc-fld"><span>Ngày công</span>
                          <input className="input" type="number" min={0.5} max={365} step={0.5} value={it.effort} disabled={lock}
                            onChange={(e) => setRow(i, { effort: e.target.value })} />
                        </label>
                      )}
                      {it.kind === 'sprint' && (
                        <label className="fc-fld"><span>% thời gian</span>
                          <input className="input" type="number" min={5} max={100} step={5} value={it.allocPct} disabled={lock}
                            onChange={(e) => setRow(i, { allocPct: e.target.value })} />
                        </label>
                      )}
                      <label className="fc-fld"><span>{it.kind === 'sprint' ? 'Kết thúc' : it.kind === 'task' ? 'Hạn (trống = tự tính)' : 'Hạn'}</span>
                        <input className="input" type="date" value={it.end} disabled={lock} onChange={(e) => setRow(i, { end: e.target.value })} />
                      </label>
                      <label className="fc-fld"><span>Dự án</span>
                        <ProjectSelect value={it.project} onChange={(project) => setRow(i, { project })} disabled={lock} />
                      </label>
                    </div>
                    {it.note && <span className="small tm-assign-note">📝 {it.note}</span>}
                    {r.saved ? <span className="tm-flag ok sm">✓ Đã thêm</span>
                      : r.err ? <span className="tm-flag err sm">⚠ Không lưu được: {r.err}</span>
                        : problem ? (r.on && <span className="tm-flag err sm">⚠ {problem}</span>)
                          : draft && (
                            <span className="small">
                              {dayLabel(draft.start)} → {dayLabel(draft.end)}
                              {imp?.self && imp.self.days !== 0 && <span className="tm-flag err sm" style={{ marginLeft: 6 }}>⚠ {slipText(imp.self.days)}</span>}
                              {imp && imp.pushed.length > 0 && (
                                <span className="tm-flag warn sm" style={{ marginLeft: 6 }}
                                  title={imp.pushed.map((p) => `${p.commit.title} — ${slipText(p.after)}`).join('\n')}>
                                  ▲ đẩy trễ {imp.pushed.length} việc khác của {m?.name}
                                </span>
                              )}
                              {imp && imp.weeks.some((w) => w.after > 100) && <span className="tm-flag warn sm" style={{ marginLeft: 6 }}>▲ có tuần quá tải</span>}
                            </span>
                          )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{err}</pre>}
        <div className="fc-foot">
          {phase === 'input' && (
            <button className="sm" onClick={() => void analyze()} disabled={!text.trim() || active.length === 0}>🤖 Phân tích</button>
          )}
          {phase === 'asking' && <button className="ghost sm" onClick={() => abort.current?.abort()}>■ Dừng</button>}
          {(phase === 'review' || phase === 'saving') && (
            <>
              <button className="sm" onClick={() => void save()} disabled={phase === 'saving' || ready === 0}>
                {phase === 'saving' ? <span className="spinner" aria-hidden /> : '＋'} Thêm {ready} việc
              </button>
              <button className="ghost sm" onClick={() => { setPhase('input'); setErr(null); }} disabled={phase === 'saving'}
                title="Quay lại sửa đoạn chữ và phân tích lại (các việc đã thêm vẫn giữ)">← Sửa đoạn chữ</button>
            </>
          )}
          <button className="ghost sm" onClick={close} disabled={phase === 'saving'}>{savedCount > 0 ? 'Đóng' : 'Hủy'}</button>
          <span style={{ flex: 1 }} />
          {phase === 'review' && blocked > 0 && <span className="small">{blocked} việc còn thiếu thông tin — sửa hoặc bỏ tick.</span>}
        </div>
      </div>
    </div>
  );
}

// ── Đồng bộ Nhiệm vụ trọng tâm ──────────────────────────────────────────────

export interface FocusSyncResult { added: number; updated: number; unchanged: number; errors: string[] }

const SYNC_MEMBER_KEY = 'devbox.work.team.focusMember';

export function FocusSyncModal({ members, defaultMemberId, onSync, onClose }: {
  members: TeamMember[];
  defaultMemberId?: string;
  /** Gọi 'team-sync-focus' rồi tải lại dashboard. */
  onSync: (memberId: string) => Promise<FocusSyncResult>;
  onClose: () => void;
}) {
  const active = useMemo(() => members.filter((m) => m.active).sort((a, b) => a.name.localeCompare(b.name, 'vi')), [members]);
  const [memberId, setMemberId] = useState(() => {
    let saved = '';
    try { saved = localStorage.getItem(SYNC_MEMBER_KEY) ?? ''; } catch { /* bỏ qua */ }
    return active.find((m) => m.id === saved)?.id ?? active.find((m) => m.id === defaultMemberId)?.id ?? active[0]?.id ?? '';
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<FocusSyncResult | null>(null);

  const run = async () => {
    setBusy(true); setErr(null); setRes(null);
    try {
      try { localStorage.setItem(SYNC_MEMBER_KEY, memberId); } catch { /* bỏ qua */ }
      setRes(await onSync(memberId));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal fc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(520px, 96vw)' }}>
        <div className="status-line" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0, flex: 1 }}>🎯 Đồng bộ Nhiệm vụ trọng tâm</h3>
          <button className="ghost sm" onClick={onClose} disabled={busy}>✕</button>
        </div>
        <div className="fc-form">
          <span className="small">
            Đưa các nhiệm vụ trọng tâm <b>còn mở</b> sang Team thành việc <b>⏰ chỉ có hạn</b> (hạn = deadline của nhiệm vụ, không có thì ngày cuối kỳ).
            Nhiệm vụ đã đồng bộ trước đó được cập nhật tên, dự án, hạn, ưu tiên và trạng thái theo Trọng tâm; người nhận, loại và số ngày công
            bạn đã sửa ở Team được giữ nguyên. Đồng bộ một chiều — sửa ở Team không ghi ngược về Trọng tâm.
          </span>
          <label className="fc-fld"><span>Nhiệm vụ mới giao cho</span>
            <select className="input" value={memberId} onChange={(e) => setMemberId(e.target.value)} disabled={busy}>
              {active.length === 0 && <option value="">— chưa có thành viên —</option>}
              {active.map((m) => <option key={m.id} value={m.id}>{m.name}{m.role ? ` (${m.role})` : ''}</option>)}
            </select>
          </label>
          {res && (
            <div className="tm-impact">
              <span className="tm-flag ok">✓ Thêm mới {res.added} · cập nhật {res.updated} · không đổi {res.unchanged}</span>
              {res.errors.map((e, i) => <span key={i} className="tm-flag err sm">⚠ {e}</span>)}
            </div>
          )}
        </div>
        {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{err}</pre>}
        <div className="fc-foot">
          <button className="sm" onClick={() => void run()} disabled={busy || !memberId}>
            {busy ? <span className="spinner" aria-hidden /> : '🎯'} Đồng bộ
          </button>
          <button className="ghost sm" onClick={onClose} disabled={busy}>Đóng</button>
        </div>
      </div>
    </div>
  );
}
