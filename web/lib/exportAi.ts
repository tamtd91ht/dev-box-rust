// "Gợi ý cấu hình xuất": mô tả bằng lời → trợ lý viết CẤU HÌNH của hộp xuất (cột, tên cột, định dạng, đổi giá trị,
// hàm ƒ / cột tính toán, dòng tổng) — không viết query, không đụng tới nối bảng. Dùng chung khung chat với gợi ý query
// (components/AiQueryChat): bấm "Dùng cấu hình này" mới điền vào hộp xuất, KHÔNG tự xuất file.
//
// Hai hộp xuất, hai định dạng:
//   · report — hộp xuất Excel dùng chung (MongoDB · PostgreSQL · ES documents): trợ lý trả về TOÀN BỘ danh sách cột.
//   · aggs   — hộp "Σ Xuất aggregations": cột có sẵn từ kết quả, trợ lý chỉ trả về phần CẦN ĐỔI + cột tính toán mới.
//
// Cấu hình model viết là DỮ LIỆU KHÔNG TIN ĐƯỢC — mọi trường qua parse…() ở dưới. Riêng HÀM (ƒ) là mã sẽ chạy trên máy
// người dùng với dữ liệu thật, mà bộ chạy hàm (lib/cellFnCore) không phải hộp cát → `checkAiFn` chặn mọi đường ra
// mạng / ra ngoài phạm vi tính toán trước khi nhận. Đừng nới `FN_DENY` hay bỏ luật cấm `[…]` mà không nghĩ lại điều này.

import { CHAT_RULE } from './mongoAi';
import { translateFn } from './cellFnCore';
import {
  COLUMN_FORMATS, COMPUTED_PATH, DEFAULT_TIME_PATTERN, NO_COLUMN_PATH, TIME_UNITS, isValidTimeZone,
  type ColumnFormat, type ReportColumn, type TimeOpts, type TimeUnit, type ValueMap,
} from './mongoReport';

const MAX_COLS = 60;
const MAX_FN = 2000;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const prim = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : v === null ? '' : null);

// ── Hàm do model viết ─────────────────────────────────────────────────────────

/**
 * Định danh model KHÔNG được dùng trong hàm: mọi thứ dẫn ra mạng, ra phạm vi toàn cục, hoặc dựng mã mới từ chuỗi.
 * So trên TOÀN BỘ mã, kể cả trong chuỗi — thà từ chối nhầm một hàm có chữ "constructor" còn hơn để lọt.
 */
const FN_DENY = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'import', 'require', 'self', 'globalThis', 'window', 'this',
  'postMessage', 'close', 'eval', 'Function', 'constructor', 'prototype', '__proto__', 'arguments', 'Reflect', 'Proxy', 'Object', 'Symbol',
  'WebAssembly', 'Worker', 'navigator', 'location', 'document', 'process', 'caches', 'indexedDB', 'localStorage', 'sessionStorage',
  'BroadcastChannel', 'Request', 'Response', 'setTimeout', 'setInterval', 'queueMicrotask', 'async', 'await', 'with', 'debugger', 'function',
  // Hàm tiện ích get(row, "a.b") đi theo đường dẫn DẠNG CHUỖI, kể cả thuộc tính thừa kế — get(x, "con" + "structor…")
  // lấy được Function. Model không cần nó (field của dòng viết tên trần); cùng lý do với các tên nội bộ của bộ dịch.
  'get', '__jv', '__col', '__S',
];
const FN_DENY_RE = new RegExp(`(?<![\\w$])(${FN_DENY.map((w) => w.replace(/\$/g, '\\$')).join('|')})(?![\\w$])`);

/**
 * Kiểm hàm do model viết; ném Error (tiếng Việt, kèm tên cột) khi không nhận. Ngoài danh sách cấm còn cấm truy cập
 * `x[…]` bằng biểu thức (chỉ nhận chỉ số là số, vd. items[0]): `""["con" + "structor"]` là cách lách danh sách cấm.
 * `[Tên cột]` hợp lệ đã được bộ dịch đổi thành lời gọi nên không còn dấu `[` — còn sót tức là cột không tồn tại.
 */
