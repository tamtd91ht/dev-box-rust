'use client';

// Nút "@ Tab" trên thanh tab của MongoDB · PostgreSQL · Elasticsearch: danh sách các tab query đang mở (mọi kết nối,
// mọi loại) dùng được làm biến — `{{@orders.customerId}}` (xem lib/tabVars). Chọn một tab → gõ field cần lấy
// (có gợi ý theo collection / bảng / index của tab đó) → "⤵ Chèn" đưa placeholder vào ô query đang soạn.

import { useEffect, useMemo, useState } from 'react';
import { AnchoredPop } from './HelpTip';
import HelpTip from './HelpTip';
import { TAB_KIND_LABEL, type TabRef } from '@/lib/tabVars';
import { sampleMongoFields } from '@/lib/mongo';
import { esMapping } from '@/lib/es';
import { flattenEsMapping } from '@/lib/esDsl';
import { listPgColumns } from '@/lib/pg';

const KIND_ICON: Record<TabRef['ns'], string> = { mongo: '🍃', pg: '🐘', es: '🔎' };

/** Field gợi ý cho tab nguồn — tải khi chọn tab, lỗi thì thôi (người dùng vẫn tự gõ được). */
function useSourceFields(ref: TabRef | null): string[] {
  const [fields, setFields] = useState<string[]>([]);
  useEffect(() => {
    setFields([]);
    if (!ref) return;
    let alive = true;
    const v = ref.v;
    const load = async (): Promise<string[]> => {
      if (v.kind === 'mongo' && v.db && v.object) return (await sampleMongoFields(v.connectionId, v.db, v.object)).map((f) => f.path);
      if (v.kind === 'es' && v.object) return flattenEsMapping((await esMapping(v.connectionId, v.object)).json).map((f) => f.path);
      if (v.kind === 'pg' && v.db) {
        const m = /^(.*) › (.+)\.(.+)$/.exec(ref.source);
        if (m) return (await listPgColumns(v.connectionId, v.db, m[2], m[3])).map((c) => c.name);
      }
      return [];
    };
    load().then((f) => { if (alive) setFields(f); }).catch(() => { /* gợi ý là phụ */ });
    return () => { alive = false; };
  }, [ref]);
  return fields;
}

