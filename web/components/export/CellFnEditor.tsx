'use client';

// Ô viết HÀM của cột xuất Excel — Monaco (tô màu kiểu Java) + gợi ý theo ngữ cảnh:
//   · gõ chữ            → field của dòng (tên trần), `~tên_ngắn` của các phép nối, hàm tiện ích, mẫu if / return
//   · gõ `~`            → danh sách phép nối (bảng / tab / biến) đang khai
//   · gõ `~b.`          → field của phép nối `b`
//   · gõ `x.`           → field con (profile.phone) + phương thức kiểu Java (equals, isBlank, substring…)
//   · gõ `StringUtils.` → hàm của lớp tiện ích (cũng Objects / Integer / Long / Double / String / Math)
//   · gõ tên hàm trần (`ceil`, `parseInt`, `format`…) → hàm tĩnh Java tương ứng, đúng tên gốc (`Math.ceil`, `Integer.parseInt`)
// Nhãn gợi ý luôn là TÊN GỐC của Java, dòng phụ là chữ ký Java; giải thích tiếng Việt chỉ nằm ở phần mô tả.
// Và GẠCH CHÂN field không có trong dữ liệu mẫu / phép nối chưa khai — gõ sai là thấy ngay.
//
// Provider đăng ký MỘT lần cho language 'java', chỉ chạy với model có trong `metaByModel` (không lây sang editor
// Java khác của app, vd. tab Code).

import '@/lib/monacoSetup';
import Editor, { type Monaco } from '@monaco-editor/react';
import type { editor as MonacoEditorNs, Position as MonacoPosition, IRange } from 'monaco-editor';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { defineEsThemes, useEsTheme, ES_MONO } from '../es/esMonaco';
import { isIndexAccess, translateFn, unknownColRefs } from '@/lib/cellFnCore';

export interface FnJoinMeta { alias: string; label: string; fields: string[] }
export interface CellFnMeta {
  /** Field của dòng đang xuất (đường dẫn đầy đủ, vd. "profile.phone"), kèm gợi ý kiểu. */
  fields: Array<{ path: string; hint?: string }>;
  joins: FnJoinMeta[];
  /** Có biến `v` (cột thường) không — cột tính toán thì không. */
  hasV: boolean;
  /** Cột KHÁC của file — tham chiếu bằng [Tên cột]. */
  columns?: Array<{ name: string; hint?: string }>;
}

export interface CellFnEditorHandle { insert: (text: string) => void; focus: () => void }

const metaByModel = new WeakMap<MonacoEditorNs.ITextModel, CellFnMeta>();
const wired = new WeakSet<object>();
let seq = 0;

/** Phương thức của String (Java): [tên, mã chèn, chữ ký Java, giải thích]. Chỉ liệt kê thứ bộ chạy hàm chạy được. */
const JAVA_METHODS: Array<[string, string, string, string]> = [
  ['equals', 'equals(${1:"x"})', 'boolean equals(Object o)', 'so sánh bằng (null-safe nếu viết "x".equals(field))'],
  ['equalsIgnoreCase', 'equalsIgnoreCase(${1:"x"})', 'boolean equalsIgnoreCase(String s)', 'so sánh không phân biệt hoa thường'],
  ['isEmpty', 'isEmpty()', 'boolean isEmpty()', 'chuỗi rỗng?'],
  ['isBlank', 'isBlank()', 'boolean isBlank()', 'rỗng hoặc toàn dấu cách?'],
  ['contains', 'contains(${1:"x"})', 'boolean contains(CharSequence s)', 'có chứa chuỗi con?'],
  ['startsWith', 'startsWith(${1:"x"})', 'boolean startsWith(String prefix)', 'bắt đầu bằng'],
  ['endsWith', 'endsWith(${1:"x"})', 'boolean endsWith(String suffix)', 'kết thúc bằng'],
  ['matches', 'matches(${1:"[0-9]+"})', 'boolean matches(String regex)', 'CẢ chuỗi khớp regex?'],
  ['length', 'length()', 'int length()', 'độ dài chuỗi'],
  ['charAt', 'charAt(${1:0})', 'char charAt(int index)', 'ký tự ở vị trí index'],
  ['substring', 'substring(${1:0}, ${2:3})', 'String substring(int beginIndex, int endIndex)', 'cắt chuỗi [từ, đến)'],
  ['indexOf', 'indexOf(${1:"x"})', 'int indexOf(String str)', 'vị trí đầu tiên, -1 nếu không có'],
  ['lastIndexOf', 'lastIndexOf(${1:"x"})', 'int lastIndexOf(String str)', 'vị trí cuối cùng, -1 nếu không có'],
  ['trim', 'trim()', 'String trim()', 'bỏ khoảng trắng hai đầu'],
  ['strip', 'strip()', 'String strip()', 'bỏ khoảng trắng hai đầu'],
  ['toUpperCase', 'toUpperCase()', 'String toUpperCase()', 'VIẾT HOA'],
  ['toLowerCase', 'toLowerCase()', 'String toLowerCase()', 'viết thường'],
  ['replace', 'replace(${1:"a"}, ${2:"b"})', 'String replace(CharSequence target, CharSequence replacement)', 'thay MỌI chỗ "a" bằng "b"'],
  ['replaceFirst', 'replaceFirst(${1:"regex"}, ${2:"b"})', 'String replaceFirst(String regex, String replacement)', 'thay chỗ ĐẦU TIÊN khớp regex'],
  ['concat', 'concat(${1:"x"})', 'String concat(String str)', 'nối thêm chuỗi'],
  ['repeat', 'repeat(${1:2})', 'String repeat(int count)', 'lặp lại chuỗi n lần'],
  ['split', 'split(${1:","})', 'String[] split(String regex)', 'tách thành mảng'],
  ['compareTo', 'compareTo(${1:"x"})', 'int compareTo(String other)', 'so thứ tự: âm / 0 / dương'],
  ['compareToIgnoreCase', 'compareToIgnoreCase(${1:"x"})', 'int compareToIgnoreCase(String other)', 'so thứ tự, không phân biệt hoa thường'],
];

