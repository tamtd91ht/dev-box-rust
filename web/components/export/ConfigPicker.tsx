'use client';

// Màn ĐẦU TIÊN của hộp xuất Excel (components/export/ExportDialog): danh sách THU GỌN các cấu hình đã từng dùng —
// bản đang làm dở của tab này, cấu hình đã lưu, lịch sử các lần xuất (lib/mongoExportConfigs). Mỗi mục một dòng; bấm
// để mở rộng xem cột / phép nối / tách dòng, rồi Mở để vào màn khai cột. "＋ Cấu hình mới" vào màn khai cột trống.
//
// Xoá: hỏi lại ngay tại dòng (không hộp thoại), xoá xong có Hoàn tác — và không bao giờ đóng hộp xuất.

import { useMemo, useState } from 'react';
import type { MongoExportConfig } from '@/lib/mongoExportConfigs';
import { COMPUTED_PATH, NO_COLUMN_PATH, type ReportColumn } from '@/lib/mongoReport';
import type { JoinDraft } from '@/lib/exportJoin';

export interface DraftSummary {
  title: string;
  columns: ReportColumn[];
  explode: string;
  joins: JoinDraft[];
  /** Lần sửa cuối (ms). */
  at: number;
  /** Bản nháp đang khớp với cấu hình nào (đã mở từ đó) — để ghi "từ cấu hình X". */
  fromName?: string;
}

interface Props {
  target: string;
  configs: MongoExportConfig[];
  /** Bản đang làm dở của tab (null = không có / trống). */
  draft: DraftSummary | null;
  activeId: string | null;
  disabled?: boolean;
  onOpen: (c: MongoExportConfig) => void;
  onOpenDraft: () => void;
  onNew: () => void;
  onRemove: (c: MongoExportConfig) => void;
  onRename: (id: string, name: string) => void;
}

