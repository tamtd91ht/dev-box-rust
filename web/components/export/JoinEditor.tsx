'use client';

// Khai báo NỐI CỘT trong hộp thoại xuất Excel (xem lib/exportJoin.ts cho cách hoạt động).
// Mỗi phép nối: kết nối đích (ES / Mongo / PG — cùng hoặc khác kết nối đang xuất) + index/collection/bảng + cặp field khoá.
// Cột lấy về khai ở bảng cột như thường, field code dạng "~tên_ngắn.field" (vd. ~b.name) — gõ "~" là có gợi ý.
//
// LẤY CỘT TỪ BIẾN: nguồn nối là kết quả của một biến truy vấn (𝑥 Biến) thay vì bảng tự khai — không phải chọn lại
// kết nối / bảng / điều kiện, vì biến đã mang sẵn cả ba. Query đang xuất mà có dùng biến thì hộp thoại tự đề nghị
// đúng phép nối đó (cặp field hai bên đoán từ chỗ biến đứng trong query) — một cú bấm là xong phần khai báo.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  JOIN_KEY_TYPES, isStatsJoin, joinChain, joinParent, joinProblem, newJoin, newVarJoin,
  type JoinCheck, type JoinDraft, type JoinKeyType, type JoinSort, type JoinKind,
} from '@/lib/exportJoin';
import { sourceShort, timeLabel } from '@/lib/exportStats';
import FilterList, { emptyFilter } from './FilterList';
import StatsEditor, { syncStatColumns, type StatColumnOps } from './StatsEditor';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import RefSyntaxHelp from './RefSyntaxHelp';
import type { JoinRefInfo } from '@/lib/exportRefs';
import { fetchMongoConnections, listMongoDatabases, listMongoCollections, sampleMongoFields } from '@/lib/mongo';
import { fetchEsConnections, listEsIndices, esMapping } from '@/lib/es';
import { fetchPgConnections, listPgDatabases, listPgTables, listPgColumns, type PgTableInfo } from '@/lib/pg';
import { flattenEsMapping } from '@/lib/esDsl';
import { isAggPath, varUsages, type QueryVar } from '@/lib/esQueryVars';

const KIND_LABEL: Record<JoinKind, string> = { es: 'Elasticsearch', mongo: 'MongoDB', pg: 'PostgreSQL' };

