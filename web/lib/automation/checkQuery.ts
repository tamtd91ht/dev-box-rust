// Lịch kiểm tra — thay biến vào truy vấn (THUẦN, không I/O). Port từ vhs-infrastructure-monitor
// (src/server/checks/sources.ts, gồm bản sửa fc9b145: thay MỘT lượt để chặn injection qua dữ liệu đọc được).
//
// Biến (thay TRƯỚC khi parse/gửi; giá trị do runner dựng hoặc là dữ liệu — không bao giờ là mã):
//   {{window.from}} {{window.to}}           ISO 8601 (UTC)      {{window.fromMs}} {{window.toMs}}  epoch ms
//   {{window.fromSec}} {{window.toSec}}     epoch giây          {{param.<khoá>}}  tham số của Check
//   {{<nguồn trước>.<field>}}               mọi giá trị khác nhau của field ở nguồn chạy trước (tối đa 10.000)
// JSON (ES/Mongo): "{{x}}" đứng nguyên một chuỗi → giá trị JSON (mảng → phần tử đầu); {{x}} trần → JSON (mảng giữ
// mảng); nằm trong chuỗi dài hơn → chèn chữ đã thoát. SQL (PG): '{{x}}' → literal đã thoát nháy; {{x}} trần →
// literal / danh sách literal (mảng rỗng → NULL). Số giữ là số.

import { getPath, type Fact } from './checks';

export const CHAIN_MAX = 10_000;

export type VarValue = string | number | boolean | null | (string | number | boolean | null)[];

export function windowVars(w: { from: number; to: number }): Record<string, VarValue> {
  return {
    'window.from': new Date(w.from).toISOString(),
    'window.to': new Date(w.to).toISOString(),
    'window.fromMs': w.from,
    'window.toMs': w.to,
    'window.fromSec': Math.floor(w.from / 1000),
    'window.toSec': Math.floor(w.to / 1000),
  };
}

const VAR_NAME = String.raw`([A-Za-z_][\w]*(?:\.[\w$@-]+)+)`;
const VAR_RE = new RegExp(String.raw`\{\{\s*${VAR_NAME}\s*\}\}`, 'g');
// MỘT lượt duy nhất: nhánh 1 = biến đứng nguyên trong cặp nháy ("{{x}}" / '{{x}}'), nhánh 2 = biến trần.
// Giá trị đã chèn KHÔNG bao giờ bị quét lại — dữ liệu đọc từ nguồn (log, do người ngoài kiểm soát) chứa "{{a.b}}"
// không được kéo thêm biến khác vào, phá ranh giới chuỗi/literal hay làm lịch lỗi.
const JSON_VAR_RE = new RegExp(String.raw`"\s*\{\{\s*${VAR_NAME}\s*\}\}\s*"|\{\{\s*${VAR_NAME}\s*\}\}`, 'g');
const SQL_VAR_RE = new RegExp(String.raw`'\{\{\s*${VAR_NAME}\s*\}\}'|\{\{\s*${VAR_NAME}\s*\}\}`, 'g');

function lookup(vars: Record<string, VarValue>, name: string): VarValue {
  if (!(name in vars)) throw new Error(`Biến {{${name}}} chưa có (nguồn chưa chạy, sai tên field, hoặc tham số không tồn tại)`);
  return vars[name];
}
const first = (v: VarValue) => (Array.isArray(v) ? (v[0] ?? null) : v);

/** Thay biến trong văn bản JSON. */
export function substituteJson(text: string, vars: Record<string, VarValue>): string {
  // "{{x}}" đứng nguyên một chuỗi → giá trị JSON. Nằm trong chuỗi dài hơn → chèn chữ đã thoát; trần → JSON.
  // Phân biệt bằng cách đếm dấu nháy chưa đóng trước nó (trên văn bản GỐC — một lượt, không quét lại giá trị đã chèn).
  return text.replace(JSON_VAR_RE, (_m, whole1: string | undefined, bare: string | undefined, offset: number, whole: string) => {
    if (whole1) return JSON.stringify(first(lookup(vars, whole1)));
    const n = bare as string;
    const v = lookup(vars, n);
    if (insideJsonString(whole, offset)) {
      const s = first(v);
      return JSON.stringify(s === null ? '' : String(s)).slice(1, -1);
    }
    return JSON.stringify(v);
  });
}

function insideJsonString(text: string, pos: number): boolean {
  let inStr = false;
  for (let i = 0; i < pos; i++) {
    const ch = text[i];
    if (ch === '\\' && inStr) {
      i++;
      continue;
    }
    if (ch === '"') inStr = !inStr;
  }
  return inStr;
}

/** Literal SQL đã thoát (standard_conforming_strings — mặc định từ PG 9.1). */
export function sqlLiteral(v: string | number | boolean | null): string {
  if (v === null) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('Giá trị số không hợp lệ');
    return String(v);
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v.includes('\0')) throw new Error('Giá trị chứa ký tự NUL');
  return `'${v.replace(/'/g, "''")}'`;
}

