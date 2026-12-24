// HÀM TỰ VIẾT cho một cột khi xuất Excel ("ƒ+" / cột tính toán): viết KIỂU JAVA (xem translateFn — tên field trần,
// `~b.field`, `String x = …`, `.equals()`), dịch sang JavaScript rồi chạy. Biểu thức / thân hàm nhận giá trị
// của ô và trả giá trị mới. Phần lõi (biên dịch + hàm tiện ích) — chạy được cả trong Web Worker (lib/cellFn.worker.ts)
// lẫn luồng chính, không đụng DOM.
//
// VÌ SAO JAVASCRIPT (không phải Java / Python): việc xuất chạy ngay trong trình duyệt của app, nên JS chạy tại chỗ —
// không cần cài JDK / Python, không tốn 1–2 giây khởi động JVM + biên dịch mỗi lần xuất, xem trước kết quả TỨC THÌ
// lúc đang gõ, và nhận nguyên dòng dữ liệu (object lồng nhau) mà không phải tuần tự hoá qua tiến trình khác. Cú pháp
// biểu thức gần với Java: `v.toUpperCase()`, `v.substring(0, 3)`, `v.length() → v.length`, toán tử ba ngôi `? :`.
//
// Hợp đồng của hàm:
//   · `v`   giá trị của ô SAU bảng đổi giá trị (field là list thì `v` là mảng). Cột tính toán: luôn null.
//   · `row` nguyên dòng dữ liệu (document / hit / hàng SQL) — lấy field khác: `row.status`, `get(row, "a.b")`
//   · `i`   số thứ tự dòng, từ 0
//   · `<alias>` mỗi phép nối / biến / tab đang nối (vd. `q1`, `orders`) = bản ghi ĐẦU TIÊN khớp của dòng này
//           ({} nếu không khớp) — `q1.recordingFileName`. `all.q1` = mọi bản ghi khớp (mảng).
//
// Field mà hàm nhắc tới (`row.fileName`, `q1.callId`…) được dò ra bằng fnRefs() để màn xuất tải thêm về — không có
// bước này thì field chỉ dùng trong hàm (không cột nào khai) sẽ luôn rỗng, mà không báo gì.
//   · trả về: giá trị mới (chuỗi / số / ngày…), rồi mới tới định dạng cột và thêm chuỗi trái / phải.
// Viết một biểu thức (`v.trim().toUpperCase()`) hoặc thân hàm có `return` (nhiều dòng, có if / biến tạm).

import { collectByPath, formatTimePattern, toEpochMs } from './mongoReport';

const asStr = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  try { return JSON.stringify(v); } catch { return String(v); }
};

