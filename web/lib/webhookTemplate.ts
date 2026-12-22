// CÚ PHÁP BIẾN `{{…}}` của chức năng Gửi webhook (URL · params · headers · body đều dùng chung).
//
//   {{phone_number}} · {{profile.phone}}      field của dòng (đi xuyên list, như field code của hộp xuất Excel)
//   {{~tenant.name}}                          field của phép nối sang bảng / index / biến khác (lib/exportJoin)
//   {{created_at | date "dd/MM/yyyy"}}        bộ lọc, nối tiếp nhau bằng `|`
//   {{= phone.replace("+84", "0") }}          biểu thức — cùng ngôn ngữ với hàm của cột xuất Excel (lib/cellFnCore)
//   {{$row}} {{$now}} {{$uuid}} …             biến hệ thống (SPECIALS)
//
// KIỂU DỮ LIỆU TRONG BODY JSON — quy tắc duy nhất phải nhớ:
//   "phone": {{phone}}     không có nháy → giữ nguyên kiểu gốc (chuỗi tự có nháy, số ra số, list ra list, thiếu → null)
//   "phone": "{{phone}}"   trong nháy    → luôn là chuỗi, tự escape
//
// Thiếu dữ liệu KHÔNG im lặng: mỗi lần render trả về danh sách biến không có giá trị để màn hình báo trước khi gửi.

import CryptoJS from 'crypto-js';
import { collectByPath, formatTimePattern, toEpochMs } from './mongoReport';
import { fnErrorOf } from './cellFnCore';

export interface TplFilter { name: string; args: unknown[] }
export interface TplTag {
  /** Nguyên văn bên trong {{ }} — để báo lỗi / báo thiếu. */
  raw: string;
  kind: 'path' | 'expr' | 'special';
  /** Field code, biểu thức, hoặc tên biến hệ thống (có `$`). */
  ref: string;
  filters: TplFilter[];
}
export type TplPart = string | TplTag;

export interface Template { parts: TplPart[]; source: string }

export const SPECIALS: { value: string; hint: string }[] = [
  { value: '$row', hint: 'cả dòng dữ liệu (JSON)' },
  { value: '$index', hint: 'số thứ tự dòng, từ 1' },
  { value: '$now', hint: 'thời điểm gửi, epoch ms' },
  { value: '$nowIso', hint: 'thời điểm gửi, ISO' },
  { value: '$uuid', hint: 'mã ngẫu nhiên mỗi request' },
  { value: '$batch', hint: 'số thứ tự batch, từ 1' },
  { value: '$count', hint: 'số dòng trong request' },
  { value: '$body', hint: 'body đã dựng (để ký, chỉ ở header / params)' },
  { value: '$items', hint: 'list các dòng (chỉ ở khung bọc khi gộp)' },
];

export const FILTERS: { value: string; hint: string }[] = [
  { value: 'default ""', hint: 'giá trị khi trống' },
  { value: 'date "dd/MM/yyyy HH:mm:ss" "Asia/Ho_Chi_Minh"', hint: 'thời gian theo pattern' },
  { value: 'iso', hint: 'thời gian → ISO 8601' },
  { value: 'epoch', hint: 'thời gian → giây' },
  { value: 'epochms', hint: 'thời gian → mili giây' },
  { value: 'string', hint: 'ép thành chuỗi' },
  { value: 'number', hint: 'ép thành số' },
  { value: 'bool', hint: 'ép thành true / false' },
  { value: 'first', hint: 'phần tử đầu của list' },
  { value: 'list', hint: 'luôn là list' },
  { value: 'join ", "', hint: 'nối list thành chuỗi' },
  { value: 'replace "a" "b"', hint: 'thay chuỗi' },
  { value: 'trim', hint: 'bỏ khoảng trắng hai đầu' },
  { value: 'upper', hint: 'CHỮ HOA' },
  { value: 'lower', hint: 'chữ thường' },
  { value: 'json', hint: 'chuỗi JSON của giá trị' },
  { value: 'base64', hint: 'mã hoá base64' },
  { value: 'hmac "secret"', hint: 'chữ ký HMAC-SHA256 (hex)' },
  { value: 'sha256', hint: 'băm SHA-256 (hex)' },
  { value: 'md5', hint: 'băm MD5 (hex)' },
  { value: 'raw', hint: 'không encode khi nằm trong URL' },
];