export function checkAiFn(code: string, where: string, aliases: string[], headers: string[]): string {
  const src = code.trim();
  if (src.length > MAX_FN) throw new Error(`${where}: hàm dài quá ${MAX_FN} ký tự.`);
  if (src.includes('`')) throw new Error(`${where}: hàm không được dùng dấu \` (template string).`);
  const hit = FN_DENY_RE.exec(src);
  if (hit) throw new Error(`${where}: hàm không được dùng "${hit[1]}" — chỉ tính toán trên giá trị của dòng.`);
  let js: string;
  try { js = translateFn(src, aliases, headers).js; } catch (e) { throw new Error(`${where}: hàm không đọc được — ${(e as Error).message}`); }
  const masked = js.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
  const bad = /\[(?!\s*\d+\s*\])([^\]\n]{0,40})/.exec(masked);
  if (bad) throw new Error(`${where}: hàm nhắc tới [${bad[1].trim()}] — không có cột tên đó (viết đúng tên cột trong file), và không được truy cập x[…] bằng biểu thức.`);
  return src;
}

const FN_GUIDE = `Hàm của cột viết KIỂU JAVA, là MỘT biểu thức hoặc thân hàm có return. Chỉ dùng: toán tử, if/else, ? :, chuỗi "…", số,
các hàm tiện ích num(x) (về số), str(x) (về chuỗi, null → ""), date(x, "dd/MM/yyyy", "Asia/Ho_Chi_Minh"), money(x), pad(x, 6), empty(x), first(a, b),
Math.ceil / floor / round / abs / max / min / floorDiv / floorMod, String.format("%.2f", x), Integer.parseInt, Double.parseDouble, Objects.equals,
StringUtils.isBlank, và phương thức chuỗi equals, equalsIgnoreCase, contains, startsWith, endsWith, substring, indexOf, trim, toUpperCase, toLowerCase,
replace, split, length(). KHÔNG dùng thứ gì khác (không gọi mạng, không new, không vòng lặp phức tạp, không dấu \`).`;

// ── Hộp xuất Excel dùng chung (report) ────────────────────────────────────────

export interface AiReportSuggestion {
  /** Tiêu đề báo cáo mới; rỗng = giữ tiêu đề đang có. */
  title: string;
  columns: ReportColumn[];
  /** Khoá nhóm gộp ô: vắng = giữ khoá đang có; [] = tắt gộp ô. Cột nào gộp nằm ở `columns[].merge`. */
  mergeBy?: string[];
  /** Gom các dòng cùng khoá lại liền nhau (vắng = giữ nguyên). */
  mergeGather?: boolean;
  note: string;
}

export interface ReportAiContext {
  /** "db.collection" / "db.schema.table" / index. */
  target: string;
  /** Field của nguồn: tên + kiểu (nếu biết). */
  fields: Array<{ path: string; type?: string }>;
  /** Tên ngắn các phép nối ĐÃ KHAI (cột được phép dùng `~tên_ngắn.field`). Trợ lý không tự khai phép nối. */
  aliases: string[];
  /** Cấu hình đang có trong hộp. */
  current: { title: string; columns: ReportColumn[]; mergeBy?: string[]; mergeGather?: boolean };
  /** Giá trị mẫu (rỗng khi không bật gửi giá trị mẫu). */
  samples: string;
}

const FORMATS = COLUMN_FORMATS.map((f) => f.value);
const UNITS = TIME_UNITS.map((u) => u.value);

/** Cột hiện tại → dạng gọn gửi cho model (đúng khuôn model phải trả về). */
function columnForModel(c: ReportColumn): Record<string, unknown> {
  if (c.path === NO_COLUMN_PATH) return { stt: true, header: c.header };
  return {
    header: c.header,
    ...(c.path === COMPUTED_PATH ? {} : { path: c.path }),
    ...(c.format !== 'auto' ? { format: c.format } : {}),
    ...(c.format === 'custom' ? { pattern: c.pattern, ...(c.tz ? { tz: c.tz } : {}), ...(c.timeUnit && c.timeUnit !== 'auto' ? { timeUnit: c.timeUnit } : {}) } : {}),
    ...(c.map?.rules.length ? { map: c.map } : {}),
    ...(c.fill?.fn?.trim() ? { fn: c.fill.fn } : {}),
    ...(c.sum !== undefined ? { sum: c.sum } : {}),
    ...(c.merge ? { merge: true } : {}),
  };
}

