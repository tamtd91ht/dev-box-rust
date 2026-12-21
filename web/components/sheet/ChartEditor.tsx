'use client';

// Khung sửa / tạo biểu đồ trong ngăn biểu đồ của tab Excel (components/sheet/SheetCharts). Mọi số liệu là vùng ô
// (gõ `B2:B10`, hoặc bấm ⌖ để lấy vùng đang chọn trên lưới). Áp dụng thì chỉ đổi trong app; ghi vào file khi bấm Lưu
// (UniverPane gửi ChartChange lên server, lib/xlsxChartKeep ghi).

import { useState } from 'react';
import {
  EDIT_KINDS, GROUPINGS, GROUPING_LABEL, KIND_LABEL, MAX_SERIES, STACKABLE, shortRef, validateSpec,
  type ChartPos, type ChartSpec, type EditKind, type Grouping,
} from '@/lib/chartSpec';
import { colName, formatRef, parseRef } from '@/lib/chartRef';
import { OFFICE_COLORS } from '@/lib/xlsxChartWrite';
import type { UniverHandle } from './UniverSheet';

type Api = UniverHandle['api'];

/** Vùng đang chọn trên lưới → tham chiếu tuyệt đối có tên sheet. null nếu chưa chọn gì. */
export function selectionRef(api: Api | null): string | null {
  try {
    const wb = api?.getActiveWorkbook();
    const r = wb?.getActiveRange()?.getRange();
    const sheet = wb?.getActiveSheet()?.getSheetName();
    if (!r || !sheet) return null;
    return formatRef({ sheet, r1: r.startRow + 1, r2: r.endRow + 1, c1: r.startColumn + 1, c2: r.endColumn + 1 });
  } catch {
    return null;
  }
}


/** colorSet: màu có trong file hoặc người dùng đã chọn — chỉ khi đó mới ghi màu (không thì Excel tự tô). */
interface Row { name: string; val: string; cat: string; color: string; colorSet: boolean }

