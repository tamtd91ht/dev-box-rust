// Styled .xlsx report builder for the Mongo quick-find results. Browser-only —
// ExcelJS is loaded via dynamic import so the ~1 MB library never enters the
// main bundle and is only fetched the first time someone actually exports.
//
// Column values are auto-typed: numbers stay numbers, epoch timestamps (seconds
// or millis — detected by magnitude) become REAL Excel date cells (sortable,
// filterable) rendered as either `dd/MM/yyyy` or `HH:mm:ss dd/MM/yyyy`, and
// everything else is text. A column's `format: 'auto'` applies the detection
// per value; explicit formats force the interpretation.

export type ColumnFormat = 'auto' | 'text' | 'number' | 'int' | 'dec2' | 'date' | 'datetime' | 'custom';

export const COLUMN_FORMATS: { value: ColumnFormat; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Số' },
  { value: 'int', label: 'Số nguyên (1,234)' },
  { value: 'dec2', label: 'Số 2 chữ số lẻ (1,234.56)' },
  { value: 'date', label: 'Ngày (dd/MM/yyyy)' },
  { value: 'datetime', label: 'Ngày giờ (HH:mm:ss dd/MM/yyyy)' },
  { value: 'custom', label: 'Thời gian theo pattern…' },
];

/** Đơn vị của timestamp số trong dữ liệu gốc. `auto` = đoán theo độ lớn của giá trị. */
export type TimeUnit = 'auto' | 'seconds' | 'millis' | 'micros' | 'nanos';

export const TIME_UNITS: { value: TimeUnit; label: string }[] = [
  { value: 'auto', label: 'Tự nhận' },
  { value: 'seconds', label: 'Giây (s)' },
  { value: 'millis', label: 'Mili giây (ms)' },
  { value: 'micros', label: 'Micro giây (µs)' },
  { value: 'nanos', label: 'Nano giây (ns)' },
];

/** Pattern mặc định khi cột chọn "Thời gian theo pattern". */
export const DEFAULT_TIME_PATTERN = 'dd/MM/yyyy HH:mm:ss';

/** Cách đổi timestamp → chuỗi của một cột `format: 'custom'`. */
export interface TimeOpts {
  unit?: TimeUnit;
  /** Pattern kiểu Java/Excel: yyyy yy MM M dd d HH H hh h mm m ss s SSS a, chữ cố định đặt trong 'nháy đơn'. */
  pattern?: string;
  /** Múi giờ IANA (vd. Asia/Ho_Chi_Minh, UTC). Rỗng/không hợp lệ = múi giờ của máy đang xuất. */
  tz?: string;
}

export interface ReportColumn {
  /** Header shown in the sheet, e.g. "Tên miền". */
  header: string;
  /** Mongo field path (dotted for nested), e.g. "domain" / "profile.phone".
   *  Đi xuyên được list object: "deviceInfos.deviceId" gom deviceId của mọi
   *  phần tử — xem collectByPath. */
  path: string;
  format: ColumnFormat;
  /** Ký tự nối khi path trỏ vào list object và thu được nhiều giá trị.
   *  Rỗng/undefined = DEFAULT_SEP. */
  sep?: string;
  /** Đổi giá trị trước khi ghi ra ô — xem ValueMap. */
  map?: ValueMap;
  /** Chỉ dùng khi format = 'custom' — đơn vị timestamp gốc. */
  timeUnit?: TimeUnit;
  /** Chỉ dùng khi format = 'custom' — pattern đầu ra, vd. dd/MM/yyyy. */
  pattern?: string;
  /** Chỉ dùng khi format = 'custom' — múi giờ IANA. */
  tz?: string;
  /** Wrap text: nội dung dài xuống dòng trong ô thay vì tràn sang ô bên. Mặc định tắt. */
  wrap?: boolean;
  /** Bổ sung dữ liệu cho ô: hàm tự viết + thêm chuỗi trái / phải — xem CellFill. */
  fill?: CellFill;
  /**
   * Dòng tổng cuối bảng: true = cộng cột này, false = bỏ cột này. Không cột nào khai = chưa bật dòng tổng; đã bật mà
   * cột chưa khai (thêm sau) thì theo mặc định — được cộng.
   * Cột không phải dạng số (có ô nào là chữ / ngày) thì bị bỏ qua dù đã chọn.
   */
  sum?: boolean;
  /**
   * Gộp ô theo NHÓM (khoá nhóm khai ở cấu hình xuất — `mergeBy`): các dòng liền nhau cùng khoá thành một ô ở cột này,
   * lấy giá trị dòng đầu. Chỉ có nghĩa khi có khoá nhóm. Cột gộp mà bật `sum` thì cộng MỘT lần mỗi nhóm.
   */
  merge?: boolean;
}

export const TOTAL_LABEL = 'Tổng cộng';
/** Dòng tổng: chữ đỏ đậm, nền xám, kẻ đậm trên dưới — dùng chung cho mọi file xuất. */
export const TOTAL_STYLE = { font: 'FFC00000', fill: 'FFD9D9D9', line: 'FF7F7F7F' } as const;

/**
 * Bổ sung dữ liệu cho ô. Thứ tự xử lý một ô:
 *   giá trị gốc → bảng đổi giá trị → HÀM (`fn`, lib/cellFnCore) → định dạng cột → thêm `prefix` / `suffix`.
 * Thêm chuỗi trái/phải thì ô thành TEXT (số "84" + "912…" không còn là số để cộng trừ).
 */