export function buildReportQuestion(ask: string, ctx: ReportAiContext): string {
  const fields = ctx.fields.slice(0, 300).map((f) => (f.type ? `${f.path}: ${f.type}` : f.path)).join('\n') || '(chưa lấy được danh sách field)';
  return [
    `Bạn đang giúp khai CẤU HÌNH XUẤT EXCEL cho nguồn "${ctx.target}" trong ứng dụng VHS DevBox. Không viết query, không khai nối bảng.`,
    `<field_cua_nguon>\n${fields}\n</field_cua_nguon>`,
    ctx.aliases.length ? `Phép nối đã khai (được dùng field của chúng bằng path "~tên_ngắn.field"): ${ctx.aliases.map((a) => `~${a}`).join(', ')}` : 'Chưa có phép nối nào — KHÔNG dùng path bắt đầu bằng "~".',
    ctx.samples ? `<gia_tri_mau>\n${ctx.samples}\n</gia_tri_mau>` : '',
    `<cau_hinh_hien_tai>\n${JSON.stringify({ title: ctx.current.title, ...(ctx.current.mergeBy?.length ? { mergeBy: ctx.current.mergeBy, mergeGather: !!ctx.current.mergeGather } : {}), columns: ctx.current.columns.map(columnForModel) })}\n</cau_hinh_hien_tai>`,
    `Trả về DUY NHẤT một object JSON (không markdown, không giải thích ngoài JSON):
{"title": "tiêu đề báo cáo (bỏ khoá này nếu không đổi)",
 "columns": [ … TOÀN BỘ các cột của file theo đúng thứ tự, kể cả cột đang có mà người dùng không bảo bỏ … ],
 "sumRow": true|false (bỏ khoá này nếu người dùng không nhắc tới dòng tổng),
 "mergeBy": ["tenant_id"] (GỘP Ô THEO NHÓM — xem dưới; bỏ khoá này nếu không đổi, [] = tắt gộp ô),
 "mergeGather": true|false (gom các dòng cùng khoá lại liền nhau; bỏ khoá này nếu không đổi),
 "note": "một câu tiếng Việt: đã làm gì, giả định gì"}
Mỗi cột là một object:
- {"stt": true, "header": "STT"} — cột số thứ tự.
- {"header": "Tên cột", "path": "field.code"} — cột lấy từ một field (path đúng như trong danh sách field).
- Thêm "format": một trong ${FORMATS.filter((f) => f !== 'custom').map((f) => `"${f}"`).join(', ')} (mặc định "auto").
- Field là thời gian (epoch hoặc ISO) cần ra theo mẫu: thêm "pattern": "dd/MM/yyyy HH:mm" (ký hiệu yyyy MM dd HH mm ss), tuỳ chọn "tz": "Asia/Ho_Chi_Minh", "timeUnit": ${UNITS.map((u) => `"${u}"`).join(' | ')}.
- Đổi giá trị cố định: thêm "map": {"rules": [{"when": "true", "to": "Đang hoạt động"}], "fallback": "Ngừng hoạt động"} ("fallback" = mọi giá trị còn lại; bỏ đi thì giữ nguyên giá trị gốc).
- Biến đổi bằng hàm: thêm "fn": "…" — trong hàm, v là giá trị của chính field đó, tên trần (vd. price) là field khác của dòng, [Tên cột] là ô của cột khác trong file.
- CỘT TÍNH TOÁN (không lấy từ field nào): {"header": "Thành tiền", "fn": "price * quantity"} — không có "path".
- "sum": true|false — có cộng cột này ở dòng tổng không (chỉ có nghĩa khi "sumRow" là true; cột không phải số tự bị bỏ qua).
- "merge": true — gộp ô cột này theo nhóm (chỉ có nghĩa khi có "mergeBy").
GỘP Ô THEO NHÓM: dùng khi mỗi dòng là một phần tử CON của một đối tượng cha lặp lại trên nhiều dòng (vd. mỗi dòng là một cặp tenant – provider). "mergeBy" là path của field định danh đối tượng cha (một hay nhiều path, được dùng cả "~tên_ngắn.field" của phép nối đã khai); các dòng LIỀN NHAU cùng khoá thành một nhóm. Đặt "merge": true cho những cột thuộc về đối tượng cha (mã, tên, email… — giống nhau trong cả nhóm), KHÔNG đặt cho cột của phần tử con. Cột STT tự đếm và gộp theo nhóm. Cột gộp có "sum" thì chỉ cộng một lần mỗi nhóm. Có cột "merge" thì BẮT BUỘC có "mergeBy". Chỉ đặt "mergeGather": true khi người dùng nói dữ liệu chưa sắp theo khoá.`,
    FN_GUIDE,
    'Ưu tiên cách đơn giản nhất: đổi vài giá trị cố định thì dùng "map", định dạng ngày thì dùng "pattern" — chỉ dùng "fn" khi hai cách đó không làm được.',
    CHAT_RULE,
    `<yeu_cau>\n${ask}\n</yeu_cau>`,
  ].filter(Boolean).join('\n\n');
}

