'use client';

// Khung khai báo NỐI BẢNG trong hộp xuất aggregations (lib/esAggsJoin.ts): mỗi phép nối = cột nhóm làm khoá → bảng
// (Mongo · ES · PG, kết nối nào cũng được) + field khớp → các field lấy về thành cột. Gợi ý database / bảng / field
// lấy như khung nối của hộp xuất Excel thường (components/export/JoinEditor.tsx).

import { useMemo, useState } from 'react';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import { useAsync, useJoinConnections } from '../export/JoinEditor';
import { JOIN_KEY_TYPES, type JoinKeyType, type JoinKind } from '@/lib/exportJoin';
import { aggJoinProblem, newAggJoin, type AggJoin } from '@/lib/esAggsJoin';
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
  return (
    <div className="mongo-field">
      <span>Nối bảng — lấy thêm cột từ bảng khác theo một cột nhóm (vd. tenantId → email, nation, agency của tenant)</span>
      {joins.map((j) => (
        <JoinBox key={j.id} j={j} keyOptions={keyOptions} disabled={disabled}
          stat={stats[j.id]} skipped={skipped[j.id]}
          patch={(p) => setJoins(joins.map((x) => (x.id === j.id ? { ...x, ...p } : x)))}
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
  );
}

function JoinBox({ j, patch, remove, keyOptions, stat, skipped, disabled }: {
  j: AggJoin;
  patch: (p: Partial<AggJoin>) => void;
  remove: () => void;
  keyOptions: AggKeyOption[];
  stat?: AggJoinStatus;
  skipped?: string;
  disabled?: boolean;
}) {
  const [pick, setPick] = useState('');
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
  const unused = useMemo(() => targetFields.filter((f) => !j.fields.some((x) => x.path.trim() === f.value)), [targetFields, j.fields]);

  const addField = (raw: string) => {
    const path = raw.trim();
    if (!path || j.fields.some((f) => f.path.trim() === path)) { setPick(''); return; }
    patch({ fields: [...j.fields, { path }] });
    setPick('');
  };
  const problem = aggJoinProblem(j);
  const keyKnown = keyOptions.some((k) => k.agg === j.agg && k.col === j.keyCol);
  const objectLabel = j.kind === 'es' ? 'Index' : j.kind === 'mongo' ? 'Collection' : 'Bảng (schema.table)';

  return (
    <div className="aggx-block aggx-join">
      <div className="aggx-join-grid">
        <label className="mongo-field">
          <span>Cột khoá của agg</span>
          <select className="input" disabled={disabled} value={keyKnown ? `${j.agg}\u0000${j.keyCol}` : ''}
            onChange={(e) => { const [agg, col] = e.target.value.split('\u0000'); if (col) patch({ agg, keyCol: col }); }}>
            {!keyKnown && <option value="">(cột khoá không còn — chọn lại)</option>}
            {keyOptions.map((k) => <option key={`${k.agg}/${k.col}`} value={`${k.agg}\u0000${k.col}`}>{k.label}</option>)}
          </select>
        </label>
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
          <span>Field khớp với cột khoá</span>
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
        <span>Field lấy về — mỗi field một cột, đứng ngay sau cột khoá</span>
        {j.fields.map((f, i) => (
          <div key={f.path} className="aggx-col">
            <code className="aggx-join-path" title={f.path}>{f.path}</code>
            <input className="input" value={f.header ?? ''} placeholder={`tên cột (mặc định: ${f.path})`} disabled={disabled}
              onChange={(e) => patch({ fields: j.fields.map((x, k) => (k === i ? { ...x, header: e.target.value } : x)) })} />
            <button className="ghost sm" disabled={disabled} aria-label={`Bỏ field ${f.path}`} title="Bỏ cột này"
              onClick={() => patch({ fields: j.fields.filter((_, k) => k !== i) })}>✕</button>
          </div>
        ))}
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
