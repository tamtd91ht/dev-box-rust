'use client';

// Hai hộp thoại của tab Team (components/work/TeamPanel):
//   · CommitModal  — nhập / sửa một CAM KẾT. Phần "Ảnh hưởng" tính NGAY trên client
//     bằng đúng lõi của server (lib/workTeamCore.impact): tải các tuần trước → sau,
//     việc đang nhập có kịp hạn không, những việc khác bị đẩy trễ. App chỉ hiện ra —
//     không tự dời hạn việc nào.
//   · MembersModal — danh sách thành viên: tên, vai trò, tên gọi khác, số ngày làm
//     việc/tuần, % dự phòng cho việc chen ngang.

import { useMemo, useState } from 'react';
import {
  addWorkdays, impact, isWorkday, loadLevel, toWorkday, parseDate,
  TEAM_PRIORITIES, TEAM_STATUSES, DEFAULT_BUFFER, DEFAULT_DAYS,
  type TeamCommit, type TeamKind, type TeamMember, type TeamPriority, type TeamStatus,
} from '@/lib/workTeamCore';
import { STATUS_META, PRIORITY_META } from './FocusModal';
import { ProjectSelect } from './projects';

const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
/** '2027-01-11' → 'T2 11/01' */
export function dayLabel(s: string): string {
  const d = parseDate(s);
  return d ? `${DOW[d.getDay()]} ${s.slice(8, 10)}/${s.slice(5, 7)}` : s;
}
export const fmtDays = (n: number) => `${String(n).replace('.', ',')} ngày`;
/** Chữ cho số ngày trễ (-1 = không xếp nổi). */
export const slipText = (days: number) => (days < 0 ? 'không xếp nổi trong 6 tháng tới' : `trễ ${days} ngày làm việc`);

export interface CommitDraft {
  memberId: string;
  title: string;
  project: string;
  kind: TeamKind;
  start: string;
  end: string;
  effort: string;
  allocPct: string;
  firm: boolean;
  interrupt: boolean;
  priority: TeamPriority;
  status: TeamStatus;
  note: string;
}

export function draftOfCommit(c: TeamCommit): CommitDraft {
  return {
    memberId: c.memberId, title: c.title, project: c.project, kind: c.kind, start: c.start, end: c.end,
    effort: String(c.effort || 1), allocPct: String(c.allocPct || 50), firm: c.firm, interrupt: c.interrupt,
    priority: c.priority, status: c.status, note: c.note,
  };
}

export function blankCommit(memberId: string, start: string, dpw: number): CommitDraft {
  return {
    memberId, title: '', project: '', kind: 'task', start, end: addWorkdays(start, 1, dpw),
    effort: '1', allocPct: '50', firm: false, interrupt: false, priority: 'normal', status: 'todo', note: '',
  };
}

const num = (s: string) => Number(s.replace(',', '.'));

