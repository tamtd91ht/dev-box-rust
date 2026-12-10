'use client';

// Ô một dòng Projection / Sort của tab MongoDB: trợ lý gõ JSON bản một dòng (lib/jsonEdit `typeKeyInline`) +
// gợi ý field (lib/mongoSuggest `buildKeyMatches`, bảng chọn dùng chung JsonSuggest).
//   · ô trống gõ `{` → `{"|": 1}` (projection) / `{"|": -1}` (sort); `"` `[` tự đóng, nhảy qua dấu đóng…
//   · gõ vài chữ → gợi ý field của collection; chọn là ra `"field": 1` (value bôi đen sẵn để gõ đè), hoặc chỉ đổi
//     tên key nếu đã có `: value`. Ô dạng danh sách `name, phone` thì chèn tên trần.
// Ô nằm trong `.mongo-field` (position: relative) nên bảng gợi ý nổi ngay dưới ô.

import { useRef, useState } from 'react';
import type { FieldInfo } from '@/lib/mongo';
import { buildKeyMatches, tokenAt } from '@/lib/mongoSuggest';
import { typeKeyInline } from '@/lib/jsonEdit';
import JsonSuggest, { type JsonSuggestPick } from '../JsonSuggest';

export default function KeySuggestInput({ value, onChange, fields, valueTpl, placeholder, title }: {
  value: string;
  onChange: (v: string) => void;
  /** Field sample của collection đang xem. */
  fields: FieldInfo[];
  /** Khuôn value khi chèn field / bung `{`: `1` (projection) · `-1` (sort). */
  valueTpl: string;
  placeholder?: string;
  title?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const token = focused ? tokenAt(value, caret) : null;
  const matches = buildKeyMatches(fields, value, token, valueTpl);

  /** Ghi text mới rồi đặt lại con trỏ (sau khi React vẽ lại ô). */
  const apply = (text: string, at: number, selLen = 0) => {
    onChange(text);
    setCaret(at);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(at, at + selLen);
    });
  };
  const pick = (r: JsonSuggestPick) =>
    apply(value.slice(0, r.from) + r.text + value.slice(r.to), r.from + (r.caretOffset ?? r.text.length), r.selectLen ?? 0);
  const track = (e: React.SyntheticEvent<HTMLInputElement>) => setCaret(e.currentTarget.selectionStart ?? 0);

  return (
    <>
      <input ref={ref} className="input mono" value={value} spellCheck={false} placeholder={placeholder} title={title}
        onChange={(e) => { onChange(e.target.value); track(e); }}
        onSelect={track} onClick={track}
        onFocus={(e) => { setFocused(true); track(e); }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          // Bảng gợi ý đang mở thì nó bắt ↑↓ / Tab / Enter ở capture phase và preventDefault.
          if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
          const el = e.currentTarget;
          const r = typeKeyInline(e.key, value, el.selectionStart ?? value.length, el.selectionEnd ?? value.length, valueTpl);
          if (!r) return;
          e.preventDefault();
          apply(r.text, r.caret);
        }} />
      {focused && <JsonSuggest matches={matches} token={token} onPick={pick} />}
    </>
  );
}
