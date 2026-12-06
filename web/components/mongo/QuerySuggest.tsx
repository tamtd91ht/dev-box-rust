'use client';

// Gợi ý cho ô query Mongo có dùng BIẾN TRUY VẤN (lib/esQueryVars).
//
// Con trỏ đang nằm trong một placeholder gõ dở (`{{q`, `{{q1.tenant_id |`) → gợi ý tên biến / hàm xử lý;
// còn lại → gợi ý field + toán tử như cũ (FieldSuggest). Hai bảng không bao giờ hiện cùng lúc: trong placeholder
// thì tên field của collection đang query là gợi ý sai chỗ.
// Dùng chung cho ô Filter / Pipeline của tab MongoDB và ô filter của biến Mongo trong hộp "𝑥 Biến".

import { useMemo, type RefObject } from 'react';
import { caretPopupPos } from '@/lib/caretCoords';
import type { FieldInfo } from '@/lib/mongo';
import type { Match } from '@/lib/mongoSuggest';
import { varSuggestAt } from '@/lib/esQueryVars';
import JsonSuggest, { type JsonSuggestPick } from '../JsonSuggest';
import FieldSuggest from './FieldSuggest';

export interface QuerySuggestProps {
  fields: FieldInfo[];
  /** Biến gợi ý khi gõ `{{`. */
  vars: { name: string; detail: string }[];
  value: string;
  caret: number;
  onPick: (r: JsonSuggestPick) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

export default function QuerySuggest({ fields, vars, value, caret, onPick, textareaRef }: QuerySuggestProps) {
  const vs = useMemo(() => varSuggestAt(value, caret, vars, 'mongo'), [value, caret, vars]);
  if (!vs) return <FieldSuggest fields={fields} value={value} caret={caret} onPick={onPick} textareaRef={textareaRef} />;

  const matches: Match[] = vs.items.map((it) => ({
    label: it.label, hint: it.hint, insert: it.insert, caretOffset: it.insert.length, selectLen: 0,
    preview: it.label, from: vs.from, to: vs.to,
  }));
  // `word` mang tiền tố loại gợi ý để Esc chỉ tắt đúng bảng đang mở (ngay sau `|` chữ đang gõ còn rỗng).
  const token = { word: `${vs.kind}:${vs.word}`, from: vs.from, to: vs.to, quoted: false };
  const ta = textareaRef.current;
  return <JsonSuggest matches={matches} token={token} onPick={onPick}
    pos={matches.length && ta ? caretPopupPos(ta, caret, 360) : null} />;
}
