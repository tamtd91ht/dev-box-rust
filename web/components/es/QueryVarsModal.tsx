'use client';

// Khai báo BIẾN TRUY VẤN cho tab Dữ liệu của ES · MongoDB · PostgreSQL (xem lib/esQueryVars.ts cho cách chạy và thay).
// Ba tab mở chung hộp thoại này và dùng chung một danh sách biến.
// Mỗi biến: tên + nguồn (kết nối ES · Mongo · PG) + query + field mặc định. Dùng trong body _search bằng
// `{{tên}}` / `{{tên.field}}`; query của biến này cũng được dùng biến khác.
//
// Biến được LƯU LÂU DÀI (configs/presets.json, khoá es.queryvars): hộp thoại mở ra là DANH SÁCH biến đã lưu,
// mỗi dòng có Sửa · Nhân bản · Chèn · Xoá. Sửa một biến trên bản nháp riêng, bấm "Lưu biến" mới ghi (ghi ngay
// xuống kho, hộp thoại vẫn mở). Xoá hỏi lại ngay trên dòng (không dùng window.confirm) và báo nếu biến khác
// đang dùng nó. "▶ Thử" chạy trên bản nháp nên thử được trước khi lưu.
// "⤵ Lưu & chèn vào body" lưu rồi đưa biến vào ô body của tab đang xem — người dùng không phải nhớ cú pháp.
// Hướng dẫn "Cách dùng" là tooltip (nút 📖 cạnh tiêu đề): rê chuột để xem nhanh, bấm để ghim — không chiếm chỗ
// mặc định nữa (người dùng yêu cầu).

import { useMemo, useRef, useState } from 'react';
import HelpTip from '../HelpTip';
import PaneOverlay from '../PaneOverlay';
import { tabQueryVars } from '@/lib/tabVars';
import {
  newQueryVar, queryVarProblem, resolveVars, aggPathOptions, varUsers, maskRefs, DEFAULT_MAX, HARD_MAX,
  type QueryVar, type QueryVarKind, type Prim,
} from '@/lib/esQueryVars';
import { useAsync, useJoinConnections } from '../export/JoinEditor';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import {
  listMongoDatabases, listMongoCollections, sampleMongoFields, smartEnter, formatJsonInput, minifyJsonInput, type FieldInfo,
} from '@/lib/mongo';
import { typeKey } from '@/lib/jsonEdit';
import { listEsIndices, esMapping } from '@/lib/es';
import { listPgDatabases, listPgTables, listPgColumns, type PgTableInfo, type PgColumnInfo } from '@/lib/pg';
import { flattenEsMapping, type EsField } from '@/lib/esDsl';
import QueryEditor from './QueryEditor';
import QuerySuggest from '../mongo/QuerySuggest';
import { useTextareaTimeInsert } from '../TimeInsert';
import FieldPickInput from '../FieldPickInput';
import SqlEditor from '../pg/SqlEditor';
import type { JsonSuggestPick } from '../JsonSuggest';

const KIND_LABEL: Record<QueryVarKind, string> = { es: 'Elasticsearch', mongo: 'MongoDB', pg: 'PostgreSQL' };

const QUERY_PLACEHOLDER: Record<QueryVarKind, string> = {
  es: '{ "query": { "term": { "status": "active" } } }   — trống = match_all',
  mongo: '{ "status": "active" }   — hoặc pipeline [ { "$match": … }, { "$group": … } ]',
  pg: "SELECT tenant_id FROM tenants WHERE status = 'active'",
};

const PREVIEW_MAX = 20;

type TestState = { busy: true } | { values: Prim[]; note: string } | { error: string };

/** Bảng đầu tiên sau FROM / JOIN trong câu SQL mà có thật trong database (thiếu schema → ưu tiên public). */
function fromTable(sql: string, tables: PgTableInfo[]): PgTableInfo | null {
  const re = /\b(?:from|join)\s+("?[\w$]+"?(?:\s*\.\s*"?[\w$]+"?)?)/gi;
  for (let m = re.exec(sql); m; m = re.exec(sql)) {
    const parts = m[1].split('.').map((p) => p.trim().replace(/^"|"$/g, ''));
    const [schema, name] = parts.length === 2 ? parts : [null, parts[0]];
    const hit = tables.filter((t) => t.name.toLowerCase() === name.toLowerCase() && (!schema || t.schema.toLowerCase() === schema.toLowerCase()));
    if (hit.length) return hit.find((t) => t.schema === 'public') ?? hit[0];
  }
  return null;
}

