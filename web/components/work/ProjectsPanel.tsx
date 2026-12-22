'use client';

// Tab con ⚙ CẤU HÌNH (trong tab Công việc) — danh mục DỰ ÁN.
//
// Mỗi dự án: TÊN (bắt buộc, không trùng) + MÔ TẢ + MÀU HIỂN THỊ. Các hộp nhập ở
// Công việc / Nhiệm vụ trọng tâm / Team chọn dự án từ danh mục này thay vì gõ tự do
// (components/work/projects: ProjectSelect, ProjectChip).
//
//   · Sửa ngay trên dòng rồi bấm Lưu. ĐỔI TÊN thì server sửa luôn tên trong các
//     công việc / nhiệm vụ / cam kết đang dùng tên cũ.
//   · XOÁ dự án không xoá công việc: bản ghi cũ giữ nguyên tên và hiện là "chưa cấu hình".
//   · Tên đã gõ tự do từ trước mà chưa có trong danh mục được liệt kê ở cuối để
//     thêm vào bằng một cú bấm.
//
// Lưu như Trọng tâm / Team: Mongo nếu tab Công việc đã cấu hình, không thì file local.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ColorPicker } from './FocusBits';
import { confirmDialog } from '@/lib/dialog';
import type { FocusColor } from '@/lib/workFocusCore';
import { PROJECT_LIMITS } from '@/lib/workProjectCore';
import { projectAction, refreshProjects, useWorkProjects, type WorkProject } from './projects';

interface Draft { name: string; desc: string; color: FocusColor }
const blank = (): Draft => ({ name: '', desc: '', color: '' });
const draftOf = (p: WorkProject): Draft => ({ name: p.name, desc: p.desc, color: p.color });
const same = (a: Draft, b: Draft) => a.name === b.name && a.desc === b.desc && a.color === b.color;

function Cells({ d, set, isNew, onEnter }: { d: Draft; set: (p: Partial<Draft>) => void; isNew: boolean; onEnter: () => void }) {
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } };
  return (
    <>
      <td className="pj-col-color">
        <ColorPicker value={d.color} onChange={(color) => set({ color })} variant="chip" heading="Màu hiển thị" inheritLabel="Không màu"
          title="Màu hiển thị của dự án — bấm để đổi" />
      </td>
      <td>
        <input className="input" value={d.name} maxLength={PROJECT_LIMITS.name} placeholder={isNew ? 'Tên dự án mới… *' : 'Tên dự án *'}
          aria-label="Tên dự án" onChange={(e) => set({ name: e.target.value })} onKeyDown={enter} />
      </td>
      <td>
        <input className="input" value={d.desc} maxLength={PROJECT_LIMITS.desc} placeholder="Mô tả (tuỳ chọn)"
          aria-label="Mô tả dự án" onChange={(e) => set({ desc: e.target.value })} onKeyDown={enter} />
      </td>
    </>
  );
}

