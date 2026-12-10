// BIẾN TRUY VẤN cho tab ES → Dữ liệu: body _search được phép chứa `{{q1.tenantId}}`, trong đó `q1` là một query
// khai sẵn chạy ở NƠI KHÁC (ES · Mongo · PG, kết nối nào cũng được). Bấm Search thì:
//   1. chạy q1 → lấy mọi giá trị của field `tenantId` trong kết quả, bỏ trùng
//   2. thay vào body rồi mới gửi _search
//
// Cách thay (theo VỊ TRÍ của placeholder):
//   · đứng trần        "terms": { "tenantId": {{q1.tenantId}} }   → mảng JSON  ["t1","t2"]   (PG: 't1', 't2' — dùng trong IN (…))
//   · nguyên một chuỗi "term":  { "tenantId": "{{q1.tenantId}}" } → giá trị ĐẦU TIÊN, giữ kiểu (số vẫn là số)
//   · lẫn trong chuỗi  "abc-{{q1.tenantId}}"                      → giá trị đầu tiên, dán vào chuỗi
// NGOẠI LỆ: nguyên một chuỗi nhưng đứng ở chỗ BẮT BUỘC là mảng — `"$in": "{{q1}}"`, `"$nin"`, `"$all"` của Mongo,
// `"terms": {"f": "{{q1}}"}` của ES — thì vẫn ra MẢNG. Người dùng hay giữ dấu nháy cho JSON hợp lệ; lấy một giá
// trị ở đó chỉ sinh lỗi "$in needs an array" chứ không bao giờ là ý muốn.
// `{{q1}}` (không ghi field) = dùng field mặc định khai ở biến.
//
// KẾT QUẢ AGGS (chỉ biến ES): field bắt đầu bằng `aggs.` (hoặc `aggregations.`) thì lấy giá trị trong phần
// `aggregations` của response thay vì trong các hit — `{{q1.aggs.by_tenant.key}}` = key của mọi bucket của agg
// `by_tenant`. Tự đi xuyên qua `buckets` nên agg con viết thẳng: `aggs.by_tenant.by_user.key`; agg metric thì
// `aggs.total.value`; composite: `aggs.c.key.tenant`. Phần aggs chạy MỘT lần với size 0 (không quét hit).
//
// HÀM XỬ LÝ (không bắt buộc): `{{q1.tenant_id | oid}}` — mỗi giá trị đi qua hàm trước khi thay vào. Không ghi `| …`
// thì lấy nguyên giá trị query nguồn trả về, như trước. Nối được nhiều hàm (`| trim | oid`); danh sách ở PIPE_FNS.
// Đặt ở CHỖ DÙNG chứ không ở biến: cùng một `q1.tenant_id` có thể vào `terms` của ES (cần chuỗi) lẫn `$in` trên
// `_id` của Mongo (cần ObjectId) — query nguồn vẫn chỉ chạy một lần.
// Giá trị không đổi được thì BÁO LỖI kèm giá trị đó; thêm `?` (`| oid?`) để bỏ qua giá trị sai và ghi lại số đã bỏ.
//
// CHUỖI BIẾN: query của q2 cũng được chứa `{{q1…}}` — chạy theo thứ tự phụ thuộc, vòng lặp bị chặn và báo rõ.
// Mỗi biến chạy MỘT lần cho mỗi lượt resolve dù được dùng ở nhiều chỗ / nhiều field.
//
// Giới hạn: số giá trị khác nhau tối đa của một field (mặc định 10.000; `terms` của ES mặc định nhận tối đa 65.536)
// và số dòng quét tối đa của query nguồn. VƯỢT là báo lỗi — không cắt bớt âm thầm, vì kết quả thiếu mà trông như đủ
// còn tệ hơn không có kết quả.
//
// TAB LÀM BIẾN: tên bắt đầu bằng `@` (`{{@orders.customerId}}`) là một tab query đang mở, không phải biến khai sẵn —
// lib/tabVars dựng nó thành biến ảo rồi nối vào danh sách trước khi resolve. Mọi luật ở trên áp y nguyên.
//
// Danh sách biến lưu như preset (configs/presets.json, nhóm 'es.queryvars'). Browser-only.

import { readLocal } from './localKeys';
import { persistPresets } from './presetSync';
import { findMongo, aggregateMongo, withIdCursor } from './mongo';
import { scrollStartEs, scrollNextEs, scrollClearEs, searchEs } from './es';
import { queryPg } from './pg';
import { parseRows } from '@/components/export/exportRun';
import { collectByPath } from './mongoReport';

const STORE_KEY = 'es.queryvars';

export type QueryVarKind = 'es' | 'mongo' | 'pg';

export interface QueryVar {
  id: string;
  /** Tên dùng trong placeholder: chữ cái/gạch dưới rồi tới chữ/số/gạch dưới. */
  name: string;
  connectionId: string;
  kind: QueryVarKind;
  /** Mongo / PG: database. ES: trống. */
  db: string;
  /** ES: index/alias · Mongo: collection · PG: không dùng (bảng nằm trong SQL). */
  object: string;
  /** ES: body _search (trống = match_all) · Mongo: filter EJSON, hoặc pipeline `[…]` để aggregate · PG: SELECT. */
  query: string;
  /** Field lấy giá trị khi placeholder không ghi field (`{{q1}}`). */
  field: string;
  /** Số giá trị khác nhau tối đa của một field (trống = DEFAULT_MAX). */
  max?: number;
  /** Ghi chú của người dùng (biến dùng làm gì) — chỉ để hiển thị. */
  note?: string;
}

export const DEFAULT_MAX = 10_000;
/** Trần cứng — `terms` của ES mặc định không nhận quá 65.536 giá trị. */
export const HARD_MAX = 65_536;
/** Số dòng quét tối đa của một query nguồn. */
const SCAN_MAX = 200_000;
const PAGE = 200;
/** PG: queryPg tự cắt ở 500 dòng/lần (QUERY_ROWS_MAX) — lật trang theo đúng cỡ đó. */
const PG_PAGE = 500;

const NAME_RE = /^[A-Za-z_]\w*$/;
/** `{{ name }}` · `{{ name.field.path }}` · `{{ name.field | fn | fn:arg }}` — phần sau `|` không bắt buộc. */
const REF_RE = /\{\{\s*(@?[A-Za-z_]\w*)(?:\.([^\s{}|]+?))?\s*(?:\|([^{}]*))?\}\}/y;

export type Prim = string | number | boolean;
/** Giá trị sau hàm xử lý: vẫn là giá trị đơn, hoặc EJSON của Mongo (`oid` / `date`). */
export type VarOut = Prim | { $oid: string } | { $date: string };

// ── Hàm xử lý sau dấu `|` ──────────────────────────────────────────────────────

interface PipeFn {
  name: string;
  /** Mô tả ngắn hiện ở bảng gợi ý. */
  hint: string;
  /** Cần đối số sau dấu `:` (vd. `prefix:abc-`). */
  arg?: boolean;
  /** Ra EJSON — chỉ có nghĩa trong query Mongo, và không dán lẫn vào chuỗi được. */
  mongoOnly?: boolean;
  /** Có thể gặp giá trị không đổi được → có dạng nới `tên?`. */
  canFail?: boolean;
  apply: (x: VarOut, arg: string) => VarOut;
}