/**
 * Ô query của biến — cùng trình soạn và gợi ý như tab Dữ liệu của từng nguồn:
 * ES → QueryEditor (DSL + field theo mapping) · Mongo → textarea + FieldSuggest · PG → SqlEditor (bảng + cột).
 * Cả ba gợi ý tên biến khi gõ `{{` và hàm xử lý ngay sau `|` (`{{q1.tenant_id | oid}}`).
 * Ô Mongo còn có trợ lý gõ JSON (lib/jsonEdit `typeKey`): gõ `{` bung sẵn khung `{ "": "" }` đã format, con trỏ
 * trong nháy của key để gợi ý field bật lên ngay; gõ `{` lần nữa ngay sau đó → `{{|}}` (placeholder biến);
 * `"` `[` tự đóng, gõ dấu đóng thì nhảy qua, Backspace giữa cặp xoá cả hai; Enter đóng ngoặc + format như ô
 * Filter của tab MongoDB (smartEnter); nút Format / Minify + Ctrl+Shift+F.
 */
function VarQueryInput({ v, onChange, onRun, esFields, mongoFields, pgTables, pgCols, otherVars }: {
  v: QueryVar;
  onChange: (q: string) => void;
  onRun: () => void;
  esFields: EsField[];
  mongoFields: FieldInfo[];
  pgTables: PgTableInfo[];
  pgCols: PgColumnInfo[];
  otherVars: QueryVar[];
}) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const timeNode = useTextareaTimeInsert(taRef, { dialect: 'mongo', scope: 'mongo' });
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [fmtErr, setFmtErr] = useState<string | null>(null);
  // Khoá theo NỘI DUNG chứ không theo mảng: `otherVars` là mảng mới mỗi lần gõ, memo theo nó thì vô nghĩa.
  const varKey = otherVars.map((x) => `${x.name}|${x.field}|${x.object}|${x.kind}`).join(',');
  const varNames = useMemo(
    () => otherVars.map((x) => ({ name: x.name, detail: x.field ? `${x.name}.${x.field}` : x.object || x.kind })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [varKey],
  );

  if (v.kind === 'es') {
    return (
      <QueryEditor
        mode="body"
        value={v.query}
        onChange={onChange}
        onRun={onRun}
        fields={esFields}
        varNames={varNames}
        label={esFields.length ? `${esFields.length} field từ mapping của ${v.object}` : 'Chọn index để có gợi ý field'}
        placeholder={QUERY_PLACEHOLDER.es}
      />
    );
  }
  if (v.kind === 'pg') {
    return (
      <SqlEditor value={v.query} onChange={onChange} onRun={onRun} rows={4}
        tables={pgTables.map((t) => ({ schema: t.schema, name: t.name }))}
        columns={pgCols.map((c) => ({ name: c.name, dataType: c.dataType }))}
        vars={varNames} />
    );
  }
  const pick = (r: JsonSuggestPick) => {
    const next = v.query.slice(0, r.from) + r.text + v.query.slice(r.to);
    apply(next, r.from + (r.caretOffset ?? r.text.length), r.selectLen ?? 0);
  };
  /** Ghi text mới rồi đặt lại con trỏ (sau khi React vẽ lại ô). */
  function apply(text: string, at: number, selLen = 0) {
    onChange(text);
    setCaret(at);
    setFmtErr(null);
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(at, at + selLen);
    });
  }
  /** Format / Minify — placeholder `{{q1}}` trần không phải JSON: đổi tạm thành chuỗi rồi trả lại đúng chỗ. */
  const format = (collapse = false) => {
    const { masked, restore } = maskRefs(v.query);
    const r = (collapse ? minifyJsonInput : formatJsonInput)(masked);
    if (r.error) { setFmtErr(`Filter chưa phải JSON hợp lệ: ${r.error}`); return; }
    onChange(restore(r.text));
    setFmtErr(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Enter' && mod) { e.preventDefault(); onRun(); return; }
    if (mod && e.shiftKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); format(); return; }
    // Bảng gợi ý đang mở thì nó bắt Enter/Tab ở capture phase và preventDefault — đừng xử lý chồng lên.
    if (e.defaultPrevented || mod || e.altKey || e.nativeEvent.isComposing) return;
    const from = el.selectionStart;
    const to = el.selectionEnd;
    const r = e.key === 'Enter'
      ? (!e.shiftKey && from === to ? smartEnter(v.query, from) : null)
      : typeKey(e.key, v.query, from, to);
    if (!r) return;
    e.preventDefault();
    apply(r.text, r.caret);
  };
  const track = (e: React.SyntheticEvent<HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart);
  return (
    <div style={{ position: 'relative' }}>
      <div className="status-line" style={{ gap: 6, marginBottom: 4 }}>
        <span className="xhint" style={{ flex: 1 }}>
          gõ <code>{'{'}</code> là có khung · <code>{'{{'}</code> chọn biến · Enter đóng ngoặc + format · Ctrl+Enter thử
        </span>
        <button type="button" className="chip-btn" title="Format JSON (Ctrl+Shift+F)" onClick={() => format()}>⤸ Format</button>
        <button type="button" className="chip-btn" title="Gộp về một dòng" onClick={() => format(true)}>⤹ Minify</button>
      </div>
      <textarea ref={taRef} className="input mono" rows={6} value={v.query} spellCheck={false}
        placeholder={QUERY_PLACEHOLDER.mongo}
        onChange={(e) => { onChange(e.target.value); track(e); setFmtErr(null); }}
        onSelect={track} onClick={track}
        onFocus={(e) => { setFocused(true); track(e); }}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown} title="Chuột phải / Alt+T: chèn thời gian (epoch)" />
      {timeNode}
      {focused && <QuerySuggest fields={mongoFields} vars={varNames} value={v.query} caret={caret} onPick={pick} textareaRef={taRef} />}
      {fmtErr && <span className="xerr">⚠ {fmtErr}</span>}
    </div>
  );
}