/** Số tham số tối thiểu của bộ lọc bắt buộc có tham số. */
const NEED_ARGS: Record<string, number> = { default: 1, replace: 2, hmac: 1 };
const FILTER_NAMES = new Set(FILTERS.map((f) => f.value.split(' ')[0]));

// ── Phân tích ──────────────────────────────────────────────────────────────────

/** Vị trí của `}}` đóng thẻ, bỏ qua `}}` nằm trong chuỗi "…" / '…'. */
function findClose(src: string, from: number): number {
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '}' && src[i + 1] === '}') return i;
  }
  // Nháy lẻ (vd. tên field có dấu nháy) → lấy `}}` gần nhất.
  return src.indexOf('}}', from);
}

/** Cắt theo `|` ở ngoài chuỗi. */
function splitPipes(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === '\\' && i + 1 < s.length) cur += s[++i];
      else if (c === quote) quote = '';
    } else if (c === '|') { out.push(cur); cur = ''; }
    else { if (c === '"' || c === "'") quote = c; cur += c; }
  }
  out.push(cur);
  return out;
}

function parseFilter(src: string, tag: string): TplFilter {
  const s = src.trim();
  const m = /^([A-Za-z0-9]+)\s*/.exec(s);
  if (!m) throw new Error(`{{${tag}}}: thiếu tên bộ lọc sau dấu |`);
  const name = m[1].toLowerCase();
  if (!FILTER_NAMES.has(name)) throw new Error(`{{${tag}}}: không có bộ lọc "${m[1]}"`);
  const args: unknown[] = [];
  const re = /\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(\S+))/y;
  re.lastIndex = m[0].length;
  for (let a = re.exec(s); a; a = re.exec(s)) {
    const quoted = a[1] ?? a[2];
    if (quoted !== undefined) args.push(quoted.replace(/\\(.)/g, (_x, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c)));
    else { try { args.push(JSON.parse(a[3])); } catch { args.push(a[3]); } }
  }
  if (args.length < (NEED_ARGS[name] ?? 0)) throw new Error(`{{${tag}}}: bộ lọc "${name}" thiếu tham số`);
  return { name, args };
}

function parseTag(inner: string): TplTag {
  const raw = inner.trim();
  if (!raw) throw new Error('{{}} đang trống — ghi tên field vào giữa');
  if (raw.startsWith('=')) {
    const ref = raw.slice(1).trim();
    if (!ref) throw new Error('{{= }} đang trống — ghi biểu thức sau dấu =');
    // Biểu thức dùng được `||` nên không cắt bộ lọc: cần định dạng thì gọi hàm trong biểu thức (date(…), join(…)).
    return { raw, kind: 'expr', ref, filters: [] };
  }
  const [head, ...rest] = splitPipes(raw);
  const ref = head.trim();
  if (!ref) throw new Error(`{{${raw}}}: thiếu tên field trước dấu |`);
  const filters = rest.map((f) => parseFilter(f, raw));
  if (ref.startsWith('$')) {
    if (!SPECIALS.some((s) => s.value === ref)) throw new Error(`Không có biến hệ thống {{${ref}}}`);
    return { raw, kind: 'special', ref, filters };
  }
  return { raw, kind: 'path', ref, filters };
}