export interface CellFill {
  /** Thêm vào bên trái, vd. "+84 ", "KH-". */
  prefix?: string;
  /** Thêm vào bên phải, vd. " đ", "%". */
  suffix?: string;
  /** Hàm JavaScript: biểu thức (`v.toUpperCase()`) hoặc thân hàm có `return`. Biến: v, row, i. */
  fn?: string;
  /** Áp cả cho ô TRỐNG (mặc định không: ô trống vẫn trống, hàm không phải lo null). */
  onEmpty?: boolean;
}

/** Cột có khai bổ sung gì không. */
export function hasFill(f?: CellFill): boolean {
  return !!f && (!!f.prefix || !!f.suffix || !!f.fn?.trim());
}

/** Giá trị vào của một ô TRƯỚC hàm / định dạng: field (đi xuyên list) → bảng đổi giá trị. */
export function columnInput(doc: unknown, c: ReportColumn): unknown {
  if (c.path === COMPUTED_PATH) return null;
  return applyValueMap(collectByPath(doc, c.path), c.map);
}

/** Thêm chuỗi trái / phải vào ô đã định kiểu. Ô trống giữ trống, trừ khi `onEmpty`. */
export function applyAffix(typed: TypedCell, fill?: CellFill): TypedCell {
  if (!fill || (!fill.prefix && !fill.suffix)) return typed;
  const empty = typed.value === null || typed.value === '';
  if (empty && !fill.onEmpty) return typed;
  const text = typed.value instanceof Date ? fmtDateText(typed.value, typed.numFmt) : String(typed.value ?? '');
  return { value: `${fill.prefix ?? ''}${text}${fill.suffix ?? ''}`, align: typed.align };
}

/** Một luật đổi giá trị: gặp `when` thì ghi ra `to`. */
export interface ValueMapRule {
  /** Giá trị gốc cần khớp. Rỗng = khớp ô TRỐNG (null/undefined/chuỗi rỗng). */
  when: string;
  /** Ghi ra ô Excel. Rỗng = ô trống. */
  to: string;
}

/**
 * Bảng đổi giá trị của một cột — switch/case cho dữ liệu thô.
 *
 * Cột `is_deleted` ra `true`/`false` thì đọc báo cáo rất chướng; khai
 * `true → Đã xoá`, `false → Đang dùng` là xong, không phải sửa tay sau khi
 * xuất (sửa tay thì lần xuất sau lại phải sửa lại).
 */
export interface ValueMap {
  rules: ValueMapRule[];
  /**
   * Không khớp luật nào thì ghi gì.
   *
   * BỎ TRỐNG = GIỮ NGUYÊN giá trị gốc — mặc định an toàn: khai vài luật cho
   * mấy giá trị hay gặp mà không vô tình xoá trắng phần dữ liệu còn lại. Muốn
   * "còn lại để trống" thì khai một luật `to` rỗng cho đúng giá trị đó.
   */
  fallback?: string;
}

/** Phân cách mặc định khi cột không khai riêng. */
export const DEFAULT_SEP = ', ';

/**
 * Trần số dòng cho MỘT lần xuất — chốt chặn cuối để trình duyệt không chết khi
 * dựng workbook. Khai ở đây để cả ba tab (Mongo/ES/PG) dùng chung một con số.
 *
 * Trước là 5.000 vì phân trang skip/from sâu quá là chậm; giờ ES đi bằng
 * search_after và Mongo đi bằng cursor _id nên nâng lên được. Hộp thoại xác
 * nhận báo TRƯỚC khi chạy nếu tập kết quả vượt trần này.
 */
export const MAX_EXPORT_ROWS = 100_000;

/** Pseudo field path: sequential row number (1..n) instead of a document value. */
export const NO_COLUMN_PATH = '__no';

/** Pseudo field path: CỘT TÍNH TOÁN — không gắn field nào, giá trị do hàm `fill.fn` tính từ cả dòng. */
export const COMPUTED_PATH = '__fn';

export interface ReportMeta {
  title: string;
  /** e.g. "app_data_prod.tenants". */
  target: string;
  rowCount: number;
  /** Optional extra note appended to the subtitle (e.g. "đã cắt tại 5.000 dòng"). */
  note?: string;
  /**
   * Gộp ô theo bản ghi cha sau khi TÁCH DÒNG: `groups[i]` = bản ghi gốc của dòng i (explodeRows), `childPath` = field
   * list đã tách. Cột KHÔNG nằm dưới `childPath` mà mọi dòng của cùng bản ghi có cùng giá trị thì được gộp thành một
   * ô (STT đánh theo bản ghi, dải màu theo bản ghi, dòng tổng chỉ cộng một lần mỗi bản ghi). Có gộp thì không bật
   * auto-filter (Excel lọc sai trên ô gộp).
   */
  merge?: {
    groups: number[];
    /** Chế độ TÁCH DÒNG: field list đã tách — cột không nằm dưới nó và đồng nhất trong bản ghi thì tự gộp. */
    childPath?: string;
    /**
     * Chế độ KHOÁ NHÓM (`groupRowsByKey`): chỉ gộp cột có `merge: true` (và STT), kể cả khi giá trị trong nhóm lệch
     * nhau — khi đó lấy dòng đầu và báo qua `onMismatch` (tên cột → số nhóm lệch).
     */
    explicit?: boolean;
    onMismatch?: (cols: Array<{ header: string; groups: number }>) => void;
  };
}

/** Khoá so nhóm của một giá trị gốc (trước format / map / fn): ObjectId, ngày… đã được collectByPath mở gói. */
function keyPart(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'string') return `s:${v}`;
  if (typeof v === 'number' || typeof v === 'boolean') return `p:${String(v)}`;
  try { return `j:${JSON.stringify(v)}`; } catch { return `j:${String(v)}`; }
}