/** Hướng dẫn ngắn: 3 bước + một ví dụ trước/sau + bảng cách viết — hiện dạng tooltip (rê chuột / bấm để ghim). */
function VarGuide() {
  return (
    <HelpTip label="📖 Cách dùng" title="Cách dùng biến truy vấn" width={760} className="qv-guide-btn">
      <div className="qv-guide">
      <p>
        Dùng khi cần lọc index / collection / bảng đang xem theo một danh sách lấy từ <b>nơi khác</b> — vd. chỉ lấy
        log của các tenant đang active, mà danh sách tenant active nằm ở Mongo. Biến dùng chung cho cả ba tab
        Elasticsearch · MongoDB · PostgreSQL.
      </p>
      <ol className="qv-steps">
        <li>
          <b>Khai biến</b> (<b>+ Biến mới</b>): chọn kết nối nguồn (ES · Mongo · PG), viết query lấy dữ liệu, ghi <b>field</b> cần lấy
          giá trị. Bấm <b>▶ Thử</b> để xem biến lấy được những giá trị nào, rồi <b>💾 Lưu biến</b>. Biến được lưu lâu
          dài (dùng lại ở cả ba tab, mở app lần sau vẫn còn) — trong danh sách <b>Biến đã lưu</b> bấm <b>✎ Sửa</b>,{' '}
          <b>⧉ Nhân bản</b> hoặc <b>🗑 Xoá</b>.
        </li>
        <li>
          Bấm <b>⤵ Lưu &amp; chèn</b>. Ô query đang trống thì có sẵn khung lọc theo danh sách (<code>terms</code> /{' '}
          <code>$in</code> / <code>IN (…)</code>) — chỉ cần sửa tên field. Hoặc tự gõ <code>{'{{'}</code> trong ô query để
          chọn biến.
        </li>
        <li>
          Bấm <b>▶ Search / Find / Run</b> như thường. Biến chạy trước, giá trị được thay vào rồi mới tìm. Dưới ô
          query có dòng tóm tắt số giá trị và chỗ xem query đã thay biến.
        </li>
      </ol>
      <div className="qv-example">
        <div>
          <span className="qv-ex-h">Biến <code>q1</code></span>
          <code className="qv-ex-code">MongoDB · tenants<br />{'{ "status": "active" }'}<br />field: _id</code>
        </div>
        <span className="qv-ex-arrow">→</span>
        <div>
          <span className="qv-ex-h">Bạn viết</span>
          <code className="qv-ex-code">{'"terms": {'}<br />{'  "tenantId": {{q1}}'}<br />{'}'}</code>
        </div>
        <span className="qv-ex-arrow">→</span>
        <div>
          <span className="qv-ex-h">Gửi đi khi Search</span>
          <code className="qv-ex-code">{'"terms": {'}<br />{'  "tenantId": ["t1", "t2", …]'}<br />{'}'}</code>
        </div>
      </div>
      <table className="qv-syntax">
        <tbody>
          <tr><td><code>{'{{q1}}'}</code></td><td>mọi giá trị của field mặc định, bỏ trùng → mảng (dùng cho <code>terms</code>)</td></tr>
          <tr><td><code>{'{{q1.email}}'}</code></td><td>lấy field khác của cùng biến, không phải khai thêm</td></tr>
          <tr><td><code>{'"{{q1}}"'}</code></td><td>trong dấu nháy → chỉ giá trị <b>đầu tiên</b> (dùng cho <code>term</code> / <code>match</code>). Riêng sau <code>$in</code> / <code>$nin</code> / <code>$all</code> và trong <code>terms</code> thì có nháy hay không vẫn ra <b>mảng</b></td></tr>
          <tr>
            <td><code>{'{{q1.tenant_id | oid}}'}</code></td>
            <td>
              <b>hàm xử lý</b> (không bắt buộc) — mỗi giá trị đi qua hàm trước khi thay vào. Vd. query Mongo{' '}
              <code>{'{"_id": {"$in": {{q1.tenant_id | oid}}}}'}</code>: chuỗi id thành ObjectId. Gõ <code>|</code> là có
              bảng chọn: <code>oid</code> <code>date</code> (chỉ Mongo) · <code>str</code> <code>num</code> <code>bool</code> ·{' '}
              <code>trim</code> <code>lower</code> <code>upper</code> · <code>prefix:abc-</code> <code>suffix:-abc</code>;
              nối được nhiều hàm. Giá trị sai kiểu thì báo lỗi — viết <code>oid?</code> để bỏ qua giá trị sai.
            </td>
          </tr>
          <tr>
            <td><code>{'{{q1.aggs.by_tenant.key}}'}</code></td>
            <td>
              <b>biến ES: lấy từ kết quả aggs</b> thay vì từ các hit — field bắt đầu bằng <code>aggs.</code> + tên agg.
              <code>.key</code> = key của mọi bucket; agg con viết nối tiếp (<code>aggs.by_tenant.by_user.key</code>);
              agg metric: <code>aggs.total.value</code>; composite: <code>aggs.c.key.tenant</code>. Ô &quot;Field mặc
              định&quot; gợi ý sẵn theo phần <code>aggs</code> của body.
            </td>
          </tr>
          <tr><td><code>{'IN ({{q1}})'}</code></td><td>trong SQL (tab PostgreSQL hoặc biến PG khác) → <code>'t1', 't2'</code></td></tr>
          <tr><td><code>{'{{q0.id}}'}</code> trong query của q1</td><td>biến dùng biến: q0 chạy trước rồi mới tới q1</td></tr>
        </tbody>
      </table>
      <b style={{ fontSize: 12.5 }}>⚠ Lỗi hay gặp</b>
      <table className="qv-syntax">
        <tbody>
          <tr>
            <td><s><code>{'[$oid{{q1.id}}]'}</code></s><br /><s><code>{'{"$oid": "{{q1.id}}"}'}</code></s></td>
            <td>
              Không ghép <code>$oid</code> với placeholder. Muốn ObjectId thì dùng <b>hàm</b>:{' '}
              <code>{'{"_id": {"$in": {{q1.id | oid}}}}'}</code>
            </td>
          </tr>
          <tr>
            <td><s><code>{'"$in": [{{q1.id}}]'}</code></s></td>
            <td>
              Bỏ cặp <code>[ ]</code>: placeholder đứng trần <b>đã là mảng</b>, bọc thêm thành mảng lồng mảng nên{' '}
              <code>$in</code> không khớp dòng nào. Viết: <code>{'"$in": {{q1.id}}'}</code>
            </td>
          </tr>
          <tr>
            <td><s><code>{'{{q1.aggs.tenant.value}}'}</code></s> (agg <code>terms</code>)</td>
            <td>
              Agg chia bucket (<code>terms</code>, <code>date_histogram</code>…) có giá trị ở <code>.key</code>;{' '}
              <code>.value</code> chỉ dành cho agg metric (<code>sum</code>, <code>avg</code>, <code>cardinality</code>…).
              Viết: <code>{'{{q1.aggs.tenant.key}}'}</code>
            </td>
          </tr>
          <tr>
            <td><s><code>{'"terms": {"field": "tenant_id"}'}</code></s></td>
            <td>
              Agg <code>terms</code> không ghi <code>size</code> thì ES chỉ trả <b>10 bucket</b> — biến thiếu giá trị. Ghi
              rõ: <code>{'"terms": {"field": "tenant_id", "size": 10000}'}</code> (app báo lỗi nếu kết quả bị cắt).
            </td>
          </tr>
        </tbody>
      </table>
      <p className="xhint" style={{ margin: 0 }}>
        Ví dụ đủ: biến <code>q1</code> (ES) có <code>{'"aggs": {"tenant": {"terms": {"field": "tenant_id", "size": 10000}}}'}</code>{' '}
        → lọc Mongo theo các tenant đó: <code>{'{"_id": {"$in": {{q1.aggs.tenant.key | oid}}}}'}</code>.
        Các lỗi trên app tự nhận ra và báo kèm cách viết đúng khi bấm chạy.
      </p>
      <p className="xhint" style={{ margin: 0 }}>
        Mặc định tối đa {DEFAULT_MAX.toLocaleString('en-US')} giá trị / field (nâng được tới {HARD_MAX.toLocaleString('en-US')}).
        Vượt quá thì báo lỗi chứ không tự cắt bớt.
      </p>
      <p className="xhint" style={{ margin: 0 }}>
        <b>Tab đang mở cũng là biến</b>: <code>{'{{@orders.customerId}}'}</code> lấy kết quả của tab query tên
        &quot;orders&quot; (Mongo · PG · ES) — không cần khai ở đây. Bấm nút <b>@ Tab</b> trên thanh tab để xem danh sách và chèn.
      </p>
      </div>
    </HelpTip>
  );
}