const OID_RE = /^[0-9a-f]{24}$/i;

/** Giá trị đơn dạng chuỗi; đã là EJSON (đứng sau oid/date) thì sai thứ tự hàm. */
function asText(x: VarOut, fn: string): string {
  if (typeof x === 'object') throw new Error(`"${fn}" phải đứng trước oid / date`);
  return String(x);
}

const PIPE_FNS: PipeFn[] = [
  {
    name: 'oid', hint: 'chuỗi 24 hex → ObjectId {"$oid": …}', mongoOnly: true, canFail: true,
    apply: (x) => {
      const s = asText(x, 'oid').trim();
      if (!OID_RE.test(s)) throw new Error('không phải ObjectId (24 ký tự hex)');
      return { $oid: s.toLowerCase() };
    },
  },
  { name: 'str', hint: 'đổi sang chuỗi (số 12 → "12")', apply: (x) => asText(x, 'str') },
  {
    name: 'num', hint: 'đổi sang số ("12" → 12)', canFail: true,
    apply: (x) => {
      const s = asText(x, 'num').trim();
      const n = Number(s);
      if (s === '' || typeof x === 'boolean' || !Number.isFinite(n)) throw new Error('không phải số');
      return n;
    },
  },
  {
    name: 'bool', hint: 'đổi sang true / false', canFail: true,
    apply: (x) => {
      const s = asText(x, 'bool').trim().toLowerCase();
      if (s === 'true' || s === '1') return true;
      if (s === 'false' || s === '0') return false;
      throw new Error('không phải true / false');
    },
  },
  {
    name: 'date', hint: 'mili-giây hoặc chuỗi ngày → Date {"$date": …}', mongoOnly: true, canFail: true,
    apply: (x) => {
      const s = asText(x, 'date').trim();
      const d = typeof x === 'number' ? new Date(x) : /^-?\d+$/.test(s) ? new Date(Number(s)) : new Date(s);
      if (typeof x === 'boolean' || s === '' || Number.isNaN(d.getTime())) throw new Error('không phải ngày giờ');
      return { $date: d.toISOString() };
    },
  },
  { name: 'trim', hint: 'bỏ khoảng trắng hai đầu', apply: (x) => asText(x, 'trim').trim() },
  { name: 'lower', hint: 'chữ thường', apply: (x) => asText(x, 'lower').toLowerCase() },
  { name: 'upper', hint: 'CHỮ HOA', apply: (x) => asText(x, 'upper').toUpperCase() },
  { name: 'prefix', hint: 'thêm vào đầu — prefix:abc-', arg: true, apply: (x, a) => a + asText(x, 'prefix') },
  { name: 'suffix', hint: 'thêm vào cuối — suffix:-abc', arg: true, apply: (x, a) => asText(x, 'suffix') + a },
];
const PIPE_BY_NAME = new Map(PIPE_FNS.map((f) => [f.name, f]));

export interface PipeFnInfo { name: string; hint: string; arg: boolean }

/** Hàm dùng được khi placeholder nằm trong query loại `target` (kèm dạng nới `tên?`) — cho bảng gợi ý sau `|`. */
export function pipeFnsFor(target: QueryVarKind): PipeFnInfo[] {
  const out: PipeFnInfo[] = [];
  for (const f of PIPE_FNS) {
    if (f.mongoOnly && target !== 'mongo') continue;
    out.push({ name: f.name, hint: f.hint, arg: !!f.arg });
    if (f.canFail) out.push({ name: `${f.name}?`, hint: `như ${f.name}, giá trị sai thì bỏ qua`, arg: false });
  }
  return out;
}

interface PipeCall { fn: PipeFn; arg: string; lenient: boolean }

/** Tách phần sau `|` thành chuỗi lời gọi. Trống (kể cả `{{q1 | }}` gõ dở) = không xử lý gì. */
export function parsePipes(raw: string): PipeCall[] {
  const out: PipeCall[] = [];
  for (const part of raw.split('|')) {
    const s = part.trim();
    if (!s) continue;
    const m = /^([A-Za-z]+)(\?)?(?:\s*:([\s\S]*))?$/.exec(s);
    const fn = m ? PIPE_BY_NAME.get(m[1].toLowerCase()) : undefined;
    if (!m || !fn) throw new Error(`không có hàm xử lý "${s}" — dùng được: ${PIPE_FNS.map((f) => f.name).join(', ')}`);
    if (fn.arg && m[3] === undefined) throw new Error(`"${fn.name}" cần đối số, vd. ${fn.name}:abc`);
    if (!fn.arg && m[3] !== undefined) throw new Error(`"${fn.name}" không nhận đối số`);
    // Đối số: bỏ khoảng trắng hai đầu; muốn giữ khoảng trắng thì bọc nháy đơn — prefix:'abc '.
    let arg = (m[3] ?? '').trim();
    if (arg.length >= 2 && arg.startsWith("'") && arg.endsWith("'")) arg = arg.slice(1, -1);
    out.push({ fn, arg, lenient: !!m[2] });
  }
  return out;
}

const refLabel = (r: { name: string; path: string; pipe: string }) =>
  `{{${r.name}${r.path ? `.${r.path}` : ''}${r.pipe.trim() ? ` | ${r.pipe.trim()}` : ''}}}`;

/** Lời gọi của một placeholder, đã kiểm hợp với nơi nó đứng. Ném lỗi có nhãn placeholder. */
function pipesOf(r: VarRef, target: QueryVarKind): PipeCall[] {
  if (!r.pipe.trim()) return [];
  let calls: PipeCall[];
  try { calls = parsePipes(r.pipe); } catch (e) { throw new Error(`${refLabel(r)}: ${(e as Error).message}`); }
  const ejson = calls.find((c) => c.fn.mongoOnly);
  if (ejson && calls[calls.length - 1] !== ejson) {
    throw new Error(`${refLabel(r)}: "${ejson.fn.name}" phải đứng cuối chuỗi hàm (các hàm khác phải đứng trước oid / date)`);
  }
  if (ejson && target !== 'mongo') {
    throw new Error(`${refLabel(r)}: "${ejson.fn.name}" chỉ dùng được trong query MongoDB (ES / PG không có kiểu này)`);
  }
  if (ejson && r.inString === 'part') {
    throw new Error(`${refLabel(r)}: "${ejson.fn.name}" ra một object nên không dán lẫn vào chuỗi được — để placeholder đứng riêng`);
  }
  return calls;
}