export function CommitModal({ initial, editing, members, commits, today, busy, err, onSave, onRemove, onClose }: {
  initial: CommitDraft;
  /** Cam kết đang sửa (null = thêm mới). */
  editing: TeamCommit | null;
  members: TeamMember[];
  commits: TeamCommit[];
  today: string;
  busy: boolean;
  err: string | null;
  onSave: (body: Record<string, unknown>) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [d, setD] = useState<CommitDraft>(initial);
  /** Hạn đang tự tính theo bắt đầu + số ngày công (sửa tay hạn thì thôi tự tính). */
  const [endAuto, setEndAuto] = useState(!editing);
  const member = members.find((m) => m.id === d.memberId) ?? null;
  const dpw = member?.daysPerWeek ?? DEFAULT_DAYS;

  const calcEnd = (x: CommitDraft, w: number): string => {
    const e = num(x.effort);
    return parseDate(x.start) && e >= 0.5 ? addWorkdays(x.start, e, w) : x.end;
  };
  /** Đổi field; việc có mốc đang tự tính hạn thì tính lại hạn theo. */
  const set = (patch: Partial<CommitDraft>, auto = endAuto) => setD((x) => {
    const next = { ...x, ...patch };
    if (auto && next.kind === 'task') {
      const w = members.find((m) => m.id === next.memberId)?.daysPerWeek ?? DEFAULT_DAYS;
      next.end = calcEnd(next, w);
    }
    return next;
  });

  const effort = num(d.effort);
  const alloc = num(d.allocPct);
  const problem = !member ? 'Chọn người nhận.'
    : !d.title.trim() ? 'Nhập tên việc.'
      : !parseDate(d.start) ? 'Chọn ngày bắt đầu.'
        : !parseDate(d.end) ? (d.kind === 'sprint' ? 'Chọn ngày kết thúc sprint.' : 'Chọn hạn.')
          : d.end < d.start ? 'Hạn phải từ ngày bắt đầu trở đi.'
            : d.kind === 'task' && !(effort >= 0.5 && effort <= 365) ? 'Số ngày công từ 0,5 đến 365.'
              : d.kind === 'sprint' && !(alloc >= 5 && alloc <= 100) ? '% phân bổ từ 5 đến 100.'
                : null;

  const body = (): Record<string, unknown> => ({
    memberId: d.memberId, title: d.title, project: d.project, kind: d.kind, start: d.start, end: d.end,
    ...(d.kind === 'task' ? { effort } : d.kind === 'sprint' ? { allocPct: alloc } : {}),
    firm: d.firm, interrupt: d.kind === 'task' && d.interrupt, priority: d.priority, status: d.status, note: d.note,
  });

  // Bản nháp đủ hình dạng TeamCommit để đưa vào phép tính ảnh hưởng.
  const imp = useMemo(() => {
    if (problem || !member) return null;
    const draft: TeamCommit = {
      id: editing?.id ?? '__draft__', memberId: member.id, title: d.title, project: d.project, kind: d.kind,
      start: d.start, end: d.end,
      effort: d.kind === 'task' ? Math.round(effort * 2) / 2 : 0,
      allocPct: d.kind === 'sprint' ? Math.round(alloc) : 0,
      firm: d.firm, interrupt: d.kind === 'task' && d.interrupt, priority: d.priority, status: d.status, note: '',
      source: editing?.source ?? 'manual', focusId: editing?.focusId ?? '', origEnd: editing?.origEnd ?? d.end, moved: editing?.moved ?? 0,
      createdAt: editing?.createdAt ?? Date.now(), updatedAt: Date.now(),
    };
    return impact(member, commits, draft, today);
  }, [problem, member, commits, d, effort, alloc, editing, today]);

  const startOff = parseDate(d.start) && !isWorkday(d.start, dpw) ? toWorkday(d.start, dpw) : null;
  const clean = imp && (!imp.self || imp.self.days === 0) && imp.pushed.length === 0 && imp.weeks.every((w) => w.after <= 100);

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal fc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(680px, 96vw)' }}>
        <div className="status-line" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0, flex: 1 }}>{editing ? '👥 Sửa công việc' : '👥 Thêm công việc'}</h3>
          <button className="ghost sm" onClick={onClose} disabled={busy}>✕</button>
        </div>

        <div className="fc-form">
          <div className="tm-row2">
            <label className="fc-fld"><span>Người nhận</span>
              <select className="input" value={d.memberId} onChange={(e) => set({ memberId: e.target.value })}>
                {!member && <option value="">— chọn —</option>}
                {members.filter((m) => m.active || m.id === d.memberId).map((m) => (
                  <option key={m.id} value={m.id}>{m.name}{m.role ? ` (${m.role})` : ''}</option>
                ))}
              </select>
            </label>
            <label className="fc-fld"><span>Dự án</span>
              <ProjectSelect value={d.project} onChange={(project) => set({ project })} />
            </label>
          </div>

          <input className="input fc-title-in" autoFocus placeholder="Tên việc…" value={d.title} maxLength={200}
            onChange={(e) => set({ title: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !problem) onSave(body()); }} />

          <div className="fc-fld"><span>Loại</span>
            <div className="wk-subtabs" role="group" aria-label="Loại cam kết" style={{ alignSelf: 'flex-start' }}>
              <button type="button" className={`wk-subtab${d.kind === 'task' ? ' on' : ''}`} aria-pressed={d.kind === 'task'}
                onClick={() => set({ kind: 'task' })} title="Có số ngày công dự kiến và một hạn phải xong — tính vào tải theo tuần">◆ Có số ngày công</button>
              <button type="button" className={`wk-subtab${d.kind === 'due' ? ' on' : ''}`} aria-pressed={d.kind === 'due'}
                onClick={() => set({ kind: 'due', interrupt: false }, false)}
                title="Chỉ cần xong trước một ngày, không ước số ngày công — không tính vào tải theo tuần">⏰ Chỉ có hạn</button>
              <button type="button" className={`wk-subtab${d.kind === 'sprint' ? ' on' : ''}`} aria-pressed={d.kind === 'sprint'}
                onClick={() => set({ kind: 'sprint', interrupt: false })} title="Chiếm một phần thời gian suốt một khoảng">▤ Sprint</button>
            </div>
          </div>

          {d.kind === 'task' ? (
            <div className="tm-row3">
              <label className="fc-fld"><span>Bắt đầu</span>
                <input className="input" type="date" value={d.start} onChange={(e) => set({ start: e.target.value })} />
              </label>
              <label className="fc-fld"><span>Số ngày công</span>
                <input className="input" type="number" min={0.5} max={365} step={0.5} value={d.effort}
                  onChange={(e) => set({ effort: e.target.value })} />
              </label>
              <label className="fc-fld"><span>Hạn {endAuto ? '(tự tính)' : ''}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <input className="input" type="date" value={d.end} style={{ flex: 1, minWidth: 0 }}
                    onChange={(e) => { setEndAuto(false); set({ end: e.target.value }, false); }} />
                  {!endAuto && (
                    <button type="button" className="ghost sm" title="Tính lại hạn = bắt đầu + số ngày công (bỏ qua ngày nghỉ)"
                      onClick={() => { setEndAuto(true); set({}, true); }}>↺</button>
                  )}
                </div>
              </label>
            </div>
          ) : d.kind === 'due' ? (
            <div className="tm-row2">
              <label className="fc-fld"><span>Giao từ ngày</span>
                <input className="input" type="date" value={d.start} onChange={(e) => set({ start: e.target.value }, false)} />
              </label>
              <label className="fc-fld"><span>Hạn (deadline)</span>
                <input className="input" type="date" value={d.end} onChange={(e) => set({ end: e.target.value }, false)} />
              </label>
            </div>
          ) : (
            <div className="tm-row3">
              <label className="fc-fld"><span>Bắt đầu sprint</span>
                <input className="input" type="date" value={d.start} onChange={(e) => set({ start: e.target.value })} />
              </label>
              <label className="fc-fld"><span>Kết thúc sprint</span>
                <input className="input" type="date" value={d.end} onChange={(e) => set({ end: e.target.value }, false)} />
              </label>
              <label className="fc-fld"><span>% thời gian</span>
                <input className="input" type="number" min={5} max={100} step={5} value={d.allocPct}
                  onChange={(e) => set({ allocPct: e.target.value })} />
              </label>
            </div>
          )}
          {parseDate(d.start) && parseDate(d.end) && d.end >= d.start && (
            <span className="small">
              {dayLabel(d.start)} → {dayLabel(d.end)}
              {d.kind === 'task' && startOff && <> · bắt đầu rơi vào ngày nghỉ nên tính từ <b>{dayLabel(startOff)}</b></>}
            </span>
          )}

          <div className="tm-checks">
            <label title="Đã hứa với bên ngoài — khi phải xếp lại, cam kết cứng được làm trước và không bị đẩy">
              <input type="checkbox" checked={d.firm} onChange={(e) => set({ firm: e.target.checked })} /> 🔒 Cam kết cứng
            </label>
            {d.kind === 'task' && (
              <label title="Việc phát sinh ngoài kế hoạch — tính vào phần dự phòng của người nhận và được làm trước">
                <input type="checkbox" checked={d.interrupt} onChange={(e) => set({ interrupt: e.target.checked })} /> ⚡ Việc chen ngang
              </label>
            )}
          </div>

          <div className="tm-row2">
            <label className="fc-fld"><span>Ưu tiên</span>
              <select className="input" value={d.priority} onChange={(e) => set({ priority: e.target.value as TeamPriority })}>
                {TEAM_PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_META[p].label}</option>)}
              </select>
            </label>
            <label className="fc-fld"><span>Trạng thái</span>
              <select className="input" value={d.status} onChange={(e) => set({ status: e.target.value as TeamStatus })}>
                {TEAM_STATUSES.map((s) => <option key={s} value={s}>{STATUS_META[s].icon} {STATUS_META[s].label}</option>)}
              </select>
            </label>
          </div>

          <label className="fc-fld"><span>Ghi chú</span>
            <textarea className="input" rows={2} value={d.note} maxLength={5000} style={{ resize: 'vertical' }}
              placeholder="Ai yêu cầu, tiêu chí xong, liên kết…" onChange={(e) => set({ note: e.target.value })} />
          </label>

          {/* ── Ảnh hưởng: kiểm tra xung đột trước khi lưu ── */}
          <div className="tm-impact" aria-live="polite">
            <b>Ảnh hưởng nếu lưu</b>
            {problem ? <span className="small">{problem}</span> : d.kind === 'due' ? (
              <span className="small">
                Việc chỉ có hạn không có số ngày công nên <b>không tính vào tải theo tuần</b> và không được dự báo trễ.
                Vẫn hiện trên trục thời gian, vẫn báo khi quá hạn hoặc nhiều mốc dồn vào cùng ngày.
              </span>
            ) : imp && member && (
              <>
                {clean && <span className="tm-flag ok">✓ Không xung đột với cam kết hiện có của {member.name}.</span>}
                {imp.self && imp.self.days !== 0 && (
                  <span className="tm-flag err">
                    ⚠ Việc này {slipText(imp.self.days)}
                    {imp.self.finish ? <> — xếp thực tế thì xong <b>{dayLabel(imp.self.finish)}</b>, hạn {dayLabel(d.end)}.</> : '.'}
                  </span>
                )}
                {imp.pushed.map((p) => (
                  <span key={p.commit.id} className={`tm-flag ${p.commit.firm ? 'err' : 'warn'}`}>
                    {p.commit.firm ? '⚠ 🔒' : '▲'} <b>{p.commit.title}</b>{p.commit.project ? ` (${p.commit.project})` : ''} — hạn {dayLabel(p.commit.end)}
                    {' → '}{slipText(p.after)}{p.finish ? `, xong ${dayLabel(p.finish)}` : ''}
                    {p.before > 0 ? ` (trước đó đã trễ ${p.before} ngày)` : ''}
                  </span>
                ))}
                {imp.weeks.length > 0 && (
                  <div className="tm-impact-weeks">
                    {imp.weeks.map((w) => (
                      <span key={w.week} className={`tm-wkchip lv-${loadLevel(w.after)}`}
                        title={`Tuần từ ${dayLabel(w.week)}: còn ${w.days} ngày làm việc. 100% = vừa hết phần xếp kế hoạch (đã trừ ${member.bufferPct}% dự phòng).`}>
                        Tuần {w.week.slice(8, 10)}/{w.week.slice(5, 7)}: {w.before}% → <b>{w.after}%</b>{w.after > 100 ? ' ⚠' : ''}
                      </span>
                    ))}
                  </div>
                )}
                {!clean && <span className="small">App không tự dời hạn việc nào — nếu cần, mở việc bị ảnh hưởng để đổi hạn hoặc giao người khác.</span>}
              </>
            )}
          </div>
        </div>

        {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{err}</pre>}
        <div className="fc-foot">
          <button className="sm" onClick={() => onSave(body())} disabled={busy || !!problem}>
            {busy ? <span className="spinner" aria-hidden /> : '💾'} Lưu
          </button>
          <button className="ghost sm" onClick={onClose} disabled={busy}>Hủy</button>
          <span style={{ flex: 1 }} />
          {editing && editing.source !== 'manual' && (
            <span className="small" title={editing.source === 'focus' ? 'Lần đồng bộ sau sẽ cập nhật lại tên, dự án, hạn, ưu tiên và trạng thái theo Nhiệm vụ trọng tâm' : 'Trợ lý AI tách từ đoạn chữ ở "Giao việc"'}>
              {editing.source === 'focus' ? '🎯 từ Trọng tâm' : '🤖 từ Giao việc'}
            </span>
          )}
          {editing && editing.moved > 0 && (
            <span className="small" title="Hạn lúc tạo và số lần hạn bị dời ra sau">↪ đã dời {editing.moved} lần · hạn gốc {dayLabel(editing.origEnd)}</span>
          )}
          {editing && <button className="ghost sm" onClick={onRemove} disabled={busy}>🗑 Xóa</button>}
        </div>
      </div>
    </div>
  );
}

