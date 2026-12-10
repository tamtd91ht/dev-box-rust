'use client';

// Danh sách điều kiện lọc (field · toán tử · giá trị · kiểu), gộp bằng AND. Dùng cho "Lọc bớt dữ liệu bên nối" và
// cho điều kiện riêng của từng chỉ số "Σ Thống kê" (lib/exportStats).

import {
  JOIN_OPS, JOIN_VAL_TYPES, filterNeedsValue, filterValue, isBoolSelect, valTypeOfField,
  type JoinFilter, type JoinOp, type JoinValType,
} from '@/lib/exportJoin';
import SuggestInput, { type SuggestOption } from '../SuggestInput';

export const emptyFilter = (): JoinFilter => ({ field: '', op: 'eq', value: '', type: 'text' });

export default function FilterList({ filters, onChange, fields, disabled, fieldDisabled }: {
  filters: JoinFilter[];
  onChange: (filters: JoinFilter[]) => void;
  /** Gợi ý field (kèm kiểu trong `hint` để tự chọn kiểu giá trị). */
  fields: SuggestOption[];
  disabled?: boolean;
  /** Chưa chọn nguồn — chưa gõ field được. */
  fieldDisabled?: boolean;
}) {
  const hintOf = (field: string) => fields.find((t) => t.value === field)?.hint;
  const setFilter = (i: number, p: Partial<JoinFilter>) => onChange(filters.map((f, k) => (k === i ? { ...f, ...p } : f)));
  return (
    <>
      {filters.map((f, i) => (
        <div className="xrow" key={i}>
          <div style={{ flex: '1 1 160px', minWidth: 0 }}>
            <SuggestInput className="input mono" value={f.field} options={fields} showWhenEmpty disabled={disabled || fieldDisabled}
              placeholder="field (vd. is_deleted)" onChange={(v) => setFilter(i, { field: v })}
              onPick={(v) => {
                // Field kiểu true/false: đặt luôn giá trị 'true' (đúng như ô chọn sẽ hiện) thay vì để trống.
                const type = valTypeOfField(hintOf(v));
                setFilter(i, { field: v, type, ...(type === 'boolean' && f.value !== 'true' && f.value !== 'false' ? { value: 'true' } : {}) });
              }} />
          </div>
          <select className="input" style={{ flex: '0 0 190px' }} value={f.op} disabled={disabled}
            onChange={(e) => setFilter(i, { op: e.target.value as JoinOp })}>
            {JOIN_OPS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {filterNeedsValue(f.op) && (
            isBoolSelect(f) ? (
              <select className="input" style={{ flex: '1 1 120px' }} value={filterValue(f)} disabled={disabled}
                onChange={(e) => setFilter(i, { value: e.target.value })}>
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : (
              <input className="input mono" style={{ flex: '1 1 120px' }} value={f.value} disabled={disabled}
                placeholder={f.op === 'in' || f.op === 'nin' ? 'giá trị 1, giá trị 2, …' : 'giá trị'}
                onChange={(e) => setFilter(i, { value: e.target.value })} />
            )
          )}
          {filterNeedsValue(f.op) && (
            <select className="input" style={{ flex: '0 0 90px' }} value={f.type} disabled={disabled}
              onChange={(e) => {
                const type = e.target.value as JoinValType;
                setFilter(i, { type, ...(type === 'boolean' && f.value !== 'true' && f.value !== 'false' ? { value: 'true' } : {}) });
              }}>
              {JOIN_VAL_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          )}
          <button className="chip-btn" title="Bỏ điều kiện" disabled={disabled} onClick={() => onChange(filters.filter((_, k) => k !== i))}>✕</button>
        </div>
      ))}
    </>
  );
}