function rel(ms?: number): string {
  if (!ms) return '';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'vừa xong';
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} ngày trước`;
  return new Date(ms).toLocaleDateString('vi-VN');
}

const colLabel = (c: ReportColumn) => c.header?.trim() || (c.path === NO_COLUMN_PATH ? 'STT' : c.path === COMPUTED_PATH ? '(tính toán)' : c.path);
const dataCols = (cols: ReportColumn[]) => cols.filter((c) => c.path !== NO_COLUMN_PATH);

/** Dòng tóm tắt các cột: "Tên miền, Tenant, Ngày tạo +5". */
function colsPreview(cols: ReportColumn[], max = 4): string {
  const d = dataCols(cols).map(colLabel);
  return d.length ? `${d.slice(0, max).join(', ')}${d.length > max ? ` +${d.length - max}` : ''}` : 'chưa có cột';
}

function Body({ title, columns, explode, joins }: { title: string; columns: ReportColumn[]; explode?: string; joins?: JoinDraft[] }) {
  return (
    <div className="xcfg-body">
      <div className="xhint">Tiêu đề: <b>{title || '—'}</b></div>
      <div className="xcfg-cols">
        {columns.map((c, i) => (
          <span key={i} className="xcfg-col" title={c.path === COMPUTED_PATH ? 'Cột tính bằng hàm' : c.path}>
            {colLabel(c)}
            {c.path !== NO_COLUMN_PATH && c.path !== COMPUTED_PATH && colLabel(c) !== c.path && <code>{c.path}</code>}
          </span>
        ))}
      </div>
      {(explode || joins?.length) ? (
        <div className="xhint">
          {explode && <>Tách dòng theo <code>{explode}</code>. </>}
          {joins?.length ? <>Nối: {joins.map((j) => `~${j.alias}${j.object ? ` ← ${j.object}` : j.varName ? ` ← ${j.varName}` : ''}`).join(', ')}</> : null}
        </div>
      ) : null}
    </div>
  );
}

export default function ConfigPicker(p: Props) {
  const { target, configs, draft, activeId, disabled } = p;
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [askDel, setAskDel] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [showOther, setShowOther] = useState(false);

  const { mine, other } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const hit = (c: MongoExportConfig) => !needle
      || c.name.toLowerCase().includes(needle) || c.title.toLowerCase().includes(needle) || c.target.toLowerCase().includes(needle)
      || c.columns.some((x) => colLabel(x).toLowerCase().includes(needle) || x.path.toLowerCase().includes(needle));
    // Đã lưu trước lịch sử; trong mỗi nhóm, dùng gần nhất lên trước.
    const order = (a: MongoExportConfig, b: MongoExportConfig) => Number(!!a.auto) - Number(!!b.auto) || (b.usedAt ?? 0) - (a.usedAt ?? 0);
    const list = configs.filter(hit);
    return { mine: list.filter((c) => c.target === target).sort(order), other: list.filter((c) => c.target !== target).sort(order) };
  }, [configs, target, q]);

  const row = (c: MongoExportConfig) => {
    const isOpen = open === c.id;
    const n = dataCols(c.columns).length;
    return (
      <div key={c.id} className={`xcfg-item${isOpen ? ' open' : ''}${activeId === c.id ? ' active' : ''}`}>
        <div className="xcfg-head" role="button" tabIndex={0}
          onClick={() => setOpen(isOpen ? null : c.id)}
          onDoubleClick={() => !disabled && p.onOpen(c)}
          onKeyDown={(e) => { if (e.key === 'Enter') p.onOpen(c); else if (e.key === ' ') { e.preventDefault(); setOpen(isOpen ? null : c.id); } }}>
          <span className="xcfg-caret" aria-hidden>{isOpen ? '▾' : '▸'}</span>
          <span className="xcfg-ico" title={c.auto ? 'Lịch sử — app tự ghi khi xuất' : 'Cấu hình đã lưu'}>{c.auto ? '🕘' : '📌'}</span>
          {renaming?.id === c.id ? (
            <input className="input xcfg-rename" autoFocus value={renaming.name}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenaming({ id: c.id, name: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter' && renaming.name.trim()) { p.onRename(c.id, renaming.name); setRenaming(null); }
                else if (e.key === 'Escape') setRenaming(null);
              }}
              onBlur={() => { if (renaming.name.trim()) p.onRename(c.id, renaming.name); setRenaming(null); }} />
          ) : (
            <span className="xcfg-name">
              <b>{c.name}</b>
              <span className="xcfg-sub">{n} cột · {colsPreview(c.columns)}</span>
            </span>
          )}
          <span className="xcfg-meta">
            {c.target !== target && <span className="badge" title="Cấu hình của nguồn khác — field có thể không khớp">{c.target}</span>}
            {c.joins?.length ? <span className="badge">🔗 {c.joins.length}</span> : null}
            {c.explode ? <span className="badge">↕ tách</span> : null}
            <span className="xcfg-time" title={c.usedAt ? new Date(c.usedAt).toLocaleString('vi-VN') : ''}>
              {rel(c.usedAt)}{c.lastRows !== undefined ? ` · ${c.lastRows.toLocaleString('en-US')} dòng` : ''}
            </span>
          </span>
          <span className="xcfg-actions" onClick={(e) => e.stopPropagation()}>
            {askDel === c.id ? (
              <>
                <span className="xerr">Xoá?</span>
                <button className="sm danger" onClick={() => { setAskDel(null); p.onRemove(c); }}>Xoá</button>
                <button className="ghost sm" onClick={() => setAskDel(null)}>Không</button>
              </>
            ) : (
              <>
                <button className="sm" disabled={disabled} onClick={() => p.onOpen(c)} title="Mở cấu hình này để xem / sửa rồi xuất">Mở</button>
                <button className="ghost sm" disabled={disabled} onClick={() => setRenaming({ id: c.id, name: c.name })}
                  title={c.auto ? 'Đặt tên → ghim thành cấu hình đã lưu' : 'Đổi tên'}>✎</button>
                <button className="ghost sm" disabled={disabled} onClick={() => setAskDel(c.id)} title="Xoá khỏi danh sách">🗑</button>
              </>
            )}
          </span>
        </div>
        {isOpen && <Body title={c.title} columns={c.columns} explode={c.explode} joins={c.joins} />}
      </div>
    );
  };

  const total = configs.length;
  return (
    <div className="xcfg">
      <div className="xrow">
        <button className="sm" onClick={p.onNew} disabled={disabled} title="Khai cột từ đầu">＋ Cấu hình mới</button>
        {total > 5 && (
          <input className="input xcfg-search" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={`Tìm trong ${total} cấu hình (tên, tiêu đề, cột, field)…`} />
        )}
      </div>

      {draft && (
        <div className={`xcfg-item xcfg-draft${open === '__draft' ? ' open' : ''}`}>
          <div className="xcfg-head" role="button" tabIndex={0} onClick={() => setOpen(open === '__draft' ? null : '__draft')}
            onDoubleClick={p.onOpenDraft} onKeyDown={(e) => { if (e.key === 'Enter') p.onOpenDraft(); }}>
            <span className="xcfg-caret" aria-hidden>{open === '__draft' ? '▾' : '▸'}</span>
            <span className="xcfg-ico">✏️</span>
            <span className="xcfg-name">
              <b>Đang làm dở{draft.fromName ? ` — từ "${draft.fromName}"` : ''}</b>
              <span className="xcfg-sub">{dataCols(draft.columns).length} cột · {colsPreview(draft.columns)}</span>
            </span>
            <span className="xcfg-meta"><span className="xcfg-time">{rel(draft.at)}</span></span>
            <span className="xcfg-actions" onClick={(e) => e.stopPropagation()}>
              <button className="sm" disabled={disabled} onClick={p.onOpenDraft} title="Tiếp tục đúng chỗ đang khai dở ở tab này">Tiếp tục</button>
            </span>
          </div>
          {open === '__draft' && <Body title={draft.title} columns={draft.columns} explode={draft.explode} joins={draft.joins} />}
        </div>
      )}

      {mine.length > 0 && <div className="xcfg-group">Của <code>{target}</code></div>}
      {mine.map(row)}

      {other.length > 0 && (
        <>
          <button className="ghost sm xcfg-group-btn" onClick={() => setShowOther((v) => !v)}>
            {showOther || q.trim() ? '▾' : '▸'} Nguồn khác ({other.length}) — field có thể không khớp
          </button>
          {(showOther || q.trim()) && other.map(row)}
        </>
      )}

      {!draft && !mine.length && !other.length && (
        <div className="xhint xcfg-empty">
          {q.trim() ? 'Không có cấu hình nào khớp.' : 'Chưa có cấu hình nào. Bấm “＋ Cấu hình mới” để khai cột — sau mỗi lần xuất, cấu hình được tự ghi vào đây để lần sau chọn lại.'}
        </div>
      )}
    </div>
  );
}