// ── Thành viên ──────────────────────────────────────────────────────────────

interface MemberDraft { name: string; role: string; aliases: string; daysPerWeek: string; bufferPct: string; active: boolean }
const blankMember = (): MemberDraft => ({ name: '', role: '', aliases: '', daysPerWeek: String(DEFAULT_DAYS), bufferPct: String(DEFAULT_BUFFER), active: true });
const draftOfMember = (m: TeamMember): MemberDraft => ({
  name: m.name, role: m.role, aliases: m.aliases.join(', '), daysPerWeek: String(m.daysPerWeek), bufferPct: String(m.bufferPct), active: m.active,
});
const memberBody = (d: MemberDraft): Record<string, unknown> => ({
  name: d.name, role: d.role, aliases: d.aliases, daysPerWeek: num(d.daysPerWeek), bufferPct: num(d.bufferPct), active: d.active,
});

function MemberRow({ d, set, isNew }: { d: MemberDraft; set: (p: Partial<MemberDraft>) => void; isNew: boolean }) {
  return (
    <>
      <td><input className="input" value={d.name} maxLength={80} placeholder={isNew ? 'Tên thành viên mới…' : ''} onChange={(e) => set({ name: e.target.value })} /></td>
      <td><input className="input" value={d.role} maxLength={40} placeholder="BE, FE, QA…" onChange={(e) => set({ role: e.target.value })} /></td>
      <td><input className="input" value={d.aliases} placeholder="cách nhau bởi dấu phẩy" onChange={(e) => set({ aliases: e.target.value })} /></td>
      <td><input className="input" type="number" min={1} max={7} step={1} value={d.daysPerWeek} onChange={(e) => set({ daysPerWeek: e.target.value })} /></td>
      <td><input className="input" type="number" min={0} max={80} step={5} value={d.bufferPct} onChange={(e) => set({ bufferPct: e.target.value })} /></td>
    </>
  );
}