function VarRow({ v, all, patch, onInsert, insertBlocked, insertInto }: {
  v: QueryVar;
  all: QueryVar[];
  patch: (p: Partial<QueryVar>) => void;
  onInsert: () => void;
  /** Lý do không chèn được (chưa chọn index…); null = chèn được. */
  insertBlocked: string | null;
  insertInto: string;
}) {
  const options = useJoinConnections();
  const id = v.connectionId;
  const isMongo = v.kind === 'mongo' && !!id;
  const isEs = v.kind === 'es' && !!id;
  const isPg = v.kind === 'pg' && !!id;
  const [test, setTest] = useState<TestState | null>(null);

  const dbs = useAsync(async () => (await listMongoDatabases(id)).map((d) => d.name), [id], isMongo, [] as string[]);
  const colls = useAsync(async () => (await listMongoCollections(id, v.db)).map((c) => c.name), [id, v.db], isMongo && !!v.db.trim(), [] as string[]);
  const mongoFields = useAsync(async () => sampleMongoFields(id, v.db, v.object), [id, v.db, v.object],
    isMongo && colls.includes(v.object), [] as FieldInfo[]);
  const esItems = useAsync(async () => (await listEsIndices(id)).map((i) => ({ value: i.name, hint: i.health })), [id], isEs, [] as SuggestOption[]);
  const esFields = useAsync(async () => flattenEsMapping((await esMapping(id, v.object)).json), [id, v.object],
    isEs && esItems.some((i) => i.value === v.object), [] as { path: string; type: string }[]);
  const pgDbs = useAsync(async () => (await listPgDatabases(id)).map((d) => d.name), [id], isPg, [] as string[]);
  const pgTables = useAsync(async () => listPgTables(id, v.db), [id, v.db], isPg && pgDbs.includes(v.db), [] as PgTableInfo[]);
  // Cột gợi ý = cột của bảng đứng sau FROM trong câu SQL (bảng đầu tiên nhận ra được).
  const pgFrom = useMemo(() => fromTable(v.query, pgTables), [v.query, pgTables]);
  const pgCols = useAsync(async () => listPgColumns(id, v.db, pgFrom!.schema, pgFrom!.name),
    [id, v.db, pgFrom?.schema, pgFrom?.name], !!pgFrom, [] as PgColumnInfo[]);

  // ES: field của kết quả aggs (suy từ phần aggs của body) đứng TRƯỚC field của hit — body đã khai aggs thì
  // thường là để lấy giá trị từ đó.
  const aggOptions = useMemo(() => (v.kind === 'es' ? aggPathOptions(v.query) : []), [v.kind, v.query]);
  const fieldOptions = useMemo<FieldInfo[]>(() => (isPg
    ? pgCols.map((c) => ({ path: c.name, type: c.dataType, seen: 0 }))
    : [
      ...aggOptions.map((a) => ({ path: a.path, type: a.hint, seen: 0 })),
      ...(isMongo ? mongoFields : isEs ? esFields : []).map((f) => ({ path: f.path, type: f.type, seen: 0 })),
    ]),
  [isPg, isMongo, isEs, pgCols, mongoFields, esFields, aggOptions]);
  const problem = queryVarProblem(v, all);
  const placeholder = `{{${v.name}${v.field.trim() ? '' : '.field'}}}`;

  const runTest = async () => {
    setTest({ busy: true });
    try {
      // Placeholder trần → mảng JSON các giá trị.
      const r = await resolveVars(`{{${v.name}}}`, [...all, ...tabQueryVars()]);
      const values = JSON.parse(r.text) as Prim[];
      const s = r.stats.find((x) => x.name === v.name);
      setTest({ values, note: s ? `quét ${s.scanned.toLocaleString('en-US')} dòng · ${s.tookMs}ms` : '' });
    } catch (e) {
      setTest({ error: (e as Error).message });
    }
  };

  return (
    <div className="export-join">
      <div className="xrow">
        <div className="mongo-field" style={{ flex: '0 0 110px' }}>
          <span>Tên biến</span>
          <input className="input mono" value={v.name} onChange={(e) => patch({ name: e.target.value.trim() })} />
        </div>
        <div className="mongo-field" style={{ flex: '1 1 200px' }}>
          <span>Kết nối nguồn</span>
          <select className="input" value={v.connectionId}
            onChange={(e) => {
              const c = options.find((x) => x.id === e.target.value);
              patch({ connectionId: e.target.value, kind: c?.kind ?? v.kind, db: '', object: '' });
            }}>
            <option value="">— chọn kết nối —</option>
            {options.map((c) => <option key={`${c.kind}-${c.id}`} value={c.id}>{c.name} · {KIND_LABEL[c.kind]}</option>)}
          </select>
        </div>
        {(v.kind === 'mongo' || v.kind === 'pg') && (
          <div className="mongo-field" style={{ flex: '1 1 140px' }}>
            <span>Database</span>
            <SuggestInput className="input mono" value={v.db} options={v.kind === 'pg' ? pgDbs : dbs} showWhenEmpty disabled={!id}
              onChange={(x) => patch({ db: x, object: x === v.db ? v.object : '' })} />
          </div>
        )}
        {v.kind !== 'pg' && (
          <div className="mongo-field" style={{ flex: '1 1 180px' }}>
            <span>{v.kind === 'es' ? 'Index / alias' : 'Collection'}</span>
            <SuggestInput className="input mono" value={v.object} showWhenEmpty disabled={!id}
              options={v.kind === 'es' ? esItems : colls} onChange={(x) => patch({ object: x })} />
          </div>
        )}
      </div>
      <div className="mongo-field">
        <span>Ghi chú (tuỳ chọn — để nhớ biến dùng làm gì)</span>
        <input className="input" value={v.note ?? ''} placeholder="vd. tenant đang active của khách X"
          onChange={(e) => patch({ note: e.target.value || undefined })} />
      </div>
      <div className="mongo-field">
        <span>
          {v.kind === 'es' ? 'Body _search' : v.kind === 'mongo' ? 'Filter (hoặc pipeline aggregate)' : 'SQL (chỉ đọc)'}
          {' '}— được dùng biến khác, vd. <code>{'{{q0.id}}'}</code>
          {v.kind === 'mongo' && <>; id dạng chuỗi cần so với ObjectId thì thêm hàm: <code>{'{{q0.id | oid}}'}</code></>}
        </span>
        <VarQueryInput
          v={v}
          onChange={(query) => patch({ query })}
          onRun={() => { if (!problem) void runTest(); }}
          esFields={esFields}
          mongoFields={mongoFields}
          pgTables={pgTables}
          pgCols={pgCols}
          otherVars={[...all.filter((x) => x.id !== v.id && x.name), ...tabQueryVars()]}
        />
      </div>
      <div className="xrow">
        <div className="mongo-field" style={{ flex: '1 1 200px' }}>
          <span>Field mặc định (dùng khi viết <code>{`{{${v.name}}}`}</code>)</span>
          <FieldPickInput className="input mono" value={v.field} fields={fieldOptions}
            placeholder={v.kind === 'pg' ? 'tên cột, vd. tenant_id' : v.kind === 'es' ? 'vd. tenantId · hoặc aggs.ten_agg.key' : 'vd. tenantId'}
            onChange={(x) => patch({ field: x })} />
        </div>
        <div className="mongo-field" style={{ flex: '0 0 150px' }}
          title={`Số giá trị khác nhau tối đa của một field. Vượt là báo lỗi, không cắt bớt. Trần ${HARD_MAX.toLocaleString('en-US')} (giới hạn terms của ES).`}>
          <span>Tối đa giá trị</span>
          <input className="input" type="number" min={1} max={HARD_MAX} value={v.max ?? ''} placeholder={DEFAULT_MAX.toLocaleString('en-US')}
            onChange={(e) => patch({ max: Math.min(HARD_MAX, Math.max(0, Math.floor(Number(e.target.value) || 0))) || undefined })} />
        </div>
        <button className="ghost sm" style={{ alignSelf: 'flex-end' }} disabled={!!problem || (test !== null && 'busy' in test)}
          title="Chạy query nguồn (theo bản đang sửa, chưa cần lưu) và xem giá trị lấy được" onClick={() => void runTest()}>
          {test && 'busy' in test ? <span className="spinner" aria-hidden /> : '▶'} Thử
        </button>
        <button className="sm" style={{ alignSelf: 'flex-end' }} disabled={!!problem || !!insertBlocked}
          title={insertBlocked ?? `Lưu danh sách biến rồi chèn ${placeholder} vào ô ${insertInto} của tab đang xem (ô trống → dựng sẵn khung lọc theo danh sách)`}
          onClick={onInsert}>⤵ Lưu &amp; chèn vào {insertInto}</button>
        <button className="chip-btn" style={{ alignSelf: 'flex-end' }} title="Copy placeholder để tự dán vào body"
          onClick={() => void navigator.clipboard?.writeText(placeholder)}>⧉ <code>{placeholder}</code></button>
      </div>
      {problem && <span className="xerr">⚠ {problem}</span>}
      {test && 'error' in test && <span className="xerr">⚠ {test.error}</span>}
      {test && 'values' in test && (
        <span className="xhint">
          <b>{test.values.length.toLocaleString('en-US')}</b> giá trị ({test.note}):{' '}
          {test.values.slice(0, PREVIEW_MAX).map((x, i) => <code key={i} style={{ marginRight: 6 }}>{JSON.stringify(x)}</code>)}
          {test.values.length > PREVIEW_MAX && '…'}
        </span>
      )}
    </div>
  );
}