/**
 * Chia dòng thành NHÓM theo khoá `mergeBy` (một hay nhiều field, kể cả field của phép nối "~b.x") để gộp ô.
 *   · Chỉ các dòng LIỀN NHAU cùng khoá mới chung nhóm — không tự đổi thứ tự dữ liệu, trừ khi `gather` bật.
 *   · `gather`: gom các dòng cùng khoá lại liền nhau, nhóm xếp theo lần xuất hiện ĐẦU TIÊN của khoá, thứ tự các dòng
 *     trong nhóm giữ nguyên (ổn định) — không sắp theo a-b-c, để giữ thứ tự mà query đã sắp.
 *   · Khoá rỗng (MỌI field đều null / "") không gộp: mỗi dòng một nhóm riêng.
 * `split` = số khoá bị tách thành nhiều đoạn rời nhau (chỉ > 0 khi không gom) — để cảnh báo người dùng.
 */
export function groupRowsByKey<T>(rows: T[], mergeBy: string[], gather: boolean): { rows: T[]; groups: number[]; split: number } {
  const paths = mergeBy.map((x) => x.trim()).filter(Boolean);
  if (!paths.length) return { rows, groups: rows.map((_, i) => i), split: 0 };
  const keyOf = (row: T): string => {
    const parts = paths.map((path) => keyPart(collectByPath(row, path)));
    return parts.every((x) => x === '') ? '' : parts.join('\u0001');
  };
  let keys = rows.map(keyOf);
  let out = rows;
  if (gather) {
    const first = new Map<string, number>();
    const rank = keys.map((k, i) => { if (k === '') return i; if (!first.has(k)) first.set(k, i); return first.get(k)!; });
    const order = rows.map((_, i) => i).sort((a, b) => rank[a] - rank[b] || a - b);
    out = order.map((i) => rows[i]);
    keys = order.map((i) => keys[i]);
  }
  const groups: number[] = [];
  const runsOf = new Map<string, number>();
  let g = -1;
  keys.forEach((k, i) => {
    if (i === 0 || k === '' || k !== keys[i - 1]) { g += 1; if (k !== '') runsOf.set(k, (runsOf.get(k) ?? 0) + 1); }
    groups.push(g);
  });
  let split = 0;
  for (const n of runsOf.values()) if (n > 1) split += 1;
  return { rows: out, groups, split };
}

// ── Value extraction ──────────────────────────────────────────────────────────

/** Unwrap common relaxed-EJSON wrappers into plain JS values. */
function unwrapEjson(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(unwrapEjson);
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1) {
    switch (keys[0]) {
      case '$oid': return String(o.$oid);
      case '$date': {
        const d = o.$date;
        if (typeof d === 'string') return new Date(d).getTime();
        if (typeof d === 'number') return d;
        if (d && typeof d === 'object' && '$numberLong' in (d as object)) {
          return Number((d as Record<string, unknown>).$numberLong);
        }
        return d;
      }
      case '$numberLong':
      case '$numberInt':
      case '$numberDouble':
      case '$numberDecimal':
        return Number(o[keys[0]]);
    }
  }
  return v;
}

/**
 * Đi theo dotted path, TRẢI QUA MẢNG trên đường đi.
 *
 * Trước đây gặp mảng ở giữa đường là trả undefined, nên `deviceInfos.deviceId`
 * trên một list object không lấy được gì — người dùng buộc phải xuất cả field
 * cha dạng JSON thô. Giờ gặp mảng thì áp phần path CÒN LẠI lên từng phần tử rồi
 * gom kết quả:
 *
 *   {profile: {phone: '09'}}                      · profile.phone → '09'
 *   {deviceInfos: [{deviceId: 'a'}, {deviceId: 'b'}]} · deviceInfos.deviceId → ['a','b']
 *
 * Quy ước trả về — CỐ Ý không phải lúc nào cũng là mảng:
 *   · không qua mảng nào  → giá trị đơn (giữ nguyên hành vi cũ)
 *   · mảng rỗng / không khớp → undefined (ô Excel trống, không phải chuỗi "[]")
 *   · mảng đúng 1 phần tử  → mở về giá trị đơn
 * Hai ca cuối quan trọng: typeCell chỉ dựng được date-cell / number-cell thật
 * từ giá trị ĐƠN, bọc thành mảng là cột ngày tháng tụt xuống text.
 */
export function collectByPath(doc: unknown, path: string): unknown {
  const parts = path.split('.');

  // `spread` = đã TRẢI QUA ít nhất một mảng trên đường đi. Phân biệt hai ca mà
  // nhìn kết quả thì giống nhau:
  //   · deviceInfos          → giá trị CUỐI vốn là mảng → trả nguyên mảng
  //   · deviceInfos.deviceId → mảng do trải ra → gom, và 1 phần tử thì mở gộp
  // Không phân biệt thì cột trỏ vào chính field mảng có đúng 1 phần tử sẽ bị mở
  // ra thành object đơn — khác hẳn khi nó có 2 phần tử.
  let spread = false;

  const walk = (cur: unknown, i: number): unknown[] => {
    if (cur === null || cur === undefined) return [];
    if (i >= parts.length) return [cur]; // hết path — nhận nguyên giá trị, kể cả mảng
    // Mảng ở GIỮA đường: trải phần path còn lại lên từng phần tử. Mảng lồng mảng
    // cũng xong vì mỗi phần tử lại đi qua đúng nhánh này.
    if (Array.isArray(cur)) { spread = true; return cur.flatMap((el) => walk(el, i)); }
    if (typeof cur !== 'object') return [];
    return walk((cur as Record<string, unknown>)[parts[i]], i + 1);
  };

  const hits = walk(doc, 0).map(unwrapEjson).filter((v) => v !== undefined && v !== null);
  if (hits.length === 0) return undefined;
  // Path dừng đúng tại một mảng (không trải) → trả y nguyên giá trị đó.
  if (!spread) return hits[0];
  return hits.length === 1 ? hits[0] : hits;
}

