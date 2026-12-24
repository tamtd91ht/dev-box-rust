'use client';

// Khung khai báo NỐI BẢNG trong hộp xuất aggregations (lib/esAggsJoin.ts): mỗi phép nối = cột nhóm làm khoá → bảng
// (Mongo · ES · PG, kết nối nào cũng được) + field khớp → các field lấy về thành cột. Gợi ý database / bảng / field
// lấy như khung nối của hộp xuất Excel thường (components/export/JoinEditor.tsx).
//
// Ngoài cặp khoá + field, mỗi phép nối còn: LỌC bảng nối (FilterList dùng chung), NỐI CHUỖI (khoá = field của một
// phép nối khác — chọn ngay trong ô "Khoá"), và ĐỔI GIÁ TRỊ cho từng field (nút ⇄ — cùng bảng luật với hộp xuất
// Excel của Mongo: lib/mongoReport ValueMap).

import { useEffect, useMemo, useState } from 'react';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import { useAsync, useJoinConnections } from '../export/JoinEditor';
import { JOIN_KEY_TYPES, type JoinKeyType, type JoinKind } from '@/lib/exportJoin';
import { aggJoinProblem, joinLabel, joinRoot, newAggJoin, type AggJoin } from '@/lib/esAggsJoin';
import { hasValueMap, type ValueMap } from '@/lib/mongoReport';
import FilterList, { emptyFilter } from '../export/FilterList';
import { listMongoDatabases, listMongoCollections, sampleMongoFields } from '@/lib/mongo';
import { listEsIndices, esMapping } from '@/lib/es';
import { listPgDatabases, listPgTables, listPgColumns, type PgTableInfo } from '@/lib/pg';
import { flattenEsMapping } from '@/lib/esDsl';

const KIND_LABEL: Record<JoinKind, string> = { es: 'Elasticsearch', mongo: 'MongoDB', pg: 'PostgreSQL' };

export interface AggKeyOption { agg: string; col: string; label: string }
export interface AggJoinStatus { keys: number; matched: number }

export default function AggJoinEditor({ joins, setJoins, keyOptions, stats, skipped, busy, note, error, disabled }: {
  joins: AggJoin[];
  setJoins: (next: AggJoin[]) => void;
  /** Các cột NHÓM của những agg đang chọn xuất. */
  keyOptions: AggKeyOption[];
  stats: Record<string, AggJoinStatus>;
  skipped: Record<string, string>;
  busy: boolean;
  note: string | null;
  error: string | null;
  disabled?: boolean;
}) {
  const add = () => {
    const first = keyOptions[0];
    if (first) setJoins([...joins, newAggJoin(joins, first.agg, first.col)]);
  };
  /** Field của bảng nối từng phép nối — để phép nối CON gợi ý field làm khoá. */
  const [fieldsOf, setFieldsOf] = useState<Record<string, SuggestOption[]>>({});
  /** Thu gọn cả phần nối bảng (nhớ giữa các lần mở) — khai báo và kết quả nối vẫn giữ nguyên, chỉ ẩn khỏi màn hình. */
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem('devbox.es.aggjoin.folded') === '1'; } catch { return false; } });
  const toggle = () => { const v = !folded; setFolded(v); try { localStorage.setItem('devbox.es.aggjoin.folded', v ? '1' : '0'); } catch { /* không nhớ được thì thôi */ } };
  const found = joins.filter((j) => stats[j.id]).length;
  const bad = joins.filter((j) => skipped[j.id]).length;
  return (
    <div className="mongo-field">
      <button type="button" className="chip-btn xfold" aria-expanded={!folded} onClick={toggle}
        title={folded ? 'Mở lại phần nối bảng' : 'Thu gọn phần nối bảng để nhường chỗ cho bản xem trước (khai báo vẫn giữ nguyên)'}>
        {folded ? '▸' : '▾'} Nối bảng{joins.length ? ` (${joins.length})` : ''}
        {folded && joins.length > 0 && <span className="xhint"> — {found}/{joins.length} đã nối{bad ? ` · ⚠ ${bad} chưa dùng được` : ''}{busy ? ' · đang tra…' : ''}</span>}
        {!folded && <span className="xhint"> — lấy thêm cột từ bảng khác theo một cột nhóm (vd. tenantId → email, nation, agency của tenant)</span>}
      </button>
      {folded && error && <span className="xerr">{error}</span>}
      <div style={folded ? { display: 'none' } : { display: 'contents' }}>
      {joins.map((j) => (
        <JoinBox key={j.id} j={j} all={joins} keyOptions={keyOptions} disabled={disabled}
          stat={stats[j.id]} skipped={skipped[j.id]} parentFields={j.parent ? fieldsOf[j.parent] ?? [] : []}
          onFields={(f) => setFieldsOf((cur) => (cur[j.id] === f ? cur : { ...cur, [j.id]: f }))}
          patch={(p) => setJoins(joins.map((x) => (x.id === j.id ? { ...x, ...p } : x)))}
          // Xoá phép nối cha thì phép nối con mất khoá — con tự báo "chọn lại khoá", không xoá theo.
          remove={() => setJoins(joins.filter((x) => x.id !== j.id))} />
      ))}
      <div className="xrow">
        <button className="ghost sm" onClick={add} disabled={disabled || keyOptions.length === 0}
          title={keyOptions.length ? 'Khai một phép nối mới' : 'Agg đang chọn không có cột nhóm nào để làm khoá'}>
          ＋ Thêm phép nối
        </button>
        {busy && <span className="xhint"><span className="spinner" aria-hidden /> {note ?? 'Đang tra bảng nối…'}</span>}
      </div>
      {error && <span className="xerr">{error}</span>}
      </div>
    </div>
  );
}

