// Dò lỗi viết tham chiếu sang tab / biến / bảng khác trong hộp xuất Excel — ba chỗ, ba cú pháp, rất dễ nhầm:
//   · ô query (filter Mongo / body ES / SQL):  {{@tên_tab.field}} · {{q1.field}}
//   · field code của cột xuất:                 ~tên_ngắn.field
//   · hàm của cột (ƒ):                         ~tên_ngắn.field
// "Tên ngắn" là ô Tên ngắn của phép nối (không phải tên tab / tên biến). Gặp cách viết sai thì trả về câu gợi ý
// kèm cách viết đúng theo đúng các phép nối đang khai.

/** Một phép nối đang khai, nhìn từ phía người viết hàm. */
export interface JoinRefInfo {
  alias: string;
  /** Tên biến / tab (`q1`, `@orders`) nếu nối từ biến. */
  varName?: string;
  /** Mô tả nguồn cho người đọc: "tab @orders", "devbox.tenant"… */
  label: string;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** Bỏ chuỗi "…" / '…' / `…` và chú thích — chỉ dò trong phần code. */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""');
}

/** Cách viết đúng cho phép nối `j` + field `f`. */
export function joinRefExample(j: JoinRefInfo, f = 'tên_field'): string {
  return `~${j.alias}.${f}`;
}

/** Tìm phép nối ứng với một tên người dùng gõ (alias, tên biến, tên tab có / không có @). */
function findJoin(name: string, joins: JoinRefInfo[]): JoinRefInfo | undefined {
  const bare = name.replace(/^@/, '');
  return joins.find((j) => j.alias === name)
    ?? joins.find((j) => j.varName === name || j.varName === `@${bare}` || j.varName?.replace(/^@/, '') === bare);
}

const notJoinedHint = (name: string) =>
  `Chưa nối ${name.startsWith('@') ? `tab ${name}` : name} vào file — bấm 🔗 ở cột khoá (hoặc "+ Lấy cột từ biến / tab" bên dưới) chọn ${name}, rồi viết ~<tên ngắn>.field`;

/**
 * Gợi ý sửa cho mã hàm. `vars` = tên biến / tab đang có (để nhận ra `~q2.` là biến chưa nối, không phải gõ nhầm).
 */
export function fnRefHints(src: string, joins: JoinRefInfo[], vars: string[] = []): string[] {
  const out: string[] = [];
  // {{…}} đã có gợi ý riêng bên dưới — bỏ khỏi phần dò @tab / ~x để không báo hai lần.
  const code = codeOnly(src).replace(/\{\{[^}]*\}\}/g, ' ');
  const seen = new Set<string>();
  const push = (s: string) => { if (!seen.has(s)) { seen.add(s); out.push(s); } };

  // {{…}} là cú pháp của ô query.
  for (const m of src.matchAll(/\{\{\s*~?(@?[\w$]+)(?:\.([\w$.]+))?[^}]*\}\}/g)) {
    const j = findJoin(m[1], joins);
    push(j
      ? `{{${m[1]}${m[2] ? `.${m[2]}` : ''}}} là cú pháp của ô query — trong hàm viết ${joinRefExample(j, m[2] ?? 'tên_field')}`
      : `{{…}} là cú pháp của ô query, không dùng trong hàm. ${m[1] && (vars.includes(m[1]) || m[1].startsWith('@')) ? notJoinedHint(m[1]) : 'Trong hàm viết ~<tên ngắn>.field'}`);
  }
  // ~@tab.x / @tab.x
  for (const m of code.matchAll(/~?(@[\w$]+)(?:\.([\w$.]+))?/g)) {
    const j = findJoin(m[1], joins);
    push(j
      ? `${m[0]}: tab ${m[1]} đang nối với tên ngắn "${j.alias}" — viết ${joinRefExample(j, m[2] ?? 'tên_field')}`
      : `${m[0]}: ${notJoinedHint(m[1])}`);
  }
  // ~x.y mà x không phải tên ngắn của phép nối nào
  for (const m of code.matchAll(/~([\w$]+)\./g)) {
    if (joins.some((j) => j.alias === m[1])) continue;
    const j = findJoin(m[1], joins);
    if (j) push(`~${m[1]}.: ${m[1]} đang nối với tên ngắn "${j.alias}" — viết ~${j.alias}.…`);
    else if (vars.includes(m[1]) || vars.includes(`@${m[1]}`)) push(`~${m[1]}.: ${notJoinedHint(vars.includes(m[1]) ? m[1] : `@${m[1]}`)}`);
    else push(`~${m[1]}.: chưa có phép nối tên ngắn "${m[1]}"${joins.length ? ` — đang có: ${joins.map((x) => `~${x.alias} (${x.label})`).join(', ')}` : ' — nối bảng / tab trước (🔗 ở cột khoá)'}`);
  }
  return out;
}

/** Gợi ý sửa cho field code của một cột (ô "field code"). null = không thấy gì sai. */
export function pathRefHint(path: string, joins: JoinRefInfo[], vars: string[] = []): string | null {
  const p = path.trim();
  if (!p) return null;
  const m = /^\{\{\s*~?(@?[\w$]+)(?:\.([\w$.]+))?\s*\}\}$/.exec(p) ?? /^~?(@[\w$]+)(?:\.([\w$.]+))?$/.exec(p);
  if (m) {
    const j = findJoin(m[1], joins);
    return j
      ? `Cột lấy từ ${j.label} viết ${joinRefExample(j, m[2] ?? 'tên_field')} (không phải ${p})`
      : `${p.startsWith('{{') ? '{{…}} là cú pháp của ô query. ' : ''}${notJoinedHint(m[1])}`;
  }
  const t = /^~([\w$]+)(?:\.|$)/.exec(p);
  if (t && !joins.some((j) => j.alias === t[1])) {
    const j = findJoin(t[1], joins);
    if (j) return `${t[1]} đang nối với tên ngắn "${j.alias}" — viết ~${j.alias}.${p.split('.').slice(1).join('.') || 'tên_field'}`;
    if (vars.includes(t[1]) || vars.includes(`@${t[1]}`)) return notJoinedHint(vars.includes(t[1]) ? t[1] : `@${t[1]}`);
    return `Chưa có phép nối tên ngắn "${t[1]}"${joins.length ? ` — đang có: ${joins.map((x) => `~${x.alias}`).join(', ')}` : ''}`;
  }
  return null;
}

export const isIdent = (s: string) => IDENT.test(s);