/** Thay biến trong SQL. */
export function substituteSql(sql: string, vars: Record<string, VarValue>): string {
  // Một lượt (xem SQL_VAR_RE): '{{x}}' → một literal chuỗi; {{x}} trần → literal theo kiểu (mảng → danh sách).
  return sql.replace(SQL_VAR_RE, (_m, quoted: string | undefined, bare: string | undefined) => {
    if (quoted) {
      const v = first(lookup(vars, quoted));
      return sqlLiteral(v === null ? null : typeof v === 'string' ? v : String(v));
    }
    const v = lookup(vars, bare as string);
    if (Array.isArray(v)) return v.length ? v.map(sqlLiteral).join(', ') : 'NULL';
    return sqlLiteral(v);
  });
}

/** Mọi giá trị khác nhau của các field được tham chiếu (cho {{nguồn.field}} của nguồn sau). */
export function chainVars(name: string, rows: Fact[], text: string): Record<string, VarValue> {
  const out: Record<string, VarValue> = {};
  const fields = new Set<string>();
  for (const m of text.matchAll(VAR_RE)) if (m[1].startsWith(`${name}.`)) fields.add(m[1].slice(name.length + 1));
  for (const f of fields) {
    const set = new Set<string | number | boolean>();
    for (const r of rows) {
      const v = getPath(r, f);
      for (const x of Array.isArray(v) ? v : [v]) {
        if (x === null || x === undefined || x === '') continue;
        set.add(typeof x === 'number' || typeof x === 'boolean' ? x : typeof x === 'object' ? JSON.stringify(x) : String(x));
        if (set.size > CHAIN_MAX) throw new Error(`Biến {{${name}.${f}}}: hơn ${CHAIN_MAX.toLocaleString('vi-VN')} giá trị khác nhau — thu hẹp truy vấn nguồn "${name}"`);
      }
    }
    out[`${name}.${f}`] = [...set];
  }
  return out;
}

// ── EJSON relaxed → giá trị thường ─────────────────────────────────────────

export function plainEjson(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plainEjson);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 1) {
      const k = keys[0];
      const x = o[k];
      if (k === '$oid' && typeof x === 'string') return x;
      if (k === '$date') return typeof x === 'string' ? x : x && typeof x === 'object' && '$numberLong' in x ? new Date(Number((x as { $numberLong: string }).$numberLong)).toISOString() : x;
      if ((k === '$numberLong' || k === '$numberDecimal' || k === '$numberDouble' || k === '$numberInt') && typeof x === 'string') return Number(x);
      if (k === '$uuid' && typeof x === 'string') return x;
    }
    return Object.fromEntries(keys.map((k) => [k, plainEjson(o[k])]));
  }
  return v;
}

// ── ES aggregation → dòng ──────────────────────────────────────────────────

type EsBucket = Record<string, unknown> & { key?: unknown; key_as_string?: string; doc_count?: number };

/** Một bucket → một dòng: khoá (composite thì trải từng khoá), doc_count, giá trị sub-aggregation. */
export function bucketRow(b: EsBucket): Fact {
  const row: Fact = {};
  if (b.key && typeof b.key === 'object' && !Array.isArray(b.key)) Object.assign(row, b.key as object);
  else row.key = b.key_as_string ?? b.key;
  row.doc_count = b.doc_count ?? 0;
  for (const [k, v] of Object.entries(b)) {
    if (k === 'key' || k === 'key_as_string' || k === 'doc_count' || !v || typeof v !== 'object') continue;
    const sub = v as Record<string, unknown>;
    if ('value' in sub) row[k] = sub.value_as_string ?? sub.value;
    else if (Array.isArray(sub.buckets)) {
      row[k] = (sub.buckets as EsBucket[]).map((x) => x.key_as_string ?? x.key);
      row[`${k}_count`] = (sub.buckets as EsBucket[]).length;
    } else if (sub.hits && typeof sub.hits === 'object') {
      row[k] = ((sub.hits as { hits?: { _source?: unknown }[] }).hits ?? []).map((h) => h._source);
    } else if ('doc_count' in sub) row[k] = sub.doc_count;
    else row[k] = sub;
  }
  return row;
}


/** Tham số của Check → biến `{{param.<khoá>}}`. */
export function paramVars(params: Record<string, unknown>): Record<string, VarValue> {
  const out: Record<string, VarValue> = {};
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) out[`param.${k}`] = v.map((x) => (x === null || typeof x === 'number' || typeof x === 'boolean' ? x : String(x)));
    else if (v === null || v === undefined) out[`param.${k}`] = null;
    else out[`param.${k}`] = typeof v === 'number' || typeof v === 'boolean' ? v : String(v);
  }
  return out;
}