/** Một dòng trong danh sách biến đã lưu. */
function VarListItem({ v, all, connName, editing, onEdit, onDuplicate, onDelete, onInsert, insertBlocked, insertInto }: {
  v: QueryVar;
  all: QueryVar[];
  connName: string;
  editing: boolean;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onInsert: () => void;
  insertBlocked: string | null;
  insertInto: string;
}) {
  const [askDelete, setAskDelete] = useState(false);
  const users = varUsers(v.name, all.filter((x) => x.id !== v.id));
  const problem = queryVarProblem(v, all);
  const where = [connName || 'chưa chọn kết nối', v.db, v.object].filter(Boolean).join(' · ');
  return (
    <div className={`qv-item${editing ? ' on' : ''}`}>
      <button className="qv-item-main" onClick={onEdit} title="Sửa biến này">
        <code className="qv-item-name">{`{{${v.name}}}`}</code>
        <span className="qv-item-kind">{KIND_LABEL[v.kind]}</span>
        <span className="qv-item-where mono">{where}</span>
        {v.field && <span className="qv-item-field mono">→ {v.field}</span>}
        {v.note && <span className="qv-item-note">{v.note}</span>}
        {problem && <span className="xerr">⚠ {problem}</span>}
      </button>
      {askDelete ? (
        <span className="qv-item-ask">
          {users.length > 0 && <span className="xerr">biến {users.join(', ')} đang dùng {`{{${v.name}}}`} — xoá thì chúng báo lỗi.</span>}
          Xoá biến <b>{v.name}</b>?
          <button className="sm danger" onClick={onDelete}>Xoá</button>
          <button className="ghost sm" onClick={() => setAskDelete(false)}>Không</button>
        </span>
      ) : (
        <span className="qv-item-actions">
          <button className="chip-btn" title="Sửa" onClick={onEdit}>✎ Sửa</button>
          <button className="chip-btn" title="Tạo bản sao để sửa thành biến khác" onClick={onDuplicate}>⧉ Nhân bản</button>
          <button className="chip-btn" disabled={!!problem || !!insertBlocked}
            title={insertBlocked ?? problem ?? `Chèn {{${v.name}}} vào ô ${insertInto} của tab đang xem`} onClick={onInsert}>⤵ Chèn</button>
          <button className="chip-btn" title="Xoá biến" onClick={() => setAskDelete(true)}>🗑 Xoá</button>
        </span>
      )}
    </div>
  );
}