/** Hàm tiện ích dùng được ngay trong ô hàm (khai đúng thứ tự tham số của hàm biên dịch). */
export const CELL_FN_HELPERS = {
  /** Chuỗi hoá an toàn: null → "". */
  str: asStr,
  /** Số hoặc null: "1,234" → 1234 (bỏ dấu phẩy ngăn nghìn). */
  num: (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const n = Number(asStr(v).replace(/,/g, '').trim());
    return asStr(v).trim() === '' || !Number.isFinite(n) ? null : n;
  },
  /** Thêm ký tự vào bên trái cho đủ độ dài: pad(7, 4) → "0007". */
  pad: (v: unknown, len: number, ch = '0'): string => asStr(v).padStart(len, ch),
  /** Thời gian (epoch giây/ms, chuỗi ISO…) → chuỗi theo pattern: date(v, "dd/MM/yyyy HH:mm", "Asia/Ho_Chi_Minh"). */
  date: (v: unknown, pattern = 'dd/MM/yyyy HH:mm:ss', tz = ''): string => {
    const ms = v instanceof Date ? v.getTime() : toEpochMs(v);
    return ms === null ? asStr(v) : formatTimePattern(ms, pattern, tz);
  },
  /** Số kiểu Việt Nam: money(1234567.5) → "1.234.567,5". */
  money: (v: unknown, digits = 2): string => {
    const n = typeof v === 'number' ? v : Number(asStr(v).replace(/,/g, ''));
    return Number.isFinite(n) ? n.toLocaleString('vi-VN', { maximumFractionDigits: digits }) : asStr(v);
  },
  /** Lấy field lồng nhau của dòng (đi xuyên list): get(row, "profile.phone"). */
  get: (row: unknown, path: string): unknown => collectByPath(row, path),
  /** Nối mảng: join(v, " | ") — giá trị đơn thì trả nguyên. */
  join: (v: unknown, sep = ', '): string => (Array.isArray(v) ? v.map(asStr).join(sep) : asStr(v)),
  /** Ô rỗng? (null / "" / mảng rỗng) */
  empty: (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0),
  /** Giá trị ĐẦU TIÊN không rỗng: first(recordingFileCdn, fileName). */
  first: (...xs: unknown[]): unknown => xs.find((x) => !(x === null || x === undefined || x === '' || x === false || (Array.isArray(x) && x.length === 0))) ?? null,
  // Lớp tiện ích kiểu Java — người dùng quen Java gõ thẳng được.
  Integer: { parseInt: (s: unknown) => parseInt(asStr(s), 10), valueOf: (s: unknown) => parseInt(asStr(s), 10), toString: (n: unknown) => asStr(n), MAX_VALUE: 2147483647, MIN_VALUE: -2147483648 },
  Long: { parseLong: (s: unknown) => parseInt(asStr(s), 10), valueOf: (s: unknown) => parseInt(asStr(s), 10), toString: (n: unknown) => asStr(n) },
  Double: { parseDouble: (s: unknown) => parseFloat(asStr(s)), valueOf: (s: unknown) => parseFloat(asStr(s)), toString: (n: unknown) => asStr(n), isNaN: (n: unknown) => Number.isNaN(Number(n)) },
  Objects: {
    equals: (a: unknown, b: unknown) => a === b || (a !== null && a !== undefined && b !== null && b !== undefined && asStr(a) === asStr(b)),
    isNull: (a: unknown) => a === null || a === undefined,
    nonNull: (a: unknown) => a !== null && a !== undefined,
    toString: (a: unknown, def = 'null') => (a === null || a === undefined ? def : asStr(a)),
    requireNonNullElse: (a: unknown, b: unknown) => (a === null || a === undefined ? b : a),
  },
  StringUtils: {
    isEmpty: (s: unknown) => asStr(s) === '',
    isNotEmpty: (s: unknown) => asStr(s) !== '',
    isBlank: (s: unknown) => asStr(s).trim() === '',
    isNotBlank: (s: unknown) => asStr(s).trim() !== '',
    defaultIfBlank: (s: unknown, d: unknown) => (asStr(s).trim() === '' ? d : s),
    defaultString: (s: unknown, d = '') => (s === null || s === undefined ? d : asStr(s)),
  },
};

/**
 * Phương thức kiểu Java trên chuỗi / số (`a.equals(b)`, `s.isEmpty()`, `s.contains("x")`, `String.valueOf(x)`…).
 * Cài một lần, không liệt kê (non-enumerable), không đè thứ đã có. Chạy trong worker riêng của việc xuất.
 */
