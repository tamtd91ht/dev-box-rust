'use client';

// Ô nhập TÊN một field, có bảng gợi ý giống ô Filter của tab MongoDB (bảng chọn chung JsonSuggest):
//   · ô trống → cả danh sách field (kèm kiểu); gõ để lọc, field bắt đầu bằng chữ đang gõ lên đầu;
//   · ↑↓ chọn · Tab/Enter điền tên field (buildKeyMatches ở chế độ tên trần) · bấm chuột cũng được;
//   · chọn xong bảng ẩn tới khi gõ tiếp — Enter lần nữa gọi `onEnter` (vd. "⤵ Chèn" của khung @ Tab).
// Dùng ở: ô "Lấy field" của khung @ Tab (TabVarsButton), ô "Field mặc định" của hộp "𝑥 Biến" (QueryVarsModal).

import { useRef, useState } from 'react';
import JsonSuggest from './JsonSuggest';
import { buildKeyMatches, tokenAt, type Token } from '@/lib/mongoSuggest';
import type { FieldInfo } from '@/lib/mongo';

export default function FieldPickInput({ value, onChange, fields, onEnter, placeholder, className, autoFocus, disabled }: {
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
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // Vừa chọn gợi ý → ẩn bảng tới khi gõ tiếp, để Enter kế tiếp không chọn lại đúng mục đó.
  const [justPicked, setJustPicked] = useState(false);
  const token: Token | null = !focused || justPicked ? null
    : tokenAt(value, caret) ?? (value.trim() === '' ? { word: '', from: 0, to: value.length, quoted: false } : null);
  const matches = buildKeyMatches(fields, value, token, '');
  const track = (e: React.SyntheticEvent<HTMLInputElement>) => setCaret(e.currentTarget.selectionStart ?? 0);
  return (
    <span className="field-pick">
      <input ref={ref} className={className} autoFocus={autoFocus} disabled={disabled} value={value}
        placeholder={placeholder} spellCheck={false}
        onChange={(e) => { onChange(e.target.value); track(e); setJustPicked(false); }}
        onSelect={track} onClick={track}
        onFocus={(e) => { setFocused(true); setJustPicked(false); track(e); }}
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
        setCaret(at);
        requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(at, at); });
      }} />
    </span>
  );
}