function JoinBox({ j, all, patch, remove, keyOptions, stat, skipped, disabled, parentFields, onFields }: {
  j: AggJoin;
  all: AggJoin[];
  /** Field của bảng nối CHA (khi nối chuỗi). */
  parentFields: SuggestOption[];
  onFields: (fields: SuggestOption[]) => void;
  patch: (p: Partial<AggJoin>) => void;
  remove: () => void;
  keyOptions: AggKeyOption[];
  stat?: AggJoinStatus;
  skipped?: string;
  disabled?: boolean;
}) {
  const [pick, setPick] = useState('');
  /** Field đang mở bảng đổi giá trị. */
  const [mapOpen, setMapOpen] = useState<string | null>(null);
  const conns = useJoinConnections();
  const id = j.connectionId;
  const isMongo = j.kind === 'mongo' && !!id;
  const isEs = j.kind === 'es' && !!id;
  const isPg = j.kind === 'pg' && !!id;

  const dbs = useAsync(async () => (await listMongoDatabases(id)).map((d) => d.name), [id], isMongo, [] as string[]);
  const colls = useAsync(async () => (await listMongoCollections(id, j.db)).map((c) => c.name), [id, j.db], isMongo && !!j.db.trim(), [] as string[]);
  const mongoFields = useAsync(async () => sampleMongoFields(id, j.db, j.object), [id, j.db, j.object],
    isMongo && dbs.includes(j.db) && colls.includes(j.object), [] as { path: string; type: string }[]);
  const esItems = useAsync(async () => (await listEsIndices(id)).map((i) => i.name), [id], isEs, [] as string[]);
  const esFields = useAsync(async () => flattenEsMapping((await esMapping(id, j.object)).json), [id, j.object],
    isEs && esItems.includes(j.object), [] as { path: string; type: string }[]);
  const pgDbs = useAsync(async () => (await listPgDatabases(id)).map((d) => d.name), [id], isPg, [] as string[]);
  const pgTableList = useAsync(async () => listPgTables(id, j.db), [id, j.db], isPg && !!j.db.trim(), [] as PgTableInfo[]);
  const pgTable = pgTableList.find((t) => `${t.schema}.${t.name}` === j.object);
  const pgCols = useAsync(async () => listPgColumns(id, j.db, pgTable!.schema, pgTable!.name), [id, j.db, j.object], !!pgTable, [] as { name: string; dataType: string }[]);

  const dbOptions = isMongo ? dbs : isPg ? pgDbs : [];
  const objectOptions = isMongo ? colls : isEs ? esItems : pgTableList.map((t) => `${t.schema}.${t.name}`);
  const targetFields = useMemo<SuggestOption[]>(() => (
    isMongo ? mongoFields.map((f) => ({ value: f.path, hint: f.type }))
      : isEs ? esFields.map((f) => ({ value: f.path, hint: f.type }))
        : isPg ? pgCols.map((c) => ({ value: c.name, hint: c.dataType })) : []
  ), [isMongo, isEs, isPg, mongoFields, esFields, pgCols]);
  useEffect(() => { onFields(targetFields); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [targetFields]);
  const unused = useMemo(() => targetFields.filter((f) => !j.fields.some((x) => x.path.trim() === f.value)), [targetFields, j.fields]);

  const addField = (raw: string) => {
    const path = raw.trim();
    if (!path || j.fields.some((f) => f.path.trim() === path)) { setPick(''); return; }
    patch({ fields: [...j.fields, { path }] });
    setPick('');
  };
  const problem = aggJoinProblem(j, all);
  const parent = j.parent ? all.find((x) => x.id === j.parent) : undefined;
  const keyKnown = j.parent ? !!parent : keyOptions.some((k) => k.agg === j.agg && k.col === j.keyCol);
  /** Phép nối khác dùng làm cha được: không phải chính nó và không phải con cháu của nó (tránh vòng lặp). */
  const parentChoices = all.filter((x) => {
    if (x.id === j.id) return false;
    for (let c: AggJoin | undefined = x, n = 0; c && n < 50; n++) { if (c.id === j.id) return false; const pid: string | undefined = c.parent; c = pid ? all.find((y) => y.id === pid) : undefined; }
    return !!joinRoot(x, all);
  });
  const keyValue = j.parent ? `p\u0000${j.parent}` : `k\u0000${j.agg}\u0000${j.keyCol}`;
  const filters = j.filters ?? [];
  const setMap = (i: number, map: ValueMap) => patch({ fields: j.fields.map((x, k) => (k === i ? { ...x, map: hasValueMap(map) ? map : undefined } : x)) });
  const objectLabel = j.kind === 'es' ? 'Index' : j.kind === 'mongo' ? 'Collection' : 'Bảng (schema.table)';

  return (
    <div className="aggx-block aggx-join">
      <div className="aggx-join-grid">
        <label className="mongo-field">
          <span>Khoá — cột của agg, hoặc field của phép nối khác</span>
          <select className="input" disabled={disabled} value={keyKnown ? keyValue : ''}
            title="Chọn một phép nối khác để NỐI CHUỖI: tenantId → tenants → (agency_id) → agencies"
            onChange={(e) => {
              const [t, a, b] = e.target.value.split('\u0000');
              if (t === 'k' && b) patch({ agg: a, keyCol: b, parent: undefined, parentField: undefined });
              if (t === 'p' && a) patch({ parent: a, parentField: '', keyCol: '' });
            }}>
            {!keyKnown && <option value="">(khoá không còn — chọn lại)</option>}
            <optgroup label="Cột nhóm của agg">
              {keyOptions.map((k) => <option key={`${k.agg}/${k.col}`} value={`k\u0000${k.agg}\u0000${k.col}`}>{k.label}</option>)}
            </optgroup>
            {parentChoices.length > 0 && (
              <optgroup label="Nối chuỗi — field của phép nối khác">
                {parentChoices.map((x) => <option key={x.id} value={`p\u0000${x.id}`}>↪ từ {joinLabel(x)}</option>)}
              </optgroup>
            )}
          </select>
        </label>
        {j.parent && (
          <label className="mongo-field">
            <span>Field của {parent ? joinLabel(parent) : 'phép nối cha'} làm khoá</span>
            <SuggestInput className="input mono" value={j.parentField ?? ''} disabled={disabled || !parent} showWhenEmpty options={parentFields}
              placeholder="vd. agency_id" onChange={(v) => patch({ parentField: v })} />
          </label>
        )}
        <label className="mongo-field">
          <span>Nối sang kết nối</span>
          <select className="input" disabled={disabled} value={id ? `${j.kind}\u0000${id}` : ''}
            onChange={(e) => {
              const [kind, cid] = e.target.value.split('\u0000');
              patch({ kind: (kind || 'mongo') as JoinKind, connectionId: cid ?? '', db: '', object: '', targetField: '', fields: [] });
            }}>
            <option value="">— chọn kết nối —</option>
            {(['mongo', 'es', 'pg'] as JoinKind[]).map((k) => {
              const list = conns.filter((c) => c.kind === k);
              return list.length ? (
                <optgroup key={k} label={KIND_LABEL[k]}>
                  {list.map((c) => <option key={c.id} value={`${k}\u0000${c.id}`}>{c.name}</option>)}
                </optgroup>
              ) : null;
            })}
          </select>
        </label>
        {j.kind !== 'es' && (
          <label className="mongo-field">
            <span>Database</span>
            <SuggestInput className="input mono" value={j.db} disabled={disabled || !id} showWhenEmpty options={dbOptions}
              placeholder="database" onChange={(v) => patch({ db: v, object: '', targetField: '' })} />
          </label>
        )}
        <label className="mongo-field">
          <span>{objectLabel}</span>
          <SuggestInput className="input mono" value={j.object} disabled={disabled || !id} showWhenEmpty options={objectOptions}
            placeholder={j.kind === 'pg' ? 'public.tenants' : 'tenants'} onChange={(v) => patch({ object: v })} />
        </label>
        <label className="mongo-field">
          <span>Field khớp với khoá</span>
          <SuggestInput className="input mono" value={j.targetField} disabled={disabled || !id} showWhenEmpty options={targetFields}
            placeholder={j.kind === 'mongo' ? '_id' : 'id'} onChange={(v) => patch({ targetField: v })} />
        </label>
        <label className="mongo-field">
          <span>Kiểu khoá</span>
          <select className="input" disabled={disabled} value={j.keyType} onChange={(e) => patch({ keyType: e.target.value as JoinKeyType })}
            title="Tự nhận: Mongo hỏi cả dạng chuỗi lẫn ObjectId / số — thường không cần đổi">
            {JOIN_KEY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
      </div>

      <div className="mongo-field">
        <span>Lọc bảng nối — chỉ nhận document thoả mọi điều kiện (vd. is_deleted ≠ true)</span>
        <FilterList filters={filters} onChange={(f) => patch({ filters: f })} fields={targetFields} disabled={disabled} fieldDisabled={!id} />
        <div className="xrow">
          <button className="ghost sm" disabled={disabled || !id} onClick={() => patch({ filters: [...filters, emptyFilter()] })}>＋ Điều kiện lọc</button>
        </div>
      </div>

      <div className="mongo-field">
        <span>Field lấy về — mỗi field một cột, đứng ngay sau cột khoá. ⇄ = đổi giá trị (true → Đang hoạt động…)</span>
        {j.fields.map((f, i) => {
          const mapped = hasValueMap(f.map);
          return (
            <div key={f.path} className="aggx-join-field">
              <div className="aggx-col">
                <code className="aggx-join-path" title={f.path}>{f.path}</code>
                <input className="input" value={f.header ?? ''} placeholder={`tên cột (mặc định: ${f.path})`} disabled={disabled}
                  onChange={(e) => patch({ fields: j.fields.map((x, k) => (k === i ? { ...x, header: e.target.value } : x)) })} />
                <button className={`chip-btn${mapped ? ' on' : ''}`} disabled={disabled} aria-expanded={mapOpen === f.path}
                  title={mapped ? `Đang có ${f.map!.rules.length} luật đổi giá trị — bấm để sửa` : 'Đổi giá trị trước khi ghi ra Excel, vd. true → Đang hoạt động, còn lại → Ngừng hoạt động'}
                  onClick={() => setMapOpen(mapOpen === f.path ? null : f.path)}>⇄{mapped ? ` ${f.map!.rules.length}` : ''}</button>
                <button className="ghost sm" disabled={disabled} aria-label={`Bỏ field ${f.path}`} title="Bỏ cột này"
                  onClick={() => patch({ fields: j.fields.filter((_, k) => k !== i) })}>✕</button>
              </div>
              {mapOpen === f.path && <MapEditor value={f.map} disabled={disabled} onChange={(m) => setMap(i, m)} onClose={() => setMapOpen(null)} />}
            </div>
          );
        })}
        <div className="xrow">
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <SuggestInput className="input mono" value={pick} onChange={setPick} options={unused} showWhenEmpty disabled={disabled || !id}
              placeholder="gõ / chọn field rồi Enter — vd. email, nation, agency.name" onPick={addField} onEnter={() => addField(pick)} />
          </div>
          <button className="ghost sm" disabled={disabled || !pick.trim()} onClick={() => addField(pick)}>＋ Thêm field</button>
        </div>
      </div>

      <div className="xrow">
        {problem
          ? <span className="xerr">Chưa đủ: {problem}.</span>
          : skipped
            ? <span className="xerr">Chưa áp dụng: {skipped}.</span>
            : stat
              ? <span className="xhint" style={stat.matched < stat.keys ? { color: 'var(--warn, #d9a441)' } : undefined}>
                  ✓ Tìm thấy {stat.matched.toLocaleString('en-US')}/{stat.keys.toLocaleString('en-US')} khoá bên bảng nối
                  {stat.matched < stat.keys ? ' — khoá không thấy để ô trống' : ''}{stat.matched === 0 && stat.keys > 0 ? '. Không khớp khoá nào: xem lại field khớp / kiểu khoá' : ''}
                </span>
              : <span className="xhint">Đang chờ tra…</span>}
        <span style={{ flex: 1 }} />
        <button className="ghost sm" disabled={disabled} onClick={remove}>🗑 Xoá phép nối</button>
      </div>
    </div>
  );
}

/** Bảng đổi giá trị của một field — cùng luật và cùng cách khai với hộp xuất Excel (ColumnMapper › ValueMapEditor). */
function MapEditor({ value, disabled, onChange, onClose }: {
  value?: ValueMap;
  disabled?: boolean;
  onChange: (map: ValueMap) => void;
  onClose: () => void;
}) {
  const rules = value?.rules ?? [];
  // Luôn có sẵn một dòng trống ở cuối để gõ luật mới.
  const shown = [...rules, { when: '', to: '' }];
  const patchRule = (i: number, p: Partial<{ when: string; to: string }>) => {
    const next = shown.map((r, k) => (k === i ? { ...r, ...p } : r));
    onChange({ rules: next.filter((r) => r.when !== '' || r.to !== ''), fallback: value?.fallback });
  };
  return (
    <div className="export-map">
      <div className="export-map-head">
        <b>Đổi giá trị</b>
        <span>gặp giá trị bên trái thì ô Excel ghi giá trị bên phải</span>
        <button className="chip-btn" onClick={onClose} title="Thu lại">▲</button>
      </div>
      {shown.map((r, i) => (
        <div key={i} className="export-map-rule">
          <input className="input mono" value={r.when} disabled={disabled} placeholder="giá trị gốc (vd. true)"
            onChange={(e) => patchRule(i, { when: e.target.value })} />
          <span className="export-map-arrow">→</span>
          <input className="input" value={r.to} disabled={disabled} placeholder="ghi ra Excel (vd. Đang hoạt động)"
            onChange={(e) => patchRule(i, { to: e.target.value })} />
          <button className="chip-btn" title="Bỏ luật" disabled={disabled || i >= rules.length}
            onClick={() => onChange({ rules: rules.filter((_, k) => k !== i), fallback: value?.fallback })}>✕</button>
        </div>
      ))}
      <div className="export-map-rule">
        <span className="export-map-else">Còn lại</span>
        <span className="export-map-arrow">→</span>
        <input className="input" value={value?.fallback ?? ''} disabled={disabled} placeholder="giữ nguyên giá trị gốc (vd. Ngừng hoạt động)"
          title="Mọi giá trị không khớp luật nào — kể cả false, null, thiếu field. Bỏ trống thì giữ nguyên giá trị gốc."
          onChange={(e) => onChange({ rules, fallback: e.target.value })} />
        <span style={{ width: 24 }} />
      </div>
      <p className="export-map-hint">
        So khớp bỏ qua hoa/thường. <b>Còn lại</b> áp cho cả <code>false</code>, <code>null</code> và document thiếu field này. Khoá không
        tìm thấy bên bảng nối thì ô vẫn để trống.
      </p>
    </div>
  );
}