const PATH_RE = /^~?[A-Za-z_$@][\w$@-]*(\.[\w$@-]+)*$/;

function parseMap(v: unknown, where: string): ValueMap | undefined {
  if (!isObj(v)) return undefined;
  const rules = Array.isArray(v.rules) ? v.rules : [];
  if (rules.length > 40) throw new Error(`${where}: bảng đổi giá trị quá 40 luật.`);
  const out: ValueMap = { rules: [] };
  for (const r of rules) {
    if (!isObj(r)) continue;
    const when = prim(r.when); const to = prim(r.to);
    if (when === null || to === null) throw new Error(`${where}: luật đổi giá trị phải là chữ / số / true / false.`);
    out.rules.push({ when: when.slice(0, 200), to: to.slice(0, 200) });
  }
  const fb = prim(v.fallback);
  if (fb !== null && fb !== '' && v.fallback !== undefined) out.fallback = fb.slice(0, 200);
  return out.rules.length || out.fallback ? out : undefined;
}

function parseTime(o: Record<string, unknown>, where: string): TimeOpts | undefined {
  const pattern = str(o.pattern, 60);
  if (!pattern) return undefined;
  if (!/^[A-Za-z0-9\s:./,\-_'()+]+$/.test(pattern)) throw new Error(`${where}: pattern thời gian "${pattern}" có ký tự lạ.`);
  const unit = (UNITS as string[]).includes(String(o.timeUnit ?? o.unit)) ? (String(o.timeUnit ?? o.unit) as TimeUnit) : 'auto';
  const tz = str(o.tz, 60);
  if (tz && !isValidTimeZone(tz)) throw new Error(`${where}: múi giờ "${tz}" không hợp lệ (vd. Asia/Ho_Chi_Minh).`);
  return { unit, pattern, ...(tz ? { tz } : {}) };
}

/** Kiểm cấu hình model trả về cho hộp xuất Excel. `note` có thêm cảnh báo field không thấy trong danh sách. */
export function parseReportSuggestion(input: unknown, ctx: Pick<ReportAiContext, 'fields' | 'aliases'> & { /** Khoá gộp ô đang có trong hộp — để nhận cột "merge" khi trợ lý không nhắc lại khoá. */ mergeBy?: string[] }): AiReportSuggestion {
  if (!isObj(input) || !Array.isArray(input.columns)) throw new Error('Trợ lý không trả về danh sách cột ("columns") — thử hỏi lại.');
  if (!input.columns.length) throw new Error('Cấu hình trợ lý trả về không có cột nào.');
  if (input.columns.length > MAX_COLS) throw new Error(`Cấu hình có ${input.columns.length} cột — tối đa ${MAX_COLS}.`);
  const known = new Set(ctx.fields.map((f) => f.path));
  const knownPrefix = (p: string) => ctx.fields.some((f) => f.path.startsWith(`${p}.`) || p.startsWith(`${f.path}.`));
  const raw = input.columns.map((c, i) => {
    if (!isObj(c)) throw new Error(`Cột ${i + 1}: không phải object.`);
    return c;
  });
  // Tên cột cuối cùng của file — để nhận [Tên cột] trong hàm.
  const headers = raw.map((c) => str(c.header, 80) || str(c.path, 200) || (c.stt === true ? 'STT' : ''));
  const unknown: string[] = [];
  let hasStt = false;
  const columns: ReportColumn[] = raw.map((c, i) => {
    const where = `Cột ${i + 1}${headers[i] ? ` "${headers[i]}"` : ''}`;
    if (c.stt === true) {
      if (hasStt) throw new Error(`${where}: chỉ được một cột STT.`);
      hasStt = true;
      return { header: str(c.header, 80) || 'STT', path: NO_COLUMN_PATH, format: 'number' as ColumnFormat };
    }
    const path = str(c.path, 200);
    const fnRaw = typeof c.fn === 'string' ? c.fn : '';
    if (!path && !fnRaw.trim()) throw new Error(`${where}: thiếu "path" (hoặc "fn" nếu là cột tính toán).`);
    if (path) {
      if (!PATH_RE.test(path) || path === NO_COLUMN_PATH || path === COMPUTED_PATH) throw new Error(`${where}: field code "${path}" không hợp lệ.`);
      if (path.startsWith('~')) {
        const alias = path.slice(1).split('.')[0];
        if (!ctx.aliases.includes(alias) || !path.includes('.')) throw new Error(`${where}: "${path}" dùng phép nối chưa khai — trợ lý không tự khai nối bảng, hãy khai ở phần "Nối bảng" trước.`);
      } else if (known.size && !known.has(path) && !knownPrefix(path)) unknown.push(path);
    }
    const time = parseTime(c, where);
    const format: ColumnFormat = time ? 'custom' : (FORMATS as string[]).includes(String(c.format)) && c.format !== 'custom' ? (c.format as ColumnFormat) : 'auto';
    const map = parseMap(c.map, where);
    const fn = fnRaw.trim() ? checkAiFn(fnRaw, where, ctx.aliases, headers.filter((_, k) => k !== i)) : '';
    return {
      header: str(c.header, 80),
      path: path || COMPUTED_PATH,
      format,
      ...(time ? { timeUnit: time.unit, pattern: time.pattern || DEFAULT_TIME_PATTERN, ...(time.tz ? { tz: time.tz } : {}) } : {}),
      ...(map && path ? { map } : {}),
      ...(fn ? { fill: { fn, ...(path ? {} : { onEmpty: true }) } } : {}),
      ...(typeof c.sum === 'boolean' ? { sum: c.sum } : {}),
      ...(c.merge === true ? { merge: true } : {}),
    };
  });
  // Dòng tổng: bật mà không chọn cột nào → mặc định mọi cột; tắt → bỏ hết lựa chọn; không nhắc → giữ đúng model trả.
  const data = (c: ReportColumn) => c.path !== NO_COLUMN_PATH;
  let cols = columns;
  if (input.sumRow === false) cols = columns.map(({ sum: _s, ...rest }) => rest);
  else if (input.sumRow === true) cols = columns.map((c) => (data(c) ? { ...c, sum: c.sum ?? !columns.some((x) => x.sum === true) } : c));
  // Gộp ô theo nhóm: khoá phải là path hợp lệ; "~x.…" chỉ của phép nối đã khai; cột gộp mà không có khoá là lỗi (không tự đoán).
  let mergeBy: string[] | undefined;
  if (Array.isArray(input.mergeBy)) {
    if (input.mergeBy.length > 5) throw new Error('Khoá gộp ô ("mergeBy") tối đa 5 field.');
    mergeBy = [...new Set(input.mergeBy.map((k, i) => {
      const path = typeof k === 'string' ? k.trim() : '';
      if (!path || path.length > 200 || !PATH_RE.test(path)) throw new Error(`Khoá gộp ô thứ ${i + 1} không phải path hợp lệ.`);
      if (path.startsWith('~') && !ctx.aliases.includes(path.slice(1).split('.')[0])) throw new Error(`Khoá gộp ô "${path}" dùng phép nối chưa khai.`);
      if (!path.startsWith('~') && !known.has(path) && !knownPrefix(path)) unknown.push(path);
      return path;
    }))];
  }
  const effective = mergeBy ?? ctx.mergeBy ?? [];
  if (!effective.length) {
    if (cols.some((c) => c.merge) && mergeBy === undefined) throw new Error('Cấu hình có cột gộp ô ("merge") nhưng thiếu khoá nhóm ("mergeBy") — hỏi lại và nói rõ gộp theo field nào.');
    cols = cols.map(({ merge: _m, ...rest }) => rest);
  }
  const note = [
    str(input.note, 600),
    unknown.length ? `⚠ Không thấy trong danh sách field: ${[...new Set(unknown)].slice(0, 8).join(', ')} — kiểm lại chính tả trước khi xuất.` : '',
  ].filter(Boolean).join('\n');
  return { title: str(input.title, 120), columns: cols, ...(mergeBy ? { mergeBy } : {}), ...(typeof input.mergeGather === 'boolean' ? { mergeGather: input.mergeGather } : {}), note };
}

/** Bản đọc được của cấu hình (hiện trong thẻ trả lời của hộp chat). */
export function describeReportSuggestion(s: AiReportSuggestion): string {
  const sumOn = s.columns.some((c) => c.sum !== undefined);
  const lines = s.columns.map((c, i) => {
    const src = c.path === NO_COLUMN_PATH ? 'số thứ tự' : c.path === COMPUTED_PATH ? 'cột tính toán' : c.path;
    const bits = [
      c.format === 'custom' ? `thời gian ${c.pattern}${c.tz ? ` (${c.tz})` : ''}` : c.format !== 'auto' && c.path !== NO_COLUMN_PATH ? `định dạng ${c.format}` : '',
      c.map ? `đổi: ${c.map.rules.map((r) => `${r.when || '(trống)'} → ${r.to || '(trống)'}`).join(', ')}${c.map.fallback ? `, còn lại → ${c.map.fallback}` : ''}` : '',
      c.fill?.fn ? `ƒ ${c.fill.fn.replace(/\s+/g, ' ')}` : '',
      sumOn && c.sum === true ? 'Σ cộng' : '',
      c.merge ? '⊞ gộp theo nhóm' : '',
    ].filter(Boolean);
    return `${String(i + 1).padStart(2, ' ')}. ${c.header || src}  ←  ${src}${bits.length ? `\n      ${bits.join(' · ')}` : ''}`;
  });
  return [
    s.title ? `Tiêu đề: ${s.title}` : '',
    ...lines,
    sumOn ? 'Dòng tổng ở cuối bảng: CÓ' : '',
    s.mergeBy === undefined ? '' : s.mergeBy.length ? `Gộp ô theo: ${s.mergeBy.join(' + ')}` : 'Gộp ô theo nhóm: TẮT',
    s.mergeGather === undefined ? '' : `Gom các dòng cùng khoá lại liền nhau: ${s.mergeGather ? 'CÓ' : 'không'}`,
  ].filter(Boolean).join('\n');
}

// ── Hộp xuất aggregations (aggs) ──────────────────────────────────────────────

export interface AggsAiColumn { agg: string; id: string; header: string; kind: string; level: number; numeric: boolean }
export interface AggsAiContext {
  target: string;
  /** Các agg đang chọn xuất, kèm cột hiện có (tên đang dùng trong file). */
  tables: Array<{ name: string; rows: number; columns: AggsAiColumn[] }>;
  current: { title: string; merge: boolean; sumRow: boolean };
  samples: string;
}

/** Thay đổi của MỘT cột đang có — khoá nào vắng thì giữ nguyên; `time` / `fn` = null là bỏ. */
export interface AggsAiColPatch { agg: string; id: string; header?: string; off?: boolean; time?: TimeOpts | null; fn?: string | null; sum?: boolean }
export interface AggsAiCalc { agg: string; header: string; fn: string; after?: string }
export interface AiAggsSuggestion {
  title: string;
  merge?: boolean;
  sumRow?: boolean;
  cols: AggsAiColPatch[];
  calcs: AggsAiCalc[];
  note: string;
}

export function buildAggsQuestion(ask: string, ctx: AggsAiContext): string {
  const tables = ctx.tables.map((t) => [
    `Agg "${t.name}" — ${t.rows} dòng. Cột (id | tên trong file | loại | cấp | dạng số?):`,
    ...t.columns.map((c) => `${c.id} | ${c.header} | ${c.kind} | ${c.level} | ${c.numeric ? 'số' : 'không'}`),
  ].join('\n')).join('\n\n');
  return [
    `Bạn đang giúp khai CẤU HÌNH XUẤT EXCEL cho kết quả aggregations của Elasticsearch (đích "${ctx.target}") trong ứng dụng VHS DevBox. Các cột đã có sẵn từ kết quả — bạn chỉ đổi cách trình bày và thêm cột tính toán. Không viết query, không khai nối bảng.`,
    `<cot_dang_co>\n${tables}\n</cot_dang_co>`,
    'Loại cột: key = cột nhóm (khoá của bucket), count = doc_count, metric = chỉ số, join = cột lấy từ bảng nối, calc = cột tính toán đã thêm.',
    ctx.samples ? `<gia_tri_mau>\n${ctx.samples}\n</gia_tri_mau>` : '',
    `Hiện tại: tiêu đề "${ctx.current.title}", ${ctx.current.merge ? 'gộp ô theo nhóm cha' : 'lặp giá trị mỗi dòng'}, dòng tổng ${ctx.current.sumRow ? 'đang BẬT' : 'đang tắt'}.`,
    `Trả về DUY NHẤT một object JSON (không markdown, không giải thích ngoài JSON); khoá nào không cần đổi thì BỎ:
{"title": "tiêu đề mới",
 "merge": true|false (true = gộp ô theo nhóm cha, false = lặp giá trị mỗi dòng),
 "sumRow": true|false (thêm dòng tổng ở cuối bảng),
 "columns": [ CHỈ những cột cần đổi: {"agg": "tên agg", "id": "id cột đúng như danh sách", "header": "tên mới", "off": true (bỏ cột khỏi file) | false,
   "time": {"pattern": "MM/yyyy", "tz": "Asia/Ho_Chi_Minh", "unit": ${UNITS.map((u) => `"${u}"`).join(' | ')}} (đổi epoch / ISO sang thời gian; null = thôi đổi),
   "fn": "hàm biến đổi giá trị của cột — v là giá trị đang có của ô, [Tên cột] là ô cùng dòng của cột khác" (null = bỏ hàm),
   "sum": true|false (có cộng cột này ở dòng tổng không) } ],
 "calcs": [ cột TÍNH TOÁN mới: {"agg": "tên agg", "header": "Thành tiền", "fn": "[Đơn giá] * [Số lượng]", "after": "id cột mà cột mới đứng ngay sau (bỏ = cuối bảng)"} ],
 "note": "một câu tiếng Việt: đã làm gì, giả định gì"}
Trong hàm, [Tên cột] phải dùng ĐÚNG tên cột trong file (tên mới nếu bạn vừa đổi tên cột đó trong cùng câu trả lời). Chỉ có một agg thì "agg" có thể bỏ.`,
    FN_GUIDE,
    'Đổi epoch sang ngày giờ thì dùng "time", không dùng "fn". Cột không phải dạng số không cộng được ở dòng tổng.',
    CHAT_RULE,
    `<yeu_cau>\n${ask}\n</yeu_cau>`,
  ].filter(Boolean).join('\n\n');
}

export function parseAggsSuggestion(input: unknown, ctx: Pick<AggsAiContext, 'tables'>): AiAggsSuggestion {
  if (!isObj(input)) throw new Error('Trợ lý không trả về cấu hình — thử hỏi lại.');
  const only = ctx.tables.length === 1 ? ctx.tables[0].name : '';
  const tableOf = (v: unknown, where: string) => {
    const name = str(v, 200) || only;
    const t = ctx.tables.find((x) => x.name === name);
    if (!t) throw new Error(`${where}: không có agg "${name}" trong các agg đang xuất (${ctx.tables.map((x) => x.name).join(', ')}).`);
    return t;
  };
  const rawCols = Array.isArray(input.columns) ? input.columns : [];
  const rawCalcs = Array.isArray(input.calcs) ? input.calcs : [];
  if (rawCols.length > 200 || rawCalcs.length > 20) throw new Error('Cấu hình trợ lý trả về quá dài.');

  // Tên cột SAU khi áp thay đổi (đổi tên + cột tính toán mới) — để nhận [Tên cột] trong hàm.
  const names = new Map<string, Map<string, string>>(ctx.tables.map((t) => [t.name, new Map(t.columns.map((c) => [c.id, c.header]))]));
  const pending: Array<{ t: (typeof ctx.tables)[number]; c: Record<string, unknown>; where: string }> = [];
  rawCols.forEach((c, i) => {
    if (!isObj(c)) throw new Error(`Cột ${i + 1}: không phải object.`);
    const where = `Cột "${str(c.id, 200) || i + 1}"`;
    const t = tableOf(c.agg, where);
    const id = str(c.id, 300);
    if (!t.columns.some((x) => x.id === id)) throw new Error(`${where}: không có cột id này trong agg "${t.name}".`);
    const header = str(c.header, 80);
    if (header) names.get(t.name)!.set(id, header);
    pending.push({ t, c, where });
  });
  const calcPending = rawCalcs.map((c, i) => {
    if (!isObj(c)) throw new Error(`Cột tính toán ${i + 1}: không phải object.`);
    const header = str(c.header, 80);
    const where = `Cột tính toán "${header || i + 1}"`;
    if (!header) throw new Error(`${where}: thiếu tên cột ("header").`);
    const t = tableOf(c.agg, where);
    names.get(t.name)!.set(`__new:${i}`, header);
    return { t, c, where, header, key: `__new:${i}` };
  });
  const headersOf = (agg: string, except: string) => [...names.get(agg)!.entries()].filter(([id]) => id !== except).map(([, h]) => h);

  const cols: AggsAiColPatch[] = pending.map(({ t, c, where }) => {
    const id = str(c.id, 300);
    const p: AggsAiColPatch = { agg: t.name, id };
    const header = str(c.header, 80);
    if (header) p.header = header;
    if (typeof c.off === 'boolean') p.off = c.off;
    if (c.time === null) p.time = null;
    else if (isObj(c.time)) { const time = parseTime(c.time, where); if (time) p.time = time; }
    if (c.fn === null) p.fn = null;
    else if (typeof c.fn === 'string' && c.fn.trim()) p.fn = checkAiFn(c.fn, where, [], headersOf(t.name, id));
    if (typeof c.sum === 'boolean') p.sum = c.sum;
    return p;
  });
  const calcs: AggsAiCalc[] = calcPending.map(({ t, c, where, header, key }) => {
    const fnRaw = typeof c.fn === 'string' ? c.fn : '';
    if (!fnRaw.trim()) throw new Error(`${where}: thiếu hàm ("fn").`);
    const after = str(c.after, 300);
    if (after && !t.columns.some((x) => x.id === after)) throw new Error(`${where}: "after" trỏ tới cột không có trong agg "${t.name}".`);
    return { agg: t.name, header, fn: checkAiFn(fnRaw, where, [], headersOf(t.name, key)), ...(after ? { after } : {}) };
  });
  const out: AiAggsSuggestion = { title: str(input.title, 120), cols, calcs, note: str(input.note, 600) };
  if (typeof input.merge === 'boolean') out.merge = input.merge;
  if (typeof input.sumRow === 'boolean') out.sumRow = input.sumRow;
  if (!out.title && out.merge === undefined && out.sumRow === undefined && !cols.length && !calcs.length) throw new Error('Trợ lý không đề xuất thay đổi nào — thử mô tả cụ thể hơn.');
  return out;
}

export function describeAggsSuggestion(s: AiAggsSuggestion, ctx: Pick<AggsAiContext, 'tables'>): string {
  const nameOf = (agg: string, id: string) => ctx.tables.find((t) => t.name === agg)?.columns.find((c) => c.id === id)?.header ?? id;
  const many = ctx.tables.length > 1;
  return [
    s.title ? `Tiêu đề: ${s.title}` : '',
    s.merge === undefined ? '' : `Trình bày: ${s.merge ? 'gộp ô theo nhóm cha' : 'lặp giá trị mỗi dòng'}`,
    s.sumRow === undefined ? '' : `Dòng tổng ở cuối bảng: ${s.sumRow ? 'CÓ' : 'không'}`,
    ...s.cols.map((c) => {
      const bits = [
        c.header ? `đổi tên → ${c.header}` : '',
        c.off === true ? 'bỏ khỏi file' : c.off === false ? 'đưa vào file' : '',
        c.time === null ? 'thôi đổi thời gian' : c.time ? `thời gian ${c.time.pattern}${c.time.tz ? ` (${c.time.tz})` : ''}` : '',
        c.fn === null ? 'bỏ hàm' : c.fn ? `ƒ ${c.fn.replace(/\s+/g, ' ')}` : '',
        c.sum === undefined ? '' : c.sum ? 'Σ cộng' : 'không cộng',
      ].filter(Boolean);
      return `• ${many ? `${c.agg} › ` : ''}${nameOf(c.agg, c.id)}: ${bits.join(' · ') || '(không đổi)'}`;
    }),
    ...s.calcs.map((c) => `＋ ${many ? `${c.agg} › ` : ''}${c.header} = ${c.fn.replace(/\s+/g, ' ')}${c.after ? `   (sau cột ${nameOf(c.agg, c.after)})` : ''}`),
  ].filter(Boolean).join('\n');
}