let shimmed = false;
export function installJavaShims(): void {
  if (shimmed) return;
  shimmed = true;
  const def = (o: object, name: string, fn: unknown) => {
    // hasOwn chứ không `in`: String.valueOf có sẵn (thừa kế từ Object) nhưng không phải bản Java.
    if (!Object.prototype.hasOwnProperty.call(o, name)) Object.defineProperty(o, name, { value: fn, configurable: true, writable: true, enumerable: false });
  };
  const eq = function (this: unknown, o: unknown) { return o !== null && o !== undefined && String(this) === String(o); };
  for (const proto of [String.prototype, Number.prototype, Boolean.prototype]) def(proto, 'equals', eq);
  def(String.prototype, 'equalsIgnoreCase', function (this: string, o: unknown) { return o !== null && o !== undefined && String(this).toLowerCase() === String(o).toLowerCase(); });
  def(String.prototype, 'isEmpty', function (this: string) { return String(this).length === 0; });
  def(String.prototype, 'isBlank', function (this: string) { return String(this).trim().length === 0; });
  def(String.prototype, 'contains', function (this: string, x: unknown) { return String(this).includes(String(x)); });
  def(String.prototype, 'compareTo', function (this: string, x: unknown) { const a = String(this); const b = String(x); return a < b ? -1 : a > b ? 1 : 0; });
  def(Array.prototype, 'isEmpty', function (this: unknown[]) { return this.length === 0; });
  def(Array.prototype, 'get', function (this: unknown[], k: number) { return this[k] ?? null; });
  def(Array.prototype, 'contains', function (this: unknown[], x: unknown) { return this.includes(x); });
  def(String, 'valueOf', (x: unknown) => (x === null || x === undefined ? 'null' : asStr(x)));
  def(String, 'join', (sep: unknown, ...parts: unknown[]) => parts.flat().map(asStr).join(asStr(sep)));
  // Các hàm Java gốc mà JavaScript không có sẵn — để gợi ý tự điền đưa ra đúng tên Java và chạy được.
  def(String.prototype, 'matches', function (this: string, re: unknown) { return new RegExp(`^(?:${asStr(re)})$`).test(String(this)); });
  def(String.prototype, 'replaceFirst', function (this: string, re: unknown, to: unknown) { return String(this).replace(new RegExp(asStr(re)), asStr(to)); });
  def(String.prototype, 'strip', function (this: string) { return String(this).trim(); });
  def(String.prototype, 'compareToIgnoreCase', function (this: string, x: unknown) { const a = String(this).toLowerCase(); const b = String(x).toLowerCase(); return a < b ? -1 : a > b ? 1 : 0; });
  def(String, 'format', javaFormat);
  def(Boolean, 'parseBoolean', (x: unknown) => asStr(x).toLowerCase() === 'true');
  def(Math, 'floorDiv', (a: number, b: number) => Math.floor(a / b));
  def(Math, 'floorMod', (a: number, b: number) => a - Math.floor(a / b) * b);
  def(Math, 'signum', (a: number) => Math.sign(a));
}

/** `String.format` của Java, phần hay dùng: %s %d %f (cờ `-` `0` `,` `+`, độ rộng, số lẻ), %n, %%. */
function javaFormat(fmt: unknown, ...args: unknown[]): string {
  let k = 0;
  return asStr(fmt).replace(/%([-0,+ ]*)(\d+)?(?:\.(\d+))?([sdfn%])/g, (_m, flags: string, width: string | undefined, prec: string | undefined, c: string) => {
    if (c === '%') return '%';
    if (c === 'n') return '\n';
    const a = args[k++];
    let out: string;
    if (c === 's') out = prec ? asStr(a).slice(0, +prec) : asStr(a);
    else if (c === 'd') { const n = Math.trunc(Number(a)); out = flags.includes(',') ? n.toLocaleString('en-US') : String(n); }
    else {
      const n = Number(a); const d = prec === undefined ? 6 : +prec;
      out = flags.includes(',') ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : n.toFixed(d);
    }
    if (c !== 's' && flags.includes('+') && Number(a) >= 0) out = `+${out}`;
    if (width) {
      const w = +width;
      if (flags.includes('-')) out = out.padEnd(w);
      else if (flags.includes('0') && c !== 's') out = /^[+-]/.test(out) ? out[0] + out.slice(1).padStart(w - 1, '0') : out.padStart(w, '0');
      else out = out.padStart(w);
    }
    return out;
  });
}

/** Tên dành riêng — alias phép nối trùng mấy tên này thì không thành biến trong hàm (vẫn dùng được qua `all.x`). */
const RESERVED = new Set([
  'v', 'row', 'i', 'all',
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends',
  'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this',
  'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'enum', 'await', 'implements',
  'package', 'protected', 'interface', 'private', 'public', 'undefined', 'NaN', 'Infinity', 'eval', 'arguments',
]);

/** Alias nào dùng được làm tên biến trong hàm (định danh JS hợp lệ, không trùng tên dành riêng / hàm tiện ích). */
export function fnAliases(aliases: string[]): string[] {
  return [...new Set(aliases)].filter((a) => /^[A-Za-z_$][\w$]*$/.test(a) && !RESERVED.has(a) && !(a in CELL_FN_HELPERS));
}

const HELPER_NAMES = Object.keys(CELL_FN_HELPERS);