export function MembersModal({ members, counts, busy, err, onAdd, onUpdate, onRemove, onClose }: {
  members: TeamMember[];
  /** Số cam kết của từng thành viên (id → số). */
  counts: Map<string, number>;
  busy: boolean;
  err: string | null;
  /** Trả về true khi lưu được (để xoá dòng nhập). */
  onAdd: (body: Record<string, unknown>) => Promise<boolean>;
  onUpdate: (id: string, body: Record<string, unknown>) => Promise<boolean>;
  onRemove: (m: TeamMember) => void;
  onClose: () => void;
}) {
  const [edits, setEdits] = useState<Record<string, MemberDraft>>({});
  const [fresh, setFresh] = useState<MemberDraft>(blankMember);
  const draft = (m: TeamMember) => edits[m.id] ?? draftOfMember(m);
  const dirty = (m: TeamMember) => !!edits[m.id] && JSON.stringify(edits[m.id]) !== JSON.stringify(draftOfMember(m));
  const drop = (id: string) => setEdits((e) => { const n = { ...e }; delete n[id]; return n; });

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal fc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(900px, 96vw)' }}>
        <div className="status-line" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0, flex: 1 }}>👥 Thành viên</h3>
          <button className="ghost sm" onClick={onClose} disabled={busy}>✕</button>
        </div>
        <p className="small" style={{ margin: '0 0 8px' }}>
          <b>Dự phòng</b> là phần thời gian để dành cho việc chen ngang: 5 ngày/tuần với 20% dự phòng thì chỉ 4 ngày được xếp kế hoạch,
          tải 100% nghĩa là đã dùng hết 4 ngày đó. <b>Tên gọi khác</b> dùng cho bước nhập bằng câu chữ sau này.
        </p>
        <div className="fc-table-wrap" style={{ maxHeight: '60vh' }}>
          <table className="fc-table tm-mtable">
            <thead>
              <tr><th>Tên</th><th>Vai trò</th><th>Tên gọi khác</th><th>Ngày/tuần</th><th>Dự phòng %</th><th>Đang hoạt động</th><th /></tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const d = draft(m);
                const n = counts.get(m.id) ?? 0;
                return (
                  <tr key={m.id} className={m.active ? '' : 'st-dropped'}>
                    <MemberRow d={d} isNew={false} set={(p) => setEdits((e) => ({ ...e, [m.id]: { ...d, ...p } }))} />
                    <td><input type="checkbox" checked={d.active} aria-label={`${m.name} đang hoạt động`}
                      onChange={(e) => setEdits((x) => ({ ...x, [m.id]: { ...d, active: e.target.checked } }))} /></td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="sm" disabled={busy || !dirty(m) || !d.name.trim()}
                        onClick={async () => { if (await onUpdate(m.id, memberBody(d))) drop(m.id); }}>Lưu</button>{' '}
                      <button className="ghost sm" disabled={busy || n > 0} onClick={() => onRemove(m)}
                        title={n > 0 ? `Còn ${n} cam kết — xóa các cam kết trước, hoặc bỏ tick "đang hoạt động"` : 'Xóa thành viên'}>🗑</button>
                    </td>
                  </tr>
                );
              })}
              <tr>
                <MemberRow d={fresh} isNew set={(p) => setFresh((x) => ({ ...x, ...p }))} />
                <td />
                <td>
                  <button className="sm" disabled={busy || !fresh.name.trim()}
                    onClick={async () => { if (await onAdd(memberBody(fresh))) setFresh(blankMember()); }}>＋ Thêm</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{err}</pre>}
        <div className="fc-foot">
          <span style={{ flex: 1 }} />
          <button className="ghost sm" onClick={onClose} disabled={busy}>Đóng</button>
        </div>
      </div>
    </div>
  );
}