/** Áp chuỗi hàm lên từng giá trị rồi bỏ trùng lại. `skipped` = số giá trị bị dạng nới `?` bỏ qua. */
function applyPipes(vals: Prim[], calls: PipeCall[], label: string): { out: VarOut[]; skipped: number } {
  const seen = new Map<string, VarOut>();
  let skipped = 0;
  next: for (const v of vals) {
    let x: VarOut = v;
    for (const c of calls) {
      try { x = c.fn.apply(x, c.arg); }
      catch (e) {
        if (c.lenient) { skipped++; continue next; }
        throw new Error(`${label}: giá trị ${JSON.stringify(v)} ${(e as Error).message} — sửa query nguồn, hoặc viết "${c.fn.name}?" để bỏ qua giá trị sai`);
      }
    }
    const k = JSON.stringify(x);
    if (!seen.has(k)) seen.set(k, x);
  }
  return { out: [...seen.values()], skipped };
}

// ── Lưu trữ ────────────────────────────────────────────────────────────────────

function isVar(v: unknown): v is QueryVar {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return typeof p.id === 'string' && typeof p.name === 'string' && typeof p.connectionId === 'string'
    && (p.kind === 'es' || p.kind === 'mongo' || p.kind === 'pg') && typeof p.query === 'string';
}