/**
 * TÁCH DÒNG theo một field list: mỗi phần tử của list thành một dòng riêng, các
 * field khác chép y nguyên; field list ở dòng con được thay bằng đúng phần tử đó.
 *
 *   {id: 1, A: ['x', 'y']}  · tách theo A → {id: 1, A: 'x'}, {id: 1, A: 'y'}
 *   {id: 1, A: [{n: 1}, {n: 2}]}  · cột "A.n" sau khi tách → 1 / 2 ở hai dòng
 *
 * `path` có thể trỏ thẳng vào field list ("items", "a.list") HOẶC đi xuyên list
 * object tới một field con ("childs.name" với childs = [{name}, {name}]): mỗi
 * phần tử của childs thành một dòng, cột "childs.name" ra tên của phần tử đó.
 * Nhiều list lồng nhau trên path thì nhân dòng theo từng tầng. Bản ghi không có
 * list / list rỗng / field không phải mảng → giữ đúng MỘT dòng như cũ, không bị
 * rơi mất khỏi báo cáo.
 *
 * `max` chặn số dòng ra — tách có thể nhân số dòng lên nhiều lần, vẫn phải giữ
 * trần của trình duyệt. `capped` = có dòng bị bỏ lại.
 */
export function explodeRows(
  docs: Record<string, unknown>[],
  path: string,
  max: number,
): { rows: Record<string, unknown>[]; capped: boolean; exploded: number; /** groups[i] = thứ tự bản ghi GỐC sinh ra dòng i — để gộp ô các cột của bản ghi cha. */ groups: number[] } {
  const parts = path.split('.').filter(Boolean);
  const out: Record<string, unknown>[] = [];
  const groups: number[] = [];
  if (parts.length === 0) { const rows = docs.slice(0, max); return { rows, capped: docs.length > max, exploded: 0, groups: rows.map((_, i) => i) }; }
  /** Số bản ghi thực sự được tách (có list ở path) — để báo khi path gõ sai. */
  let exploded = 0;

  // Trả về các biến thể của `node` sau khi tách theo parts[i..]. Gặp mảng ở BẤT KỲ
  // đâu trên path (giữa đường như "childs.name" với childs là list object, hay ở
  // lá như "items") thì mỗi phần tử thành một biến thể, rồi tiếp tục tách phần
  // path còn lại bên trong phần tử đó. Chép NÔNG dọc đường đi — không đụng document
  // gốc, các nhánh khác dùng chung tham chiếu (chỉ đọc nên khỏi deep clone).
  // Không có gì để tách → trả đúng `node` (cùng tham chiếu) để tầng trên nhận ra.
  const rec = (node: unknown, i: number): unknown[] => {
    if (i >= parts.length || !node || typeof node !== 'object' || Array.isArray(node)) return [node];
    const obj = node as Record<string, unknown>;
    const key = parts[i];
    const v = obj[key];
    if (Array.isArray(v)) {
      if (v.length === 0) return [node];
      return v.flatMap((el) => rec(el, i + 1).map((sub) => ({ ...obj, [key]: sub })));
    }
    if (v && typeof v === 'object') {
      const subs = rec(v, i + 1);
      if (subs.length === 1 && subs[0] === v) return [node];
      return subs.map((sub) => ({ ...obj, [key]: sub }));
    }
    return [node];
  };

  let gi = 0;
  for (const doc of docs) {
    const variants = rec(doc, 0) as Record<string, unknown>[];
    if (variants.length !== 1 || variants[0] !== doc) exploded++;
    for (const row of variants) {
      if (out.length >= max) return { rows: out, capped: true, exploded, groups };
      out.push(row);
      groups.push(gi);
    }
    gi++;
  }
  return { rows: out, capped: false, exploded, groups };
}

/** Resolve a dotted path ("profile.phone") against a parsed document. */
export function getByPath(doc: unknown, path: string): unknown {
  return collectByPath(doc, path);
}

// ── Epoch detection ───────────────────────────────────────────────────────────

/** Epoch seconds: 2001-09..2096 · epoch millis: 2001..2096. */
function epochToMs(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  if (n >= 1_000_000_000 && n < 4_000_000_000) return n * 1000; // seconds
  if (n >= 1_000_000_000_000 && n < 4_000_000_000_000) return n; // millis
  return null;
}

/**
 * Excel serials are timezone-less; ExcelJS converts a JS Date using UTC. Shift
 * by the local offset so the sheet shows the operator's local wall-clock time.
 */
function msToExcelDate(ms: number): Date {
  return new Date(ms - new Date().getTimezoneOffset() * 60_000);
}

/** ISO-8601 date/datetime string (what JSON.stringify makes of a JS Date — PG rows). */
const ISO_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Parse a value into epoch ms when it looks like a time (epoch or ISO). */
function anyToMs(v: unknown): number | null {
  if (typeof v === 'number') return epochToMs(v);
  if (typeof v === 'string') {
    if (/^\d{10}$/.test(v) || /^\d{13}$/.test(v)) return epochToMs(Number(v));
    if (ISO_RE.test(v)) {
      const t = Date.parse(v);
      return Number.isFinite(t) ? t : null;
    }
  }
  return null;
}

