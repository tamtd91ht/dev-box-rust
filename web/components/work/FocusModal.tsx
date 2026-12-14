'use client';

// Hộp thêm / sửa MỘT nhiệm vụ trọng tâm: tên, màu, ưu tiên, trạng thái, deadline, dự
// án, tag, ghi chú và danh sách VIỆC CON — mỗi việc con có trạng thái riêng (4 bước
// như nhiệm vụ), màu, ghi chú ngắn, đổi thứ tự được. Nút "Chuyển sang kỳ sau" và
// "Xóa" chỉ có khi sửa nhiệm vụ đã tồn tại.

import { useCallback, useState } from 'react';
import { useImageAttach, ImageBar, ImageThumbs } from './WorkImages';
import { STATUS_META, ColorPicker, ColorRow, StatusPicker, SubBar, colorHex, colorVar } from './FocusBits';
import {
  FOCUS_STATUSES, FOCUS_PRIORITIES, periodEnd, cleanTags, subProgress,
  type FocusColor, type FocusItem, type FocusPeriod, type FocusPriority, type FocusStatus, type FocusSub,
} from '@/lib/workFocusCore';

export { STATUS_META };

export const PRIORITY_META: Record<FocusPriority, { label: string; cls: string }> = {
  normal: { label: 'Thường', cls: 'p-normal' },
  high: { label: 'Cao', cls: 'p-high' },
  urgent: { label: 'Khẩn', cls: 'p-urgent' },
};

/** Dữ liệu form — chính là phần người dùng sửa được của FocusItem. */
export interface FocusDraft {
  title: string;
  note: string;
  project: string;
  tags: string[];
  priority: FocusPriority;
  status: FocusStatus;
  deadline: string | null;
  subtasks: FocusSub[];
  color: FocusColor;
}

export function draftOf(it: FocusItem): FocusDraft {
  return {
    title: it.title, note: it.note, project: it.project, tags: [...it.tags], priority: it.priority,
    status: it.status, deadline: it.deadline, subtasks: it.subtasks.map((s) => ({ ...s })), color: it.color,
  };
}

export function blankDraft(period: FocusPeriod, key: string): FocusDraft {
  return {
    title: '', note: '', project: '', tags: [], priority: 'normal', status: 'todo',
    deadline: periodEnd(period, key), subtasks: [], color: '',
  };
}