export function loadQueryVars(): QueryVar[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed = JSON.parse(readLocal(STORE_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter(isVar).map((v) => ({ ...v, db: v.db ?? '', object: v.object ?? '', field: v.field ?? '' }))
      : [];
  } catch {
    return [];
  }
}

export function saveQueryVars(list: QueryVar[]): void {
  if (typeof window === 'undefined') return;
  persistPresets(STORE_KEY, list);
}

export function newQueryVar(existing: QueryVar[]): QueryVar {
  let n = existing.length + 1;
  while (existing.some((v) => v.name === `q${n}`)) n++;
  return {
    id: `qv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: `q${n}`, connectionId: '', kind: 'es', db: '', object: '', query: '', field: '',
  };
}

/** Tên các biến (trong `others`) mà query có dùng biến `name` — để cảnh báo trước khi xoá / đổi tên. */
export function varUsers(name: string, others: QueryVar[]): string[] {
  if (!NAME_RE.test(name)) return []; // tên hợp lệ chỉ có chữ/số/gạch dưới — không cần escape regex
  const re = new RegExp(`\\{\\{\\s*${name}\\s*[.|}]`);
  return others.filter((x) => re.test(x.query)).map((x) => x.name);
}

/** Tên bắt đầu bằng `@` = tab query đang mở làm biến (lib/tabVars), không phải biến khai sẵn. */
export const isTabVarName = (name: string) => name.startsWith('@');

/** "Biến q1" / "Tab @orders" — tiền tố của mọi câu báo lỗi. */
export const varWho = (name: string) => (isTabVarName(name) ? `Tab ${name}` : `Biến ${name}`);

/** Lỗi cấu hình của một biến (null = hợp lệ). */
export function queryVarProblem(v: QueryVar, all: QueryVar[]): string | null {
  if (isTabVarName(v.name)) {
    if (!v.connectionId) return 'tab chưa có kết nối';
    if (v.kind === 'es' && !v.object.trim()) return 'tab chưa chọn index';
    if (v.kind === 'mongo' && !v.object.trim()) return 'tab chưa chọn collection';
    if (v.kind === 'pg' && !v.db.trim()) return 'tab chưa chọn database';
    if (v.kind === 'pg' && !v.query.trim()) return 'tab chưa có câu SQL';
    return null;
  }
  if (!NAME_RE.test(v.name)) return 'tên chỉ gồm chữ, số, gạch dưới và không bắt đầu bằng số';
  if (all.some((x) => x.id !== v.id && x.name === v.name)) return `trùng tên "${v.name}"`;
  if (!v.connectionId) return 'chưa chọn kết nối';
  if ((v.kind === 'mongo' || v.kind === 'pg') && !v.db.trim()) return 'chưa chọn database';
  if (v.kind === 'es' && !v.object.trim()) return 'chưa chọn index';
  if (v.kind === 'mongo' && !v.object.trim()) return 'chưa chọn collection';
  if (v.kind === 'pg' && !v.query.trim()) return 'chưa có câu SQL';
  return null;
}

const maxOf = (v: QueryVar) => Math.min(v.max && v.max > 0 ? v.max : DEFAULT_MAX, HARD_MAX);

// ── Quét placeholder ───────────────────────────────────────────────────────────

export interface VarRef {
  name: string;
  /** '' = field mặc định của biến. */
  path: string;
  /** Phần sau dấu `|` (nguyên văn), '' = không có hàm xử lý. */
  pipe: string;
  start: number;
  end: number;
  /** Placeholder nằm trong chuỗi: 'whole' = chiếm trọn chuỗi (start/end ôm cả hai dấu nháy) · 'part' = một phần. */
  inString: 'whole' | 'part' | null;
}

/**
 * Tìm placeholder, phân biệt trong/ngoài chuỗi. `quote` = ký tự mở chuỗi: `"` cho JSON, `'` cho SQL.
 * JSON có thoát bằng `\`; SQL thoát bằng `''` — quét bật/tắt hai lần liên tiếp nên tự đúng.
 */
export function findRefs(text: string, quote: '"' | "'"): VarRef[] {
  const out: VarRef[] = [];
  let strStart = -1; // vị trí dấu nháy mở của chuỗi đang ở trong, -1 = ngoài chuỗi
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{' && text[i + 1] === '{') {
      REF_RE.lastIndex = i;
      const m = REF_RE.exec(text);
      if (m) {
        const end = i + m[0].length;
        const ref = { name: m[1], path: m[2] ?? '', pipe: m[3] ?? '' };
        if (strStart < 0) out.push({ ...ref, start: i, end, inString: null });
        else if (strStart === i - 1 && text[end] === quote) {
          out.push({ ...ref, start: i - 1, end: end + 1, inString: 'whole' });
          strStart = -1;
          i = end; // đã ăn luôn dấu nháy đóng
          continue;
        } else out.push({ ...ref, start: i, end, inString: 'part' });
        i = end - 1;
        continue;
      }
    }
    if (strStart >= 0) {
      if (quote === '"' && c === '\\') { i++; continue; }
      if (c === quote) strStart = -1;
    } else if (c === quote) strStart = i;
  }
  return out;
}

export const hasRefs = (text: string) => /\{\{\s*@?[A-Za-z_]/.test(text);

/**
 * Đổi placeholder trần thành chuỗi giữ chỗ để body vẫn là JSON hợp lệ — cho Format và kiểm tra cú pháp.
 * `restore` trả placeholder về đúng chỗ sau khi format.
 */
export function maskRefs(text: string): { masked: string; restore: (formatted: string) => string } {
  const refs = findRefs(text, '"').filter((r) => r.inString === null);
  if (!refs.length) return { masked: text, restore: (s) => s };
  const originals: string[] = [];
  let masked = '';
  let at = 0;
  for (const r of refs) {
    masked += `${text.slice(at, r.start)}"⁣var${originals.length}⁣"`;
    originals.push(text.slice(r.start, r.end));
    at = r.end;
  }
  masked += text.slice(at);
  return {
    masked,
    restore: (s) => s.replace(/"⁣var(\d+)⁣"/g, (_, n: string) => originals[Number(n)] ?? ''),
  };
}

/**
 * Lỗi viết placeholder hay gặp mà nếu để chạy thì ra lỗi cú pháp khó hiểu, hoặc tệ hơn là chạy được mà sai âm thầm.
 * Trả câu báo kèm cách viết đúng; null = không thấy lỗi.
 *   · `$oid{{q1.x}}` / `{"$oid": {{q1.x}}}` / `{"$oid": "{{q1.x}}"}` → ObjectId phải dùng hàm: `{{q1.x | oid}}`
 *   · `[{{q1.x}}]`  → placeholder trần đã là mảng, bọc thêm `[ ]` thành mảng lồng mảng (Mongo `$in` khớp 0 dòng)
 */
export function refMistake(text: string, r: VarRef): string | null {
  const label = refLabel(r);
  const before = text.slice(Math.max(0, r.start - 40), r.start);
  const after = text.slice(r.end, r.end + 40);
  const fixed = `{{${r.name}${r.path ? `.${r.path}` : ''} | ${r.pipe.trim() ? `${r.pipe.trim()} | ` : ''}oid}}`;
  if (/\$oid\s*"?\s*:?\s*"?\s*$/.test(before)) {
    const wrapped = /\{\s*"\$oid"\s*:\s*$/.test(before.replace(/"$/, ''));
    return `${label}: không ghép "$oid" với placeholder${wrapped ? ' (kiểu {"$oid": …})' : ''} — muốn đổi giá trị thành ObjectId thì dùng hàm oid: `
      + `viết ${fixed} ở chỗ cần, vd. {"_id": {"$in": ${fixed}}}`;
  }
  if (r.inString === null && /\[\s*$/.test(before) && /^\s*\]/.test(after)) {
    return `${label}: bỏ cặp [ ] bao quanh — placeholder đứng trần đã ra cả MẢNG giá trị, bọc thêm [ ] thành mảng lồng mảng`
      + ` (vd. $in sẽ không khớp dòng nào). Viết: "$in": ${label}`;
  }
  return null;
}

// ── Chạy query nguồn ───────────────────────────────────────────────────────────

/** `name.keyword` → `name`: giá trị lấy từ _source, không có field con `.keyword`. */
const sourcePath = (p: string) => p.trim().replace(/\.keyword$/i, '');

/** Gom giá trị primitive (bỏ trùng, giữ thứ tự gặp) theo từng path. */
class Collector {
  readonly sets = new Map<string, Map<string, Prim>>();
  scanned = 0;
  constructor(private readonly v: QueryVar, paths: string[]) {
    for (const p of paths) this.sets.set(p, new Map());
  }
  add(doc: unknown) {
    if (++this.scanned > SCAN_MAX) {
      throw new Error(`query nguồn trả hơn ${SCAN_MAX.toLocaleString('en-US')} dòng — thu hẹp điều kiện lại`);
    }
    for (const path of this.sets.keys()) {
      if (this.v.kind === 'es' && isAggPath(path)) continue; // lấy từ aggregations, không từ hit
      const raw = collectByPath(doc, sourcePath(path));
      this.addValues(path, Array.isArray(raw) ? raw.flat(Infinity) : [raw]);
    }
  }
  /** Thêm giá trị của một path (giá trị không phải string/number/boolean bị bỏ qua). */
  addValues(path: string, vals: unknown[]) {
    const set = this.sets.get(path);
    if (!set) return;
    for (const x of vals) {
      if (typeof x !== 'string' && typeof x !== 'number' && typeof x !== 'boolean') continue;
      const k = `${typeof x}:${x}`;
      if (set.has(k)) continue;
      if (set.size >= maxOf(this.v)) {
        throw new Error(`field "${path}" có hơn ${maxOf(this.v).toLocaleString('en-US')} giá trị khác nhau — thu hẹp query nguồn hoặc nâng "tối đa giá trị" của biến`);
      }
      set.set(k, x);
    }
  }
}

// ── Kết quả aggs của biến ES ───────────────────────────────────────────────────

const AGG_PREFIX_RE = /^(?:aggs|aggregations)\./i;

/** Field của biến ES trỏ vào kết quả aggs (`aggs.by_tenant.key`) thay vì vào hit. */
export const isAggPath = (p: string) => AGG_PREFIX_RE.test(p.trim());

/**
 * Giá trị trong `aggregations` theo path `tên_agg[.agg_con…].key|value|doc_count|…` (đã bỏ tiền tố `aggs.`).
 * Tự đi xuyên qua `buckets` (mảng, hoặc object khi agg `keyed`) nên không phải ghi `.buckets.`; ghi cũng được.
 * Agg đầu tiên không có trong kết quả thì báo lỗi kèm tên các agg đang có — gõ sai tên agg là lỗi hay gặp nhất.
 */
export function collectAggValues(aggs: unknown, path: string): unknown[] {
  const segs = path.trim().replace(AGG_PREFIX_RE, '').split('.').filter(Boolean);
  const root = aggs && typeof aggs === 'object' ? (aggs as Record<string, unknown>) : {};
  if (!segs.length) throw new Error(`"${path}" thiếu tên agg — vd. aggs.ten_agg.key`);
  if (!(segs[0] in root)) {
    const have = Object.keys(root);
    throw new Error(`kết quả không có agg "${segs[0]}" — ${have.length ? `đang có: ${have.join(', ')}` : 'body của biến không có aggs'}`);
  }
  const out: unknown[] = [];
  const walk = (node: unknown, i: number) => {
    if (Array.isArray(node)) { for (const x of node) walk(x, i); return; }
    if (i === segs.length) { out.push(node); return; }
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (segs[i] in o) { walk(o[segs[i]], i + 1); return; }
    const b = o.buckets;
    if (b && typeof b === 'object') {
      // Bucket bị cắt bớt thì danh sách giá trị THIẾU mà trông như đủ — báo lỗi thay vì lấy âm thầm.
      // terms mặc định chỉ trả 10 bucket.
      const name = segs[i - 1] ?? '';
      const n = Array.isArray(b) ? b.length : Object.keys(b).length;
      if (Number(o.sum_other_doc_count) > 0) {
        throw new Error(`agg "${name}" chỉ trả ${n} bucket, còn ${Number(o.sum_other_doc_count).toLocaleString('en-US')} doc thuộc các bucket khác bị cắt — `
          + `thêm "size" vào agg (vd. "terms": {"field": …, "size": 10000}; terms mặc định chỉ 10)`);
      }
      // (composite không kiểm được ở đây: ES trả after_key cả ở trang cuối.)
      walk(Array.isArray(b) ? b : Object.values(b), i);
    }
  };
  walk(root, 0);
  if (!out.length) {
    const miss = aggMiss(root, segs);
    if (miss) {
      const tip = miss.seg === 'value' && miss.have.includes('key')
        ? ` — agg chia bucket (terms…) có giá trị ở ".key", ".value" chỉ dành cho agg metric (sum, avg…): viết aggs.${segs.slice(0, -1).join('.')}.key`
        : '';
      throw new Error(`"${path}" không ra giá trị nào: trong "${miss.at}" không có "${miss.seg}" — có: ${miss.have.join(', ') || '(trống)'}${tip}`);
    }
  }
  return out;
}

/**
 * Path aggs không ra giá trị nào: tìm chỗ ĐẦU TIÊN gõ sai (đoạn path không có trong kết quả, kể cả sau khi đã
 * đi xuyên buckets) để báo "trong X không có Y — có: …". null = path đúng, chỉ là không có bucket nào (hợp lệ).
 */
function aggMiss(root: Record<string, unknown>, segs: string[]): { at: string; seg: string; have: string[] } | null {
  let nodes: unknown[] = [root];
  for (let i = 0; i < segs.length; i++) {
    const next: unknown[] = [];
    const seen: Record<string, unknown>[] = [];
    const visit = (n: unknown) => {
      if (Array.isArray(n)) { n.forEach(visit); return; }
      if (!n || typeof n !== 'object') return;
      const o = n as Record<string, unknown>;
      if (segs[i] in o) { next.push(o[segs[i]]); return; }
      const b = o.buckets;
      if (b && typeof b === 'object') { (Array.isArray(b) ? b : Object.values(b)).forEach(visit); return; }
      seen.push(o);
    };
    nodes.forEach(visit);
    if (!next.length) {
      if (!seen.length) return null; // không có bucket nào — kết quả rỗng hợp lệ
      const have = [...new Set(seen.flatMap((o) => Object.keys(o)))].filter((k) => k !== 'buckets');
      return { at: i === 0 ? 'aggs' : `aggs.${segs.slice(0, i).join('.')}`, seg: segs[i], have };
    }
    nodes = next;
  }
  return null;
}

const BUCKET_AGGS = new Set([
  'terms', 'multi_terms', 'significant_terms', 'rare_terms', 'histogram', 'date_histogram', 'auto_date_histogram',
  'variable_width_histogram', 'range', 'date_range', 'ip_range', 'filters', 'composite', 'geohash_grid', 'geotile_grid',
  'adjacency_matrix',
]);
const SINGLE_BUCKET_AGGS = new Set(['filter', 'global', 'missing', 'nested', 'reverse_nested', 'sampler', 'diversified_sampler', 'children', 'parent']);
const VALUE_AGGS = new Set([
  'avg', 'sum', 'min', 'max', 'value_count', 'cardinality', 'median_absolute_deviation', 'weighted_avg',
  'avg_bucket', 'sum_bucket', 'min_bucket', 'max_bucket', 'bucket_script', 'cumulative_sum', 'derivative',
]);
const STATS_AGGS = new Set(['stats', 'extended_stats']);

export interface AggPathOption { path: string; hint: string }

/**
 * Các field `aggs.…` chọn được, suy từ phần `aggs` / `aggregations` của body _search (chưa chạy query) — cho ô
 * "Field mặc định" của biến ES. Body có placeholder trần vẫn đọc được (maskRefs); body hỏng thì trả rỗng.
 */
export function aggPathOptions(body: string): AggPathOption[] {
  let parsed: unknown;
  try { parsed = JSON.parse(maskRefs(body).masked); } catch { return []; }
  const out: AggPathOption[] = [];
  const walk = (defs: unknown, prefix: string) => {
    if (!defs || typeof defs !== 'object' || Array.isArray(defs)) return;
    for (const [name, def] of Object.entries(defs as Record<string, unknown>)) {
      if (!def || typeof def !== 'object') continue;
      const d = def as Record<string, unknown>;
      const type = Object.keys(d).find((k) => k !== 'aggs' && k !== 'aggregations' && k !== 'meta') ?? '';
      const base = `${prefix}.${name}`;
      if (BUCKET_AGGS.has(type)) {
        if (type === 'composite') {
          const sources = (d.composite as { sources?: unknown })?.sources;
          for (const src of Array.isArray(sources) ? sources : []) {
            for (const k of Object.keys((src ?? {}) as object)) out.push({ path: `${base}.key.${k}`, hint: `aggs · ${type} · key của nguồn ${k}` });
          }
        } else {
          out.push({ path: `${base}.key`, hint: `aggs · ${type} · key của từng bucket` });
          if (type === 'date_histogram' || type === 'date_range' || type === 'auto_date_histogram') {
            out.push({ path: `${base}.key_as_string`, hint: `aggs · ${type} · key dạng chuỗi ngày` });
          }
        }
        out.push({ path: `${base}.doc_count`, hint: `aggs · ${type} · số doc của từng bucket` });
      } else if (SINGLE_BUCKET_AGGS.has(type)) {
        out.push({ path: `${base}.doc_count`, hint: `aggs · ${type} · số doc` });
      } else if (VALUE_AGGS.has(type)) {
        out.push({ path: `${base}.value`, hint: `aggs · ${type}` });
      } else if (STATS_AGGS.has(type)) {
        for (const k of ['min', 'max', 'avg', 'sum', 'count']) out.push({ path: `${base}.${k}`, hint: `aggs · ${type} · ${k}` });
      } else if (type) {
        out.push({ path: base, hint: `aggs · ${type}` });
      }
      walk(d.aggs ?? d.aggregations, base);
    }
  };
  const root = parsed as Record<string, unknown> | null;
  walk(root?.aggs ?? root?.aggregations, 'aggs');
  return out;
}

/** Nơi nhận từng dòng của query nguồn: gom giá trị (Collector) hoặc giữ nguyên dòng (fetchVarRows). */
interface RowSink { add: (doc: unknown) => void }

/** `paths` = field cần kéo về; null = lấy nguyên dòng. */
async function scanEs(v: QueryVar, body: string, paths: string[] | null, col: RowSink): Promise<void> {
  // Chỉ kéo về đúng các field cần; `_id` không nằm trong _source nhưng server luôn gắn kèm.
  const source = paths ? { source: JSON.stringify([...new Set(paths.map(sourcePath))]) } : {};
  let scrollId: string | null = null;
  try {
    let page = await scrollStartEs(v.connectionId, v.object, { body, size: PAGE, ...source });
    for (;;) {
      scrollId = page.scrollId;
      for (const d of parseRows(page.docs)) col.add(d);
      if (page.docs.length === 0 || !page.scrollId) return;
      page = await scrollNextEs(v.connectionId, page.scrollId);
    }
  } finally {
    if (scrollId) void scrollClearEs(v.connectionId, scrollId);
  }
}

async function scanMongo(v: QueryVar, query: string, paths: string[] | null, col: RowSink): Promise<void> {
  const q = query.trim();
  if (q.startsWith('[')) {
    // Pipeline aggregate — server trả tối đa 500 dòng, không lật trang được.
    const r = await aggregateMongo(v.connectionId, v.db, v.object, q);
    if (r.capped) throw new Error('pipeline trả hơn 500 dòng — thêm $group / $limit để gọn lại');
    for (const d of parseRows(r.docs)) col.add(d);
    return;
  }
  const filter = q || '{}';
  // _id luôn về theo mặc định của Mongo (cần cho cursor). Bỏ path con khi đã có path cha — "a" và "a.b" cùng lúc
  // là lỗi "Path collision".
  const top = [...new Set((paths ?? []).map(sourcePath))];
  const keep = top.filter((p) => !top.some((o) => o !== p && p.startsWith(`${o}.`)));
  const projection = paths ? JSON.stringify(Object.fromEntries(keep.map((p) => [p, 1]))) : '';
  // Lật trang theo _id (keyset) — xem withIdCursor.
  let lastId: unknown;
  for (;;) {
    const r = await findMongo(v.connectionId, v.db, v.object, {
      filter: lastId === undefined ? filter : withIdCursor(filter, lastId),
      projection, sort: '{"_id":1}', limit: PAGE, skip: 0,
    });
    const rows = parseRows(r.docs);
    for (const d of rows) col.add(d);
    const next = rows.length ? rows[rows.length - 1]._id : undefined;
    if (!r.hasMore || next === undefined || JSON.stringify(next) === JSON.stringify(lastId)) return;
    lastId = next;
  }
}

async function scanPg(v: QueryVar, sql: string, col: RowSink): Promise<void> {
  const inner = sql.trim().replace(/;+\s*$/, '');
  // ORDER BY 1 cho thứ tự ổn định giữa các trang; cột đầu không sắp được (json…) thì bỏ.
  let order = ' ORDER BY 1';
  for (let offset = 0; ; offset += PG_PAGE) {
    const run = () => queryPg(v.connectionId, v.db, `SELECT * FROM (\n${inner}\n) __v${order} LIMIT ${PG_PAGE} OFFSET ${offset}`);
    let r;
    try { r = await run(); }
    catch (e) {
      if (!order || offset > 0) throw e;
      order = '';
      r = await run();
    }
    for (const d of parseRows(r.rows)) col.add(d);
    if (r.rows.length < PG_PAGE) return;
  }
}

// ── Resolve ────────────────────────────────────────────────────────────────────

export interface VarStat {
  name: string;
  path: string;
  count: number;
  /** Số dòng query nguồn đã quét. */
  scanned: number;
  tookMs: number;
  /** Số giá trị bị hàm xử lý dạng nới (`| oid?`) bỏ qua vì sai kiểu. */
  skipped?: number;
}

export interface ResolveResult {
  text: string;
  stats: VarStat[];
}

const quoteOf = (kind: QueryVarKind) => (kind === 'pg' ? "'" : '"');

const pgLit = (x: Prim) => (typeof x === 'number' ? String(x) : typeof x === 'boolean' ? (x ? 'TRUE' : 'FALSE') : `'${x.replace(/'/g, "''")}'`);

/** Ngay trước placeholder là chỗ chỉ nhận MẢNG: `"$in": ` / `"$nin": ` / `"$all": ` (Mongo) hoặc `"terms": {"field": ` (ES). */
const LIST_SLOT_RE = /(?:"\$(?:in|nin|all)"\s*:\s*|"terms"\s*:\s*\{\s*"[^"\\]*"\s*:\s*)$/;

/**
 * Thay placeholder trong `text` bằng giá trị đã có (đã qua hàm xử lý nếu placeholder ghi `| …`).
 * `target` = loại query mà `text` thuộc về — quyết định hàm nào dùng được.
 */
function substitute(
  text: string,
  quote: '"' | "'",
  target: QueryVarKind,
  lookup: (r: VarRef) => Prim[],
  onSkip?: (r: VarRef, n: number) => void,
): string {
  const refs = findRefs(text, quote);
  let out = '';
  let at = 0;
  for (const r of refs) {
    const raw = lookup(r);
    const label = refLabel(r);
    const calls = pipesOf(r, target);
    let vals: VarOut[] = raw;
    if (calls.length) {
      const done = applyPipes(raw, calls, label);
      vals = done.out;
      if (done.skipped) onSkip?.(r, done.skipped);
    }
    // SQL không bao giờ gặp EJSON: pipesOf đã chặn oid / date ngoài Mongo.
    const lit = (x: VarOut) => pgLit(x as Prim);
    let rep: string;
    if (r.inString === null || (r.inString === 'whole' && quote === '"' && LIST_SLOT_RE.test(text.slice(Math.max(0, r.start - 300), r.start)))) {
      rep = quote === "'" ? (vals.length ? vals.map(lit).join(', ') : 'NULL') : JSON.stringify(vals);
    } else {
      if (!vals.length) {
        throw new Error(raw.length
          ? `${label} không còn giá trị nào (mọi giá trị đều sai kiểu nên bị bỏ qua)`
          : `${label} không có giá trị nào (query nguồn không trả dòng nào có field này)`);
      }
      if (r.inString === 'whole') rep = quote === "'" ? lit(vals[0]) : JSON.stringify(vals[0]);
      else rep = quote === "'" ? String(vals[0]).replace(/'/g, "''") : JSON.stringify(String(vals[0])).slice(1, -1);
    }
    out += text.slice(at, r.start) + rep;
    at = r.end;
  }
  return out + text.slice(at);
}

/**
 * Chạy các biến mà `text` cần (kể cả biến mà biến đó cần), rồi trả `text` đã thay.
 * `quote`: `"` khi `text` là JSON (body ES / filter Mongo), `'` khi là SQL.
 * Lỗi luôn có tiền tố tên biến để biết hỏng ở đâu.
 */
export async function resolveVars(
  text: string,
  vars: QueryVar[],
  opts: {
    quote?: '"' | "'";
    target?: QueryVarKind;
    onProgress?: (msg: string) => void;
    /** Tên `@…` của tab đang chạy (nếu `text` là query của một tab) — để chặn tab gọi lại chính nó qua tab khác. */
    self?: string;
  } = {},
): Promise<ResolveResult> {
  const quote = opts.quote ?? '"';
  /** Loại query của `text` — mặc định theo dấu nháy: SQL → pg, JSON → es (body _search). */
  const target = opts.target ?? (quote === "'" ? 'pg' : 'es');
  if (!hasRefs(text)) return { text, stats: [] };
  const byName = new Map(vars.map((v) => [v.name, v]));
  const pathOf = (r: VarRef) => r.path || byName.get(r.name)?.field.trim() || '';

  // 1. Các field cần của từng biến + kiểm tra khai báo / vòng lặp.
  const need = new Map<string, Set<string>>();
  const visit = (src: string, q: '"' | "'", kind: QueryVarKind, stack: string[]) => {
    for (const r of findRefs(src, q)) {
      const mistake = refMistake(src, r);
      if (mistake) throw new Error(mistake);
      pipesOf(r, kind); // hàm xử lý viết sai thì báo ngay, trước khi chạy query nào
      const v = byName.get(r.name);
      if (!v) {
        if (isTabVarName(r.name)) {
          const tabs = vars.filter((x) => isTabVarName(x.name) && x.name !== opts.self).map((x) => x.name);
          throw new Error(`Không có tab ${r.name} — tab đã đóng hoặc đã đổi tên.${tabs.length ? ` Các tab đang có: ${tabs.join(', ')}` : ''} (bấm "@ Tab" để xem và chèn)`);
        }
        throw new Error(`Biến {{${r.name}}} chưa được khai báo (mở "𝑥 Biến" để thêm)`);
      }
      if (stack.includes(r.name)) {
        const loop = [...stack, r.name];
        throw new Error(loop.length === 2 && loop[0] === loop[1]
          ? `${varWho(r.name)} không dùng được chính nó`
          : `Tham chiếu vòng: ${loop.join(' → ')} — bỏ một chiều gọi để hết vòng lặp`);
      }
      const p = pathOf(r);
      if (!p) {
        throw new Error(isTabVarName(r.name)
          ? `{{${r.name}}} phải ghi field cần lấy — viết {{${r.name}.tên_field}}`
          : `{{${r.name}}} không ghi field và biến cũng chưa khai field mặc định — viết {{${r.name}.tên_field}}`);
      }
      const first = !need.has(r.name);
      if (first) need.set(r.name, new Set());
      need.get(r.name)!.add(p);
      if (first) {
        const problem = queryVarProblem(v, vars);
        if (problem) throw new Error(`${varWho(r.name)}: ${problem}`);
        visit(v.query, quoteOf(v.kind), v.kind, [...stack, r.name]);
      }
    }
  };
  visit(text, quote, target, opts.self ? [opts.self] : []);

  // 2. Chạy mỗi biến đúng một lần; biến phụ thuộc chờ biến nó cần. Các nhánh độc lập chạy song song.
  const runs = new Map<string, Promise<{ sets: Map<string, Prim[]>; stat: Omit<VarStat, 'path' | 'count'> }>>();
  const values = new Map<string, Map<string, Prim[]>>();
  const skips = new Map<string, number>();
  const onSkip = (r: VarRef, n: number) => {
    const k = `${r.name}\u0000${pathOf(r)}`;
    skips.set(k, Math.max(skips.get(k) ?? 0, n));
  };
  const exec = (name: string) => {
    let p = runs.get(name);
    if (!p) {
      p = (async () => {
        const v = byName.get(name)!;
        const q = quoteOf(v.kind);
        const deps = [...new Set(findRefs(v.query, q).map((r) => r.name))];
        await Promise.all(deps.map(exec));
        let query: string;
        try { query = substitute(v.query, q, v.kind, (r) => values.get(r.name)?.get(pathOf(r)) ?? [], onSkip); }
        catch (e) { throw new Error(`${varWho(name)}: ${(e as Error).message}`); }
        const paths = [...need.get(name)!];
        const col = new Collector(v, paths);
        opts.onProgress?.(`Đang chạy ${isTabVarName(name) ? `tab ${name}` : `biến ${name}`}…`);
        const t0 = Date.now();
        try {
          if (v.kind === 'es') {
            const hitPaths = paths.filter((p) => !isAggPath(p));
            const aggPaths = paths.filter(isAggPath);
            if (hitPaths.length) await scanEs(v, query, hitPaths, col);
            if (aggPaths.length) {
              // Một lần _search size 0, lấy nguyên aggregations (không cắt bớt bucket).
              let parsed: Record<string, unknown> = {};
              try { parsed = JSON.parse(query.trim() || '{}'); } catch { /* để server báo lỗi cú pháp */ }
              if (parsed && !parsed.aggs && !parsed.aggregations) {
                throw new Error(`field "${aggPaths[0]}" lấy từ kết quả aggs nhưng body của biến không có "aggs" — thêm aggs vào body, hoặc bỏ tiền tố "aggs." để lấy từ hit`);
              }
              const r =await searchEs(v.connectionId, v.object, { body: query.trim() || '{}', aggsFull: true });
              const aggs: unknown = r.aggs ? JSON.parse(r.aggs.json) : {};
              col.scanned++;
              for (const p of aggPaths) col.addValues(p, collectAggValues(aggs, p));
            }
          }
          else if (v.kind === 'mongo') await scanMongo(v, query, paths, col);
          else await scanPg(v, query, col);
        } catch (e) {
          throw new Error(`${varWho(name)}: ${(e as Error).message}`);
        }
        const sets = new Map([...col.sets].map(([k, m]) => [k, [...m.values()]]));
        values.set(name, sets);
        return { sets, stat: { name, scanned: col.scanned, tookMs: Date.now() - t0 } };
      })();
      runs.set(name, p);
    }
    return p;
  };
  const done = await Promise.all([...need.keys()].map(exec));

  const out = substitute(text, quote, target, (r) => values.get(r.name)?.get(pathOf(r)) ?? [], onSkip);
  const stats: VarStat[] = [];
  for (const { sets, stat } of done) {
    for (const [path, list] of sets) {
      const skipped = skips.get(`${stat.name}\u0000${path}`);
      stats.push({ ...stat, path, count: list.length, ...(skipped ? { skipped } : {}) });
    }
  }
  return { text: out, stats };
}

// ── Dòng của biến (cho "lấy thêm cột từ biến" khi xuất Excel) ─────────────────

/**
 * Biến `name` + query của nó ĐÃ THAY các biến nó dùng (body ES / filter hoặc pipeline Mongo / SQL) — chưa chạy.
 * Cột "Σ Thống kê" dùng để ghép thêm điều kiện khoá rồi để database tự đếm, không kéo dòng về.
 */
export async function resolveVarQuery(
  name: string,
  vars: QueryVar[],
  opts: { onProgress?: (msg: string) => void } = {},
): Promise<{ v: QueryVar; query: string }> {
  const v = vars.find((x) => x.name === name);
  if (!v) {
    throw new Error(isTabVarName(name)
      ? `tab ${name} không còn mở (đã đóng hoặc đổi tên) — mở lại tab đó hoặc chọn nguồn khác`
      : `biến "${name}" không còn trong danh sách biến (mở "𝑥 Biến" để khai lại)`);
  }
  const problem = queryVarProblem(v, vars);
  if (problem) throw new Error(`${varWho(name).toLowerCase()}: ${problem}`);
  const q = quoteOf(v.kind);
  const query = (await resolveVars(v.query, vars, { quote: q, target: v.kind, onProgress: opts.onProgress, self: v.name })).text;
  return { v, query };
}

/**
 * Chạy query nguồn của biến `name` và trả NGUYÊN các dòng (không chỉ giá trị một field) — để màn xuất Excel lấy thêm
 * cột từ đúng tập dữ liệu mà biến đã lọc. Biến dùng biến khác thì các biến đó được chạy và thay trước.
 * `fields` = field cấp 1 cần kéo về (null = lấy hết; biến PG / pipeline Mongo luôn về đủ cột của query).
 */
export async function fetchVarRows(
  name: string,
  vars: QueryVar[],
  fields: string[] | null,
  opts: { onProgress?: (msg: string) => void } = {},
): Promise<Record<string, unknown>[]> {
  const { v, query } = await resolveVarQuery(name, vars, opts);
  const rows: Record<string, unknown>[] = [];
  const sink: RowSink = {
    add: (doc) => {
      if (rows.length >= SCAN_MAX) throw new Error(`query của biến trả hơn ${SCAN_MAX.toLocaleString('en-US')} dòng — thu hẹp điều kiện lại`);
      if (doc && typeof doc === 'object') rows.push(doc as Record<string, unknown>);
    },
  };
  opts.onProgress?.(`Đang tải dữ liệu của ${isTabVarName(name) ? 'tab' : 'biến'} ${name}…`);
  try {
    if (v.kind === 'es') await scanEs(v, query, fields, sink);
    else if (v.kind === 'mongo') await scanMongo(v, query, fields, sink);
    else await scanPg(v, query, sink);
  } catch (e) {
    throw new Error(`biến ${name}: ${(e as Error).message}`);
  }
  return rows;
}

export interface VarUsage {
  name: string;
  /** Field của biến được dùng ở chỗ này (đã tính field mặc định); '' nếu không xác định được. */
  path: string;
  /** Field của dữ liệu ĐANG query mà biến được so với — `"_id": {"$in": {{q1.tenant_id}}}` → `_id`. '' = không đoán được. */
  key: string;
}

/**
 * Các biến mà `text` (filter Mongo / body ES) đang dùng, kèm cặp field hai bên — để màn xuất gợi ý sẵn
 * "lấy thêm cột từ biến q1, nối theo _id = tenant_id". Mỗi biến một dòng (lần dùng đầu tiên đoán được khoá).
 */
export function varUsages(text: string, vars: QueryVar[]): VarUsage[] {
  const out = new Map<string, VarUsage>();
  for (const r of findRefs(text, '"')) {
    const v = vars.find((x) => x.name === r.name);
    if (!v) continue;
    // Lùi qua các toán tử (`{"$in": `, `{"terms": {…`) tới tên field thật đứng trước.
    let before = text.slice(Math.max(0, r.start - 300), r.start);
    let key = '';
    for (let i = 0; i < 4; i++) {
      const m = /"([^"\\]+)"\s*:\s*\{?\s*$/.exec(before);
      if (!m) break;
      if (!m[1].startsWith('$')) { key = m[1]; break; }
      before = before.slice(0, m.index).replace(/\{\s*$/, '');
    }
    const cur = out.get(r.name);
    if (!cur || (!cur.key && key)) out.set(r.name, { name: r.name, path: r.path || v.field.trim(), key: key.replace(/\.keyword$/i, '') });
  }
  return [...out.values()];
}

// ── Gợi ý khi đang gõ placeholder ──────────────────────────────────────────────

export interface VarSuggestion { label: string; hint: string; insert: string }

export interface VarSuggest {
  /** Đang gõ tên biến (`{{q`) hay hàm xử lý (`{{q1.x | o`). */
  kind: 'var' | 'pipe';
  /** Chữ đang gõ dở — đoạn [from, to) sẽ bị thay bằng `insert`. */
  word: string;
  from: number;
  to: number;
  items: VarSuggestion[];
}

/**
 * Con trỏ đang nằm trong một placeholder gõ dở thì trả gợi ý: tên biến ngay sau `{{`, hàm xử lý ngay sau `|`.
 * null = không ở trong placeholder (hoặc đang gõ field / đối số — phần đó người dùng tự gõ).
 * Mục chèn tự đóng `}}` khi phía sau chưa có, trừ hàm cần đối số (`prefix:`) — còn phải gõ tiếp.
 */
export function varSuggestAt(
  text: string,
  caret: number,
  vars: { name: string; detail: string }[],
  target: QueryVarKind,
): VarSuggest | null {
  const m = /\{\{([^{}]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const inner = m[1];
  const after = text.slice(caret);
  const closed = /^\s*\}\}/.test(after);
  const bar = inner.lastIndexOf('|');
  if (bar >= 0) {
    const pm = /^\s*([A-Za-z]*\??)$/.exec(inner.slice(bar + 1));
    if (!pm) return null;
    const word = pm[1];
    const w = word.toLowerCase();
    const lead = inner.endsWith('|') ? ' ' : '';
    const more = closed || /^\s*\|/.test(after);
    const items = pipeFnsFor(target)
      .filter((f) => f.name.startsWith(w))
      .map((f) => ({ label: f.name, hint: f.hint, insert: `${lead}${f.name}${f.arg ? ':' : more ? '' : '}}'}` }));
    return { kind: 'pipe', word, from: caret - word.length, to: caret, items };
  }
  const vm = /^\s*(@?\w*)$/.exec(inner);
  if (!vm) return null;
  const word = vm[1];
  const items = vars
    .filter((v) => v.name.toLowerCase().startsWith(word.toLowerCase()))
    .map((v) => ({ label: v.name, hint: isTabVarName(v.name) ? v.detail : `biến · ${v.detail}`, insert: closed ? v.name : `${v.name}}}` }));
  return { kind: 'var', word, from: caret - word.length, to: caret, items };
}

/**
 * Pretty-print body đã thay biến để XEM CẤU TRÚC: thụt lề như thường nhưng mảng giá trị đơn (mảng biến thay vào,
 * có thể hàng nghìn phần tử) gom lên một dòng — không thì `terms` 5.000 giá trị đẩy phần còn lại xuống 5.000 dòng.
 * Chỉ đụng khoảng trắng có xuống dòng — JSON không có xuống dòng thật trong chuỗi nên không bao giờ sửa vào giá trị.
 */
export function prettyResolved(text: string): string {
  let pretty: string;
  try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
  let out = '';
  let i = 0;
  while (i < pretty.length) {
    const c = pretty[i];
    if (c === '"') { const e = stringEnd(pretty, i); out += pretty.slice(i, e); i = e; continue; }
    if (c === '[') {
      // Mảng chỉ gồm giá trị đơn (không có [ hay { ngoài chuỗi) → gom một dòng.
      let j = i + 1;
      let flat = true;
      while (j < pretty.length && pretty[j] !== ']') {
        if (pretty[j] === '"') { j = stringEnd(pretty, j); continue; }
        if (pretty[j] === '[' || pretty[j] === '{') { flat = false; break; }
        j++;
      }
      if (flat && j < pretty.length) {
        out += `[${pretty.slice(i + 1, j).trim().replace(/\s*\n\s*/g, ' ')}]`;
        i = j + 1;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

/** Vị trí ngay sau dấu nháy đóng của chuỗi JSON bắt đầu tại `at`. */
function stringEnd(s: string, at: number): number {
  let k = at + 1;
  while (k < s.length && s[k] !== '"') k += s[k] === '\\' ? 2 : 1;
  return k + 1;
}

/** "q1.tenantId: 37 giá trị (quét 120 dòng, 85ms)" — dòng tóm tắt cho thanh trạng thái. */
export function describeStats(stats: VarStat[]): string {
  return stats
    .map((s) => `${s.name}.${s.path}: ${s.count.toLocaleString('en-US')} giá trị (quét ${s.scanned.toLocaleString('en-US')} dòng, ${s.tookMs}ms${s.skipped ? `, bỏ ${s.skipped.toLocaleString('en-US')} giá trị sai kiểu` : ''})`)
    .join(' · ');
}