/** Hàm tĩnh theo lớp (Java): [tên, mã chèn, chữ ký Java, giải thích]. */
const STATIC: Record<string, Array<[string, string, string, string]>> = {
  Math: [
    ['ceil', 'ceil(${1:x})', 'double Math.ceil(double a)', 'làm tròn LÊN: 2.1 → 3'],
    ['floor', 'floor(${1:x})', 'double Math.floor(double a)', 'làm tròn XUỐNG: 2.9 → 2'],
    ['round', 'round(${1:x})', 'long Math.round(double a)', 'làm tròn gần nhất: 2.5 → 3, 2.4 → 2'],
    ['abs', 'abs(${1:x})', 'double Math.abs(double a)', 'trị tuyệt đối: -5 → 5'],
    ['max', 'max(${1:a}, ${2:b})', 'double Math.max(double a, double b)', 'số lớn hơn'],
    ['min', 'min(${1:a}, ${2:b})', 'double Math.min(double a, double b)', 'số nhỏ hơn'],
    ['pow', 'pow(${1:x}, ${2:2})', 'double Math.pow(double a, double b)', 'luỹ thừa: pow(2, 3) → 8'],
    ['sqrt', 'sqrt(${1:x})', 'double Math.sqrt(double a)', 'căn bậc hai'],
    ['floorDiv', 'floorDiv(${1:a}, ${2:b})', 'long Math.floorDiv(long x, long y)', 'chia lấy phần nguyên: floorDiv(125, 60) → 2'],
    ['floorMod', 'floorMod(${1:a}, ${2:b})', 'long Math.floorMod(long x, long y)', 'chia lấy dư: floorMod(125, 60) → 5'],
    ['signum', 'signum(${1:x})', 'double Math.signum(double d)', 'dấu của số: -1 / 0 / 1'],
    ['random', 'random()', 'double Math.random()', 'số ngẫu nhiên trong [0, 1)'],
  ],
  String: [
    ['valueOf', 'valueOf(${1:x})', 'String String.valueOf(Object obj)', 'đổi sang chuỗi (null → "null")'],
    ['format', 'format("${1:%.2f}", ${2:x})', 'String String.format(String format, Object... args)', '%s %d %f, vd. "%.2f" → 3.14, "%05d" → 00042, "%,d" → 1,234,567'],
    ['join', 'join(${1:", "}, ${2:list})', 'String String.join(CharSequence delimiter, ...)', 'nối mảng'],
  ],
  Integer: [
    ['parseInt', 'parseInt(${1:s})', 'int Integer.parseInt(String s)', 'chuỗi → số nguyên'],
    ['valueOf', 'valueOf(${1:s})', 'Integer Integer.valueOf(String s)', 'chuỗi → số nguyên'],
    ['toString', 'toString(${1:n})', 'String Integer.toString(int i)', 'số → chuỗi'],
  ],
  Long: [
    ['parseLong', 'parseLong(${1:s})', 'long Long.parseLong(String s)', 'chuỗi → số nguyên'],
    ['valueOf', 'valueOf(${1:s})', 'Long Long.valueOf(String s)', 'chuỗi → số nguyên'],
    ['toString', 'toString(${1:n})', 'String Long.toString(long l)', 'số → chuỗi'],
  ],
  Double: [
    ['parseDouble', 'parseDouble(${1:s})', 'double Double.parseDouble(String s)', 'chuỗi → số thực'],
    ['valueOf', 'valueOf(${1:s})', 'Double Double.valueOf(String s)', 'chuỗi → số thực'],
    ['toString', 'toString(${1:d})', 'String Double.toString(double d)', 'số → chuỗi'],
    ['isNaN', 'isNaN(${1:d})', 'boolean Double.isNaN(double v)', 'không phải số?'],
  ],
  Boolean: [
    ['parseBoolean', 'parseBoolean(${1:s})', 'boolean Boolean.parseBoolean(String s)', '"true" (không phân biệt hoa thường) → true, còn lại false'],
  ],
  Objects: [
    ['equals', 'equals(${1:a}, ${2:b})', 'boolean Objects.equals(Object a, Object b)', 'so sánh null-safe'],
    ['isNull', 'isNull(${1:x})', 'boolean Objects.isNull(Object obj)', 'x == null'],
    ['nonNull', 'nonNull(${1:x})', 'boolean Objects.nonNull(Object obj)', 'x != null'],
    ['toString', 'toString(${1:x}, ${2:"-"})', 'String Objects.toString(Object o, String nullDefault)', 'null → giá trị mặc định'],
    ['requireNonNullElse', 'requireNonNullElse(${1:x}, ${2:y})', 'T Objects.requireNonNullElse(T obj, T defaultObj)', 'x null thì lấy y'],
  ],
  StringUtils: [
    ['isBlank', 'isBlank(${1:x})', 'boolean StringUtils.isBlank(CharSequence cs)', 'null / rỗng / toàn dấu cách'],
    ['isNotBlank', 'isNotBlank(${1:x})', 'boolean StringUtils.isNotBlank(CharSequence cs)', 'có chữ'],
    ['isEmpty', 'isEmpty(${1:x})', 'boolean StringUtils.isEmpty(CharSequence cs)', 'null hoặc ""'],
    ['isNotEmpty', 'isNotEmpty(${1:x})', 'boolean StringUtils.isNotEmpty(CharSequence cs)', 'khác null và ""'],
    ['defaultIfBlank', 'defaultIfBlank(${1:x}, ${2:"-"})', 'T StringUtils.defaultIfBlank(T str, T defaultStr)', 'trống thì lấy giá trị mặc định'],
    ['defaultString', 'defaultString(${1:x})', 'String StringUtils.defaultString(String str)', 'null → ""'],
  ],
};