export default function TabVarsButton({ refs, self, insertBlocked, onInsert, hostLabel }: {
  /** Mọi tab (kể cả tab đang xem — tự lọc ra). */
  refs: TabRef[];
  /** Tên `@…` của tab đang xem. */
  self?: string;
  /** Lý do chưa chèn được (vd. chưa chọn collection) — null = chèn được. */
  insertBlocked: string | null;
  /** Chèn `{{@tab.field}}` vào ô query đang soạn. `name` đã gồm field: `@orders.customerId`. */
  onInsert: (name: string, field: string) => void;
  /** "Filter / Pipeline" · "SQL" · "body" — để câu hướng dẫn nói đúng tên ô. */
  hostLabel: string;
}) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [field, setField] = useState('');
  const others = useMemo(() => refs.filter((r) => r.name !== self), [refs, self]);
  const picked = others.find((r) => r.name === pick) ?? null;
  const fields = useSourceFields(open ? picked : null);
  const listId = `tvb-fields-${self ?? 'x'}`.replace(/[^\w-]/g, '_');

  const insert = () => {
    if (!picked || !field.trim() || insertBlocked) return;
    onInsert(`${picked.name}.${field.trim()}`, field.trim());
    setOpen(false); setPick(null); setField('');
  };

  return (
    <>
      <button
        ref={setBtn}
        className={`chip-btn${open ? ' on' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Dùng kết quả của một tab query khác làm biến, vd. {{@orders.customerId}}"
      >
        @ Tab{others.length ? ` (${others.length})` : ''}
      </button>
      <AnchoredPop anchor={btn} open={open} onClose={() => setOpen(false)} width={520} className="tvb-pop" label="Tab làm biến">
        <div className="tvb-head">
          <b>@ Dùng tab khác làm biến</b>
          {self && <span className="xhint">tab này là <code>{self}</code></span>}
          <span style={{ flex: 1 }} />
          <HelpTip title="Tab làm biến — cách dùng" width={480}>
            <p>Lọc dữ liệu ở tab này theo <b>kết quả của một tab khác</b> mà không phải khai biến hay chép tay danh sách.</p>
            <ol className="qv-steps">
              <li>Chọn tab nguồn bên dưới, gõ <b>field</b> cần lấy giá trị (có gợi ý), bấm <b>⤵ Chèn</b>.</li>
              <li>Sửa tên field của tab này nếu khác (khung chèn sẵn dùng cùng tên).</li>
              <li>Bấm chạy như thường: tab nguồn được <b>chạy lại</b> trước để lấy giá trị mới nhất rồi mới thay vào.</li>
            </ol>
            <table className="qv-syntax"><tbody>
              <tr><td><code>{'{{@orders.customerId}}'}</code></td><td>mọi giá trị khác nhau của field → mảng (dùng với <code>$in</code> / <code>terms</code> / <code>IN (…)</code>)</td></tr>
              <tr><td><code>{'"{{@orders.customerId}}"'}</code></td><td>trong dấu nháy → giá trị đầu tiên</td></tr>
              <tr><td><code>{'{{@orders.userId | oid}}'}</code></td><td>đổi giá trị qua hàm, vd. chuỗi → ObjectId (gõ <code>|</code> để xem các hàm)</td></tr>
            </tbody></table>
            <ul className="qv-notes">
              <li><b>Tên tab = tên biến</b>: tên tự theo collection / bảng / index. Muốn tên cố định thì <b>bấm đúp vào tab</b> để đặt tên tay.</li>
              <li>Gọi nối nhau được (A gọi B, B gọi C), một tab gọi nhiều tab cũng được. <b>Gọi vòng</b> (A gọi B, B gọi A) bị chặn và báo rõ đường vòng.</li>
              <li>Tab nguồn lấy <b>mọi dòng khớp</b> điều kiện, bỏ qua limit / sort / size. Riêng PostgreSQL dùng nguyên câu SQL (kể cả LIMIT).</li>
              <li>Dùng được cả tab ở loại khác (Mongo ↔ PG ↔ ES) và kết nối khác. Xuất Excel lấy thêm được cột từ tab nguồn (mục “Lấy cột từ biến”).</li>
            </ul>
          </HelpTip>
        </div>
        {others.length === 0 ? (
          <div className="tvb-empty">
            Chưa có tab nào khác. Bấm <b>+</b> trên thanh tab để mở thêm tab (ở đây hoặc ở MongoDB / PostgreSQL /
            Elasticsearch), chọn nguồn và viết query — tab đó sẽ hiện ở đây.
          </div>
        ) : (
          <div className="tvb-list">
            {others.map((r) => {
              const on = r.name === pick;
              const bad = !r.source;
              return (
                <div key={r.name} className={`tvb-item${on ? ' on' : ''}${bad ? ' bad' : ''}`}>
                  <button className="tvb-row" disabled={bad} onClick={() => { setPick(on ? null : r.name); setField(''); }}
                    title={bad ? 'Tab này chưa chọn collection / bảng / index' : 'Chọn tab này'}>
                    <span className="tvb-icon">{KIND_ICON[r.ns]}</span>
                    <code className="tvb-name">{r.name}</code>
                    <span className="tvb-src">{TAB_KIND_LABEL[r.ns]} · {r.source || 'chưa chọn nguồn'}</span>
                    <span className="tvb-q" title={r.query}>{r.query}</span>
                  </button>
                  {on && (
                    <div className="tvb-pick">
                      <span className="xhint">Lấy field</span>
                      <input autoFocus list={listId} value={field} placeholder="vd. customerId"
                        onChange={(e) => setField(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); insert(); } }} />
                      <datalist id={listId}>{fields.map((f) => <option key={f} value={f} />)}</datalist>
                      <button className="primary sm" disabled={!field.trim() || !!insertBlocked} onClick={insert}
                        title={insertBlocked ?? `Chèn {{${r.name}.${field || 'field'}}} vào ${hostLabel}`}>⤵ Chèn</button>
                      <code className="tvb-preview">{`{{${r.name}.${field.trim() || 'field'}}}`}</code>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {insertBlocked && others.length > 0 && <div className="xhint" style={{ marginTop: 6 }}>⚠ {insertBlocked}</div>}
      </AnchoredPop>
    </>
  );
}