// ── Cú pháp kiểu Java ─────────────────────────────────────────────────────────
// Người dùng viết như Java:
//   if (recordingFileCdn != null) return recordingFileCdn;
//   return "https://cdn.abc.xyz/" + ~b.domainFusion + "/" + recordingFileName;
// · Tên trần (recordingFileCdn) = field của dòng — dò tĩnh rồi cấp qua `with(proxy)`; thiếu field → null (như Java).
// · `~b.domainFusion` = field của phép nối `b` (bản ghi khớp đầu tiên), viết trong cả code lẫn TRONG CHUỖI "…".
// · `String x = …` / `int n = …` → `let`; `(String) x` bỏ ép kiểu; `.length()` / `.size()` → `.length`.

const JS_WORDS = new Set([
  ...RESERVED, 'of', 'Math', 'JSON', 'Number', 'String', 'Date', 'Array', 'Object', 'Boolean', 'RegExp', 'parseInt',
  'parseFloat', 'isNaN', 'isFinite', 'console', 'Symbol', 'Map', 'Set', 'Intl', 'BigInt', 'Error', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', '__jv', '__col',
]);
const JAVA_TYPES = 'String|int|long|double|float|short|byte|char|boolean|Object|Integer|Long|Double|Float|Boolean|var';

interface Seg { code: boolean; text: string; quote?: string }

/** Tách mã thành đoạn code / chuỗi / chú thích (chú thích bị bỏ). */
function segments(src: string): Seg[] {
  const out: Seg[] = [];
  let buf = '';
  let k = 0;
  const flush = () => { if (buf) out.push({ code: true, text: buf }); buf = ''; };
  while (k < src.length) {
    const c = src[k];
    if (c === '/' && src[k + 1] === '/') { const e = src.indexOf('\n', k); k = e < 0 ? src.length : e; continue; }
    if (c === '/' && src[k + 1] === '*') { const e = src.indexOf('*/', k + 2); k = e < 0 ? src.length : e + 2; buf += ' '; continue; }
    if (c === '"' || c === "'" || c === '`') {
      flush();
      let j = k + 1;
      while (j < src.length && src[j] !== c) { if (src[j] === '\\') j++; j++; }
      out.push({ code: false, quote: c, text: src.slice(k + 1, j) });
      k = j + 1;
      continue;
    }
    buf += c; k++;
  }
  flush();
  return out;
}

const PATH = '[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*';

/**
 * `[Tên]` trong phần code (ngoài chuỗi / chú thích) mà không khớp cột nào — thường do đổi tên cột sau khi viết hàm.
 * Bỏ qua thứ trông như mảng / chỉ số: bắt đầu bằng số / nháy / dấu trừ, hoặc có dấu phẩy.
 */
export function unknownColRefs(src: string, headers: string[]): Array<{ name: string; index: number; length: number }> {
  const set = new Set(headers.map((h) => h.trim()));
  const masked = src
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => `"${' '.repeat(Math.max(0, m.length - 2))}"`);
  const out: Array<{ name: string; index: number; length: number }> = [];
  for (const m of masked.matchAll(/\[([^[\]\n]+)\]/g)) {
    if (isIndexAccess(masked.slice(0, m.index!))) continue;
    const name = m[1].trim();
    if (!name || set.has(name) || /^[\d"'-]/.test(name) || name.includes(',')) continue;
    out.push({ name, index: m.index!, length: m[0].length });
  }
  return out;
}

/** `[` đứng sau tên / `)` / `]` (trừ từ khoá như return) = lấy phần tử mảng chứ không phải [Tên cột]. */
export function isIndexAccess(before: string): boolean {
  const b = before.replace(/\s+$/, '');
  if (!/[\w$)\]]$/.test(b)) return false;
  return !/(?:^|[^\w$.])(?:return|else|case|throw|typeof|new|do|in|of|yield|await)$/.test(b);
}

export interface Translated { js: string; /** Tên cột khác được tham chiếu bằng [Tên cột]. */ colRefs: string[]; bare: string[]; /** Tên trần → đường dẫn dài nhất gặp (profile → profile.phone), để hiển thị. */ chains: Record<string, string>; joinRefs: Array<{ alias: string; path: string }>; hasReturn: boolean }