/** Mọi hàm tĩnh ở trên, gợi ý ngay khi gõ TÊN HÀM trần (`ceil` → `Math.ceil`): nhãn là tên gốc đầy đủ của Java. */
const STATIC_FLAT = Object.entries(STATIC).flatMap(([cls, list]) => list.map(([name, ins, sig, doc]) => ({ cls, name, ins: `${cls}.${ins}`, sig, doc })));

const HELPERS: Array<[string, string, string]> = [
  ['first', 'first(${1:a}, ${2:b})', 'giá trị đầu tiên không rỗng'],
  ['str', 'str(${1:x})', 'chuỗi an toàn — null → ""'],
  ['num', 'num(${1:x})', 'số hoặc null ("1,234" → 1234)'],
  ['date', 'date(${1:x}, "${2:dd/MM/yyyy HH:mm}", "${3:Asia/Ho_Chi_Minh}")', 'epoch / ISO → ngày theo pattern'],
  ['money', 'money(${1:x})', 'số kiểu VN 1.234.567,5'],
  ['pad', 'pad(${1:x}, ${2:6})', 'đệm số 0 bên trái'],
  ['join', 'join(${1:list}, "${2:, }")', 'nối mảng'],
  ['empty', 'empty(${1:x})', 'rỗng? (null / "" / mảng rỗng)'],
  ['get', 'get(row, "${1:field-la}")', 'field tên lạ (có dấu cách, gạch ngang)'],
];

