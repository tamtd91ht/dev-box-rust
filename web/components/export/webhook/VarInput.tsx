'use client';

// Ô nhập có biến `{{…}}`: gõ `{{` là hiện danh sách field / biến hệ thống, gõ `|` trong thẻ là hiện bộ lọc.
// Ô đang được focus gần nhất đăng ký vào VarTargetContext → bấm một biến ở bảng bên phải thì chèn đúng vào đó.

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FILTERS, SPECIALS } from '@/lib/webhookTemplate';
import { rankOptions, type SuggestOption } from '../../SuggestInput';

/** Ô nhận biến khi bấm ở bảng biến. */
export interface VarTarget { insert: (text: string) => void }
export const VarTargetContext = createContext<{ current: VarTarget | null }>({ current: null });

/** Thẻ `{{` đang mở ngay trước con trỏ → đoạn đang gõ (từ sau `{{` hoặc sau `|` cuối). */
export function openTag(text: string, caret: number): { from: number; q: string; filter: boolean } | null {
  const open = text.lastIndexOf('{{', caret - 1);
  if (open < 0 || open + 2 > caret) return null;
  const inner = text.slice(open + 2, caret);
  if (inner.includes('}}') || inner.includes('\n') || inner.trimStart().startsWith('=')) return null;
  const pipe = inner.lastIndexOf('|');
  const seg = inner.slice(pipe + 1);
  const lead = seg.length - seg.trimStart().length;
  return { from: open + 2 + pipe + 1 + lead, q: seg.trim(), filter: pipe >= 0 };
}

export default function VarInput({ value, onChange, options, multiline, rows, placeholder, disabled, className, bad, onPaste, label }: {
  value: string;
  onChange: (v: string) => void;
  /** Field code gợi ý (gồm "~alias.field"). */
  options: SuggestOption[];
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  bad?: boolean;
  onPaste?: (e: React.ClipboardEvent) => void;
  label?: string;
}) {
  const el = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const target = useContext(VarTargetContext);
  const [caret, setCaret] = useState<number | null>(null); // null = không focus
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState('');
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  const live = useRef({ value, onChange });
  live.current = { value, onChange };

  const tag = caret === null || disabled ? null : openTag(value, caret);
  const key = tag ? `${tag.from}:${tag.q}` : '';
  const matches = useMemo(() => {
    if (!tag || dismissed === key) return [];
    return rankOptions(tag.filter ? FILTERS : [...options, ...SPECIALS], tag.q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dismissed, options]);
  useEffect(() => setActive(0), [key]);
  const shown = matches.length > 0;

  const put = (text: string, at: number) => {
    live.current.onChange(text);
    requestAnimationFrame(() => {
      el.current?.focus();
      el.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  };
  const pick = (o: SuggestOption) => {
    if (!tag || caret === null) return;
    const rest = value.slice(caret);
    const closed = /^[^{}\n]*\}\}/.test(rest);
    const head = value.slice(0, tag.from) + o.value;
    setDismissed(`${tag.from}:${o.value}`);
    put(head + (closed ? '' : '}}') + rest, head.length + (closed ? 0 : 2));
  };

  // Giữ một đối tượng cố định cho ô này để tháo đăng ký đúng khi ô bị gỡ.
  const self = useRef<VarTarget>({
    insert: (text) => {
      const v = live.current.value;
      const from = el.current?.selectionStart ?? v.length;
      const to = el.current?.selectionEnd ?? from;
      put(v.slice(0, from) + text + v.slice(to), from + text.length);
    },
  });
  useEffect(() => {
    const me = self.current;
    return () => { if (target.current === me) target.current = null; };
  }, [target]);

  useLayoutEffect(() => {
    if (!shown) { setPos(null); return; }
    const place = () => {
      const r = el.current?.getBoundingClientRect();
      if (!r) return;
      let top = r.bottom;
      if (multiline && el.current) {
        const lh = parseFloat(getComputedStyle(el.current).lineHeight) || 18;
        const line = value.slice(0, caret ?? 0).split('\n').length;
        top = Math.min(r.bottom, r.top + 8 + line * lh - el.current.scrollTop);
      }
      const below = window.innerHeight - top;
      const up = below < 200 && top > below;
      setPos({
        position: 'fixed', zIndex: 1000, left: r.left, minWidth: Math.min(320, r.width), maxWidth: 460, marginTop: 0,
        ...(up ? { top: 'auto', bottom: window.innerHeight - top + 24, maxHeight: Math.min(260, top - 32) } : { top: top + 2, maxHeight: Math.min(260, below - 8) }),
      });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [shown, value, caret, multiline]);

  const props = {
    ref: el,
    className: `input mono${bad ? ' bad' : ''}${className ? ` ${className}` : ''}`,
    value, disabled, placeholder, spellCheck: false, autoComplete: 'off', 'aria-label': label ?? placeholder,
    onChange: (e: React.ChangeEvent<HTMLInputElement & HTMLTextAreaElement>) => { setDismissed(''); onChange(e.target.value); setCaret(e.target.selectionStart); },
    onFocus: (e: React.FocusEvent<HTMLInputElement & HTMLTextAreaElement>) => { target.current = self.current; setCaret(e.target.selectionStart); },
    onBlur: () => setCaret(null),
    onSelect: (e: React.SyntheticEvent<HTMLInputElement & HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart),
    onPaste,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (!shown) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % matches.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + matches.length) % matches.length); }
      else if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); pick(matches[active] ?? matches[0]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDismissed(key); }
    },
  };

  return (
    <div className="wh-var">
      {multiline ? <textarea {...props} rows={rows ?? 10} /> : <input {...props} />}
      {shown && pos && createPortal(
        <div className="json-suggest" role="listbox" style={pos}>
          {matches.map((m, i) => (
            <button key={m.value} type="button" role="option" aria-selected={i === active}
              className={`json-suggest-item${i === active ? ' active' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(m); }} onMouseEnter={() => setActive(i)}>
              <span className="json-suggest-path">{m.value}</span>
              {m.hint && <span className="json-suggest-type">{m.hint}</span>}
            </button>
          ))}
          <span className="json-suggest-hint">↑↓ chọn · Tab/Enter điền · gõ | để định dạng</span>
        </div>,
        document.body,
      )}
    </div>
  );
}