/** Ném lỗi (câu tiếng Việt) khi thẻ viết sai. */
export function parseTemplate(source: string): Template {
  const parts: TplPart[] = [];
  let at = 0;
  for (;;) {
    const open = source.indexOf('{{', at);
    if (open < 0) break;
    const close = findClose(source, open + 2);
    if (close < 0) throw new Error(`Thiếu }} đóng ở "${source.slice(open, open + 30)}"`);
    if (open > at) parts.push(source.slice(at, open));
    parts.push(parseTag(source.slice(open + 2, close)));
    at = close + 2;
  }
  if (at < source.length) parts.push(source.slice(at));
  return { parts, source };
}

export const tagsOf = (t: Template): TplTag[] => t.parts.filter((p): p is TplTag => typeof p !== 'string');

// ── Giá trị ────────────────────────────────────────────────────────────────────

/** Bỏ vỏ EJSON ($oid / $date / $numberLong…) ở MỌI tầng — cùng quy ước với collectByPath ($date → epoch ms). */
export function plainJson(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(plainJson);
  const keys = Object.keys(v);
  if (keys.length === 1 && keys[0].startsWith('$')) {
    const u = collectByPath({ v }, 'v');
    if (u !== v) return u;
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plainJson(x)]));
}

export interface RenderCtx {
  row: Record<string, unknown>;
  /** Giá trị của biểu thức {{= …}} cho dòng này (đã tính trước trong worker). */
  expr: (code: string) => unknown;
  /** Giá trị của biến hệ thống, trừ `$row` (lấy thẳng từ row). */
  special: (name: string) => unknown;
}

const isMissing = (v: unknown) => v === undefined || v === null;

export function asText(v: unknown): string {
  if (isMissing(v)) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object')) return v.map(asText).join(', ');
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

const toMs = (v: unknown, f: string): number => {
  const ms = toEpochMs(v);
  if (ms === null) throw new Error(`"${asText(v).slice(0, 40)}" không phải thời gian (bộ lọc ${f})`);
  return ms;
};

function applyFilter(v: unknown, f: TplFilter): unknown {
  if (f.name === 'default') return isMissing(v) || v === '' || (Array.isArray(v) && !v.length) ? f.args[0] : v;
  if (f.name === 'list') return isMissing(v) ? [] : Array.isArray(v) ? v : [v];
  if (isMissing(v)) return v; // thiếu vẫn là thiếu — không biến thành "" hay "null"
  const each = (fn: (x: unknown) => unknown) => (Array.isArray(v) ? v.map(fn) : fn(v));
  switch (f.name) {
    case 'string': return asText(v);
    case 'number': return each((x) => {
      const n = typeof x === 'string' && !x.trim() ? NaN : Number(x);
      if (!Number.isFinite(n)) throw new Error(`"${asText(x).slice(0, 40)}" không phải số`);
      return n;
    });
    case 'bool': return each((x) => {
      const s = asText(x).trim().toLowerCase();
      if (['true', '1', 'yes'].includes(s)) return true;
      if (['false', '0', 'no', ''].includes(s)) return false;
      throw new Error(`"${s.slice(0, 40)}" không phải true / false`);
    });
    case 'date': return each((x) => formatTimePattern(toMs(x, 'date'), String(f.args[0] ?? 'dd/MM/yyyy HH:mm:ss'), String(f.args[1] ?? '')));
    case 'iso': return each((x) => new Date(toMs(x, 'iso')).toISOString());
    case 'epoch': return each((x) => Math.floor(toMs(x, 'epoch') / 1000));
    case 'epochms': return each((x) => toMs(x, 'epochms'));
    case 'first': return Array.isArray(v) ? v[0] : v;
    case 'join': return Array.isArray(v) ? v.map(asText).join(String(f.args[0] ?? ', ')) : asText(v);
    case 'replace': return each((x) => asText(x).split(String(f.args[0])).join(String(f.args[1])));
    case 'trim': return each((x) => asText(x).trim());
    case 'upper': return each((x) => asText(x).toUpperCase());
    case 'lower': return each((x) => asText(x).toLowerCase());
    case 'json': return JSON.stringify(v);
    case 'base64': return CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse(asText(v)));
    case 'hmac': return CryptoJS.HmacSHA256(asText(v), String(f.args[0])).toString();
    case 'sha256': return CryptoJS.SHA256(asText(v)).toString();
    case 'md5': return CryptoJS.MD5(asText(v)).toString();
    default: return v; // raw — chỉ có nghĩa với URL
  }
}