/** Chạy `load` khi `enabled` và `deps` đổi; lỗi → `fallback` (gợi ý hỏng không được làm hỏng hộp thoại). */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[], enabled: boolean, fallback: T): T {
  const [v, setV] = useState<T>(fallback);
  useEffect(() => {
    if (!enabled) { setV(fallback); return; }
    let alive = true;
    load().then((r) => { if (alive) setV(r); }).catch(() => { if (alive) setV(fallback); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps]);
  return v;
}

export interface JoinConn { id: string; name: string; kind: JoinKind }
const NO_CONNS: JoinConn[] = [];

/** Mọi kết nối ES · Mongo · PG của máy này. */
export function useJoinConnections(): JoinConn[] {
  return useAsync<JoinConn[]>(async () => {
    const [m, e, p] = await Promise.all([
      fetchMongoConnections().catch(() => null),
      fetchEsConnections().catch(() => null),
      fetchPgConnections().catch(() => null),
    ]);
    return [
      ...(e?.connections ?? []).map((c) => ({ id: c.id, name: c.name, kind: 'es' as const })),
      ...(m?.connections ?? []).map((c) => ({ id: c.id, name: c.name, kind: 'mongo' as const })),
      ...(p?.connections ?? []).map((c) => ({ id: c.id, name: c.name, kind: 'pg' as const })),
    ];
  }, [], true, NO_CONNS);
}

/** "MongoDB · db.coll" — nguồn của một biến, cho người dùng biết cột sắp lấy nằm ở đâu. */
function varSource(v: QueryVar): string {
  const where = v.kind === 'es' ? v.object : v.kind === 'mongo' ? `${v.db}.${v.object}` : `${v.db} (SQL)`;
  return `${KIND_LABEL[v.kind]} · ${where}`;
}

export type LookupMode = 'replace' | 'beside' | 'combine';

function JoinRow({ hook, j: saved, all, vars, patch: rawPatch, remove, srcSuggestions, onTargetFields, onAddColumn, columnPaths, disabled, check, focus, onFocused, onApplyLookup, usedByFn, statOps }: {
  /** Dùng trong hộp Gửi webhook (không có "cột" / "file", chỉ có biến {{~alias.field}}). */
  hook?: boolean;
  j: JoinDraft;
  all: JoinDraft[];
  vars: QueryVar[];
  patch: (p: Partial<JoinDraft>) => void;
  remove: () => void;
  srcSuggestions: Array<string | SuggestOption>;
  /** Báo field của B lên hộp thoại để gợi ý "~alias.field" ở bảng cột. */
  onTargetFields: (id: string, fields: SuggestOption[]) => void;
  /** Thêm một cột "~alias.field" vào bảng cột của file. */
  onAddColumn: (path: string) => void;
  /** Field code của mọi cột đang khai (để biết cột nào của phép nối này đã được thêm). */
  columnPaths: string[];
  disabled?: boolean;
  check?: JoinCheck;
  /** Có hàm của cột nào dùng phép nối này (`~alias.x`) không. */
  usedByFn?: boolean;
  focus?: boolean;
  onFocused?: () => void;
  onApplyLookup?: (j: JoinDraft, field: string, mode: LookupMode, keepRaw: boolean) => void;
  /** Thao tác lên bảng cột cho phép nối "Σ Thống kê" (mỗi chỉ số là một cột). */
  statOps?: StatColumnOps;
}) {
  const [pick, setPick] = useState('');
  const [lkField, setLkField] = useState('');
  const [lkMode, setLkMode] = useState<LookupMode>('replace');
  const [lkKeep, setLkKeep] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);
  // Mở từ nút 🔗: cuộn tới khung này cho người dùng thấy ngay.
  useEffect(() => {
    if (!focus) return;
    boxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    onFocused?.();
  }, [focus, onFocused]);
  const options = useJoinConnections();
  // Nối từ biến: nguồn (kết nối / db / bảng) LUÔN đọc từ biến hiện tại — biến đổi nguồn thì gợi ý field đổi theo.
  const srcVar = saved.varName ? vars.find((v) => v.name === saved.varName) : undefined;
  const j = useMemo<JoinDraft>(
    () => (srcVar ? { ...saved, connectionId: srcVar.connectionId, kind: srcVar.kind, db: srcVar.db, object: srcVar.object } : saved),
    [saved, srcVar],
  );
  const isVar = !!saved.varName;
  const id = j.connectionId;
  const isMongo = j.kind === 'mongo' && !!id;
  const isEs = j.kind === 'es' && !!id;
  const isPg = j.kind === 'pg' && !!id;

  // Mongo
  const dbs = useAsync(async () => (await listMongoDatabases(id)).map((d) => d.name), [id], isMongo, [] as string[]);
  const colls = useAsync(async () => (await listMongoCollections(id, j.db)).map((c) => c.name), [id, j.db], isMongo && !!j.db.trim(), [] as string[]);
  const mongoKnown = isMongo && dbs.includes(j.db) && colls.includes(j.object);
  const mongoFields = useAsync(async () => sampleMongoFields(id, j.db, j.object), [id, j.db, j.object], mongoKnown, [] as { path: string; type: string }[]);
  // ES
  const esItems = useAsync(async () => (await listEsIndices(id)).map((i) => ({ name: i.name, kind: i.health })), [id], isEs, [] as { name: string; kind: string }[]);
  const esFields = useAsync(async () => flattenEsMapping((await esMapping(id, j.object)).json), [id, j.object],
    isEs && esItems.some((i) => i.name === j.object), [] as { path: string; type: string }[]);
  // PG
  const pgDbs = useAsync(async () => (await listPgDatabases(id)).map((d) => d.name), [id], isPg, [] as string[]);
  const pgTableList = useAsync(async () => listPgTables(id, j.db), [id, j.db], isPg && !!j.db.trim(), [] as PgTableInfo[]);
  const pgTables = useMemo(() => pgTableList.map((t) => ({ value: `${t.schema}.${t.name}`, hint: `~${t.estRows.toLocaleString('en-US')} dòng` })), [pgTableList]);
  const pgTable = pgTableList.find((t) => `${t.schema}.${t.name}` === j.object);
  const pgCols = useAsync(async () => listPgColumns(id, j.db, pgTable!.schema, pgTable!.name), [id, j.db, j.object], !!pgTable, [] as { name: string; dataType: string }[]);

  const targetFields = useMemo<SuggestOption[]>(() => {
    if (isMongo) return mongoFields.map((f) => ({ value: f.path, hint: f.type }));
    if (isEs) return esFields.map((f) => ({ value: f.path, hint: f.type }));
    if (isPg) return pgCols.map((c) => ({ value: c.name, hint: c.dataType }));
    return [];
  }, [isMongo, isEs, isPg, mongoFields, esFields, pgCols]);

  useEffect(() => { onTargetFields(j.id, targetFields); }, [j.id, targetFields, onTargetFields]);

  const stats = isStatsJoin(saved);
  /**
   * Sửa phép nối. Phép nối thống kê: chọn nguồn lần đầu thì tên ngắn tự theo nguồn (`stats` → `calls`), và bảng cột
   * đi theo mọi thay đổi (tên ngắn, tên / tiêu đề chỉ số) — xem syncStatColumns.
   */
  const patch = (p: Partial<JoinDraft>) => {
    if (!stats || !statOps) { rawPatch(p); return; }
    let next: JoinDraft = { ...j, ...p };
    if (p.alias === undefined && /^stats\d*$/.test(saved.alias) && (next.varName || next.object.trim()) && (next.varName !== j.varName || next.object !== j.object)) {
      const base = sourceShort(next).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'stats';
      let alias = /^\d/.test(base) ? `s${base}` : base;
      for (let n = 2; all.some((x) => x.id !== j.id && x.alias === alias); n++) alias = `${base}${n}`;
      next = { ...next, alias };
      p = { ...p, alias };
    }
    syncStatColumns(j, next, statOps, (f) => targetFields.find((t) => t.value === f.trim())?.hint);
    rawPatch(p);
  };

  const problem = isVar && !srcVar
    ? `biến "${saved.varName}" không còn trong danh sách biến — khai lại ở "𝑥 Biến" hoặc bỏ phép nối này`
    : joinProblem(j, all);
  const prefix = `~${j.alias}.`;
  const added = columnPaths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  const filters = j.filters ?? [];
  const sorts = j.sort ?? [];
  const setSort = (i: number, p: Partial<JoinSort>) => patch({ sort: sorts.map((s, k) => (k === i ? { ...s, ...p } : s)) });
  const add = (field: string) => {
    const f = field.trim();
    if (!f) return;
    onAddColumn(`${prefix}${f}`);
    setPick('');
  };

  const lookup = !!saved.lookupFor;
  const lookupReady = lookup && !problem && !!lkField.trim();

  return (
    <div className={`export-join${lookup ? ' lookup' : ''}${stats ? ' stats' : ''}`} ref={boxRef}>
      {(lookup || stats) && (
        <div className={`export-lookup-head${stats ? ' stats' : ''}`}>
          <div className="xrow" style={{ alignItems: 'center' }}>
            {stats
              ? <b style={{ flex: 1 }}>Σ Thống kê từ nguồn khác <span className="xhint">— mỗi dòng của file nhận một con số: đếm / tổng / trung bình / nhỏ nhất / lớn nhất</span></b>
              : <b style={{ flex: 1 }}>🔗 Tra cột <code>{saved.lookupFor}</code> sang nơi khác</b>}
            <span>{stats ? 'Tính trên' : 'Tra trong'}</span>
            <select className="input" style={{ flex: '0 1 340px' }} value={saved.varName ?? ''} disabled={disabled}
              title="Tab query đang mở / biến đã khai: dùng đúng các dòng query đó trả về. Hoặc chọn một bảng / collection bất kỳ."
              onChange={(e) => {
                const v = vars.find((x) => x.name === e.target.value);
                if (!v) { patch({ varName: undefined, targetField: stats ? '' : j.kind === 'pg' ? 'id' : '_id' }); return; }
                patch({ varName: v.name, connectionId: v.connectionId, kind: v.kind, db: v.db, object: v.object, targetField: stats ? '' : '_id' });
              }}>
              <option value="">Bảng / collection / index bất kỳ…</option>
              {vars.some((v) => v.name.startsWith('@')) && (
                <optgroup label="Tab query đang mở">
                  {vars.filter((v) => v.name.startsWith('@')).map((v) => <option key={v.id} value={v.name}>{v.name} — {varSource(v)}</option>)}
                </optgroup>
              )}
              {vars.some((v) => !v.name.startsWith('@')) && (
                <optgroup label="Biến đã khai (𝑥 Biến)">
                  {vars.filter((v) => !v.name.startsWith('@')).map((v) => <option key={v.id} value={v.name}>{v.name} — {varSource(v)}</option>)}
                </optgroup>
              )}
            </select>
            <button className="chip-btn" title="Bỏ" disabled={disabled} onClick={remove}>✕</button>
          </div>
          <span>{stats
            ? <>① chọn nguồn (bảng / index / collection, biến hoặc tab đang mở) → ② cặp khoá: field của dòng trong file = field bên nguồn (vd. <code>_id</code> = <code>tenant_id</code>) → ③ chỉ số cần tính. Mỗi chỉ số là một cột trong bảng cột ở trên (huy hiệu <b>Σ</b>).</>
            : isVar
            ? <>① khoá bên {saved.varName} so với <code>{saved.lookupFor}</code> (thường là <code>_id</code>; ObjectId ↔ chuỗi tự khớp) → ② chọn field muốn lấy và cách đưa vào file. Không cần viết hàm.</>
            : <>① chọn bảng / collection chứa thông tin → ② khoá bên đó (thường là <code>{j.kind === 'pg' ? 'id' : '_id'}</code>, ObjectId tự nhận) → ③ chọn field muốn lấy và cách đưa vào file. Không cần viết hàm.</>}</span>
        </div>
      )}
      {isVar && (
        <div className="xrow" style={{ alignItems: 'center' }}>
          <AliasField alias={j.alias} disabled={disabled} onChange={(alias) => patch({ alias })} />
          <span className="xhint" style={{ flex: 1, minWidth: 0 }}>
            <b>𝑥 Lấy cột từ biến <code>{saved.varName}</code></b>
            {srcVar && <> — {varSource(srcVar)}. Dùng đúng các dòng mà query của biến trả về, không phải khai lại kết nối hay điều kiện.</>}
          </span>
          {!lookup && !stats && <button className="chip-btn" title="Bỏ phép nối" disabled={disabled} onClick={remove} style={{ height: 32 }}>✕</button>}
        </div>
      )}
      {!isVar && <div className="xrow">
        <AliasField alias={j.alias} disabled={disabled} onChange={(alias) => patch({ alias })} />
        <div className="mongo-field" style={{ flex: '1 1 200px' }}>
          <span>Nối sang kết nối</span>
          <select className="input" value={j.connectionId} disabled={disabled}
            onChange={(e) => {
              const c = options.find((x) => x.id === e.target.value);
              patch({ connectionId: e.target.value, kind: c?.kind ?? j.kind, db: '', object: '', targetField: '' });
            }}>
            <option value="">— chọn kết nối —</option>
            {options.map((c) => <option key={`${c.kind}-${c.id}`} value={c.id}>{c.name} · {KIND_LABEL[c.kind]}</option>)}
          </select>
        </div>
        {(j.kind === 'mongo' || j.kind === 'pg') && (
          <div className="mongo-field" style={{ flex: '1 1 140px' }}>
            <span>Database</span>
            <SuggestInput className="input mono" value={j.db} options={j.kind === 'pg' ? pgDbs : dbs} showWhenEmpty disabled={disabled || !id}
              onChange={(v) => patch({ db: v, object: v === j.db ? j.object : '' })} />
          </div>
        )}
        <div className="mongo-field" style={{ flex: '1 1 200px' }}>
          <span>{j.kind === 'es' ? 'Index / alias' : j.kind === 'mongo' ? 'Collection' : 'Bảng (schema.table)'}</span>
          <SuggestInput className="input mono" value={j.object} showWhenEmpty disabled={disabled || !id}
            options={j.kind === 'es' ? esItems.map((i) => ({ value: i.name, hint: i.kind })) : j.kind === 'mongo' ? colls : pgTables}
            onChange={(v) => patch({ object: v })} />
        </div>
        {!lookup && !stats && <button className="chip-btn" title="Bỏ phép nối" disabled={disabled} onClick={remove} style={{ alignSelf: 'flex-end', height: 32 }}>✕</button>}
      </div>}
      <div className="xrow">
        <div className="mongo-field" style={{ flex: '1 1 200px' }}>
          <span>{stats ? 'Khoá ở dòng của file' : hook ? 'Khoá ở dữ liệu đang gửi (X)' : isVar ? 'Field của dữ liệu đang xuất' : 'Khoá ở dữ liệu đang xuất (X)'}</span>
          <SuggestInput className="input mono" value={j.sourceField} options={srcSuggestions} showWhenEmpty disabled={disabled}
            placeholder="vd. tenant_id · hoặc ~b.companyId để nối tiếp từ phép nối b"
            title={'Field của dữ liệu đang xuất chứa khoá.\nNối tiếp từ phép nối khác (A → B → C): chọn field của phép nối đó, vd. ~b.companyId.'}
            onChange={(v) => patch({ sourceField: v })} />
          {joinParent(j) !== null && all.some((x) => x.alias === joinParent(j) && x.id !== j.id) && (
            <small className="export-chain" title="Phép nối cho khoá tự chạy trước. Một dòng khớp nhiều bản ghi ở giữa chuỗi thì các giá trị gộp chung vào một ô.">
              ↳ nối tiếp: dữ liệu đang xuất → {joinChain(j, all).map((a) => `~${a}`).join(' → ')}
            </small>
          )}
        </div>
        <span className="xhint" style={{ alignSelf: 'flex-end', paddingBottom: 8 }}>=</span>
        <div className="mongo-field" style={{ flex: '1 1 200px' }}>
          <span>{stats ? `Khoá ở ${isVar ? `biến ${saved.varName}` : 'nguồn thống kê'} (vd. tenant_id)` : isVar ? `Field của biến ${saved.varName}` : 'Khoá ở bên nối (Y)'}</span>
          <SuggestInput className="input mono" value={j.targetField} options={targetFields} showWhenEmpty disabled={disabled || !id}
            placeholder={j.kind === 'es' ? 'vd. tenant_id (keyword)' : 'vd. _id'} onChange={(v) => patch({ targetField: v })} />
        </div>
        {/* Nối từ biến so khoá dạng chuỗi phía client (ObjectId ↔ chuỗi hex tự khớp) — không có gì để chọn. */}
        {(!isVar || stats) && <div className="mongo-field" style={{ flex: '0 0 150px' }}>
          <span>Kiểu khoá</span>
          <select className="input" value={j.keyType} disabled={disabled}
            title={'Tự nhận: Mongo hỏi cả dạng text, ObjectId và số; ES gửi dạng text; PG chọn số/UUID/text theo giá trị.\nChọn tay khi dữ liệu hai bên lệch kiểu.'}
            onChange={(e) => patch({ keyType: e.target.value as JoinKeyType })}>
            {JOIN_KEY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </div>}
      </div>
      {/* Lọc bớt dữ liệu bên nối (AND giữa các điều kiện) + giới hạn số dòng nối cho mỗi dòng của file. */}
      <div className="mongo-field">
        <span>{stats ? 'Điều kiện chung cho mọi chỉ số' : isVar ? 'Điều kiện thêm trên dữ liệu của biến' : 'Lọc bớt dữ liệu bên nối'} (tuỳ chọn, các điều kiện gộp bằng AND — vd. <code>is_deleted</code> ≠ <code>true</code>)</span>
        <FilterList filters={filters} fields={targetFields} disabled={disabled} fieldDisabled={!id} onChange={(f) => patch({ filters: f })} />
        <div className="xrow">
          <button className="ghost sm" disabled={disabled || !id} onClick={() => patch({ filters: [...filters, emptyFilter()] })}>+ Thêm điều kiện lọc</button>
          {!stats && <div className="mongo-field" style={{ flex: '0 0 220px', flexDirection: 'row', alignItems: 'center', gap: 6 }}
            title={'Một dòng của file khớp nhiều dòng bên nối thì chỉ nối tối đa N dòng đầu. Trống / 0 = không giới hạn.'}>
            <span>Tối đa dòng nối / dòng</span>
            <input className="input" type="number" min={0} style={{ width: 80 }} value={j.maxPerRow ?? ''} disabled={disabled}
              placeholder="∞" onChange={(e) => patch({ maxPerRow: Math.max(0, Math.floor(Number(e.target.value) || 0)) || undefined })} />
          </div>}
        </div>
        {sorts.map((s, i) => (
          <div className="xrow" key={`s${i}`}>
            <span className="xhint" style={{ flex: '0 0 76px' }}>{i === 0 ? 'Sắp xếp theo' : 'rồi theo'}</span>
            <div style={{ flex: '1 1 160px', minWidth: 0 }}>
              <SuggestInput className="input mono" value={s.field} options={targetFields} showWhenEmpty disabled={disabled || !id}
                placeholder="field (vd. created_at)" onChange={(v) => setSort(i, { field: v })} />
            </div>
            <select className="input" style={{ flex: '0 0 120px' }} value={s.dir} disabled={disabled}
              onChange={(e) => setSort(i, { dir: e.target.value as 'asc' | 'desc' })}>
              <option value="asc">Tăng ↑</option>
              <option value="desc">Giảm ↓</option>
            </select>
            <button className="chip-btn" title="Bỏ khoá sắp xếp" disabled={disabled} onClick={() => patch({ sort: sorts.filter((_, k) => k !== i) })}>✕</button>
          </div>
        ))}
        {!stats && <div className="xrow">
          <button className="ghost sm" disabled={disabled || !id} onClick={() => patch({ sort: [...sorts, { field: '', dir: 'desc' }] })}>+ Thêm sắp xếp</button>
          {sorts.length > 0 && <span className="xhint">Các dòng nối trong một ô được nối theo thứ tự này; cùng "Tối đa dòng nối" = lấy N dòng đầu theo sắp xếp.</span>}
        </div>}
        {filters.some((f) => f.op === 'ne' || f.op === 'nin' || f.op === 'missing') && (
          <span className="xhint">Phủ định (≠, ∉, không có giá trị) vẫn lấy cả bản ghi chưa có field đó. Trên PostgreSQL, ≠ và ∉ được lọc sau khi tải về nên chậm hơn nếu bảng bên nối rất lớn.</span>
        )}
      </div>
      {stats && statOps && (
        <StatsEditor j={j} patch={patch} fields={targetFields} disabled={disabled} vars={vars} srcVar={srcVar} check={problem ? undefined : check}
          columnPaths={columnPaths} ops={statOps} sourceReady={isVar ? !!srcVar : !!id && !!j.object.trim()} />
      )}
      {!problem && check && <JoinCheckLine check={check} sourceField={j.sourceField} other={isVar ? `biến ${saved.varName}` : j.object} stats={stats} />}
      {stats && problem && <span className="xerr">⚠ {problem}</span>}
      {lookup && (
        <div className="export-lookup-apply">
          <div className="xrow">
            <div className="mongo-field" style={{ flex: '1 1 220px' }}>
              <span>{isVar ? '②' : '③'} Lấy field nào của <code>{isVar ? saved.varName : j.object || 'bảng tra'}</code></span>
              <SuggestInput className="input mono" value={lkField} options={targetFields} showWhenEmpty disabled={disabled || !!problem}
                placeholder={problem ? 'khai xong phần trên rồi chọn field' : 'vd. fullName'} onChange={setLkField} onPick={setLkField} />
            </div>
          </div>
          <div className="export-lookup-modes">
            {([
              ['replace', 'Thay cột', `cột ${saved.lookupFor} ghi ${lkField || 'field đã chọn'} thay cho giá trị gốc`],
              ['beside', 'Thêm cột bên cạnh', `giữ cột ${saved.lookupFor}, thêm cột ${lkField || 'field đã chọn'} ngay sau`],
              ['combine', 'Ghép', `một cột: ${lkField || 'field'} (${saved.lookupFor})`],
            ] as const).map(([m, label, hint]) => (
              <label key={m} className={lkMode === m ? 'on' : ''} title={hint}>
                <input type="radio" name={`lk-${j.id}`} checked={lkMode === m} disabled={disabled} onChange={() => setLkMode(m)} />
                <b>{label}</b><small>{hint}</small>
              </label>
            ))}
          </div>
          <div className="xrow" style={{ alignItems: 'center' }}>
            {lkMode === 'replace' && (
              <label className="xchk" style={{ textTransform: 'none', letterSpacing: 'normal' }} title="Dòng không tìm thấy bên bảng tra thì ghi lại id gốc thay vì để trống">
                <input type="checkbox" checked={lkKeep} disabled={disabled} onChange={(e) => setLkKeep(e.target.checked)} /> không tìm thấy thì giữ giá trị gốc
              </label>
            )}
            <span style={{ flex: 1 }} />
            <button className="sm" disabled={disabled || !lookupReady} onClick={() => onApplyLookup?.(j, lkField, lkMode, lkKeep)}
              title={lookupReady ? 'Đưa vào bảng cột ở trên' : 'Chọn bảng, khoá và field cần lấy trước'}>✓ Áp dụng</button>
          </div>
        </div>
      )}
      {/* Bước lấy cột: chọn field của bên nối → tự thêm vào bảng cột ở trên (field code "~alias.field"). Đang ở bước
          🔗 tra thì ẩn — khung tra đã có chỗ chọn field, hai ô giống nhau chỉ gây rối. */}
      {!lookup && !stats && <>
      <div className="xrow">
        <div className="mongo-field" style={{ flex: '1 1 260px' }}>
          <span>{hook
            ? <>Chọn field → chèn biến <code>{`{{~${j.alias}.field}}`}</code> vào ô đang sửa gần nhất</>
            : <>{isVar ? `Cột lấy từ biến ${saved.varName}` : 'Cột lấy từ bên nối'} đưa vào file (chọn field → thêm vào bảng cột ở trên)</>}</span>
          <SuggestInput className="input mono" value={pick} options={targetFields} showWhenEmpty disabled={disabled || !!problem}
            placeholder={problem ? 'khai xong phần trên rồi chọn field' : hook ? 'vd. name — Tab/Enter để chèn' : isVar ? 'vd. apiKey — Tab/Enter để thêm cột' : 'vd. name — Tab/Enter để thêm cột'}
            onChange={setPick} onPick={add} onEnter={() => add(pick)} />
        </div>
        <button className="ghost sm" style={{ alignSelf: 'flex-end' }} disabled={disabled || !!problem || !pick.trim()} onClick={() => add(pick)}>{hook ? '+ Chèn biến' : '+ Thêm cột'}</button>
      </div>
      <span className={problem ? 'xerr' : 'xhint'}>
        {problem
          ? `⚠ ${problem}`
          : hook
            ? <>{added.length > 0 && <>Đang dùng: {added.map((f) => <code key={f} style={{ marginRight: 6 }}>{f}</code>)} · </>}Viết <code>{`{{~${j.alias}.tên_field}}`}</code> ở URL, params, header hay body. Khớp nhiều bản ghi → ra list; thêm <code>| first</code> để lấy cái đầu.</>
          : added.length
            ? <>Đã đưa vào file: {added.map((f) => <code key={f} style={{ marginRight: 6 }}>{f}</code>)} — chỉnh tên cột, định dạng, ký tự <b>phân cách</b> ở bảng cột. Một dòng khớp nhiều dòng {isVar ? 'của biến' : 'bên nối'} → các giá trị nằm chung một ô, cách nhau bằng ký tự phân cách của cột đó.</>
            : usedByFn
              ? <>Đang được dùng trong hàm của cột (<code>~{j.alias}.…</code>).</>
              : <>Chưa có cột nào của phép nối này trong file. Cũng có thể gõ thẳng <code>~{j.alias}.tên_field</code> ở ô field code của bảng cột, hoặc trong hàm.</>}
      </span>
      </>}
    </div>
  );
}

/** "✓ 18/20 dòng mẫu tìm thấy …" — kết quả thử phép nối trên vài dòng đầu. */
function JoinCheckLine({ check, sourceField, other, stats }: { check: JoinCheck; sourceField: string; other: string; stats?: boolean }) {
  if (check.loading && !check.total) return <span className="export-jcheck">⏳ Đang thử khớp trên vài dòng đầu…</span>;
  if (check.error) return <span className="export-jcheck bad">⚠ Thử khớp lỗi: {check.error}</span>;
  if (!check.total) return <span className="export-jcheck">Query không ra dòng nào để thử khớp.</span>;
  const withKey = check.total - check.noKey;
  const cls = check.matched === 0 && withKey > 0 ? 'bad' : check.matched < withKey ? 'warn' : 'ok';
  return (
    <span className={`export-jcheck ${cls}${check.loading ? ' stale' : ''}`}>
      {cls === 'ok' ? '✓' : '⚠'} Thử trên {check.total} dòng đầu: <b>{check.matched}/{withKey}</b> dòng {stats ? 'có dữ liệu ở' : 'tìm thấy bên'} {other || 'nối'}
      {check.noKey > 0 && <> · {check.noKey} dòng không có <code>{sourceField}</code></>}
      {check.example && <> · vd. <code>{check.example.key}</code> → {check.example.doc || '(bản ghi rỗng)'}</>}
      {check.unmatched.length > 0 && <> · không thấy: {check.unmatched.map((k) => <code key={k} style={{ marginRight: 4 }}>{k}</code>)}</>}
      {cls === 'bad' && <> — {stats ? 'mọi chỉ số sẽ ra 0 / trống. ' : ''}Kiểm lại field khoá hai bên hoặc chọn “Kiểu khoá” khác (vd. ObjectId ↔ chuỗi).</>}
      {stats && cls === 'warn' && <> — dòng không có dữ liệu sẽ ra 0 (đếm) hoặc trống; nếu không đúng thì kiểm lại kiểu khoá.</>}
    </span>
  );
}

/** Dòng tóm tắt của một phép nối (thanh thu gọn): nguồn · khoá · số điều kiện · số cột đã đưa vào file + trạng thái. */
function joinSummary(j: JoinDraft, all: JoinDraft[], columnPaths: string[], check?: JoinCheck, hook?: boolean): { text: string; state: string; tone: 'ok' | 'warn' | 'err' | '' } {
  if (isStatsJoin(j)) {
    const src = j.varName ? `${j.varName.startsWith('@') ? 'tab' : 'biến'} ${j.varName}` : j.object.trim() ? [j.db.trim(), j.object.trim()].filter(Boolean).join('.') : 'chưa chọn nguồn';
    const key = j.sourceField.trim() && j.targetField.trim() ? `${j.sourceField.trim()} = ${j.targetField.trim()}` : '';
    const nm = (j.metrics ?? []).length;
    const time = j.timeField?.trim() && j.timePreset && j.timePreset !== 'all' ? timeLabel(j) : '';
    const text = ['Σ', src, key, `${nm} chỉ số`, time].filter(Boolean).join(' · ');
    const problem = joinProblem(j, all);
    if (problem) return { text, state: `⚠ ${problem}`, tone: 'err' };
    if (!check || check.loading || !check.total) return { text, state: '', tone: '' };
    return { text, state: `${check.matched}/${check.total} dòng mẫu có dữ liệu`, tone: check.matched > 0 ? 'ok' : 'warn' };
  }
  const src = j.varName ? `biến ${j.varName}` : j.object.trim() ? [j.db.trim(), j.object.trim()].filter(Boolean).join('.') : 'chưa chọn nguồn';
  const key = j.sourceField.trim() && j.targetField.trim() ? `${j.sourceField.trim()} = ${j.targetField.trim()}` : '';
  const nf = (j.filters ?? []).length;
  const cols = columnPaths.filter((p) => p.startsWith(`~${j.alias}.`)).length;
  const via = joinParent(j);
  const text = [src, via !== null ? `nối tiếp từ ~${via}` : '', key, nf ? `${nf} điều kiện lọc` : '', cols ? `${cols} ${hook ? 'biến đang dùng' : 'cột'}` : hook ? 'chưa dùng' : 'chưa có cột'].filter(Boolean).join(' · ');
  const problem = joinProblem(j, all);
  if (problem) return { text, state: `⚠ ${problem}`, tone: 'err' };
  if (!check || check.loading || !check.total) return { text, state: '', tone: '' };
  return { text, state: `${check.matched}/${check.total} dòng mẫu khớp`, tone: check.matched === check.total ? 'ok' : 'warn' };
}

export default function JoinEditor({ joins, setJoins, srcSuggestions, onTargetFields, onAddColumn, columnPaths, disabled, vars, queryText, checks, focusId, onFocused, onApplyLookup, fnUsedAliases, joinInfo, statOps, onAddStats, hook }: {
  joins: JoinDraft[];
  setJoins: React.Dispatch<React.SetStateAction<JoinDraft[]>>;
  srcSuggestions: Array<string | SuggestOption>;
  onTargetFields: (id: string, fields: SuggestOption[]) => void;
  onAddColumn: (path: string) => void;
  columnPaths: string[];
  disabled?: boolean;
  /** Biến truy vấn đã khai (𝑥 Biến) — nguồn cho "lấy cột từ biến". */
  vars: QueryVar[];
  /** Query đang xuất, NGUYÊN VĂN còn `{{…}}` — để biết nó dùng biến nào và so với field nào. */
  queryText?: string;
  /** Kết quả thử khớp của từng phép nối (theo id). */
  checks?: Record<string, JoinCheck>;
  /** Phép nối cần cuộn tới (vừa mở từ nút 🔗). */
  focusId?: string | null;
  onFocused?: () => void;
  onApplyLookup?: (j: JoinDraft, field: string, mode: LookupMode, keepRaw: boolean) => void;
  /** Alias phép nối mà hàm của các cột đang dùng. */
  fnUsedAliases?: string[];
  joinInfo?: JoinRefInfo[];
  statOps?: StatColumnOps;
  /** Thêm cột "Σ Thống kê từ nguồn khác" (tạo phép nối thống kê + cột đầu tiên). */
  onAddStats?: () => void;
  /** Dùng trong hộp Gửi webhook. */
  hook?: boolean;
}) {
  // Biến mà query đang xuất dùng tới — đề nghị sẵn, kèm cặp field hai bên đoán được.
  const used = useMemo(() => (queryText ? varUsages(queryText, vars) : []), [queryText, vars]);
  const addVar = (name: string) => {
    const v = vars.find((x) => x.name === name);
    if (!v) return;
    const u = used.find((x) => x.name === name);
    // Path `aggs.…` là giá trị từ kết quả aggs, không phải field của dòng mà phép nối kéo về → để người dùng tự chọn.
    const target = u?.path && !isAggPath(u.path) ? u.path : undefined;
    setJoins((js) => [...js, newVarJoin(js, v, { sourceField: target ? u?.key || undefined : undefined, targetField: target })]);
  };
  const offers = used.filter((u) => !joins.some((j) => j.varName === u.name));

  // Thu gọn từng phép nối (chỉ còn một dòng tóm tắt) để dễ chuyển sang phép nối khác. Khung vẫn giữ mounted (chỉ ẩn)
  // nên mở lại không phải tải lại danh sách field. Mở từ nút 🔗 tới một phép nối đang thu gọn thì tự mở ra.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setCollapsed((cur) => { const n = new Set(cur); if (!n.delete(id)) n.add(id); return n; });
  useEffect(() => {
    if (focusId && collapsed.has(focusId)) setCollapsed((cur) => { const n = new Set(cur); n.delete(focusId); return n; });
  }, [focusId, collapsed]);
  const allCollapsed = joins.length > 0 && joins.every((j) => collapsed.has(j.id));
  return (
    <div className="mongo-field">
      {hook ? <span>Nối dữ liệu sang bảng / index / biến / tab khác (ES · Mongo · PG) để dùng làm biến <code>{'{{~tên_ngắn.field}}'}</code></span>
      : <span className="export-join-title">Lấy thêm cột từ nơi khác (giá trị của dòng khớp, hoặc <b>Σ</b> số đếm / tổng hợp) — từ <b>biến</b> đã khai (𝑥 Biến), từ <b>tab query đang mở</b> (<code>@tên_tab</code>) hoặc từ bảng / index bất kỳ (ES · Mongo · PG)
        {' '}<RefSyntaxHelp joins={joinInfo} /></span>}
      {offers.map((u) => {
        const v = vars.find((x) => x.name === u.name)!;
        return (
          <div className="xrow" key={u.name} style={{ alignItems: 'center' }}>
            <span className="xhint" style={{ flex: 1, minWidth: 0 }}>
              💡 Query này đang lọc theo {u.name.startsWith('@') ? 'tab' : 'biến'} <code>{u.name}</code> ({varSource(v)}
              {u.key && u.path && !isAggPath(u.path) ? <> — <code>{u.key}</code> = <code>{u.name}.{u.path}</code></> : null}). Muốn {hook ? 'dùng' : 'đưa'} thêm thông tin của biến {hook ? 'trong webhook' : 'vào file'}?
            </span>
            <button className="sm" disabled={disabled} onClick={() => addVar(u.name)}>+ Lấy cột từ {u.name.startsWith('@') ? 'tab' : 'biến'} {u.name}</button>
          </div>
        );
      })}
      {joins.length > 1 && (
        <div className="xrow export-join-all">
          <button className="ghost sm" disabled={allCollapsed} onClick={() => setCollapsed(new Set(joins.map((j) => j.id)))}>▸ Thu gọn tất cả</button>
          <button className="ghost sm" disabled={collapsed.size === 0} onClick={() => setCollapsed(new Set())}>▾ Mở rộng tất cả</button>
        </div>
      )}
      {joins.map((j) => {
        const shut = collapsed.has(j.id);
        const sum = joinSummary(j, joins, columnPaths, checks?.[j.id], hook);
        return (
        <div key={j.id} className={`export-join-wrap${shut ? ' shut' : ''}`}>
          <button type="button" className="export-join-bar" aria-expanded={!shut} onClick={() => toggle(j.id)}
            title={shut ? 'Mở rộng để sửa phép nối này' : 'Thu gọn phép nối này'}>
            <span className="export-join-caret" aria-hidden>{shut ? '▸' : '▾'}</span>
            <code>~{j.alias}</code>
            <span className="export-join-sum">{sum.text}</span>
            <span className={`export-join-state ${sum.tone}`}>{sum.state}</span>
            <span className="export-join-act">{shut ? 'Mở rộng' : 'Thu gọn'}</span>
          </button>
          <div hidden={shut}>
        <JoinRow
          hook={hook}
          j={j}
          all={joins}
          vars={vars}
          // Không gợi ý field của chính phép nối này làm khoá của nó.
          srcSuggestions={srcSuggestions.filter((o) => !(typeof o === 'string' ? o : o.value).startsWith(`~${j.alias}.`))}
          onTargetFields={onTargetFields}
          onAddColumn={onAddColumn}
          columnPaths={columnPaths}
          disabled={disabled}
          check={checks?.[j.id]}
          usedByFn={fnUsedAliases?.includes(j.alias)}
          focus={focusId === j.id}
          onFocused={onFocused}
          onApplyLookup={onApplyLookup}
          statOps={statOps}
          patch={(p) => setJoins((js) => js.map((x) => {
            if (x.id === j.id) return { ...x, ...p };
            // Đổi tên ngắn → phép nối lấy khoá từ phép nối này (nối chuỗi "~cũ.field") đi theo tên mới.
            if (p.alias !== undefined && p.alias !== j.alias && x.sourceField.trim().startsWith(`~${j.alias}.`)) {
              return { ...x, sourceField: `~${p.alias}.${x.sourceField.trim().slice(j.alias.length + 2)}` };
            }
            return x;
          }))}
          remove={() => {
            // Bỏ phép nối thống kê thì bỏ luôn các cột chỉ số của nó — để lại thì cột trỏ vào phép nối không còn.
            if (isStatsJoin(j)) statOps?.remove((p) => p.startsWith(`~${j.alias}.$`));
            setJoins((js) => js.filter((x) => x.id !== j.id));
          }}
        />
          </div>
        </div>
        );
      })}
      <div className="xrow">
        {vars.length > 0 && (
          <select className="input" style={{ flex: '0 0 auto', width: 'auto' }} value="" disabled={disabled}
            title="Lấy cột từ kết quả của một biến đã khai ở 𝑥 Biến — không phải khai lại kết nối, bảng hay điều kiện"
            onChange={(e) => addVar(e.target.value)}>
            <option value="">+ Lấy cột từ biến / tab…</option>
            {vars.map((v) => <option key={v.id} value={v.name}>{v.name} — {varSource(v)}{used.some((u) => u.name === v.name) ? ' (đang dùng trong query)' : ''}</option>)}
          </select>
        )}
        <button className="ghost sm" disabled={disabled} onClick={() => setJoins((js) => [...js, newJoin(js)])}>+ Nối bảng / index khác</button>
        {onAddStats && (
          <button className="ghost sm" disabled={disabled} onClick={onAddStats}
            title={'Cột là KẾT QUẢ ĐẾM / TỔNG HỢP trên nguồn khác cho từng dòng — vd. tenant này có bao nhiêu cuộc gọi, tổng phút gọi, lần gọi gần nhất.\nDatabase tự tính, không kéo dòng về.'}>Σ Thống kê từ nguồn khác</button>
        )}
      </div>
    </div>
  );
}

/** Ô "Tên ngắn" của phép nối: rộng theo tên (tên tab dài vẫn đọc được), cách dùng ghi NGAY DƯỚI ô chứ không chen vào nhãn. */
function AliasField({ alias, disabled, onChange }: { alias: string; disabled?: boolean; onChange: (alias: string) => void }) {
  return (
    <div className="mongo-field export-alias-field">
      <span title={`Dùng trong field code / hàm: ~${alias}.tên_field`}>Tên ngắn</span>
      <input className="input mono" value={alias} disabled={disabled} size={Math.min(Math.max(alias.length + 1, 8), 26)}
        onChange={(e) => onChange(e.target.value.trim())} />
      <small className="export-alias-use" title="Cách viết trong field code / hàm">dùng: ~{alias || 'tên'}.field</small>
    </div>
  );
}