/** Detect the natural format of one raw value (used by 'auto' columns). */
export function detectFormat(v: unknown): Exclude<ColumnFormat, 'auto'> {
  if (typeof v === 'number') return epochToMs(v) !== null ? 'datetime' : 'number';
  if (typeof v === 'string' && anyToMs(v) !== null && !/^\d{4}$/.test(v)) return 'datetime';
  return 'text';
}

// ── Timestamp → chuỗi theo pattern ───────────────────────────────────────────

/**
 * Timestamp (số, chuỗi số hoặc ISO) → epoch ms. null = không phải thời gian.
 *
 * `auto` đoán đơn vị theo độ lớn: < 1e11 giây (tới năm 5138) · < 1e14 mili giây ·
 * < 1e17 micro giây · còn lại nano giây. Chọn tay đơn vị thì luôn theo đúng đơn vị đó,
 * kể cả giá trị nhỏ bất thường (1000 giây = 1970-01-01 00:16:40, không đoán lại).
 */
export function toEpochMs(raw: unknown, unit: TimeUnit = 'auto'): number | null {
  let n: number | null = null;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string') {
    const t = raw.trim();
    if (/^-?\d+(\.\d+)?$/.test(t)) n = Number(t);
    else if (ISO_RE.test(t)) { const p = Date.parse(t); return Number.isFinite(p) ? p : null; }
  }
  if (n === null || !Number.isFinite(n)) return null;
  const u: Exclude<TimeUnit, 'auto'> = unit !== 'auto' ? unit : Math.abs(n) < 1e11 ? 'seconds' : Math.abs(n) < 1e14 ? 'millis' : Math.abs(n) < 1e17 ? 'micros' : 'nanos';
  const ms = u === 'seconds' ? n * 1000 : u === 'millis' ? n : u === 'micros' ? n / 1000 : n / 1e6;
  // Date chỉ biểu diễn được ±8.64e15 ms.
  // toFixed(3): chia 1000/1e6 ra sai số float kiểu 1791565507041.9999 → khỏi bị lùi 1 ms.
  return Math.abs(ms) <= 8.64e15 ? Math.floor(Number(ms.toFixed(3))) : null;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    const base: Intl.DateTimeFormatOptions = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' };
    try { f = new Intl.DateTimeFormat('en-US', tz ? { ...base, timeZone: tz } : base); }
    catch { f = new Intl.DateTimeFormat('en-US', base); } // múi giờ gõ sai → dùng giờ máy, không làm hỏng file
    fmtCache.set(tz, f);
  }
  return f;
}

/** Múi giờ có hợp lệ không (hộp thoại dùng để báo trước khi xuất). */
export function isValidTimeZone(tz: string): boolean {
  if (!tz.trim()) return true;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }); return true; } catch { return false; }
}

const PATTERN_RE = /'([^']*)'|yyyy|yy|MM|M|dd|d|HH|H|hh|h|mm|m|ss|s|SSS|a/g;

/** epoch ms → chuỗi theo pattern, tính theo múi giờ `tz` (rỗng = giờ máy). */
export function formatTimePattern(ms: number, pattern: string, tz = ''): string {
  const parts: Record<string, string> = {};
  for (const p of formatterFor(tz.trim()).formatToParts(new Date(ms))) parts[p.type] = p.value;
  const hour = Number(parts.hour) % 24; // một số engine trả "24" cho nửa đêm
  const two = (n: number | string) => String(n).padStart(2, '0');
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const milli = ((ms % 1000) + 1000) % 1000;
  return pattern.replace(PATTERN_RE, (tok, lit?: string) => {
    if (tok.startsWith("'")) return lit === '' ? "'" : (lit ?? '');
    switch (tok) {
      case 'yyyy': return parts.year;
      case 'yy': return parts.year.slice(-2);
      case 'MM': return parts.month;
      case 'M': return String(Number(parts.month));
      case 'dd': return parts.day;
      case 'd': return String(Number(parts.day));
      case 'HH': return two(hour);
      case 'H': return String(hour);
      case 'hh': return two(h12);
      case 'h': return String(h12);
      case 'mm': return parts.minute;
      case 'm': return String(Number(parts.minute));
      case 'ss': return parts.second;
      case 's': return String(Number(parts.second));
      case 'SSS': return String(milli).padStart(3, '0');
      case 'a': return hour < 12 ? 'AM' : 'PM';
      default: return tok;
    }
  });
}

// ── Cell typing ───────────────────────────────────────────────────────────────

const NUMFMT_DATE = 'dd/mm/yyyy';
const NUMFMT_DATETIME = 'hh:mm:ss dd/mm/yyyy';

interface TypedCell {
  value: string | number | Date | null;
  numFmt?: string;
  align: 'left' | 'right' | 'center';
}

/**
 * Date → chuỗi, cho các phần tử NẰM TRONG một ô nhiều giá trị.
 *
 * Ô gộp là text nên không có numFmt của Excel để dựa vào — phải tự in ra đúng
 * quy ước nhà: `dd/MM/yyyy` và `HH:mm:ss dd/MM/yyyy`. Date ở đây đã qua
 * msToExcelDate (đã dịch theo offset local) nên đọc bằng getUTC* mới ra đúng
 * giờ người dùng thấy ở các ô date thật.
 */