/** Dịch mã kiểu Java sang JS chạy được + danh sách field trần / field phép nối mà mã dùng. */
export function translateFn(src: string, aliases: string[], headers: string[] = []): Translated {
  const aliasSet = new Set(aliases);
  const headerSet = new Set(headers.map((h) => h.trim()).filter(Boolean));
  const colRefs = new Set<string>();
  const joinRefs: Array<{ alias: string; path: string }> = [];
  const segs = segments(src);
  let hasReturn = false;
  const locals = new Set<string>();
  const codeParts: string[] = [];
  const parts = segs.map((sg) => {
    if (!sg.code) {
      // Trong chuỗi: "~b.domainFusion" → giá trị của field phép nối (chỉ khi `b` là phép nối đang khai).
      let t = sg.text;
      if (sg.quote !== '`' && aliasSet.size) {
        const pieces: string[] = [];
        let last = 0;
        for (const m of t.matchAll(new RegExp(`~(${IDENT})\\.(${PATH})`, 'g'))) {
          if (!aliasSet.has(m[1])) continue;
          joinRefs.push({ alias: m[1], path: m[2] });
          pieces.push(JSON.stringify(t.slice(last, m.index)) + ` + str(__jv(${JSON.stringify(m[1])}, ${JSON.stringify(m[2])})) + `);
          last = m.index! + m[0].length;
        }
        if (pieces.length) return `(${pieces.join('')}${JSON.stringify(t.slice(last))})`;
      }
      return `${sg.quote}${t}${sg.quote}`;
    }
    let t = sg.text;
    // [Tên cột] → giá trị của cột khác cùng dòng (như công thức Excel). Chỉ khi tên khớp đúng một cột, và `[` không
    // đứng ngay sau tên / `)` / `]` (đó là lấy phần tử mảng: x[0], all.q1[1]).
    if (headerSet.size) {
      t = t.replace(/\[([^[\]\n]+)\]/g, (m: string, name: string, at: number, whole: string) => {
        const h = name.trim();
        if (!headerSet.has(h)) return m;
        if (isIndexAccess(whole.slice(0, at))) return m; // x[0], f()[1] — lấy phần tử, không phải tên cột
        colRefs.add(h);
        return `__col(${JSON.stringify(h)})`;
      });
    }
    t = t.replace(new RegExp(`\\b(?:final\\s+)?(?:${JAVA_TYPES})(?:\\s*\\[\\s*\\])?\\s+(${IDENT})\\s*(?=[=;:,)])`, 'g'), (_m, name: string) => { locals.add(name); return `let ${name} `; });
    t = t.replace(new RegExp(`\\((?:${JAVA_TYPES})\\)\\s*(?=[\\w$("'~])`, 'g'), '');
    t = t.replace(/\.\s*(?:length|size)\s*\(\s*\)/g, '.length');
    t = t.replace(new RegExp(`~(${IDENT})\\.(${PATH})`, 'g'), (m, a: string, path: string) => {
      if (!aliasSet.has(a)) return m;
      joinRefs.push({ alias: a, path });
      return `__jv(${JSON.stringify(a)}, ${JSON.stringify(path)})`;
    });
    for (const m of t.matchAll(new RegExp(`\\b(?:let|const|var)\\s+(${IDENT})`, 'g'))) locals.add(m[1]);
    for (const m of t.matchAll(new RegExp(`(${IDENT})\\s*=>`, 'g'))) locals.add(m[1]);
    for (const m of t.matchAll(/\(([^()]*)\)\s*=>/g)) m[1].split(',').forEach((x) => locals.add(x.trim()));
    for (const m of t.matchAll(new RegExp(`\\bfunction\\s*${IDENT}?\\s*\\(([^)]*)\\)`, 'g'))) m[1].split(',').forEach((x) => locals.add(x.trim()));
    if (/\breturn\b/.test(t)) hasReturn = true;
    codeParts.push(t);
    return t;
  });
  // Tên trần: định danh không đứng sau "." / "~", không phải từ khoá / tên toàn cục / hàm tiện ích / biến tạm /
  // tham số / alias phép nối, và không phải lời gọi hàm.
  const bare = new Set<string>();
  const chains: Record<string, string> = {};
  const skip = new Set([...JS_WORDS, ...HELPER_NAMES, ...fnAliases(aliases), ...locals]);
  for (const t0 of codeParts) {
    // Bỏ chuỗi do bộ dịch chèn vào (__col("Thread Id"), __jv("b", "x")) — chữ trong đó không phải field.
    const t = t0.replace(/"(?:\\.|[^"\\\n])*"/g, '""');
    for (const m of t.matchAll(new RegExp(`(?<![\\w$.~"])(${IDENT})(?![\\w$])(?!\\s*\\()((?:\\.${IDENT}(?![\\w$])(?!\\s*\\())*)`, 'g'))) {
      if (skip.has(m[1]) || /^\d/.test(m[1])) continue;
      bare.add(m[1]);
      const full = m[1] + (m[2] ?? '');
      if (!chains[m[1]] || full.length > chains[m[1]].length) chains[m[1]] = full;
    }
  }
  return { js: parts.join(''), colRefs: [...colRefs], bare: [...bare], chains, joinRefs, hasReturn };
}
const HELPER_FNS = Object.values(CELL_FN_HELPERS);

