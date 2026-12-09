// TAB LÀM BIẾN: query ở tab này dùng được KẾT QUẢ của một tab query khác đang mở — `{{@orders.customerId}}`.
//
// Mỗi tab query (Mongo · PG · ES, mọi kết nối) được dựng thành một biến truy vấn ẢO (lib/esQueryVars) từ đúng thứ
// tab đó đang mở: kết nối + db/collection (hoặc index) + filter / pipeline / SQL / body. Nhờ vậy dùng lại nguyên bộ
// giải biến: chuỗi tab (A gọi B, B gọi C), chặn vòng (A gọi B, B gọi A — báo "@a → @b → @a"), hàm xử lý `| oid`,
// trần số giá trị, và "lấy cột từ biến" khi xuất Excel.
//
// TÊN: `@` + tên tab đã bỏ dấu, ký tự lạ thành `_` ("Đơn hàng" → `@Don_hang`, "public.users" → `@public_users`).
// Tên tab tự theo collection / bảng / index đang mở cho tới khi người dùng đặt tên tay (bấm đúp vào tab) — đặt tên
// tay là cách giữ tên biến đứng yên. Hai tab trùng tên thì tab sau thành `@orders_2`.
//
// NGỮ NGHĨA: mỗi lần tab gọi chạy, query của tab nguồn được CHẠY LẠI đầy đủ (dữ liệu luôn mới) — không phải các
// dòng đang hiện trên màn hình. Mongo / ES bỏ qua limit, skip, sort, size, from của tab nguồn: lấy mọi dòng khớp
// điều kiện (trong trần của biến: 200.000 dòng quét, 10.000 giá trị khác nhau — vượt là báo lỗi, không cắt bớt).
// PG dùng nguyên câu SQL của tab, kể cả LIMIT (SQL không tách điều kiện ra được).

import { useMemo, useSyncExternalStore } from 'react';
import { allRegisteredTabs, subscribeTabs, tabsVersion, type RegisteredTab, type TabNs } from './queryTabs';
import { maskRefs, type QueryVar } from './esQueryVars';

export const TAB_KIND_LABEL: Record<TabNs, string> = { mongo: 'MongoDB', pg: 'PostgreSQL', es: 'Elasticsearch' };

export interface TabRef {
  /** Tên dùng trong placeholder, có `@` — vd. `@orders`. */
  name: string;
  ns: TabNs;
  connectionId: string;
  tabId: string;
  title: string;
  /** Nguồn dạng đọc được: "db.orders" / "public.users" / "logs-*". '' = tab chưa chọn gì. */
  source: string;
  /** Mô tả query ngắn (một dòng) cho danh sách chọn. */
  query: string;
  /** Biến ảo dựng từ tab. */
  v: QueryVar;
}

/** "Đơn hàng" → "Don_hang" · "public.users" → "public_users" · "2024" → "t2024". */
export function tabAliasBase(title: string): string {
  let s = title.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
  s = s.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) s = 'tab';
  if (/^\d/.test(s)) s = `t${s}`;
  return s.slice(0, 40);
}

const str = (x: unknown) => (typeof x === 'string' ? x : '');
const obj = (x: unknown) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});

/** Body ES của tab nguồn bỏ size / from / sort — biến quét hết bằng scroll, mấy khoá phân trang chỉ làm sai. */
function esBodyForVar(body: string): string {
  if (!body.trim()) return '';
  const { masked, restore } = maskRefs(body);
  try {
    const parsed = JSON.parse(masked) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return body;
    delete parsed.size; delete parsed.from; delete parsed.sort; delete parsed.search_after;
    return restore(JSON.stringify(parsed));
  } catch {
    return body; // để server báo lỗi cú pháp, như khi chạy chính tab đó
  }
}

function toVar(t: RegisteredTab, name: string): { v: QueryVar; source: string; query: string } {
  const st = obj(t.state);
  const base = { id: `tab:${t.ns}:${t.connectionId}:${t.id}`, name, connectionId: t.connectionId, field: '' };
  if (t.ns === 'mongo') {
    const sel = obj(st.selected);
    const db = str(sel.db);
    const coll = str(sel.coll);
    const agg = st.queryMode === 'aggregate';
    const query = agg ? str(st.pipeline) : str(st.filter);
    return {
      v: { ...base, kind: 'mongo', db, object: coll, query },
      source: coll ? `${db}.${coll}` : '',
      query: agg ? `pipeline ${query.trim() || '[]'}` : query.trim() || '{}',
    };
  }
  if (t.ns === 'pg') {
    const sel = obj(st.selected);
    const db = str(sel.db) || str(st.openDb);
    const sql = str(st.sql);
    return {
      v: { ...base, kind: 'pg', db, object: '', query: sql },
      source: str(sel.table) ? `${db} › ${str(sel.schema)}.${str(sel.table)}` : '',
      query: sql.trim(),
    };
  }
  const index = str(st.index);
  const body = str(st.body);
  return {
    v: { ...base, kind: 'es', db: '', object: index, query: esBodyForVar(body) },
    source: index,
    query: body.trim() || 'match_all',
  };
}

/**
 * Mọi tab đang có, đã đặt tên `@…` (không trùng). Tab của màn đang mở lấy bản sống, còn lại đọc localStorage.
 */
export function listTabRefs(): TabRef[] {
  const used = new Map<string, number>();
  const out: TabRef[] = [];
  for (const t of allRegisteredTabs()) {
    const base = tabAliasBase(t.title);
    const n = (used.get(base.toLowerCase()) ?? 0) + 1;
    used.set(base.toLowerCase(), n);
    const name = `@${n === 1 ? base : `${base}_${n}`}`;
    const { v, source, query } = toVar(t, name);
    out.push({ name, ns: t.ns, connectionId: t.connectionId, tabId: t.id, title: t.title, source, query: query.replace(/\s+/g, ' '), v });
  }
  return out;
}

/** Biến ảo của mọi tab — nối thêm vào danh sách biến khai sẵn trước khi resolve / xuất. */
export function tabQueryVars(refs: TabRef[] = listTabRefs()): QueryVar[] {
  return refs.map((r) => r.v);
}

/** Tên `@…` của một tab cụ thể (để chặn tab tự gọi chính nó). */
export function tabAliasOf(ns: TabNs, connectionId: string, tabId: string, refs: TabRef[] = listTabRefs()): string | undefined {
  return refs.find((r) => r.ns === ns && r.connectionId === connectionId && r.tabId === tabId)?.name;
}

/** Danh sách tên cho bảng gợi ý `{{` (biến khai sẵn + tab, trừ tab đang soạn). */
export function tabVarNames(refs: TabRef[], exclude?: string): { name: string; detail: string }[] {
  return refs
    .filter((r) => r.name !== exclude)
    .map((r) => ({ name: r.name, detail: `tab ${TAB_KIND_LABEL[r.ns]}${r.source ? ` · ${r.source}` : ' · chưa chọn nguồn'}` }));
}

/** Danh sách tab-biến, tự cập nhật khi tab ở màn đang mở đổi (đổi tên, đổi collection, sửa query…). */
export function useTabRefs(): TabRef[] {
  const v = useSyncExternalStore(subscribeTabs, tabsVersion, () => 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => listTabRefs(), [v]);
}