/** Dòng dữ liệu gốc: bỏ phần nối `~alias` gắn thêm. */
const ownRow = (row: Record<string, unknown>) =>
  plainJson(Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('~'))));

/** Giá trị cuối cùng của một thẻ (sau bộ lọc). Ném lỗi nếu biểu thức / bộ lọc hỏng. */
export function tagValue(tag: TplTag, ctx: RenderCtx): unknown {
  let v: unknown;
  if (tag.kind === 'expr') {
    v = ctx.expr(tag.ref);
    const err = fnErrorOf(v);
    if (err !== null) throw new Error(`{{${tag.raw}}}: ${err}`);
  } else if (tag.kind === 'special') v = tag.ref === '$row' ? ownRow(ctx.row) : ctx.special(tag.ref);
  else v = plainJson(collectByPath(ctx.row, tag.ref));
  try { for (const f of tag.filters) v = applyFilter(v, f); }
  catch (e) { throw new Error(`{{${tag.raw}}}: ${(e as Error).message}`); }
  return v;
}

export interface Rendered {
  text: string;
  /** Thẻ không có giá trị ở dòng này. */
  missing: string[];
}

/** Đã qua phần host chưa: từ đây trở đi giá trị phải encode; trước đó (`{{webhook_url}}`, `https://{{host}}`) thì không. */
const PAST_HOST = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*[/?#]/i;

export function renderTemplate(t: Template, ctx: RenderCtx, mode: 'text' | 'url' | 'json'): Rendered {
  let text = '';
  const missing: string[] = [];
  let inString = false; // chỉ dùng cho JSON: đang ở trong "…" của khuôn
  for (const p of t.parts) {
    if (typeof p === 'string') {
      if (mode === 'json') {
        for (let i = 0; i < p.length; i++) {
          if (inString && p[i] === '\\') i++;
          else if (p[i] === '"') inString = !inString;
        }
      }
      text += p;
      continue;
    }
    const v = tagValue(p, ctx);
    if (isMissing(v)) missing.push(p.raw);
    if (mode === 'json') text += inString ? JSON.stringify(asText(v)).slice(1, -1) : JSON.stringify(v ?? null);
    else if (mode === 'url' && PAST_HOST.test(text) && !p.filters.some((f) => f.name === 'raw')) text += encodeURIComponent(asText(v));
    else text += asText(v);
  }
  return { text, missing };
}

/** Bảng field → object: khoá "a.b" thành object lồng nhau; ô chỉ gồm đúng một thẻ thì giữ nguyên kiểu. */
export function renderFields(rows: { key: Template; value: Template }[], ctx: RenderCtx): { value: Record<string, unknown>; missing: string[] } {
  const out: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const r of rows) {
    const key = renderTemplate(r.key, ctx, 'text');
    missing.push(...key.missing);
    let v: unknown;
    const only = r.value.parts.length === 1 ? r.value.parts[0] : null;
    if (only && typeof only !== 'string') {
      v = tagValue(only, ctx) ?? null;
      if (v === null) missing.push(only.raw);
    } else {
      const x = renderTemplate(r.value, ctx, 'text');
      missing.push(...x.missing);
      v = x.text;
    }
    const path = key.text.split('.');
    let cur = out;
    path.slice(0, -1).forEach((k) => {
      const next = Object.prototype.hasOwnProperty.call(cur, k) ? cur[k] : undefined;
      if (!next || typeof next !== 'object' || Array.isArray(next)) cur[k] = {};
      cur = cur[k] as Record<string, unknown>;
    });
    cur[path[path.length - 1]] = v;
  }
  return { value: out, missing };
}