function fmtDateText(d: Date, numFmt?: string): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  if (numFmt === NUMFMT_DATE) return day;
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} ${day}`;
}

/** Export để test được trực tiếp — không dùng ngoài file này + test. */
export function typeCell(raw: unknown, format: ColumnFormat, sep?: string, time?: TimeOpts): TypedCell {
  if (raw === undefined || raw === null) return { value: null, align: 'left' };

  // NHIỀU GIÁ TRỊ (field con của list object) → luôn là TEXT nối bằng `sep`.
  // Một ô Excel chỉ giữ được MỘT giá trị có kiểu, nên kể cả cột khai number/date
  // thì tập giá trị vẫn phải hạ xuống text — có định dạng từng phần tử trước khi
  // nối để "ngày giờ" vẫn ra chuỗi ngày đọc được, không phải epoch trần.
  if (Array.isArray(raw)) {
    const glue = sep === undefined || sep === '' ? DEFAULT_SEP : sep;
    const parts = raw.map((v) => {
      const cell = typeCell(v, format, undefined, time); // không truyền sep — phần tử không lồng thêm
      if (cell.value === null) return '';
      if (cell.value instanceof Date) return fmtDateText(cell.value, cell.numFmt);
      return String(cell.value);
    });
    return { value: parts.join(glue), align: 'left' };
  }

  const eff = format === 'auto' ? detectFormat(raw) : format;
  switch (eff) {
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n)
        ? { value: n, align: 'right' }
        : { value: asText(raw), align: 'left' };
    }
    // Có phân cách nghìn (định dạng của Excel — giá trị trong ô vẫn là số, cộng / lọc được).
    case 'int':
    case 'dec2': {
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n)
        ? { value: eff === 'int' ? Math.round(n) : n, numFmt: eff === 'int' ? '#,##0' : '#,##0.00', align: 'right' }
        : { value: asText(raw), align: 'left' };
    }
    case 'custom': {
      // Pattern tuỳ ý thì không có numFmt Excel tương ứng → ghi TEXT đã định dạng sẵn (không sort/filter theo ngày được).
      const ms = toEpochMs(raw, time?.unit ?? 'auto');
      if (ms === null) return { value: asText(raw), align: 'left' }; // không phải thời gian — giữ nguyên
      return { value: formatTimePattern(ms, time?.pattern?.trim() || DEFAULT_TIME_PATTERN, time?.tz ?? ''), align: 'center' };
    }
    case 'date':
    case 'datetime': {
      // Accept epoch (s/ms, number or numeric string) AND ISO strings (PG rows).
      const ms = anyToMs(raw) ?? (typeof raw === 'string' ? epochToMs(Number(raw)) : null);
      if (ms === null) return { value: asText(raw), align: 'left' }; // not a time — degrade to text
      return {
        value: msToExcelDate(ms),
        numFmt: eff === 'date' ? NUMFMT_DATE : NUMFMT_DATETIME,
        align: 'center',
      };
    }
    default:
      return { value: asText(raw), align: 'left' };
  }
}

// ── Đổi giá trị (switch/case của từng cột) ───────────────────────────────────

/**
 * Khoá so khớp của một giá trị: chuỗi hoá, bỏ khoảng trắng hai đầu, KHÔNG phân
 * biệt hoa thường.
 *
 * Người dùng gõ luật bằng tay nên `True` / `TRUE` / ` true ` phải khớp
 * `true` — bắt khớp tuyệt đối ở đây chỉ tạo ra loại lỗi "khai rồi mà không ăn",
 * nhìn bảng Excel thì không đoán ra vì sao.
 */
function mapKey(v: unknown): string {
  if (v === null || v === undefined) return '';
  return asText(v).trim().toLowerCase();
}

/** Bảng đổi có thật sự khai gì không (rỗng = khỏi chạy cho nhanh). */
export function hasValueMap(map?: ValueMap): boolean {
  return !!map && (map.rules.some((r) => r.when.trim() !== '' || r.to !== '') || !!map.fallback);
}

/**
 * Áp bảng đổi giá trị lên một ô.
 *
 * Ô NHIỀU GIÁ TRỊ (field con của list object) thì đổi TỪNG phần tử rồi mới nối
 * — nối trước thì luật `true → Đã xoá` chẳng bao giờ khớp chuỗi `true, false`.
 * Luật khớp theo thứ tự khai, luật đầu tiên trúng thì thắng.
 */
export function applyValueMap(raw: unknown, map?: ValueMap): unknown {
  if (!hasValueMap(map) || !map) return raw;
  if (Array.isArray(raw)) return raw.map((v) => applyValueMap(v, map));
  const key = mapKey(raw);
  for (const r of map.rules) if (mapKey(r.when) === key) return r.to;
  return map.fallback ? map.fallback : raw;
}

function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  try { return JSON.stringify(v); } catch { return String(v); }
}

// ── Workbook builder ──────────────────────────────────────────────────────────

/** Report palette — deep teal header, soft banding, subtle borders. */
const C_HEADER_FILL = 'FF1F4E5F';
const C_HEADER_FONT = 'FFFFFFFF';
const C_TITLE_FONT = 'FF1F4E5F';
const C_SUB_FONT = 'FF6B7A80';
const C_BAND_FILL = 'FFF0F6F7';
const C_BORDER = 'FFD5DEE2';

/** Build the styled workbook and return it as a Blob ready for download. */
export async function buildReportXlsx(
  meta: ReportMeta,
  columns: ReportColumn[],
  docs: Record<string, unknown>[],
  /** Giá trị ĐÃ QUA HÀM của các cột có `fill.fn` (theo chỉ số cột) — chạy trước trong worker (lib/cellFn). */
  fnValues?: Map<number, unknown[]>,
): Promise<Blob> {
  const ExcelJS = (await import('exceljs')).default ?? (await import('exceljs'));
  const wb = new ExcelJS.Workbook();
  wb.creator = 'OMI DevBox';
  wb.created = new Date();
  const ws = wb.addWorksheet('Report', { views: [{ state: 'frozen', ySplit: 3 }] });

  const nCols = Math.max(columns.length, 1);
  const border = {
    top: { style: 'thin' as const, color: { argb: C_BORDER } },
    left: { style: 'thin' as const, color: { argb: C_BORDER } },
    bottom: { style: 'thin' as const, color: { argb: C_BORDER } },
    right: { style: 'thin' as const, color: { argb: C_BORDER } },
  };

  // Row 1 — title (merged across all columns).
  ws.mergeCells(1, 1, 1, nCols);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = meta.title;
  titleCell.font = { name: 'Calibri', size: 16, bold: true, color: { argb: C_TITLE_FONT } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(1).height = 26;

  // Row 2 — subtitle (target · count · exported-at — no query internals).
  ws.mergeCells(2, 1, 2, nCols);
  const now = new Date();
  const two = (x: number) => String(x).padStart(2, '0');
  const stamp = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())} ${two(now.getDate())}/${two(now.getMonth() + 1)}/${now.getFullYear()}`;
  const subCell = ws.getCell(2, 1);
  subCell.value = `${meta.target}   ·   ${meta.rowCount} dòng   ·   xuất lúc ${stamp}${meta.note ? `   ·   ${meta.note}` : ''}`;
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: C_SUB_FONT } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(2).height = 16;

  // Row 3 — column headers.
  const headerRow = ws.getRow(3);
  columns.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = c.header || c.path;
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: C_HEADER_FONT } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C_HEADER_FILL } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = border;
  });
  headerRow.height = 20;

  // Data rows — typed cells + zebra banding.
  const widths = columns.map((c) =>
    c.path === NO_COLUMN_PATH ? Math.max(6, (c.header || 'STT').length + 2) : Math.max(10, (c.header || c.path).length + 4),
  );
  // Dòng tổng: cộng dồn ngay lúc ghi ô (đúng giá trị ĐÃ định kiểu nằm trong file). Gặp ô khác rỗng mà không phải số
  // thì cột đó không phải dạng số → bỏ qua.
  // Đã bật dòng tổng (có cột khai `sum`) thì cột CHƯA khai — thêm sau khi bật — cũng theo mặc định: được cộng.
  const sumOn = columns.some((c) => c.sum !== undefined);
  const sumCols = columns.map((c) => sumOn && c.sum !== false && c.path !== NO_COLUMN_PATH);
  const sums = columns.map(() => 0);
  const sumCount = columns.map(() => 0);
  const sumBad = columns.map(() => false);
  const sumFmt: (string | undefined)[] = columns.map(() => undefined);
  // Gộp ô theo bản ghi cha (sau tách dòng).
  const grp = meta.merge && meta.merge.groups.length === docs.length ? meta.merge.groups : null;
  const childPath = meta.merge?.childPath ?? '';
  const explicit = !!grp && !!meta.merge?.explicit;
  const isChild = columns.map((c) => !!childPath && (c.path === childPath || c.path.startsWith(`${childPath}.`)));
  /**
   * Cột gộp. Chế độ tách dòng: cột không thuộc list và chưa gặp bản ghi nào có giá trị KHÁC nhau giữa các dòng con (gặp
   * thì thôi gộp). Chế độ khoá nhóm: đúng các cột người dùng chọn + STT, lệch thì vẫn gộp và đếm số nhóm lệch.
   */
  const uniform = columns.map((c, i) => !!grp && (explicit ? c.merge === true || c.path === NO_COLUMN_PATH : !isChild[i]));
  const misGroups = columns.map(() => 0);
  const misHere = columns.map(() => false);
  const firstVal: unknown[] = columns.map(() => null);
  const sumsOnce = columns.map(() => 0);
  const runs: Array<[number, number]> = [];
  let runStart = 0;
  let band = 0;
  const cellKey = (v: TypedCell['value']) => (v instanceof Date ? v.getTime() : v);
  docs.forEach((doc, r) => {
    const head = !grp || r === 0 || grp[r] !== grp[r - 1];
    if (grp && head && r > 0) { if (r - 1 > runStart) runs.push([runStart, r - 1]); runStart = r; band ^= 1; }
    if (explicit && head) misHere.fill(false);
    const row = ws.getRow(4 + r);
    columns.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      const typed: TypedCell = c.path === NO_COLUMN_PATH
        ? { value: grp ? grp[r] + 1 : r + 1, align: 'center' } // số thứ tự: theo dòng, hoặc theo bản ghi cha khi gộp ô
        // Đổi giá trị TRƯỚC khi định kiểu ô: luật đổi ra chữ thì ô là text,
        // đổi ra số/ngày thì vẫn thành ô số/ngày thật như mọi giá trị khác.
        : applyAffix(typeCell(fnValues?.has(i) ? fnValues.get(i)![r] : columnInput(doc, c), c.format, c.sep, { unit: c.timeUnit, pattern: c.pattern, tz: c.tz }), c.fill);
      cell.value = typed.value;
      if (typed.numFmt) cell.numFmt = typed.numFmt;
      if (sumCols[i] && typed.value !== null && typed.value !== '') {
        if (typeof typed.value === 'number' && Number.isFinite(typed.value)) {
          sums[i] += typed.value; sumCount[i] += 1; sumFmt[i] ??= typed.numFmt;
          if (head) sumsOnce[i] += typed.value;
        } else sumBad[i] = true;
      }
      if (uniform[i]) {
        if (head) firstVal[i] = cellKey(typed.value);
        else if (firstVal[i] !== cellKey(typed.value)) {
          if (!explicit) uniform[i] = false;
          else if (!misHere[i]) { misHere[i] = true; misGroups[i] += 1; }
        }
      }
      cell.font = { name: 'Calibri', size: 10.5 };
      cell.alignment = { vertical: 'middle', horizontal: typed.align, ...(c.wrap ? { wrapText: true } : {}) };
      cell.border = border;
      if (grp ? band === 1 : r % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C_BAND_FILL } };
      // Track a readable column width from the rendered length (capped).
      const len = typed.value instanceof Date
        ? (typed.numFmt === NUMFMT_DATE ? 12 : 21)
        : String(typed.value ?? '').length;
      widths[i] = Math.min(50, Math.max(widths[i], len + 2));
    });
  });

  // Gộp ô: mỗi đoạn dòng liền nhau của cùng một bản ghi cha, ở các cột còn "gộp được".
  if (grp && docs.length - 1 > runStart) runs.push([runStart, docs.length - 1]);
  const merged = grp ? runs.length > 0 : false;
  if (merged) {
    columns.forEach((_, i) => {
      if (!uniform[i]) return;
      for (const [a, b] of runs) {
        ws.mergeCells(4 + a, i + 1, 4 + b, i + 1);
        const cell = ws.getCell(4 + a, i + 1);
        cell.alignment = { ...(cell.alignment ?? {}), vertical: 'middle' };
      }
    });
  }
  if (explicit && meta.merge?.onMismatch) {
    const bad = columns.map((c, i) => ({ header: c.header || c.path, groups: misGroups[i] })).filter((x) => x.groups > 0);
    if (bad.length) meta.merge.onMismatch(bad);
  }
  // Cột đã gộp (giá trị của bản ghi cha lặp trên các dòng con) chỉ cộng MỘT lần mỗi bản ghi.
  const totals = columns.map((_, i) => (sumCols[i] && !sumBad[i] && sumCount[i] > 0 ? Math.round((grp && uniform[i] ? sumsOnce[i] : sums[i]) * 1e6) / 1e6 : undefined));
  const firstSum = totals.findIndex((t) => t !== undefined);
  if (docs.length && firstSum >= 0) {
    const tr = ws.getRow(4 + docs.length);
    columns.forEach((_, i) => {
      const cell = tr.getCell(i + 1);
      const t = totals[i];
      if (t !== undefined) {
        cell.value = t;
        cell.numFmt = sumFmt[i] ?? (Number.isInteger(t) ? '#,##0' : '#,##0.00##');
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        widths[i] = Math.min(50, Math.max(widths[i], t.toLocaleString('en-US').length + 3));
      } else {
        cell.value = i === 0 ? TOTAL_LABEL : '';
        cell.alignment = { vertical: 'middle', horizontal: i === 0 ? 'left' : 'center' };
      }
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: TOTAL_STYLE.font } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_STYLE.fill } };
      cell.border = { ...border, top: { style: 'medium' as const, color: { argb: TOTAL_STYLE.line } }, bottom: { style: 'medium' as const, color: { argb: TOTAL_STYLE.line } } };
    });
    // Nhãn "Tổng cộng" gộp các ô đứng trước cột tổng đầu tiên. Cột đầu tiên chính là cột tổng thì không có nhãn.
    if (firstSum > 1) ws.mergeCells(4 + docs.length, 1, 4 + docs.length, firstSum);
    if (firstSum > 0) widths[0] = Math.max(widths[0], firstSum > 1 ? 6 : TOTAL_LABEL.length + 2);
    tr.height = 20;
  }

  // A4 floor: a 2–3 column report must SPREAD to roughly a printable A4 width,
  // not shrink into a narrow strip. ~90 Excel width units ≈ A4 portrait line.
  const A4_MIN_TOTAL_WIDTH = 90;
  const totalWidth = widths.reduce((a, b) => a + b, 0);
  if (totalWidth < A4_MIN_TOTAL_WIDTH && columns.length > 0) {
    const deficit = A4_MIN_TOTAL_WIDTH - totalWidth;
    // Distribute proportionally — wide (content-heavy) columns grow more; the
    // STT column keeps its small share.
    columns.forEach((_, i) => { widths[i] += (widths[i] / totalWidth) * deficit; });
  }
  columns.forEach((_, i) => { ws.getColumn(i + 1).width = Math.round(widths[i] * 10) / 10; });

  // Print setup: A4, fit-to-width — the sheet prints as one page wide.
  ws.pageSetup = {
    paperSize: 9, // A4
    orientation: columns.length > 6 ? 'landscape' : 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
  };

  // Auto-filter over the header + data block — reviewers expect to slice.
  if (!merged) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + docs.length, column: nCols } };

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/** Safe filename from the report title: `bao-cao-tenant-20260731-1530.xlsx`. */
export function reportFilename(title: string): string {
  const slug = title.trim().toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip Vietnamese diacritics
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'report';
  const n = new Date();
  const two = (x: number) => String(x).padStart(2, '0');
  return `${slug}-${n.getFullYear()}${two(n.getMonth() + 1)}${two(n.getDate())}-${two(n.getHours())}${two(n.getMinutes())}.xlsx`;
}