export default function FocusModal({
  initial, isNew, period, periodKey, projects, tagSuggestions, nextLabel, busy, err, onSave, onCarry, onRemove, onClose,
}: {
  initial: FocusDraft;
  isNew: boolean;
  period: FocusPeriod;
  periodKey: string;
  projects: string[];
  /** Tag đã có trong kho — gợi ý bấm một cái là gắn. */
  tagSuggestions: string[];
  /** 'tuần sau' / 'tháng sau' — nhãn nút chuyển kỳ. */
  nextLabel: string;
  busy: boolean;
  err: string | null;
  onSave: (d: FocusDraft) => void;
  onCarry: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [d, setD] = useState<FocusDraft>(initial);
  const [tagIn, setTagIn] = useState('');
  const [subIn, setSubIn] = useState('');
  const [noteOpen, setNoteOpen] = useState<Set<string>>(() => new Set(initial.subtasks.filter((s) => s.note).map((s) => s.id)));
  const set = (patch: Partial<FocusDraft>) => setD((x) => ({ ...x, ...patch }));
  const setNote = useCallback((note: string) => setD((x) => ({ ...x, note })), []);
  const noteImg = useImageAttach(d.note, setNote);

  const addTags = (raw: string) => {
    const add = cleanTags(raw);
    if (add.length) set({ tags: cleanTags([...d.tags, ...add]) });
    setTagIn('');
  };
  const newSub = (text: string): FocusSub => ({ id: globalThis.crypto.randomUUID(), text, status: 'todo', done: false, color: '', note: '' });
  const addSub = () => {
    // Dán nhiều dòng = thêm nhiều việc con một lần.
    const lines = subIn.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.length) return;
    set({ subtasks: [...d.subtasks, ...lines.map(newSub)] });
    setSubIn('');
  };
  const setSub = (id: string, patch: Partial<FocusSub>) =>
    set({ subtasks: d.subtasks.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  // Giống server (patchItem): bắt tay vào một việc con thì nhiệm vụ 'Chưa làm' thành 'Đang làm'.
  const setSubStatus = (id: string, st: FocusStatus) => set({
    subtasks: d.subtasks.map((s) => (s.id === id ? { ...s, status: st, done: st === 'done' } : s)),
    ...(d.status === 'todo' && (st === 'doing' || st === 'done') ? { status: 'doing' as FocusStatus } : {}),
  });
  const moveSub = (i: number, delta: number) => {
    const j = i + delta;
    if (j < 0 || j >= d.subtasks.length) return;
    const xs = [...d.subtasks];
    [xs[i], xs[j]] = [xs[j], xs[i]];
    set({ subtasks: xs });
  };
  const toggleNote = (id: string) => setNoteOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const prog = subProgress(d.subtasks);
  const parentHex = colorHex(d.color);

  // Tag / việc con nhập dở trong ô chưa Enter thì vẫn tính khi bấm Lưu — mất vì quên Enter là bực nhất.
  const submit = () => {
    const pending = subIn.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map(newSub);
    onSave({ ...d, tags: cleanTags([...d.tags, ...cleanTags(tagIn)]), subtasks: [...d.subtasks, ...pending] });
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal fc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(720px, 96vw)', ...colorVar(parentHex) }}>
        <div className="status-line" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0, flex: 1 }}>{isNew ? '🎯 Nhiệm vụ trọng tâm mới' : '🎯 Sửa nhiệm vụ'}</h3>
          <button className="ghost sm" onClick={onClose} disabled={busy}>✕</button>
        </div>

        <div className="fc-form">
          <input className="input fc-title-in" autoFocus placeholder="Tên nhiệm vụ…" value={d.title}
            onChange={(e) => set({ title: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(); }} />

          <div className="fc-fld"><span>Màu</span>
            <ColorRow value={d.color} onChange={(color) => set({ color })} />
          </div>

          <div className="fc-row">
            <label className="fc-fld"><span>Ưu tiên</span>
              <select className="input" value={d.priority} onChange={(e) => set({ priority: e.target.value as FocusPriority })}>
                {FOCUS_PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_META[p].label}</option>)}
              </select>
            </label>
            <label className="fc-fld"><span>Trạng thái</span>
              <select className="input" value={d.status} onChange={(e) => set({ status: e.target.value as FocusStatus })}>
                {FOCUS_STATUSES.map((s) => <option key={s} value={s}>{STATUS_META[s].icon} {STATUS_META[s].label}</option>)}
              </select>
            </label>
            <label className="fc-fld"><span>Deadline</span>
              <div style={{ display: 'flex', gap: 4 }}>
                <input className="input" type="date" value={d.deadline ?? ''} style={{ flex: 1, minWidth: 0 }}
                  onChange={(e) => set({ deadline: e.target.value || null })} />
                <button type="button" className="ghost sm" title={`Đặt về cuối ${period === 'week' ? 'tuần' : 'tháng'}`}
                  onClick={() => set({ deadline: periodEnd(period, periodKey) })}>Cuối kỳ</button>
                <button type="button" className="ghost sm" title="Không đặt deadline" onClick={() => set({ deadline: null })}>✕</button>
              </div>
            </label>
          </div>

          <label className="fc-fld"><span>Dự án</span>
            <input className="input" list="fc-projects" placeholder="(tuỳ chọn)" value={d.project}
              onChange={(e) => set({ project: e.target.value })} />
            <datalist id="fc-projects">{projects.map((p) => <option key={p} value={p} />)}</datalist>
          </label>

          <div className="fc-fld"><span>Tags</span>
            <div className="fc-tagbox">
              {d.tags.map((t) => (
                <span key={t} className="fc-tag">#{t}<button type="button" aria-label={`Bỏ tag ${t}`}
                  onClick={() => set({ tags: d.tags.filter((x) => x !== t) })}>✕</button></span>
              ))}
              <input className="fc-taginput" placeholder={d.tags.length ? 'thêm tag…' : 'Gõ tag rồi Enter hoặc dấu phẩy'} value={tagIn}
                onChange={(e) => (e.target.value.endsWith(',') ? addTags(e.target.value) : setTagIn(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); addTags(tagIn); }
                  else if (e.key === 'Backspace' && !tagIn && d.tags.length) set({ tags: d.tags.slice(0, -1) });
                }}
                onBlur={() => tagIn.trim() && addTags(tagIn)} />
            </div>
            {tagSuggestions.filter((t) => !d.tags.includes(t)).length > 0 && (
              <div className="fc-sugg">
                {tagSuggestions.filter((t) => !d.tags.includes(t)).slice(0, 12).map((t) => (
                  <button key={t} type="button" className="chip-btn" onClick={() => set({ tags: cleanTags([...d.tags, t]) })}>#{t}</button>
                ))}
              </div>
            )}
          </div>

          <div className="fc-fld"><span>Ghi chú</span>
            <textarea className="input" rows={4} placeholder="Mô tả, tiêu chí hoàn thành, liên kết… (dán / kéo thả ảnh, file)" value={d.note}
              onChange={(e) => set({ note: e.target.value })} style={{ resize: 'vertical' }} {...noteImg.taProps} />
            <ImageBar attach={noteImg} />
            <ImageThumbs text={d.note} onChange={setNote} />
          </div>

          <div className="fc-fld">
            <span className="fc-subhead">
              Việc con
              {d.subtasks.length > 0 && (
                <>
                  <b className="fc-subhead-n">{prog.done}/{prog.total} xong{prog.doing ? ` · ${prog.doing} đang làm` : ''}</b>
                  <SubBar subs={d.subtasks} className="grow" />
                </>
              )}
            </span>
            <div className="fc-subs">
              {d.subtasks.map((s, i) => (
                <div key={s.id} className={`fc-sub st-${s.status}`} style={colorVar(colorHex(s.color, parentHex))}>
                  <div className="fc-sub-row">
                    <StatusPicker value={s.status} onChange={(st) => setSubStatus(s.id, st)} />
                    <input className="input fc-sub-text" value={s.text} maxLength={200}
                      onChange={(e) => setSub(s.id, { text: e.target.value })} />
                    <ColorPicker variant="chip" value={s.color} inheritHex={parentHex} inheritLabel="Theo màu nhiệm vụ"
                      heading="Màu việc con" onChange={(color) => setSub(s.id, { color })} />
                    <button type="button" className={`ghost sm fc-icon${noteOpen.has(s.id) || s.note ? ' on' : ''}`}
                      title={s.note ? 'Ghi chú (đã có)' : 'Thêm ghi chú'} onClick={() => toggleNote(s.id)}>≡</button>
                    <button type="button" className="ghost sm fc-icon" title="Lên" disabled={i === 0} onClick={() => moveSub(i, -1)}>↑</button>
                    <button type="button" className="ghost sm fc-icon" title="Xuống" disabled={i === d.subtasks.length - 1} onClick={() => moveSub(i, 1)}>↓</button>
                    <button type="button" className="ghost sm fc-icon" title="Xóa việc con"
                      onClick={() => set({ subtasks: d.subtasks.filter((x) => x.id !== s.id) })}>✕</button>
                  </div>
                  {noteOpen.has(s.id) && (
                    <textarea className="input fc-sub-note" rows={2} maxLength={1000} placeholder="Ghi chú cho việc con này…"
                      value={s.note} onChange={(e) => setSub(s.id, { note: e.target.value })} />
                  )}
                </div>
              ))}
              <div className="fc-sub-row add">
                <span className="fc-st compact st-todo ghosted" aria-hidden><i>＋</i></span>
                <textarea className="input fc-sub-text" rows={1} placeholder="Thêm việc con — Enter để thêm, dán nhiều dòng = nhiều việc con"
                  value={subIn}
                  onChange={(e) => setSubIn(e.target.value)}
                  onPaste={(e) => {
                    const t = e.clipboardData.getData('text');
                    if (/\n/.test(t.trim())) {
                      e.preventDefault();
                      const lines = (subIn + t).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
                      set({ subtasks: [...d.subtasks, ...lines.map(newSub)] });
                      setSubIn('');
                    }
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addSub(); } }} />
                <button type="button" className="sm" onClick={addSub} disabled={!subIn.trim()}>Thêm</button>
              </div>
            </div>
          </div>
        </div>

        {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{err}</pre>}
        <div className="fc-foot">
          <button className="sm" onClick={submit} disabled={busy || !d.title.trim()}>
            {busy ? <span className="spinner" aria-hidden /> : '💾'} Lưu
          </button>
          <button className="ghost sm" onClick={onClose} disabled={busy}>Hủy</button>
          <span style={{ flex: 1 }} />
          {!isNew && (
            <>
              <button className="ghost sm" onClick={onCarry} disabled={busy}
                title={`Dời nhiệm vụ này sang ${nextLabel} (deadline dời theo)`}>↪ Chuyển sang {nextLabel}</button>
              <button className="ghost sm" onClick={onRemove} disabled={busy}>🗑 Xóa</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