export default function ChartEditor({
  sheet, spec, pos, isNew, api, onApply, onCancel,
}: {
  sheet: string;
  spec: ChartSpec;
  pos?: ChartPos;
  isNew: boolean;
  api: Api | null;
  /** Trả spec đã kiểm + vị trí (nếu đổi). */
  onApply: (spec: ChartSpec, pos?: ChartPos) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(spec.title);
  const [kind, setKind] = useState<EditKind>(spec.kind);
  const [grouping, setGrouping] = useState<Grouping>(spec.grouping);
  const [legend, setLegend] = useState(spec.legend);
  const [at, setAt] = useState(pos ? `${colName(pos.col)}${pos.row + 1}` : '');
  // Nhãn trục dùng chung: lấy của chuỗi đầu; chỉ ghi đè chuỗi khác khi người dùng sửa ô này.
  const [cat, setCat] = useState(shortRef(spec.series[0]?.cat, sheet));
  const [catTouched, setCatTouched] = useState(false);
  const [rows, setRows] = useState<Row[]>(spec.series.map((s, i) => ({
    name: s.nameRef ? `=${shortRef(s.nameRef, sheet)}` : (s.name ?? ''),
    val: shortRef(s.val, sheet),
    cat: shortRef(s.cat, sheet),
    color: s.color ?? OFFICE_COLORS[i % OFFICE_COLORS.length],
    colorSet: !!s.color,
  })));
  const [err, setErr] = useState<string | null>(null);

  const pick = (set: (v: string) => void) => {
    const r = selectionRef(api);
    if (r) set(shortRef(r, sheet)); else setErr('Chọn một vùng trên lưới trước, rồi bấm ⌖.');
  };
  const setRow = (i: number, patch: Partial<Row>) => setRows((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const pie = kind === 'pie' || kind === 'doughnut';
  const scatter = kind === 'scatter';

  const apply = () => {
    setErr(null);
    try {
      const raw = {
        title, kind, grouping: STACKABLE.has(kind) ? grouping : 'standard', legend,
        series: rows.map((r) => {
          const nm = r.name.trim();
          return {
            ...(nm.startsWith('=') ? { nameRef: nm.slice(1) } : { name: nm }),
            cat: catTouched ? cat : r.cat,
            val: r.val,
            ...(r.colorSet ? { color: r.color } : {}),
          };
        }),
      };
      const checked = validateSpec(raw, sheet);
      let newPos: ChartPos | undefined;
      if (at.trim()) {
        const p = parseRef(at.trim());
        if (!p || p.r1 !== p.r2 || p.c1 !== p.c2) throw new Error(`Vị trí "${at}" phải là một ô (vd E2).`);
        newPos = { col: p.c1 - 1, row: p.r1 - 1 };
      }
      onApply(checked, newPos && (!pos || newPos.col !== pos.col || newPos.row !== pos.row) ? newPos : undefined);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    // Phím gõ trong khung này không được lọt xuống lưới Univer (phím tắt, gõ vào ô).
    <form className="xl-chart-edit" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onCancel(); }}
      onSubmit={(e) => { e.preventDefault(); apply(); }}>
      <h4>{isNew ? 'Biểu đồ mới' : 'Sửa biểu đồ'} <small>— sheet {sheet}</small></h4>
      <label>Tiêu đề<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="(không có tiêu đề)" maxLength={255} /></label>
      <div className="xl-ce-row">
        <label>Loại<select value={kind} onChange={(e) => setKind(e.target.value as EditKind)}>
          {EDIT_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select></label>
        {STACKABLE.has(kind) && (
          <label>Xếp chuỗi<select value={grouping} onChange={(e) => setGrouping(e.target.value as Grouping)}>
            {GROUPINGS.map((g) => <option key={g} value={g}>{GROUPING_LABEL[g]}</option>)}
          </select></label>
        )}
      </div>
      <div className="xl-ce-row">
        <label>Ô góc trên-trái<input value={at} onChange={(e) => setAt(e.target.value)} placeholder="vd E2" size={6} /></label>
        <label className="xl-ce-check"><input type="checkbox" checked={legend} onChange={(e) => setLegend(e.target.checked)} /> Chú thích</label>
      </div>
      <label>{scatter ? 'Giá trị X (mọi chuỗi)' : 'Nhãn trục / nhãn miếng (mọi chuỗi)'}
        <span className="xl-ce-ref">
          <input value={cat} onChange={(e) => { setCat(e.target.value); setCatTouched(true); }} placeholder="vd A2:A10 (để trống = 1, 2, 3…)" />
          <button type="button" title="Lấy vùng đang chọn" onClick={() => pick((v) => { setCat(v); setCatTouched(true); })}>⌖</button>
        </span>
      </label>
      <div className="xl-ce-series">
        <div className="xl-ce-shead"><span>Chuỗi số liệu</span><small>Tên: chữ, hoặc =B1 để lấy từ ô</small></div>
        {rows.map((r, i) => (
          <div key={i} className="xl-ce-ser">
            {!pie && <input type="color" value={r.color} onChange={(e) => setRow(i, { color: e.target.value, colorSet: true })} title="Màu" />}
            <input className="xl-ce-name" value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} placeholder={`Chuỗi ${i + 1}`} />
            <span className="xl-ce-ref">
              <input value={r.val} onChange={(e) => setRow(i, { val: e.target.value })} placeholder={scatter ? 'Giá trị Y, vd B2:B10' : 'vd B2:B10'} />
              <button type="button" title="Lấy vùng đang chọn" onClick={() => pick((v) => setRow(i, { val: v }))}>⌖</button>
            </span>
            <button type="button" className="xl-ce-x" title="Bỏ chuỗi này" disabled={rows.length === 1} onClick={() => setRows((xs) => xs.filter((_, k) => k !== i))}>✕</button>
          </div>
        ))}
        {pie && rows.length > 1 && <div className="xl-chart-note">Biểu đồ tròn chỉ vẽ chuỗi đầu tiên.</div>}
        {rows.length < MAX_SERIES && (
          <button type="button" className="xl-ce-add" onClick={() => {
            const sel = selectionRef(api);
            setRows((xs) => [...xs, { name: '', val: sel ? shortRef(sel, sheet) : '', cat: xs[0]?.cat ?? '', color: OFFICE_COLORS[xs.length % OFFICE_COLORS.length], colorSet: false }]);
          }}>+ Thêm chuỗi (từ vùng đang chọn)</button>
        )}
      </div>
      {!isNew && <div className="xl-chart-note">Chỉ đổi tiêu đề / vị trí thì giữ nguyên định dạng gốc; đổi thứ khác thì biểu đồ được dựng lại theo kiểu mặc định.</div>}
      {err && <div className="xl-ce-err" role="alert">{err}</div>}
      <div className="xl-ce-actions">
        <button type="button" onClick={onCancel}>Huỷ</button>
        <button type="submit" className="xl-ce-ok">Áp dụng</button>
      </div>
    </form>
  );
}