function ensureSetup(monaco: Monaco) {
  defineEsThemes(monaco);
  if (wired.has(monaco)) return;
  wired.add(monaco);
  const K = monaco.languages.CompletionItemKind;
  const SNIP = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  const RETRIGGER = { id: 'editor.action.triggerSuggest', title: 'gợi ý tiếp' };

  monaco.languages.registerCompletionItemProvider('java', {
    triggerCharacters: ['.', '~', '['],
    provideCompletionItems(model: MonacoEditorNs.ITextModel, position: MonacoPosition) {
      const meta = metaByModel.get(model);
      if (!meta) return { suggestions: [] };
      const line = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
      // Đang trong chuỗi "…" (số nháy kép lẻ) → chỉ gợi ý ~b.field (viết được trong chuỗi), còn lại im.
      const inString = ((line.match(/(?<!\\)"/g) ?? []).length % 2) === 1;
      const word = model.getWordUntilPosition(position);
      const range: IRange = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };

      // [Tên cột → cột khác của file (không phải x[0] — lấy phần tử mảng)
      const cm = /\[([^[\]"\n]*)$/.exec(line);
      if (cm && !inString && meta.columns?.length && !isIndexAccess(line.slice(0, cm.index))) {
        const typed = cm[1];
        const r = { ...range, startColumn: position.column - typed.length };
        const after = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: position.column, endLineNumber: position.lineNumber, endColumn: position.column + 1 });
        return {
          suggestions: meta.columns.map((c, k) => ({
            label: `[${c.name}]`, filterText: c.name, kind: K.Reference, insertText: after === ']' ? c.name : `${c.name}]`, range: r,
            detail: c.hint ? `cột khác · ${c.hint}` : 'cột khác của file', sortText: String(k).padStart(3, '0'),
            documentation: 'Giá trị của cột này trên CÙNG dòng (trước định dạng / thêm trái phải).',
          })),
        };
      }
      // ~b.field
      const jm = /~([\w$]*)\.((?:[\w$]+\.)*)[\w$]*$/.exec(line);
      if (jm) {
        const j = meta.joins.find((x) => x.alias === jm[1]);
        if (!j) return { suggestions: [] };
        const pre = jm[2];
        const seen = new Set<string>();
        const suggestions = j.fields.filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length).split('.')[0]).filter((f) => f && !seen.has(f) && seen.add(f))
          .map((f) => ({ label: f, kind: K.Field, insertText: f, range, detail: `~${j.alias} · ${j.label}`, sortText: `0${f}` }));
        return { suggestions };
      }
      // ~ → các phép nối
      if (/~[\w$]*$/.test(line)) {
        const r = { ...range, startColumn: position.column - (/~([\w$]*)$/.exec(line)![1].length) };
        return {
          suggestions: meta.joins.map((j) => ({
            label: `~${j.alias}`, filterText: j.alias, kind: K.Module, insertText: `${j.alias}.`, range: r, detail: j.label,
            documentation: `Field của ${j.label} (bản ghi khớp đầu tiên): ~${j.alias}.tên_field`, command: RETRIGGER,
          })),
        };
      }
      if (inString) return { suggestions: [] };
      // StringUtils. / Objects. …
      const sm = /\b(StringUtils|Objects|Integer|Long|Double|Boolean|String|Math)\.[\w$]*$/.exec(line);
      if (sm) {
        return { suggestions: STATIC[sm[1]].map(([l, ins, sig, doc], k) => ({ label: l, kind: K.Method, insertText: ins, insertTextRules: SNIP, range, detail: sig, documentation: doc, sortText: String(k).padStart(3, '0') })) };
      }
      // x. → field con (nếu x là field lồng) + phương thức chuỗi
      const dm = /([\w$]+(?:\.[\w$]+)*)\.[\w$]*$/.exec(line);
      if (dm || /[)\]"]\.[\w$]*$/.test(line)) {
        const base = dm?.[1] ?? '';
        const subs = new Set<string>();
        for (const f of meta.fields) if (base && f.path.startsWith(`${base}.`)) subs.add(f.path.slice(base.length + 1).split('.')[0]);
        return {
          suggestions: [
            ...[...subs].map((f) => ({ label: f, kind: K.Field, insertText: f, range, detail: `field ${base}.${f}`, sortText: `0${f}` })),
            ...JAVA_METHODS.map(([l, ins, sig, doc]) => ({ label: l, kind: K.Method, insertText: ins, insertTextRules: SNIP, range, detail: sig, documentation: doc, sortText: `1${l}` })),
          ],
        };
      }
      // Chữ thường: field của dòng, phép nối, hàm tiện ích, từ khoá.
      const tops = new Map<string, string | undefined>();
      for (const f of meta.fields) { const t = f.path.split('.')[0]; if (!tops.has(t)) tops.set(t, f.path === t ? f.hint : 'object'); }
      return {
        suggestions: [
          ...[...tops].filter(([t]) => /^[A-Za-z_$][\w$]*$/.test(t)).map(([t, hint]) => ({
            label: t, kind: K.Field, insertText: t, range, detail: `field của dòng${hint ? ` · ${hint}` : ''}`, sortText: `0${t}`,
          })),
          ...meta.joins.map((j) => ({
            label: `~${j.alias}`, kind: K.Module, insertText: `~${j.alias}.`, range, detail: j.label, sortText: `1${j.alias}`, command: RETRIGGER,
          })),
          ...(meta.columns ?? []).map((c) => ({
            label: `[${c.name}]`, filterText: c.name, kind: K.Reference, insertText: `[${c.name}]`, range, detail: c.hint ? `cột khác · ${c.hint}` : 'cột khác của file', sortText: `1~${c.name}`,
          })),
          ...(meta.hasV ? [{ label: 'v', kind: K.Variable, insertText: 'v', range, detail: 'giá trị của chính ô này', sortText: '00v' }] : []),
          ...HELPERS.map(([l, ins, doc]) => ({ label: l, kind: K.Function, insertText: ins, insertTextRules: SNIP, range, detail: doc, sortText: `2${l}` })),
          ...STATIC_FLAT.map((f, k) => ({ label: `${f.cls}.${f.name}`, filterText: `${f.name} ${f.cls}.${f.name}`, kind: K.Method, insertText: f.ins, insertTextRules: SNIP, range, detail: f.sig, documentation: f.doc, sortText: `2~${String(k).padStart(3, '0')}` })),
          ...Object.keys(STATIC).map((c) => ({ label: c, kind: K.Class, insertText: `${c}.`, range, detail: `${STATIC[c].length} hàm`, sortText: `3${c}`, command: RETRIGGER })),
          { label: 'if', kind: K.Snippet, insertText: 'if (${1:field} != null) return ${1:field};\nreturn ${2:"-"};', insertTextRules: SNIP, range, detail: 'if (…) return …; return …;', sortText: '4if' },
          { label: 'ifelse', kind: K.Snippet, insertText: 'if (${1:dieu_kien}) {\n\treturn ${2:a};\n} else {\n\treturn ${3:b};\n}', insertTextRules: SNIP, range, detail: 'if … else …', sortText: '4ifelse' },
          { label: 'String', kind: K.Snippet, insertText: 'String ${1:s} = ${2:field};', insertTextRules: SNIP, range, detail: 'khai biến tạm', sortText: '4String' },
          ...['return', 'null', 'true', 'false'].map((k) => ({ label: k, kind: K.Keyword, insertText: k, range, sortText: `5${k}` })),
        ],
      };
    },
  });
}

