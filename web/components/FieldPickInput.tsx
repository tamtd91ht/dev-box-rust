'use client';

// Ô nhập TÊN một field, có bảng gợi ý giống ô Filter của tab MongoDB (bảng chọn chung JsonSuggest):
//   · ô trống → cả danh sách field (kèm kiểu); gõ để lọc, field bắt đầu bằng chữ đang gõ lên đầu;
//   · ↑↓ chọn · Tab/Enter điền tên field (buildKeyMatches ở chế độ tên trần) · bấm chuột cũng được;
//   · chọn xong bảng ẩn tới khi gõ tiếp — Enter lần nữa gọi `onEnter` (vd. "⤵ Chèn" của khung @ Tab).
// Dùng ở: ô "Lấy field" của khung @ Tab (TabVarsButton), ô "Field mặc định" của hộp "𝑥 Biến" (QueryVarsModal),
// ô field của khoá sắp xếp + ô "thêm field" của Tìm nhanh ES (es/QuickFindView).

import { useRef, useState } from 'react';
import JsonSuggest from './JsonSuggest';
import { buildKeyMatches, type Token } from '@/lib/mongoSuggest';
import type { FieldInfo } from '@/lib/mongo';

export default function FieldPickInput({ value, onChange, fields, onEnter, placeholder, className, autoFocus, disabled, style }: {
  value: string;
  onChange: (v: string) => void;
  /** Field gợi ý — `type` hiện ở cột phải (Mongo: kiểu BSON · ES: kiểu mapping · PG: kiểu cột · aggs: mô tả). */
  fields: FieldInfo[];
  /** Enter khi bảng gợi ý đang ẩn. Vắng = Enter không làm gì. */
  onEnter?: () => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Style của khung bọc (vd. bề rộng trong một hàng flex). */
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  // Vừa chọn gợi ý → ẩn bảng tới khi gõ tiếp, để Enter kế tiếp không chọn lại đúng mục đó.
  const [justPicked, setJustPicked] = useState(false);
  // Ô chỉ chứa ĐÚNG MỘT tên field → cả ô là chữ đang lọc, chọn là thay cả ô. Không dùng tokenAt: nó dừng ở ký tự
  // lạ nên field ES như `@timestamp` / `user-agent` sẽ bị chèn chồng (`@@timestamp`).
  const token: Token | null = !focused || justPicked ? null
    : { word: value.trim(), from: 0, to: value.length, quoted: false };
  const all = buildKeyMatches(fields, value, token, '');
  // Đã gõ đúng tên field duy nhất còn khớp → bảng chẳng còn gì để chọn, ẩn đi để Enter đi thẳng tới `onEnter`.
  const matches = all.length === 1 && all[0].label === value.trim() ? [] : all;
  return (
    <span className="field-pick" style={style}>
      <input ref={ref} className={className} autoFocus={autoFocus} disabled={disabled} value={value}
        placeholder={placeholder} spellCheck={false}
        onChange={(e) => { onChange(e.target.value); setJustPicked(false); }}
        onFocus={() => { setFocused(true); setJustPicked(false); }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          // Bảng gợi ý đang mở thì nó bắt Enter / Tab ở capture phase (preventDefault) — đừng xử lý chồng lên.
          if (e.key === 'Enter' && !e.defaultPrevented && onEnter) { e.preventDefault(); onEnter(); }
        }} />
      <JsonSuggest matches={matches} token={token} onPick={(r) => {
        const next = value.slice(0, r.from) + r.text + value.slice(r.to);
        const at = r.from + r.text.length;
        onChange(next);
        setJustPicked(true);
        requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(at, at); });
      }} />
    </span>
  );
}