export default function QueryVarsModal({ vars, onSave, onInsert, insertBlocked, insertInto = 'body', onClose }: {
  /** Danh sách biến đã lưu — nơi mở hộp thoại cập nhật lại sau mỗi `onSave`. */
  vars: QueryVar[];
  /** Ghi `list` xuống kho. Gọi sau mỗi lần Lưu biến / Xoá — hộp thoại vẫn mở. */
  onSave: (list: QueryVar[]) => void;
  /** Lưu `list` rồi chèn biến `v` vào body của tab đang xem (đóng hộp thoại). */
  onInsert: (list: QueryVar[], v: QueryVar) => void;
  insertBlocked: string | null;
  /** Tên ô nhận biến ở nơi mở hộp thoại — tab ES: "body" (mặc định) · tab MongoDB: "filter" / "pipeline". */
  insertInto?: string;
  onClose: () => void;
}) {
  const conns = useJoinConnections();
  // Danh sách đã lưu MỚI NHẤT: "Lưu rồi tiếp" lưu bản nháp rồi chạy ngay việc kế (chèn / xoá…) trong cùng lượt,
  // trước khi `vars` của props kịp cập nhật — dùng `vars` cũ thì việc kế sẽ ghi đè mất biến vừa lưu.
  const savedRef = useRef(vars);
  savedRef.current = vars;
  // Bản nháp của biến đang sửa (null = chỉ xem danh sách). Chưa có biến nào → mở sẵn form biến mới.
  const [draft, setDraft] = useState<QueryVar | null>(() => (vars.length ? null : newQueryVar([])));
  const [notice, setNotice] = useState<string | null>(null);
  const [askDiscard, setAskDiscard] = useState<(() => void) | null>(null);

  const original = draft ? vars.find((x) => x.id === draft.id) ?? null : null;
  const isNew = !!draft && !original;
  const dirty = !!draft && (isNew || JSON.stringify(draft) !== JSON.stringify(original));
  // Danh sách "như thể đã lưu bản nháp" — để Thử / kiểm trùng tên / chèn thấy được biến đang sửa.
  const withDraft = useMemo(() => {
    if (!draft) return vars;
    return vars.some((x) => x.id === draft.id) ? vars.map((x) => (x.id === draft.id ? draft : x)) : [...vars, draft];
  }, [vars, draft]);
  const draftProblem = draft ? queryVarProblem(draft, withDraft) : null;
  // Đổi tên biến mà biến khác đang dùng tên cũ → nhắc (không tự sửa query của biến khác).
  const renamedUsers = original && draft && original.name !== draft.name
    ? varUsers(original.name, vars.filter((x) => x.id !== draft.id)) : [];

  /** Chạy `next` — nếu đang có bản nháp chưa lưu thì hỏi ngay trong hộp thoại trước. */
  const guard = (next: () => void) => {
    if (dirty) setAskDiscard(() => next);
    else next();
  };
  const connName = (id: string) => conns.find((c) => c.id === id)?.name ?? '';

  const saveDraft = () => {
    if (!draft || draftProblem) return;
    onSave(withDraft);
    savedRef.current = withDraft;
    setNotice(`Đã lưu biến ${draft.name}.`);
    setDraft(null);
  };
  const remove = (v: QueryVar) => {
    const list = savedRef.current.filter((x) => x.id !== v.id);
    onSave(list);
    savedRef.current = list;
    if (draft?.id === v.id) setDraft(null);
    setNotice(`Đã xoá biến ${v.name}.`);
  };
  const duplicate = (v: QueryVar) => guard(() => {
    const list = savedRef.current;
    const fresh = newQueryVar(list);
    let name = `${v.name}_copy`;
    for (let i = 2; list.some((x) => x.name === name); i++) name = `${v.name}_copy${i}`;
    setDraft({ ...v, id: fresh.id, name });
    setNotice(null);
  });

  return (
    // Phủ vùng màn đang xem chứ không phủ cả cửa sổ: menu trái vẫn dùng được, quay lại vẫn còn biến đang khai dở.
    <PaneOverlay onBackdropClick={() => guard(onClose)}>
      <div className="modal" style={{ width: 'min(860px, 96%)', maxHeight: '100%', overflow: 'auto' }}>
        <div className="status-line" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>𝑥 Biến truy vấn</h3>
          <VarGuide />
          <span style={{ flex: 1 }} />
          <button className="ghost sm" onClick={() => guard(onClose)}>✕</button>
        </div>

        <div className="status-line" style={{ marginBottom: 6, gap: 8 }}>
          <b style={{ fontSize: 13 }}>Biến đã lưu ({vars.length})</b>
          <span className="xhint" style={{ flex: 1 }}>lưu lâu dài, dùng chung cho tab ES · MongoDB · PostgreSQL và xuất file</span>
          <button className="ghost sm" onClick={() => guard(() => { setDraft(newQueryVar(savedRef.current)); setNotice(null); })}>+ Biến mới</button>
        </div>
        {vars.length === 0 && !draft && <div className="xhint">Chưa có biến nào — bấm "+ Biến mới".</div>}
        <div className="qv-list">
          {vars.map((v) => (
            <VarListItem
              key={v.id}
              v={v}
              all={vars}
              connName={connName(v.connectionId)}
              editing={draft?.id === v.id}
              onEdit={() => { if (draft?.id !== v.id) guard(() => { setDraft(v); setNotice(null); }); }}
              onDuplicate={() => duplicate(v)}
              onDelete={() => remove(v)}
              onInsert={() => guard(() => onInsert(savedRef.current, v))}
              insertBlocked={insertBlocked}
              insertInto={insertInto}
            />
          ))}
        </div>
        {notice && <div className="xhint" style={{ marginTop: 6 }}>✓ {notice}</div>}

        {askDiscard && (
          <div className="qv-ask">
            Biến <b>{draft?.name}</b> đang sửa chưa lưu.
            <button className="sm" disabled={!!draftProblem}
              onClick={() => { const next = askDiscard; setAskDiscard(null); saveDraft(); next(); }}>Lưu rồi tiếp</button>
            <button className="ghost sm" onClick={() => { const next = askDiscard; setAskDiscard(null); setDraft(null); next(); }}>Bỏ thay đổi</button>
            <button className="ghost sm" onClick={() => setAskDiscard(null)}>Ở lại sửa tiếp</button>
          </div>
        )}

        {draft && (
          <div className="qv-editor">
            <div className="status-line" style={{ marginBottom: 6 }}>
              <b style={{ fontSize: 13 }}>{isNew ? 'Biến mới' : <>Sửa biến <code>{original!.name}</code></>}</b>
            </div>
            <VarRow
              key={draft.id}
              v={draft}
              all={withDraft}
              patch={(p) => setDraft((d) => (d ? { ...d, ...p } : d))}
              onInsert={() => { if (!draftProblem) { onInsert(withDraft, draft); } }}
              insertBlocked={insertBlocked}
              insertInto={insertInto}
            />
            {renamedUsers.length > 0 && (
              <span className="xerr">⚠ biến {renamedUsers.join(', ')} đang dùng tên cũ {`{{${original!.name}}}`} — đổi tên thì nhớ sửa query của chúng.</span>
            )}
            <div className="status-line" style={{ marginTop: 8, gap: 8 }}>
              <span style={{ marginLeft: 'auto' }} />
              <button className="ghost sm" onClick={() => setDraft(null)}>{dirty ? 'Huỷ thay đổi' : 'Đóng form'}</button>
              <button className="sm" disabled={!dirty || !!draftProblem} title={draftProblem ?? undefined} onClick={saveDraft}>💾 Lưu biến</button>
            </div>
          </div>
        )}

        <div className="status-line" style={{ marginTop: 12, gap: 8 }}>
          <span style={{ marginLeft: 'auto' }} />
          <button className="ghost sm" onClick={() => guard(onClose)}>Đóng</button>
        </div>
      </div>
    </PaneOverlay>
  );
}