export type CellFn = (v: unknown, row: unknown, i: number) => unknown;

/**
 * Biên dịch mã người dùng. Không có `return` → coi là MỘT biểu thức. Ném lỗi cú pháp kèm câu dễ hiểu.
 * Chạy với "use strict" và không có `this` — không phải hộp cát bảo mật (đây là mã của chính người dùng trên máy
 * họ), chỉ để lỗi lộ ra sớm thay vì âm thầm.
 */
export function compileCellFn(code: string, aliases: string[] = [], headers: string[] = [], cols: Record<string, unknown[]> = {}): CellFn {
  const src = code.trim();
  if (!src) throw new Error('hàm đang trống');
  installJavaShims();
  const t = translateFn(src, aliases, headers);
  const body = t.hasReturn ? t.js : `return (\n${t.js}\n);`;
  const names = fnAliases(aliases);
  const bare = new Set(t.bare);
  let f: (...a: unknown[]) => unknown;
  try {
    // Không "use strict": cần `with` để tên trần (recordingFileCdn) đọc thẳng field của dòng.
    // eslint-disable-next-line no-new-func
    f = new Function('v', 'row', 'i', 'all', '__jv', '__col', '__S', ...names, ...HELPER_NAMES, `with (__S) {\n${body}\n}`) as (...a: unknown[]) => unknown;
  } catch (e) {
    throw new Error(`lỗi cú pháp: ${(e as Error).message}`);
  }
  return (v, row, i) => {
    // Dữ liệu nối nằm ở row["~alias"] (mảng các bản ghi khớp — lib/exportJoin).
    const r = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
    const all: Record<string, unknown[]> = {};
    for (const a of aliases) { const x = r[`~${a}`]; all[a] = Array.isArray(x) ? x : x === undefined || x === null ? [] : [x]; }
    const firsts = names.map((a) => (all[a][0] && typeof all[a][0] === 'object' ? all[a][0] : {}));
    const jv = (a: string, path: string) => {
      const rec = all[a]?.[0];
      if (!rec || typeof rec !== 'object') return null;
      const x = collectByPath(rec, path);
      return x === undefined ? null : x;
    };
    const scope = new Proxy(Object.create(null) as object, {
      has: (_t, k) => typeof k === 'string' && bare.has(k),
      get: (_t, k) => {
        if (typeof k !== 'string') return undefined;
        const x = r[k];
        return x === undefined ? null : x;
      },
    });
    // Giá trị cột khác của CÙNG dòng (đã tính trước — xem thứ tự ở lib/colFns). Ô lỗi (xem trước) coi như null.
    const col = (name: string) => {
      const x = cols[name]?.[i];
      return x === undefined || fnErrorOf(x) !== null ? null : x;
    };
    return f(v, row, i, all, jv, col, scope, ...firsts, ...HELPER_FNS);
  };
}

// ── Dò field mà hàm dùng ──────────────────────────────────────────────────────

export interface FnRefs {
  /** Field của dữ liệu đang xuất (đường dẫn đầy đủ, vd. "profile.phone"). */
  fields: string[];
  /** Field của từng phép nối được dùng; null = cần đủ mọi field (vd. `all.q1`, hoặc dùng cả bản ghi). */
  joins: Record<string, string[] | null>;
  /** Hàm dùng `row` theo cách không dò được field (row[x], JSON.stringify(row)…). */
  dynamicRow: boolean;
  /** `~x.field` trong code mà `x` không phải phép nối đang khai. */
  unknownAliases: string[];
  /** Cột khác được tham chiếu bằng [Tên cột]. */
  columns: string[];
}

