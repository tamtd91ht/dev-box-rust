'use client';

// Phần riêng của phép nối "Σ Thống kê từ nguồn khác" (lib/exportStats): khoảng thời gian + các chỉ số, mỗi chỉ số
// đọc như một câu — "Đếm số dòng · chỉ tính khi status = failed → cột Số dòng calls (status = failed)". Mỗi chỉ số là
// MỘT CỘT của file (tạo cột ngay khi thêm chỉ số); đổi phép tính / field / điều kiện thì tên + tiêu đề cột tự theo,
// trừ khi người dùng đã sửa tiêu đề tay.

import { useState } from 'react';
import type { ColumnFormat } from '@/lib/mongoReport';
import { valTypeOfField, type JoinCheck, type JoinDraft } from '@/lib/exportJoin';
import {
  STAT_OPS, TIME_KINDS, TIME_PRESETS, SPLIT_MAX_VALUES, autoMetricHeader, autoMetricName, discoverSplitValues, metricFormat, metricPath, newMetric, opLabel,
  opNeedsField, timeRange, type JoinMetric, type StatOp, type TimeKind, type TimePreset,
} from '@/lib/exportStats';
import type { QueryVar } from '@/lib/esQueryVars';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import FilterList, { emptyFilter } from './FilterList';

/** Thao tác lên bảng cột của hộp xuất — chỉ số nào cũng là một cột. */
export interface StatColumnOps {
  /** Thêm cột (bỏ qua nếu đã có cột cùng path). */
  add: (path: string, header: string, format: ColumnFormat) => void;
  remove: (pred: (path: string) => boolean) => void;
  /** Đổi path `old` (và các path con `old.x`) thành `next`; tiêu đề đi theo nếu vẫn là tiêu đề tự đặt. */
  rename: (oldPath: string, newPath: string, oldHeader: string, newHeader: string) => void;
  /** Đổi tiền tố path (đổi tên ngắn của phép nối). */
  renamePrefix: (oldPrefix: string, newPrefix: string) => void;
}

const isSub = (p: string, base: string) => p === base || p.startsWith(`${base}.`);

/**
 * Giữ bảng cột khớp với phép nối thống kê sau một lần sửa: đổi tên ngắn → đổi tiền tố; đổi chỉ số → đổi path + tiêu đề
 * tự đặt; bỏ chỉ số → bỏ cột của nó.
 */
export function syncStatColumns(old: JoinDraft, next: JoinDraft, ops: StatColumnOps, hint: (field: string) => string | undefined): void {
  if (old.alias !== next.alias) ops.renamePrefix(`~${old.alias}.$`, `~${next.alias}.$`);
  const oldMs = old.metrics ?? [];
  const nextMs = next.metrics ?? [];
  for (const m of nextMs) {
    const om = oldMs.find((x) => x.id === m.id);
    if (!om) continue;
    const op = metricPath(next.alias, om);
    const np = metricPath(next.alias, m);
    const oh = autoMetricHeader(om, old, hint(om.field));
    const nh = autoMetricHeader(m, next, hint(m.field));
    if (op !== np || oh !== nh) ops.rename(op, np, oh, nh);
  }
  for (const om of oldMs) {
    if (nextMs.some((x) => x.id === om.id)) continue;
    const p = metricPath(next.alias, om);
    ops.remove((x) => isSub(x, p));
  }
}

const fmtNum = (n: number, op: StatOp) => (op === 'avg' ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toLocaleString('en-US'));

/** Giá trị của một chỉ số trong bảng xem trước. */
function showStat(v: unknown, m: JoinMetric, hint?: string): string {
  if (v === null || v === undefined) return '(trống)';
  if (v && typeof v === 'object') {
    const e = Object.entries(v as Record<string, unknown>);
    return e.length ? e.slice(0, 6).map(([k, x]) => `${k} ${showStat(x, { ...m, splitBy: undefined }, hint)}`).join(' · ') + (e.length > 6 ? ' …' : '') : '(không có)';
  }
  if (typeof v === 'number') {
    if ((m.op === 'min' || m.op === 'max') && /date|time/i.test(hint ?? '') && v > 1e11) return new Date(v).toLocaleString('vi-VN');
    return fmtNum(v, m.op);
  }
  return String(v);
}

