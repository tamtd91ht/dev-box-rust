'use client';

// Bảng khoá – giá trị cho params / headers / form / body dạng bảng. Cả hai ô đều nhận biến `{{…}}`.
// Luôn có một dòng trống ở cuối để gõ tiếp, không phải bấm "thêm dòng".

import type { HookKv } from '@/lib/webhookConfigs';
import type { SuggestOption } from '../../SuggestInput';
import VarInput from './VarInput';

export default function KvEditor({ rows, onChange, options, disabled, keyHint, valueHint }: {
  rows: HookKv[];
  onChange: (rows: HookKv[]) => void;
  options: SuggestOption[];
  disabled?: boolean;
  keyHint: string;
  valueHint: string;
}) {
  const blank = (r: HookKv) => !r.key && !r.value;
  const shown = rows.length && blank(rows[rows.length - 1]) ? rows : [...rows, { key: '', value: '' }];
  const set = (i: number, p: Partial<HookKv>) => onChange(shown.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <div className="wh-kv">
      {shown.map((r, i) => {
        const ghost = i === shown.length - 1 && blank(r);
        return (
          // Khoá theo vị trí: dòng chỉ thêm ở cuối, và ô đang gõ phải giữ focus khi dòng trống thành dòng thật.
          <div className={`wh-kv-row${r.on === false ? ' off' : ''}`} key={i}>
            <input type="checkbox" checked={r.on !== false} disabled={disabled || ghost} aria-label="Bật dòng này"
              title="Bỏ tick = tạm không gửi" style={ghost ? { visibility: 'hidden' } : undefined}
              onChange={(e) => set(i, { on: e.target.checked ? undefined : false })} />
            <VarInput value={r.key} onChange={(key) => set(i, { key })} options={options} disabled={disabled} placeholder={keyHint} />
            <VarInput value={r.value} onChange={(value) => set(i, { value })} options={options} disabled={disabled} placeholder={valueHint} />
            <button className="chip-btn" title="Xoá dòng" disabled={disabled} style={ghost ? { visibility: 'hidden' } : undefined}
              onClick={() => onChange(shown.filter((_, k) => k !== i))}>✕</button>
          </div>
        );
      })}
    </div>
  );
}