const IDENT = '[A-Za-z_$][\\w$]*';

/** Dò field mà một hàm nhắc tới — để tải thêm về khi xuất và hiện "Hàm dùng: …" cho người dùng kiểm. */
export function fnRefs(src: string, aliases: string[], headers: string[] = []): FnRefs {
  let tr: Translated;
  try { tr = translateFn(src, aliases, headers); } catch { tr = { js: src, colRefs: [], bare: [], chains: {}, joinRefs: [], hasReturn: false }; }
  const code = tr.js;
  // Bản bỏ hết chuỗi — để tên alias nằm trong chuỗi (vd. __jv("b", …)) không bị tính là "dùng cả bản ghi".
  const noStr = segments(code).map((sg) => (sg.code ? sg.text : '""')).join('');
  const fields = new Set<string>(tr.bare.map((b) => tr.chains[b] ?? b));
  const joins: Record<string, Set<string> | null> = {};
  const addJoin = (a: string, f: string | null) => {
    if (!aliases.includes(a)) return;
    if (f === null || joins[a] === null) { joins[a] = null; return; }
    (joins[a] ??= new Set()).add(f);
  };
  const addPath = (p: string) => {
    if (p.startsWith('~')) { const [a, ...rest] = p.slice(1).split('.'); addJoin(a, rest.length ? rest.join('.') : null); }
    else if (p) fields.add(p);
  };
  for (const j of tr.joinRefs) addJoin(j.alias, j.path);
  let known = 0;
  // get(row, "a.b") / get(row, "~q1.x")
  for (const m of code.matchAll(/\bget\(\s*row\s*,\s*["'`]([^"'`]+)["'`]/g)) { addPath(m[1].trim()); known++; }
  // row.a.b · row?.a · row["a b"]
  for (const m of code.matchAll(new RegExp(`\\brow\\s*(?:\\?\\.|\\.)\\s*(${IDENT}(?:\\s*(?:\\?\\.|\\.)\\s*${IDENT})*)`, 'g'))) {
    addPath(m[1].replace(/\s|\?/g, '')); known++;
  }
  for (const m of code.matchAll(/\brow\s*(?:\?\.)?\[\s*["']([^"']+)["']\s*\]/g)) { addPath(m[1]); known++; }
  const rowUses = (code.match(/\brow\b/g) ?? []).length;
  for (const a of fnAliases(aliases)) {
    for (const m of noStr.matchAll(new RegExp(`(?<![\\w$.])${a}\\s*(?:\\?\\.|\\.)\\s*(${IDENT})`, 'g'))) addJoin(a, m[1]);
    // Dùng nguyên bản ghi (truyền đi, JSON.stringify(q1)…) → cần đủ field.
    const bare = (noStr.match(new RegExp(`(?<![\\w$.])${a}(?![\\w$])(?!\\s*(?:\\?\\.|\\.))`, 'g')) ?? []).length;
    if (bare > 0) addJoin(a, null);
  }
  for (const a of aliases) if (new RegExp(`\\ball\\s*(?:\\.\\s*${a}\\b|\\[\\s*["']${a}["']\\s*\\])`).test(code)) addJoin(a, null);
  const out: Record<string, string[] | null> = {};
  for (const [a, s] of Object.entries(joins)) out[a] = s === null ? null : [...s];
  const unknown = new Set<string>();
  for (const sg of segments(src)) {
    if (!sg.code) continue;
    for (const m of sg.text.matchAll(new RegExp(`~(${IDENT})\\.`, 'g'))) if (!aliases.includes(m[1])) unknown.add(m[1]);
  }
  return { fields: [...fields], joins: out, dynamicRow: rowUses > known, unknownAliases: [...unknown], columns: tr.colRefs };
}

/** Gộp field cần của nhiều hàm. */
export function mergeFnRefs(list: Array<FnRefs | null>): FnRefs {
  const fields = new Set<string>();
  const joins: Record<string, string[] | null> = {};
  let dynamicRow = false;
  const unknown = new Set<string>();
  for (const r of list) {
    if (!r) continue;
    r.unknownAliases.forEach((a) => unknown.add(a));
    r.fields.forEach((f) => fields.add(f));
    dynamicRow ||= r.dynamicRow;
    for (const [a, f] of Object.entries(r.joins)) {
      if (f === null || joins[a] === null) joins[a] = null;
      else joins[a] = [...new Set([...(joins[a] ?? []), ...f])];
    }
  }
  const columns = new Set<string>();
  for (const r of list) r?.columns.forEach((c) => columns.add(c));
  return { fields: [...fields], joins, dynamicRow, unknownAliases: [...unknown], columns: [...columns] };
}

/** Giá trị trả về phải ghi được ra ô: undefined → null, hàm / symbol → lỗi. */
export function normalizeFnResult(x: unknown): unknown {
  if (x === undefined) return null;
  if (typeof x === 'function' || typeof x === 'symbol') throw new Error('hàm trả về một function — thiếu dấu () khi gọi?');
  if (typeof x === 'number' && !Number.isFinite(x)) return null;
  return x;
}

/** Ô rỗng: hàm KHÔNG chạy trên ô rỗng trừ khi cột bật "áp cả ô trống" (đỡ phải viết `v == null ? … : …`). */
export const isEmptyCell = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Mô tả ngắn một giá trị cho câu báo lỗi. */
export function shortValue(v: unknown): string {
  const s = v === undefined ? 'undefined' : JSON.stringify(v) ?? String(v);
  return s.length > 60 ? `${s.slice(0, 60)}…` : s;
}

// ── Giao thức với worker ──────────────────────────────────────────────────────

export interface CellFnJob {
  /** Mỗi cột có hàm: mã + giá trị đầu vào (đã qua bảng đổi giá trị) của mọi dòng. */
  cols: Array<{ id: number; label: string; code: string; onEmpty: boolean; values: unknown[] }>;
  /** Alias các phép nối (dữ liệu ở row["~alias"]) — thành biến trong hàm. */
  aliases?: string[];
  /** Nguyên dòng — chỉ gửi khi có hàm dùng tới `row` (đỡ chép dữ liệu sang worker). */
  rows: unknown[] | null;
  /** Xem trước: lỗi ở một dòng không dừng cả lô — ô đó thành `{ __fnError: "…" }`. */
  perRow?: boolean;
  /** Tên mọi cột của file — để nhận ra [Tên cột] trong hàm. */
  headers?: string[];
  /** Giá trị (theo dòng) của các cột KHÔNG có hàm mà hàm khác tham chiếu, theo tên cột. */
  colValues?: Record<string, unknown[]>;
}

export const fnErrorOf = (x: unknown): string | null =>
  x && typeof x === 'object' && '__fnError' in (x as object) ? String((x as { __fnError: unknown }).__fnError) : null;

export type CellFnReply =
  | { ok: true; out: Array<{ id: number; values: unknown[] }> }
  | { ok: false; error: string };

/** Chạy cả lô — dùng trong worker (và làm đường dự phòng khi trình duyệt không tạo được worker). */
export function runCellFnJob(job: CellFnJob): CellFnReply {
  const out: Array<{ id: number; values: unknown[] }> = [];
  // Cột đã có giá trị: cột thường được tham chiếu + cột có hàm chạy trước (job.cols đã xếp theo phụ thuộc).
  const store: Record<string, unknown[]> = { ...(job.colValues ?? {}) };
  for (const c of job.cols) {
    let fn: CellFn;
    try { fn = compileCellFn(c.code, job.aliases ?? [], job.headers ?? [], store); }
    catch (e) { return { ok: false, error: `Cột "${c.label}": ${(e as Error).message}` }; }
    const values = new Array<unknown>(c.values.length);
    for (let i = 0; i < c.values.length; i++) {
      const v = c.values[i];
      if (!c.onEmpty && isEmptyCell(v)) { values[i] = v; continue; }
      try { values[i] = normalizeFnResult(fn(v, job.rows ? job.rows[i] : undefined, i)); }
      catch (e) {
        if (job.perRow) { values[i] = { __fnError: (e as Error).message }; continue; }
        return { ok: false, error: `Cột "${c.label}": hàm lỗi ở dòng ${i + 1} (giá trị ${shortValue(v)}): ${(e as Error).message}` };
      }
    }
    out.push({ id: c.id, values });
    if (!(c.label in store)) store[c.label] = values;
  }
  return { ok: true, out };
}