export default function StatsEditor({ j, patch, fields, disabled, vars, srcVar, check, columnPaths, ops, sourceReady }: {
  /** Phép nối đã điền nguồn thật (biến → kết nối / bảng của biến). */
  j: JoinDraft;
  /** Sửa phép nối (đã kèm đồng bộ bảng cột). */
  patch: (p: Partial<JoinDraft>) => void;
  fields: SuggestOption[];
  disabled?: boolean;
  vars: QueryVar[];
  srcVar?: QueryVar;
  check?: JoinCheck;
  columnPaths: string[];
  ops: StatColumnOps;
  /** Đã chọn xong nguồn (kết nối + bảng, hoặc biến). */
  sourceReady: boolean;
}) {
  const metrics = j.metrics ?? [];
  const hintOf = (field: string) => fields.find((t) => t.value === field.trim())?.hint;
  const [openCond, setOpenCond] = useState<Set<string>>(() => new Set());
  const [openSplit, setOpenSplit] = useState<Set<string>>(() => new Set());
  const [splitState, setSplitState] = useState<Record<string, { busy?: boolean; error?: string; note?: string }>>({});
  const toggle = (set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) =>
    set((cur) => { const n = new Set(cur); if (!n.delete(id)) n.add(id); return n; });

  const numberFields = fields.filter((f) => valTypeOfField(f.hint) === 'number');
  const timeFields = fields.filter((f) => /date|time/i.test(f.hint ?? '') || valTypeOfField(f.hint) === 'number');
  // ES: field text không đếm / nhóm được — chỉ gợi ý keyword / số / ngày / bool cho "khác nhau" và "tách theo".
  const groupFields = j.kind === 'es' ? fields.filter((f) => !/^text$/i.test(f.hint ?? '')) : fields;
  const fieldsFor = (op: StatOp) => (op === 'sum' || op === 'avg' ? numberFields : op === 'distinct' ? groupFields : fields);

  /** Sửa một chỉ số; tên tự đặt (chưa sửa tay) đi theo phép tính / field / điều kiện. */
  const patchMetric = (id: string, p: Partial<JoinMetric>) => {
    const list = metrics.map((m) => {
      if (m.id !== id) return m;
      const next = { ...m, ...p };
      if (p.name === undefined && m.name === autoMetricName(m, metrics)) next.name = autoMetricName(next, metrics);
      return next;
    });
    patch({ metrics: list });
  };
  const addMetric = () => {
    const m = newMetric(metrics);
    patch({ metrics: [...metrics, m] });
    ops.add(metricPath(j.alias, m), autoMetricHeader(m, j), metricFormat(m.op));
  };
  const removeMetric = (m: JoinMetric) => patch({ metrics: metrics.filter((x) => x.id !== m.id) });

  /** Tạo cột theo các giá trị của field tách (thay cột gộp). */
  const makeSplitColumns = async (m: JoinMetric) => {
    setSplitState((s) => ({ ...s, [m.id]: { busy: true } }));
    try {
      const found = await discoverSplitValues(j, m, vars);
      if (!found.length) { setSplitState((s) => ({ ...s, [m.id]: { error: 'không tìm thấy giá trị nào (nguồn không có dòng khớp điều kiện)' } })); return; }
      const values = found.map((x) => x.value);
      const base = metricPath(j.alias, m);
      const head = autoMetricHeader(m, j, hintOf(m.field));
      const fmt = metricFormat(m.op, hintOf(m.field));
      ops.remove((p) => p === base || p.startsWith(`${base}.`));
      for (const v of values) ops.add(metricPath(j.alias, m, v), `${head} – ${v}`, fmt);
      patchMetric(m.id, { splitValues: values });
      setSplitState((s) => ({ ...s, [m.id]: { note: `${values.length} cột${found.length >= SPLIT_MAX_VALUES ? ` (chỉ lấy ${SPLIT_MAX_VALUES} giá trị nhiều dòng nhất)` : ''}` } }));
    } catch (e) {
      setSplitState((s) => ({ ...s, [m.id]: { error: (e as Error).message } }));
    }
  };
  /** Bỏ tách: về lại một cột. */
  const clearSplit = (m: JoinMetric) => {
    const base = metricPath(j.alias, m);
    ops.remove((p) => p.startsWith(`${base}.`));
    patchMetric(m.id, { splitBy: undefined, splitValues: undefined });
    ops.add(base, autoMetricHeader({ ...m, splitBy: undefined }, j, hintOf(m.field)), metricFormat(m.op, hintOf(m.field)));
    setOpenSplit((cur) => { const n = new Set(cur); n.delete(m.id); return n; });
  };

  const preset = j.timePreset ?? 'all';
  const range = timeRange(j);
  const pipelineVar = srcVar?.kind === 'mongo' && srcVar.query.trim().startsWith('[');

  return (
    <div className="export-stats">
      <div className="xrow" style={{ alignItems: 'center' }}>
        <span className="xhint" style={{ flex: '0 0 auto' }}>⏱ Thời gian</span>
        <div style={{ flex: '1 1 170px', minWidth: 0 }}>
          <SuggestInput className="input mono" value={j.timeField ?? ''} options={timeFields} showWhenEmpty disabled={disabled || !sourceReady}
            placeholder="field thời gian (vd. created_at)"
            onChange={(v) => patch({ timeField: v })}
            onPick={(v) => {
              const h = hintOf(v);
              patch({ timeField: v, timeKind: valTypeOfField(h) === 'number' ? (/^int/i.test(h ?? '') ? 's' : 'ms') : 'date', ...(preset === 'all' ? { timePreset: 'thisMonth' } : {}) });
            }} />
        </div>
        <select className="input" style={{ flex: '0 0 160px' }} value={preset} disabled={disabled}
          title="Tính ra ngày cụ thể LÚC XUẤT (theo giờ máy) — cấu hình đã lưu dùng lại tháng sau vẫn đúng 'Tháng này'"
          onChange={(e) => patch({ timePreset: e.target.value as TimePreset })}>
          {TIME_PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        {preset === 'custom' && (
          <>
            <input className="input" type="date" style={{ flex: '0 0 150px' }} value={j.timeFrom ?? ''} disabled={disabled} title="Từ ngày (tính cả ngày này)"
              onChange={(e) => patch({ timeFrom: e.target.value || undefined })} />
            <span className="xhint">–</span>
            <input className="input" type="date" style={{ flex: '0 0 150px' }} value={j.timeTo ?? ''} disabled={disabled} title="Đến ngày (tính cả ngày này)"
              onChange={(e) => patch({ timeTo: e.target.value || undefined })} />
          </>
        )}
        {preset !== 'all' && (
          <select className="input" style={{ flex: '0 0 150px' }} value={j.timeKind ?? 'date'} disabled={disabled}
            title="Field thời gian lưu dạng gì ở nguồn — chọn sai thì không dòng nào lọt khoảng thời gian"
            onChange={(e) => patch({ timeKind: e.target.value as TimeKind })}>
            {TIME_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        )}
      </div>
      {range && (
        <span className="xhint">
          Lúc xuất tính từ <b>{range.from ? range.from.toLocaleString('vi-VN') : '…'}</b> đến trước <b>{range.to ? range.to.toLocaleString('vi-VN') : '…'}</b> (giờ máy).
        </span>
      )}

      {metrics.map((m, idx) => {
        const fh = hintOf(m.field);
        const path = metricPath(j.alias, m);
        const inFile = columnPaths.some((p) => isSub(p, path));
        const condOpen = openCond.has(m.id) || m.filters.length > 0;
        const splitOpen = openSplit.has(m.id) || !!m.splitBy;
        const ss = splitState[m.id];
        return (
          <div key={m.id} className="export-metric">
            <div className="xrow" style={{ alignItems: 'center' }}>
              <b className="export-metric-n">Σ{idx + 1}</b>
              <select className="input" style={{ flex: '0 0 190px' }} value={m.op} disabled={disabled}
                onChange={(e) => patchMetric(m.id, { op: e.target.value as StatOp })}>
                {STAT_OPS.map((o) => <option key={o.value} value={o.value}>{opLabel(o.value, fh)}</option>)}
              </select>
              {opNeedsField(m.op) ? (
                <div style={{ flex: '1 1 170px', minWidth: 0 }}>
                  <SuggestInput className="input mono" value={m.field} options={fieldsFor(m.op)} showWhenEmpty disabled={disabled || !sourceReady}
                    placeholder={m.op === 'sum' || m.op === 'avg' ? 'field số (vd. duration)' : 'field (vd. created_at)'}
                    onChange={(v) => patchMetric(m.id, { field: v })} />
                </div>
              ) : <span className="xhint" style={{ flex: '1 1 170px' }}>các dòng khớp khoá{j.filters?.length ? ' + điều kiện chung' : ''}{range ? ' trong khoảng thời gian' : ''}</span>}
              <span className="xhint" title="Tên dùng trong field code / hàm của cột">→</span>
              <label className="export-metric-name" title={`Field code của cột: ${path}\nDùng trong hàm: ~${j.alias}.$${m.name}`}>
                <code>~{j.alias}.$</code>
                <input className="input mono" value={m.name} disabled={disabled} size={Math.min(Math.max(m.name.length + 1, 6), 30)}
                  onChange={(e) => patchMetric(m.id, { name: e.target.value.trim() })} />
              </label>
              {inFile
                ? <span className="xok" title="Đã có cột trong bảng cột ở trên — đổi tên, định dạng, thứ tự ở đó">✓ có cột</span>
                : <button className="ghost sm" disabled={disabled} title="Thêm cột của chỉ số này vào bảng cột"
                  onClick={() => {
                    if (m.splitBy?.trim() && m.splitValues?.length) for (const v of m.splitValues) ops.add(metricPath(j.alias, m, v), `${autoMetricHeader(m, j, fh)} – ${v}`, metricFormat(m.op, fh));
                    else ops.add(path, autoMetricHeader(m, j, fh), metricFormat(m.op, fh));
                  }}>+ Đưa vào file</button>}
              <button className="chip-btn" title="Bỏ chỉ số này (và cột của nó)" disabled={disabled || metrics.length <= 1} onClick={() => removeMetric(m)}>✕</button>
            </div>
            <div className="xrow export-metric-more">
              {!condOpen && <button className="ghost sm" disabled={disabled || !sourceReady} onClick={() => { toggle(setOpenCond, m.id); patchMetric(m.id, { filters: [emptyFilter()] }); }}>+ chỉ tính khi…</button>}
              {!splitOpen && <button className="ghost sm" disabled={disabled || !sourceReady} title="Mỗi giá trị của một field thành một cột — vd. Số cuộc gọi theo trạng thái → success / failed / busy"
                onClick={() => toggle(setOpenSplit, m.id)}>⑂ tách theo giá trị</button>}
              {m.op === 'distinct' && j.kind === 'es' && <span className="xhint">≈ ES đếm giá trị khác nhau gần đúng (cardinality, sai số ~ vài %)</span>}
              {m.op === 'distinct' && j.kind !== 'es' && <span className="xhint">Dòng có nhiều khoá (field list): số giá trị khác nhau được cộng dồn theo từng khoá (≈).</span>}
              {m.op === 'avg' && <span className="xhint">Dòng có nhiều khoá: tính lại = tổng ÷ số giá trị của mọi khoá.</span>}
            </div>
            {condOpen && (
              <div className="export-metric-cond">
                <span className="xhint">Chỉ tính dòng thoả (AND, cộng thêm điều kiện chung):</span>
                <FilterList filters={m.filters} fields={fields} disabled={disabled} fieldDisabled={!sourceReady}
                  onChange={(filters) => { patchMetric(m.id, { filters }); if (!filters.length) setOpenCond((cur) => { const n = new Set(cur); n.delete(m.id); return n; }); }} />
                <button className="ghost sm" disabled={disabled} onClick={() => patchMetric(m.id, { filters: [...m.filters, emptyFilter()] })}>+ điều kiện</button>
              </div>
            )}
            {splitOpen && (
              <div className="xrow export-metric-cond" style={{ alignItems: 'center' }}>
                <span className="xhint">⑂ Tách theo giá trị của</span>
                <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                  <SuggestInput className="input mono" value={m.splitBy ?? ''} options={groupFields} showWhenEmpty disabled={disabled || !sourceReady}
                    placeholder="field (vd. status)" onChange={(v) => patchMetric(m.id, { splitBy: v, splitValues: undefined })} />
                </div>
                <button className="sm" disabled={disabled || !m.splitBy?.trim() || ss?.busy || !sourceReady}
                  title={`Hỏi nguồn các giá trị đang có (tối đa ${SPLIT_MAX_VALUES}, nhiều dòng nhất trước) rồi tạo mỗi giá trị một cột`}
                  onClick={() => void makeSplitColumns(m)}>{ss?.busy ? <span className="spinner" aria-hidden /> : null} Tạo cột theo giá trị</button>
                <button className="chip-btn" title="Bỏ tách — về một cột" disabled={disabled} onClick={() => clearSplit(m)}>✕</button>
                {ss?.error && <span className="xerr" style={{ flexBasis: '100%' }}>⚠ {ss.error}</span>}
                {!ss?.error && m.splitValues?.length ? (
                  <span className="xhint" style={{ flexBasis: '100%' }}>
                    Cột: {m.splitValues.slice(0, 12).map((v) => <code key={v} style={{ marginRight: 4 }}>{v}</code>)}{m.splitValues.length > 12 ? '…' : ''}
                    {ss?.note ? ` — ${ss.note}` : ''}. Giá trị mới xuất hiện sau này không tự thành cột — bấm lại để cập nhật.
                  </span>
                ) : m.splitBy?.trim() && !ss?.error ? <span className="xhint" style={{ flexBasis: '100%' }}>Bấm “Tạo cột theo giá trị” để thay cột gộp bằng mỗi giá trị một cột.</span> : null}
              </div>
            )}
          </div>
        );
      })}
      <div className="xrow">
        <button className="ghost sm" disabled={disabled} onClick={addMetric}
          title="Thêm một chỉ số nữa trên cùng nguồn + khoá — không phải khai lại kết nối / bảng. Mọi chỉ số của một nguồn tính chung một lần hỏi.">＋ Thêm chỉ số cùng nguồn</button>
        {pipelineVar && <span className="xhint">Biến Mongo dạng pipeline: chỉ tính trên ≤ 500 dòng mà pipeline trả về (tính phía máy này, không đẩy xuống database).</span>}
      </div>

      {check?.stats && check.stats.length > 0 && (
        <div className="export-stats-preview">
          <span className="xhint">Xem trước giá trị thật trên {check.stats.length} dòng đầu{check.loading ? ' (đang tính lại…)' : ''}:</span>
          <table className={`export-fill-table${check.loading ? ' stale' : ''}`}>
            <thead><tr><th>Dòng</th>{metrics.map((m) => <th key={m.id}>${m.name}</th>)}</tr></thead>
            <tbody>
              {check.stats.map((r, i) => (
                <tr key={i}>
                  <td className="in" title={r.label}>{r.label || '(trống)'}</td>
                  {metrics.map((m) => <td key={m.id} className="out">{m.name in r.values ? showStat(r.values[m.name], m, hintOf(m.field)) : '…'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