export default function ProjectsPanel({ onConfigureMongo }: {
  /** Mở màn cấu hình cụm Mongo của tab Công việc. */
  onConfigureMongo: () => void;
}) {
  const { projects, storage, localPending, loaded, error } = useWorkProjects();
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [edits, setEdits] = useState<Record<string, Draft>>({});
  const [fresh, setFresh] = useState<Draft>(blank);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const loadUsage = useCallback(() => {
    projectAction<{ usage: Record<string, number> }>('project-usage')
      .then((r) => setUsage(r.usage))
      .catch(() => { /* cột "đang dùng" chỉ để tham khảo — lỗi thì để trống */ });
  }, []);
  const reload = useCallback(async () => { await refreshProjects(); loadUsage(); }, [loadUsage]);

  // Mở tab là tải mới: máy khác có thể vừa sửa danh mục.
  useEffect(() => { void reload(); }, [reload]);

  const draft = (p: WorkProject) => edits[p.id] ?? draftOf(p);
  const dirty = (p: WorkProject) => !!edits[p.id] && !same(edits[p.id], draftOf(p));
  const drop = (id: string) => setEdits((e) => { const n = { ...e }; delete n[id]; return n; });

  /** Tên đang dùng trong dữ liệu nhưng chưa có trong danh mục (gõ tự do từ trước). */
  const unlisted = useMemo(() => {
    const have = new Set(projects.map((p) => p.name));
    return Object.entries(usage).filter(([name]) => !have.has(name)).sort((a, b) => a[0].localeCompare(b[0], 'vi'));
  }, [projects, usage]);

  const run = async (fn: () => Promise<string | null | void>): Promise<boolean> => {
    setBusy(true); setErr(null); setInfo(null);
    try {
      const msg = await fn();
      await reload();
      if (msg) setInfo(msg);
      return true;
    } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(false); }
  };

  const add = async (d: Draft) => {
    if (!d.name.trim()) { setErr('Tên dự án là bắt buộc.'); return false; }
    return run(async () => { await projectAction('project-add', { ...d }); });
  };
  const save = async (p: WorkProject) => {
    const d = draft(p);
    if (!d.name.trim()) { setErr('Tên dự án là bắt buộc.'); return; }
    const done = await run(async () => {
      const r = await projectAction<{ renamed: number }>('project-update', { id: p.id, ...d });
      return r.renamed > 0 ? `Đã đổi tên dự án trong ${r.renamed} công việc / nhiệm vụ / cam kết.` : null;
    });
    if (done) drop(p.id);
  };
  const remove = async (p: WorkProject) => {
    const n = usage[p.name] ?? 0;
    const msg = n > 0
      ? `Xóa dự án "${p.name}" khỏi danh mục?\n\n${n} công việc / nhiệm vụ / cam kết đang dùng tên này sẽ giữ nguyên tên, chỉ hiện là "chưa cấu hình".`
      : `Xóa dự án "${p.name}" khỏi danh mục?`;
    if (!(await confirmDialog(msg, { danger: true }))) return;
    if (await run(async () => { await projectAction('project-remove', { id: p.id }); })) drop(p.id);
  };

  return (
    <div className="fc pj-panel">
      <div className="fc-bar-top">
        <b>🗂 Dự án</b>
        <span className="small" style={{ color: 'var(--muted)' }}>
          Danh mục dùng để chọn dự án ở Công việc, Nhiệm vụ trọng tâm và Team.
        </span>
        <span style={{ flex: 1 }} />
        {storage && (
          <span className="badge" title={`${storage.mode === 'mongo' ? 'Đang lưu trên MongoDB (cụm cấu hình ở tab Công việc)' : 'Chưa cấu hình Mongo nên đang lưu trong file trên máy này'}\n${storage.label}`}>
            {storage.mode === 'mongo' ? '🍃' : '💾'} {storage.label}
          </span>
        )}
        {storage?.mode === 'local' && <button className="ghost sm" onClick={onConfigureMongo} title="Cấu hình cụm Mongo để lưu lên Mongo">⚙ Dùng Mongo</button>}
        <button className="ghost sm" onClick={() => void reload()} disabled={busy} title="Tải lại">↻</button>
      </div>

      {storage?.mode === 'mongo' && localPending > 0 && (
        <div className="fc-banner">
          Còn <b>{localPending}</b> dự án nằm trong file local (cấu hình từ trước khi dùng Mongo) — chưa có chức năng đưa lên Mongo, các dự án đó hiện không hiển thị.
        </div>
      )}
      {(err || error) && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: 0 }}>{err || error}</pre>}
      {info && <div className="fc-banner">{info}</div>}

      {!loaded ? (
        <div style={{ padding: 16 }}><span className="spinner" /> Đang tải…</div>
      ) : (
        <div className="fc-table-wrap">
          <table className="fc-table pj-table">
            <thead>
              <tr><th className="pj-col-color">Màu</th><th>Tên *</th><th>Mô tả</th><th>Đang dùng</th><th /></tr>
            </thead>
            <tbody>
              {projects.map((p) => {
                const d = draft(p);
                const n = usage[p.name] ?? 0;
                return (
                  <tr key={p.id}>
                    <Cells d={d} isNew={false} set={(x) => setEdits((e) => ({ ...e, [p.id]: { ...d, ...x } }))}
                      onEnter={() => { if (!busy && dirty(p)) void save(p); }} />
                    <td className="pj-col-use" title="Số công việc + nhiệm vụ trọng tâm + cam kết Team đang gắn dự án này">{n > 0 ? n : '—'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="sm" disabled={busy || !dirty(p) || !d.name.trim()} onClick={() => void save(p)}>Lưu</button>{' '}
                      {dirty(p) && <><button className="ghost sm" disabled={busy} onClick={() => drop(p.id)} title="Bỏ thay đổi chưa lưu">↩</button>{' '}</>}
                      <button className="ghost sm" disabled={busy} onClick={() => void remove(p)} title="Xóa dự án khỏi danh mục">🗑</button>
                    </td>
                  </tr>
                );
              })}
              <tr>
                <Cells d={fresh} isNew set={(x) => setFresh((f) => ({ ...f, ...x }))}
                  onEnter={async () => { if (!busy && fresh.name.trim() && await add(fresh)) setFresh(blank()); }} />
                <td />
                <td>
                  <button className="sm" disabled={busy || !fresh.name.trim()}
                    onClick={async () => { if (await add(fresh)) setFresh(blank()); }}>＋ Thêm</button>
                </td>
              </tr>
            </tbody>
          </table>
          {projects.length === 0 && (
            <p className="fc-empty">Chưa có dự án nào. Nhập tên ở dòng trên rồi bấm <b>＋ Thêm</b>.</p>
          )}

          {unlisted.length > 0 && (
            <div className="pj-unlisted">
              <b>Tên đang dùng nhưng chưa có trong danh mục</b>
              <span className="small" style={{ color: 'var(--muted)' }}>
                Các tên này đã được gõ tự do từ trước. Thêm vào danh mục để chọn được ở các hộp nhập và gán màu.
              </span>
              <div className="pj-unlisted-list">
                {unlisted.map(([name, n]) => (
                  <button key={name} className="chip-btn" disabled={busy} title={`Thêm "${name}" vào danh mục (${n} bản ghi đang dùng)`}
                    onClick={() => void add({ name, desc: '', color: '' })}>＋ {name} <span style={{ color: 'var(--muted)' }}>({n})</span></button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