/** Gạch chân field không có / phép nối chưa khai. */
function lint(monaco: Monaco, model: MonacoEditorNs.ITextModel, meta: CellFnMeta) {
  const text = model.getValue();
  const markers: MonacoEditorNs.IMarkerData[] = [];
  const W = monaco.MarkerSeverity.Warning;
  const at = (idx: number, len: number, message: string) => {
    const s = model.getPositionAt(idx); const e = model.getPositionAt(idx + len);
    markers.push({ severity: W, message, startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: e.lineNumber, endColumn: e.column });
  };
  // Che chuỗi / chú thích để không bắt nhầm (giữ nguyên độ dài để vị trí đúng).
  const masked = text
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => `"${' '.repeat(Math.max(0, m.length - 2))}"`);
  // [Tên cột]: tên phải khớp một cột khác; sau đó che đi để chữ bên trong không bị coi là field.
  const colNames = new Set((meta.columns ?? []).map((c) => c.name));
  let masked2 = masked;
  for (const b of unknownColRefs(text, [...colNames])) {
    at(b.index, b.length, colNames.size
      ? `Không có cột tên "${b.name}" — các cột khác: ${[...colNames].map((x) => `[${x}]`).join(', ')}. Gõ [ để chọn.`
      : `Không có cột tên "${b.name}" (cột cần có tên ở ô "Tên cột").`);
  }
  for (const m of masked.matchAll(/\[([^[\]\n]+)\]/g)) {
    if (isIndexAccess(masked.slice(0, m.index!))) continue; // x[0]
    masked2 = masked2.slice(0, m.index!) + ' '.repeat(m[0].length) + masked2.slice(m.index! + m[0].length);
  }
  const joinBy = new Map(meta.joins.map((j) => [j.alias, j]));
  for (const m of masked.matchAll(/~([\w$]+)(?:\.([\w$]+))?/g)) {
    const j = joinBy.get(m[1]);
    if (!j) { at(m.index!, m[0].length, `Chưa có phép nối tên ngắn "${m[1]}"${meta.joins.length ? ` — đang có: ${meta.joins.map((x) => `~${x.alias}`).join(', ')}` : ' — bấm 🔗 ở cột khoá để nối bảng / tab'}`); continue; }
    if (m[2] && j.fields.length && !j.fields.some((f) => f === m[2] || f.startsWith(`${m[2]}.`))) {
      at(m.index! + m[1].length + 2, m[2].length, `${j.label} không thấy field "${m[2]}" (theo mẫu dữ liệu) — kiểm lại chính tả`);
    }
  }
  if (meta.fields.length) {
    let bare: string[] = [];
    try { bare = translateFn(text, meta.joins.map((j) => j.alias), [...colNames]).bare; } catch { /* lỗi cú pháp — để ô xem trước báo */ }
    const tops = new Set(meta.fields.map((f) => f.path.split('.')[0]));
    for (const b of bare) {
      if (tops.has(b)) continue;
      for (const m of masked2.matchAll(new RegExp(`(?<![\\w$.~])${b.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))) {
        at(m.index!, b.length, `Không thấy field "${b}" trong dữ liệu (theo mẫu) — mọi dòng sẽ ra null. Gõ vài chữ để xem gợi ý field.`);
      }
    }
  }
  monaco.editor.setModelMarkers(model, 'cellfn', markers);
}

const CellFnEditor = forwardRef<CellFnEditorHandle, {
  value: string;
  onChange: (v: string) => void;
  meta: CellFnMeta;
  placeholder?: string;
  disabled?: boolean;
}>(function CellFnEditor({ value, onChange, meta, placeholder, disabled }, ref) {
  const theme = useEsTheme();
  const edRef = useRef<MonacoEditorNs.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const pathRef = useRef(`cellfn://fn/${++seq}.java`);
  const metaRef = useRef(meta);
  metaRef.current = meta;

  useImperativeHandle(ref, () => ({
    insert: (text: string) => {
      const ed = edRef.current;
      if (!ed) { onChange(value + text); return; }
      const sel = ed.getSelection();
      if (sel) ed.executeEdits('cellfn-insert', [{ range: sel, text, forceMoveMarkers: true }]);
      ed.focus();
    },
    focus: () => edRef.current?.focus(),
  }), [onChange, value]);

  // Meta đổi (phép nối mới, field mới) → cập nhật map + lint lại.
  useEffect(() => {
    const model = edRef.current?.getModel();
    if (!model || !monacoRef.current) return;
    metaByModel.set(model, meta);
    lint(monacoRef.current, model, meta);
  }, [meta, value]);

  return (
    <div className="cellfn-ed">
      <Editor
        path={pathRef.current}
        language="java"
        theme={theme}
        value={value}
        onChange={(v) => onChange(v ?? '')}
        beforeMount={ensureSetup}
        onMount={(editor, monaco) => {
          edRef.current = editor;
          monacoRef.current = monaco;
          const model = editor.getModel();
          if (model) { metaByModel.set(model, metaRef.current); lint(monaco, model, metaRef.current); }
          editor.focus();
        }}
        options={{
          readOnly: disabled,
          minimap: { enabled: false },
          fontFamily: ES_MONO,
          fontSize: 13,
          lineNumbers: 'on',
          lineNumbersMinChars: 3,
          scrollBeyondLastLine: false,
          wordWrap: 'on',
          tabSize: 2,
          automaticLayout: true,
          fixedOverflowWidgets: true,
          // Lời nhắc (gạch chân) hiện BÊN DƯỚI dòng — bên trên thì dòng đầu bị mép ô cắt mất.
          hover: { above: false, delay: 300 },
          quickSuggestions: { other: true, strings: false, comments: false },
          suggestOnTriggerCharacters: true,
          wordBasedSuggestions: 'off',
          renderLineHighlight: 'line',
          padding: { top: 8, bottom: 8 },
          scrollbar: { alwaysConsumeMouseWheel: false },
        }}
      />
      {!value && placeholder && <pre className="cellfn-ph">{placeholder}</pre>}
    </div>
  );
});

export default CellFnEditor;
