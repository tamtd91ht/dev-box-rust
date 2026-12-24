'use client';

// Hộp thoại xuất AGGREGATIONS ra .xlsx (tab Dữ liệu + tab Console).
//
// Luồng: chọn agg cần xuất → chọn ĐỘ SÂU (đi tới agg con nào; cấp bị bỏ thì dòng thu về nhóm cha) → chọn cách trình
// bày (gộp ô theo nhóm cha / lặp lại giá trị) → bật/tắt, đổi tên cột →
// nhìn bản xem trước ngay bên dưới (đúng y như file sẽ ra, kể cả ô gộp) → Xuất. Tất cả agg đã chọn nằm chung MỘT
// sheet, mỗi agg một khối. Lựa chọn cột / tên cột / kiểu trình bày được nhớ theo index (localStorage, chỉ là tiện ích).
//
// NỐI BẢNG (lib/esAggsJoin): cột nhóm của agg là khoá → lấy thêm cột từ bảng khác (Mongo · ES · PG). Cột nối chèn
// vào bảng SAU khi trải aggs, nên bản xem trước và file đều thấy; khai báo được nhớ theo index như các lựa chọn khác.
//
// Không chạy lại query nếu đã có aggs đầy đủ trong tay; chỉ khi bản đang hiển thị bị server cắt bớt (không parse
// được) mới gọi `loadFull` để lấy bản đầy đủ.

import { useEffect, useMemo, useRef, useState } from 'react';
import { bucketIdOf, flattenAggs, mergeRuns, underBucket, type AggColumn, type AggTable } from '@/lib/esAggsFlatten';
import { aggColumnSum, aggTotals, buildAggsXlsx, TOTAL_LABEL, type AggExportBlock } from '@/lib/esAggsXlsx';
import { reportFilename } from '@/lib/mongoReport';
import { pickSaveTarget } from '@/lib/saveFile';
import { fmtCount } from '@/lib/es';
import { aggJoinProblem, applyAggJoins, addCalcCols, calcColId, CALC_HEADER, applyFnCols, type AggCalc, applyTimeCols, joinRoot, timeCell, type AggColFn, type AggJoin, type AggJoinCache, type AggJoinResult } from '@/lib/esAggsJoin';
import AggJoinEditor, { type AggKeyOption } from './AggJoinEditor';
import SuggestInput from '../SuggestInput';
import CellFnEditor, { type CellFnEditorHandle } from '../export/CellFnEditor';
import HelpTip from '../HelpTip';
import AiQueryButton from '../AiQueryChat';
import { buildAggsQuestion, describeAggsSuggestion, parseAggsSuggestion, type AiAggsSuggestion } from '@/lib/exportAi';
import { runCellFns } from '@/lib/cellFn';
import { PATTERN_OPTIONS, TZ_OPTIONS } from '../export/ColumnMapper';
import { DEFAULT_TIME_PATTERN, TIME_UNITS, isValidTimeZone, type TimeOpts, type TimeUnit } from '@/lib/mongoReport';

type Obj = Record<string, unknown>;

export interface AggsExportModalProps {
  /** index / đích — phụ đề file, khoá nhớ cấu hình. */
  target: string;
  /** aggregations đã có đầy đủ trong tay; null = bản đang hiển thị bị cắt, phải gọi loadFull. */
  aggs: Obj | null;
  /** Lấy aggs đầy đủ từ server (chạy lại query, size 0, không cắt). */
  loadFull?: () => Promise<Obj>;
  /** Chỉ chọn sẵn agg này (bấm ⬇ trên một card); bỏ trống = chọn tất cả. */
  only?: string;
  /** Kết nối ES đang xem — có thì hiện nút "✨ Gợi ý cấu hình" (lịch sử trò chuyện lưu theo kết nối). */
  connectionId?: string;
  onClose: () => void;
  onDone: (rows: number, filename: string) => void;
}

interface ColPref {
  header?: string;
  off?: boolean;
  /** Đổi giá trị cột sang chuỗi thời gian theo pattern (epoch giây / ms / … hoặc ISO). */
  time?: TimeOpts;
  /** Hàm kiểu Java chạy trên giá trị đang có của ô (sau đổi thời gian) — lib/cellFnCore. */
  fn?: AggColFn;
  /** Có cộng cột này ở dòng tổng không — bỏ trống = mặc định theo loại cột (chỉ số / doc_count: có). */
  sum?: boolean;
}
interface Prefs { /** Cột tính toán chèn thêm, theo tên agg. */ calcs?: Record<string, AggCalc[]>; merge?: boolean; /** Thêm dòng tổng ở cuối mỗi bảng. */ sum?: boolean; cols?: Record<string, Record<string, ColPref>>; joins?: AggJoin[] }

const PREF_KEY = (target: string) => `es-aggs-export:${target}`;
function loadPrefs(target: string): Prefs {
  try { return JSON.parse(localStorage.getItem(PREF_KEY(target)) ?? '{}') as Prefs; } catch { return {}; }
}
function savePrefs(target: string, p: Prefs) {
  try { localStorage.setItem(PREF_KEY(target), JSON.stringify(p)); } catch { /* không nhớ được thì thôi */ }
}

const PREVIEW_ROWS = 12;

/** Cột này có được cộng ở dòng tổng không: người dùng chọn thì theo đó; chưa chọn thì MỌI cột dạng số đều cộng, trừ cột
 *  nhóm (khoá của bucket — cộng mã / mốc thời gian không có nghĩa). Cột không phải số bị loại ở `aggTotals`. */
const sumWanted = (c: Pick<AggColumn, 'kind'>, p?: ColPref) => p?.sum ?? (c.kind !== 'key');

const KIND_LABEL: Record<AggColumn['kind'], string> = { key: 'nhóm', count: 'doc_count', metric: 'chỉ số', join: 'nối bảng', calc: 'tính toán' };

function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return String(v);
}

export default function AggsExportModal({ target, aggs: initial, loadFull, only, connectionId, onClose, onDone }: AggsExportModalProps) {
  const [aggs, setAggs] = useState<Obj | null>(initial);
  const [loading, setLoading] = useState(!initial && !!loadFull);
  const [error, setError] = useState<string | null>(initial || loadFull ? null : 'Không đọc được kết quả aggregations.');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initial || !loadFull) return;
    let alive = true;
    loadFull()
      .then((a) => { if (alive) setAggs(a); })
      .catch((e) => { if (alive) setError((e as Error).message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // Chỉ lấy một lần lúc mở: chỗ gọi truyền closure mới mỗi lần render, theo deps thì mỗi lần cha vẽ lại là chạy
    // lại query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(target));
  /** Bảng ĐẦY ĐỦ mọi cấp — để vẽ cây cột / thanh độ sâu (cấp đã bỏ vẫn phải hiện ra để bật lại). */
  const fullTables = useMemo<AggTable[]>(() => (aggs ? flattenAggs(aggs) : []), [aggs]);
  const fullByName = useMemo(() => new Map(fullTables.map((t) => [t.name, t])), [fullTables]);
  /** Bảng sẽ xuất: bỏ tick cột NHÓM của một agg con = không đi sâu vào nó → dòng thu về bucket cha. */
  /** Chữ ký của các nhóm đang bị bỏ — CHỈ nó quyết định hình dạng bảng. Đổi tên cột / gõ hàm / đổi thời gian không
   *  đụng tới, nên không trải lại aggs và không tra lại bảng nối trên từng phím gõ. */
  const cutSig = useMemo(() => JSON.stringify(Object.entries(prefs.cols ?? {})
    .flatMap(([agg, cols]) => Object.entries(cols).filter(([id, p]) => id.endsWith('#key') && p.off).map(([id]) => `${agg}\u0000${id}`)).sort()), [prefs.cols]);
  const tables = useMemo<AggTable[]>(() => {
    const cut = new Set<string>(JSON.parse(cutSig) as string[]);
    return aggs ? flattenAggs(aggs, (t, id) => cut.has(`${t}\u0000${id}#key`)) : [];
  }, [aggs, cutSig]);
  const merge = prefs.merge ?? true;
  const [title, setTitle] = useState(() => (only ? `${only} — ${target}` : `Thống kê ${target}`));
  const [picked, setPicked] = useState<Set<string> | null>(null);
  // Khi bảng có rồi mới biết tên agg: chọn sẵn `only` (nếu có) hoặc tất cả.
  const sel = useMemo(
    () => picked ?? new Set(tables.filter((t) => !only || t.name === only).map((t) => t.name)),
    [picked, tables, only],
  );
  const [openCols, setOpenCols] = useState<string | null>(null);
  /** Đang mở bảng chọn cột của dòng tổng. */
  const [sumOpen, setSumOpen] = useState(false);

  const updatePrefs = (fn: (p: Prefs) => Prefs) => {
    setPrefs((p) => { const n = fn(p); savePrefs(target, n); return n; });
  };
  const colPref = (agg: string, id: string): ColPref => prefs.cols?.[agg]?.[id] ?? {};
  const setColPref = (agg: string, id: string, patch: ColPref) => updatePrefs((p) => ({
    ...p,
    cols: { ...p.cols, [agg]: { ...p.cols?.[agg], [id]: { ...p.cols?.[agg]?.[id], ...patch } } },
  }));

  /** Chọn độ sâu: giữ mọi nhóm tới cấp `depth`, bỏ các nhóm sâu hơn. */
  const setDepth = (agg: string, depth: number) => updatePrefs((p) => {
    const cur = { ...p.cols?.[agg] };
    for (const c of fullByName.get(agg)?.columns ?? []) {
      if (c.kind === 'key') cur[c.id] = { ...cur[c.id], off: c.level > depth };
    }
    return { ...p, cols: { ...p.cols, [agg]: cur } };
  });

  // ── Nối bảng ──
  const joins = useMemo(() => prefs.joins ?? [], [prefs.joins]);
  const setJoins = (next: AggJoin[]) => updatePrefs((p) => ({ ...p, joins: next }));
  /** Cột nhóm của các agg đang chọn — chỗ để chọn "khoá" của phép nối. */
  const keyOptions = useMemo<AggKeyOption[]>(() => fullTables
    .filter((t) => sel.has(t.name))
    .flatMap((t) => t.columns.filter((c) => c.kind === 'key')
      .map((c) => ({ agg: t.name, col: c.id, label: fullTables.length > 1 ? `Σ ${t.name} › ${c.header}` : c.header }))), [fullTables, sel]);
  /** Agg mà phép nối thuộc về — nối chuỗi thì lần về phép nối gốc. */
  const aggOf = (j: AggJoin) => joinRoot(j, joins)?.agg ?? j.agg;
  const shownJoins = useMemo(() => joins.filter((j) => sel.has(joinRoot(j, joins)?.agg ?? j.agg)), [joins, sel]);
  // Truyền CẢ danh sách (nối chuỗi cần thấy phép nối cha); applyAggJoins tự bỏ qua phép nối khai dở.
  const liveJoins = useMemo(() => (shownJoins.some((j) => !aggJoinProblem(j, joins)) ? shownJoins : []), [shownJoins, joins]);
  const joinCache = useRef<AggJoinCache>(new Map());
  /** Kết quả nối của ĐÚNG `tables` + `liveJoins` hiện tại (`base` / `of` để nhận ra kết quả đã cũ). */
  const [joined, setJoined] = useState<(AggJoinResult & { base: AggTable[]; of: AggJoin[] }) | null>(null);
  const [joinNote, setJoinNote] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  useEffect(() => {
    setJoinError(null);
    if (!liveJoins.length) { setJoined(null); return; }
    let alive = true;
    // Chờ người dùng ngừng gõ rồi mới hỏi database.
    const timer = setTimeout(() => {
      applyAggJoins(tables, liveJoins, joinCache.current, { onProgress: (m) => { if (alive) setJoinNote(m); } })
        .then((r) => { if (alive) setJoined({ ...r, base: tables, of: liveJoins }); })
        .catch((e) => { if (alive) { setJoined(null); setJoinError((e as Error).message); } })
        .finally(() => { if (alive) setJoinNote(null); });
    }, 500);
    return () => { alive = false; clearTimeout(timer); };
  }, [tables, liveJoins]);
  const joinReady = !liveJoins.length || (joined?.base === tables && joined.of === liveJoins);
  const joinBusy = liveJoins.length > 0 && !joinReady && !joinError;
  // Đang tra lại (vd. vừa sửa tên cột) thì vẫn hiện kết quả nối trước đó của cùng bảng — khỏi nháy mất cột; nút Xuất
  // chỉ mở khi `joinReady`.
  const outTables = joined && liveJoins.length && joined.base === tables ? joined.tables : tables;
  /** Phép nối khai dở (của agg đang chọn) — chặn xuất để file không thiếu cột mà người dùng không biết. */
  const joinPending = shownJoins.find((j) => aggJoinProblem(j, joins));
  const joinSkipped = liveJoins.find((j) => joined?.skipped[j.id]);

  /** Cột đang mở khung "đổi sang thời gian": `agg\u0000colId`. */
  const [timeOpen, setTimeOpen] = useState<string | null>(null);
  /** Cột đang mở khung "hàm": `agg\u0000colId`. */
  const [fnOpen, setFnOpen] = useState<string | null>(null);
  const headerOf = (agg: string, c: AggColumn) => prefs.cols?.[agg]?.[c.id]?.header?.trim() || c.header;
  /** Bảng sau nối + đổi thời gian — đầu vào của các hàm. */
  const timedRaw = useMemo(() => outTables
    .filter((t) => sel.has(t.name))
    .map((t) => applyTimeCols(t, Object.fromEntries(Object.entries(prefs.cols?.[t.name] ?? {}).map(([id, p]) => [id, p.time])))),
  [outTables, sel, prefs.cols]);
  /** + các cột tính toán (ô còn trống — hàm của chúng chạy cùng lượt với hàm của các cột khác). */
  const timed = useMemo(() => timedRaw.map((t) => {
    const cp = prefs.cols?.[t.name] ?? {};
    return addCalcCols(t, prefs.calcs?.[t.name] ?? [],
      Object.fromEntries(t.columns.map((c) => [c.id, cp[c.id]?.header?.trim() || c.header])),
      Object.fromEntries(Object.entries(cp).map(([id, p]) => [id, p.fn?.code])));
  }), [timedRaw, prefs.cols, prefs.calcs]);
  const hasFn = useMemo(() => timed.some((t) => t.columns.some((c) => { const p = prefs.cols?.[t.name]?.[c.id]; return !p?.off && !!p?.fn?.code.trim(); })), [timed, prefs.cols]);
  /** Kết quả chạy hàm của ĐÚNG `timed` hiện tại (`base` để nhận ra kết quả đã cũ). */
  const [fnRes, setFnRes] = useState<{ base: AggTable[]; tables: AggTable[] } | null>(null);
  const [fnError, setFnError] = useState<string | null>(null);
  useEffect(() => {
    setFnError(null);
    if (!hasFn) { setFnRes(null); return; }
    let alive = true;
    // Chờ ngừng gõ rồi mới chạy (hàm chạy trong Web Worker, có hạn giờ — vòng lặp vô hạn không treo app).
    const timer = setTimeout(() => {
      Promise.all(timed.map((t) => applyFnCols(
        t,
        Object.fromEntries(t.columns.map((c) => [c.id, prefs.cols?.[t.name]?.[c.id]?.header?.trim() || c.header])),
        // Cột tính toán không có giá trị gốc → hàm của nó luôn chạy (kể cả "ô trống").
        Object.fromEntries(t.columns.map((c) => { const p = prefs.cols?.[t.name]?.[c.id]; return [c.id, p?.off || !p?.fn ? undefined : c.kind === 'calc' ? { ...p.fn, onEmpty: true } : p.fn]; })),
        (job) => runCellFns(job),
      )))
        .then((tables) => { if (alive) setFnRes({ base: timed, tables }); })
        .catch((e) => { if (alive) setFnError((e as Error).message); });
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timed, hasFn]);
  const fnReady = !hasFn || fnRes?.base === timed;
  // Đang chạy lại (vừa gõ thêm) thì vẫn hiện kết quả trước đó nếu cùng bộ bảng — khỏi nháy; nút Xuất chờ `fnReady`.
  const finalTables = hasFn && fnRes && fnRes.tables.length === timed.length && fnRes.tables.every((t, i) => t.name === timed[i].name && t.rows.length === timed[i].rows.length)
    ? (fnReady ? fnRes.tables : fnRes.tables.map((t, i) => ({ ...timed[i], rows: t.rows })))
    : timed;

  const blocks = useMemo<AggExportBlock[]>(() => finalTables
    .map((t) => {
      const shown = t.columns.filter((c) => !(prefs.cols?.[t.name]?.[c.id]?.off));
      return {
        table: t,
        columns: shown.map((c) => ({ id: c.id, header: prefs.cols?.[t.name]?.[c.id]?.header?.trim() || c.header })),
        totals: prefs.sum ? aggTotals(t, shown.filter((c) => sumWanted(c, prefs.cols?.[t.name]?.[c.id])).map((c) => c.id)) : undefined,
      };
    }), [finalTables, prefs]);

  const totalRows = blocks.reduce((n, b) => n + b.table.rows.length, 0);
  const emptyBlock = blocks.find((b) => b.columns.length === 0);
  const canExport = !busy && !loading && blocks.length > 0 && !emptyBlock && !!title.trim()
    && joinReady && !joinError && !joinPending && !joinSkipped && fnReady && !fnError;

  const togglePick = (name: string) => {
    const next = new Set(sel);
    if (next.has(name)) next.delete(name); else next.add(name);
    setPicked(next);
  };

  const doExport = async () => {
    setError(null);
    // Hỏi nơi lưu trước, ngay trong cú bấm (xem lib/saveFile); Huỷ ở hộp lưu = không xuất.
    const save = await pickSaveTarget(reportFilename(title));
    if (!save) return;
    setBusy(true);
    try {
      const blob = await buildAggsXlsx({ title: title.trim(), target, merge }, blocks);
      await save.write(blob);
      onDone(totalRows, save.picked ? save.name : `${save.name} (thư mục Downloads)`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}
        style={{ width: 'min(900px, 96vw)', maxHeight: '92vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="status-line">
          <h3 style={{ margin: 0, flex: 1 }}>Σ Xuất aggregations — {target}</h3>
          <button className="ghost sm" onClick={onClose} disabled={busy}>✕</button>
        </div>

        {loading && <p className="xhint"><span className="spinner" aria-hidden /> Kết quả aggs đang hiển thị bị cắt bớt — đang lấy bản đầy đủ…</p>}

        {!loading && aggs && (
          <>
            <label className="mongo-field">
              <span>Tiêu đề (dòng đầu sheet + tên file)</span>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
            </label>

            <div className="mongo-field">
              <span>Aggregation cần xuất — tất cả nằm chung một sheet, mỗi agg một khối</span>
              <div className="xrow">
                {tables.map((t) => (
                  <label key={t.name} className="xchk aggx-pick">
                    <input type="checkbox" checked={sel.has(t.name)} disabled={busy} onChange={() => togglePick(t.name)} />
                    Σ {t.name} <span className="badge">{fmtCount(t.rows.length)} dòng</span>
                  </label>
                ))}
              </div>
            </div>

            {connectionId && (() => {
              // Cột của các agg đang chọn, theo đúng bảng sẽ ra file (đã nối, đã có cột tính toán).
              const aiTables = finalTables.map((t) => ({
                name: t.name, rows: t.rows.length,
                columns: t.columns.map((c) => ({ agg: t.name, id: c.id, header: headerOf(t.name, c), kind: c.kind, level: c.level, numeric: aggColumnSum(t, c) !== null })),
              }));
              return (
                <AiQueryButton<AiAggsSuggestion>
                  stack="es"
                  connId={connectionId}
                  target={`xuất aggregations · ${target}`}
                  title={`Xuất aggregations · ${target}`}
                  screen="Elasticsearch › Xuất aggregations — gợi ý cấu hình"
                  placeholder="Mô tả cách trình bày — vd: đổi cột tháng sang MM/yyyy, đặt tên cột tiếng Việt, thêm cột trung bình = tổng cước / số cuộc, thêm dòng tổng"
                  examples={['Đặt tên cột tiếng Việt dễ đọc và thêm dòng tổng', 'Đổi cột thời gian sang MM/yyyy giờ Việt Nam', 'Thêm cột tính toán: tỉ lệ phần trăm của hai cột số']}
                  texts={{
                    off: 'Chỉ gửi tên agg, tên cột và loại cột — không gửi số liệu.',
                    on: 'Đang gửi: tên agg, tên cột, loại cột và 3 dòng đầu của mỗi bảng.',
                    title: 'TẮT (mặc định): chỉ gửi cho trợ lý TÊN AGG, TÊN CỘT và LOẠI CỘT.\nBẬT: gửi thêm 3 dòng đầu của mỗi bảng (số liệu thật) để trợ lý biết cột chứa gì.',
                  }}
                  after="Cấu hình được áp vào hộp xuất — bạn xem bản xem trước rồi bấm Xuất."
                  applyLabel="Dùng cấu hình này"
                  wording={{
                    button: '✨ Gợi ý cấu hình', heading: 'Gợi ý cấu hình xuất', noun: 'cấu hình xuất', resultKeys: ['columns', 'calcs', 'title', 'merge', 'sumRow'],
                    intro: 'Mô tả cách trình bày, trợ lý đổi tên cột, đổi thời gian, viết hàm, thêm cột tính toán, bật dòng tổng. Hỏi tiếp để sửa. Trợ lý không khai nối bảng.',
                  }}
                  buildQuestion={async (ask, samples) => buildAggsQuestion(ask, {
                    target, tables: aiTables, current: { title, merge, sumRow: !!prefs.sum },
                    samples: samples ? finalTables.map((t) => `${t.name}:\n${t.rows.slice(0, 3).map((r) => t.columns.map((c) => `${headerOf(t.name, c)}=${String(r.cells[c.id] ?? '').slice(0, 40)}`).join(' | ')).join('\n')}`).join('\n\n') : '',
                  })}
                  parse={(o) => { const sug = parseAggsSuggestion(o, { tables: aiTables }); return { code: describeAggsSuggestion(sug, { tables: aiTables }), note: sug.note, payload: sug }; }}
                  apply={(sug) => {
                    const prevPrefs = prefs; const prevTitle = title;
                    updatePrefs((p) => {
                      const cols: Record<string, Record<string, ColPref>> = { ...p.cols };
                      const calcs: Record<string, AggCalc[]> = { ...p.calcs };
                      for (const c of sug.cols) {
                        const cur: ColPref = { ...cols[c.agg]?.[c.id] };
                        if (c.header !== undefined) cur.header = c.header;
                        if (c.off !== undefined) cur.off = c.off;
                        if (c.time !== undefined) cur.time = c.time ?? undefined;
                        if (c.fn !== undefined) cur.fn = c.fn === null ? undefined : { code: c.fn, onEmpty: cur.fn?.onEmpty };
                        if (c.sum !== undefined) cur.sum = c.sum;
                        cols[c.agg] = { ...cols[c.agg], [c.id]: cur };
                      }
                      for (const c of sug.calcs) {
                        const id = Math.random().toString(36).slice(2, 8);
                        calcs[c.agg] = [...(calcs[c.agg] ?? []), { id, after: c.after }];
                        cols[c.agg] = { ...cols[c.agg], [calcColId(id)]: { header: c.header, fn: { code: c.fn, onEmpty: true } } };
                      }
                      return { ...p, cols, calcs, ...(sug.merge !== undefined ? { merge: sug.merge } : {}), ...(sug.sumRow !== undefined ? { sum: sug.sumRow } : {}) };
                    });
                    if (sug.title) setTitle(sug.title);
                    return {
                      what: 'cấu hình vào hộp xuất', state: 'chưa xuất',
                      undo: () => { updatePrefs(() => prevPrefs); setTitle(prevTitle); },
                    };
                  }}
                />
              );
            })()}

            <div className="mongo-field">
              <span>Trình bày</span>
              <div className="aggx-seg" role="radiogroup">
                <button type="button" className={merge ? 'on' : ''} role="radio" aria-checked={merge}
                  onClick={() => updatePrefs((p) => ({ ...p, merge: true }))}>
                  <strong>Gộp ô theo nhóm cha</strong><small>dễ đọc, như bảng phân cấp</small>
                </button>
                <button type="button" className={!merge ? 'on' : ''} role="radio" aria-checked={!merge}
                  onClick={() => updatePrefs((p) => ({ ...p, merge: false }))}>
                  <strong>Lặp giá trị mỗi dòng</strong><small>tiện lọc, sort, pivot</small>
                </button>
              </div>
            </div>

            <label className="xchk" title={'Thêm MỘT dòng ở cuối mỗi bảng, cộng các cột dạng số: in đậm, chữ đỏ, nền xám.\n'
              + 'Chọn cột cần cộng bằng nút Σ ở từng cột (mục "Cột"). Cột không phải số thì tự bỏ qua.\n'
              + 'Cột của nhóm cha (giá trị lặp lại trên các dòng con) chỉ được cộng một lần cho mỗi nhóm.'}>
              <input type="checkbox" checked={!!prefs.sum} disabled={busy}
                onChange={(e) => updatePrefs((p) => ({ ...p, sum: e.target.checked }))} />
              <b>Σ Thêm dòng tổng ở cuối bảng</b>
              <span className="xhint">— cộng các cột dạng số, in đậm · đỏ · nền xám</span>
            </label>
            {prefs.sum && (
              <div className="xsum">
                <button type="button" className="chip-btn xfold" aria-expanded={sumOpen} onClick={() => setSumOpen((v) => !v)}
                  title="Mặc định cộng mọi cột dạng số (trừ cột nhóm). Mở ra để chọn đúng những cột muốn cộng.">
                  {sumOpen ? '▾' : '▸'} Chọn cột cộng
                  <span className="xhint"> — đang cộng {blocks.reduce((n, b) => n + Object.keys(b.totals ?? {}).length, 0)} cột{sumOpen ? '' : ' (mặc định: mọi cột dạng số)'}</span>
                </button>
                {sumOpen && blocks.map(({ table, columns: shown }) => (
                  <div key={table.name} className="xsum-row">
                    {blocks.length > 1 && <span className="xsum-name">Σ {table.name}</span>}
                    {shown.map((sc) => {
                      const fc = table.columns.find((tc) => tc.id === sc.id);
                      if (!fc) return null;
                      const numeric = aggColumnSum(table, fc) !== null;
                      const on = numeric && sumWanted(fc, colPref(table.name, fc.id));
                      return (
                        <button key={sc.id} type="button" className={`chip-btn${on ? ' on' : ''}`} disabled={busy || !numeric} aria-pressed={on}
                          title={!numeric ? 'Không phải cột dạng số — không cộng được' : on ? 'Đang cộng — bấm để bỏ' : 'Bấm để cộng cột này'}
                          onClick={() => setColPref(table.name, fc.id, { sum: !on })}>
                          {on ? '✓ ' : ''}{sc.header}
                        </button>
                      );
                    })}
                    <button type="button" className="ghost sm" disabled={busy} title="Về mặc định: mọi cột dạng số, trừ cột nhóm"
                      onClick={() => updatePrefs((pp) => ({ ...pp, cols: { ...pp.cols, [table.name]: Object.fromEntries(Object.entries(pp.cols?.[table.name] ?? {}).map(([id, cp]) => { const { sum: _s, ...rest } = cp; return [id, rest]; })) } }))}>
                      ↺ mặc định
                    </button>
                  </div>
                ))}
              </div>
            )}

            <AggJoinEditor joins={shownJoins} keyOptions={keyOptions} disabled={busy}
              setJoins={(next) => setJoins([...joins.filter((j) => !sel.has(aggOf(j))), ...next])}
              stats={joinReady ? joined?.stats ?? {} : {}} skipped={joinReady ? joined?.skipped ?? {} : {}}
              busy={joinBusy} note={joinNote} error={joinError} />

            {blocks.map(({ table, columns }) => {
              const isOpen = openCols === table.name;
              const full = fullByName.get(table.name) ?? table;
              const keyCols = full.columns.filter((c) => c.kind === 'key');
              const keyLevels = [...new Set(keyCols.map((c) => c.level))].sort((a, b) => a - b);
              const depth = Math.max(0, ...table.columns.filter((c) => c.kind === 'key').map((c) => c.level));
              /** Nhóm đang bị bỏ (không đi sâu) — cột nằm dưới chúng không có trong file. */
              const cut = keyCols.filter((c) => colPref(table.name, c.id).off).map((c) => bucketIdOf(c.id));
              return (
                <div key={table.name} className="aggx-block">
                  <div className="aggx-block-head">
                    <strong>Σ {table.name}</strong>
                    <span className="badge">{columns.length}/{table.columns.length} cột · {fmtCount(table.rows.length)} dòng</span>
                    <span style={{ flex: 1 }} />
                    <button className="ghost sm" onClick={() => setOpenCols(isOpen ? null : table.name)}>
                      {isOpen ? '▾' : '▸'} Cột: chọn · đổi tên · 🕒 thời gian · ƒ hàm
                    </button>
                  </div>

                  {keyLevels.length > 1 && (
                    <div className="aggx-depth">
                      <span className="aggx-depth-label" title="Đi sâu tới agg con nào. Cấp bị bỏ thì các dòng thu về nhóm cha (doc_count và chỉ số của nhóm cha vẫn giữ).">
                        Lấy sâu tới
                      </span>
                      <div className="aggx-steps" role="radiogroup" aria-label={`Độ sâu của ${table.name}`}>
                        {keyLevels.map((lv, i) => {
                          const names = keyCols.filter((c) => c.level === lv).map((c) => c.header.split(' › ').pop());
                          return (
                            <button key={lv} type="button" role="radio" aria-checked={depth === lv} disabled={busy}
                              className={lv <= depth ? (lv === depth ? 'on last' : 'on') : ''}
                              title={lv === depth
                                ? `Đang lấy tới cấp ${i + 1}`
                                : lv < depth
                                  ? `Chỉ lấy tới cấp ${i + 1} — các cấp sâu hơn bỏ đi, dòng thu về nhóm này`
                                  : `Đi sâu tới cấp ${i + 1} — mỗi nhóm con một dòng, ô của nhóm cha gộp lại`}
                              onClick={() => setDepth(table.name, lv)}>
                              <i>{i + 1}</i>{names.join(' + ')}
                            </button>
                          );
                        })}
                      </div>
                      <span className="xhint">
                        {depth < keyLevels[keyLevels.length - 1]
                          ? 'cấp sâu hơn đã bỏ — dòng thu về nhóm cha'
                          : merge ? 'ô của nhóm cha gộp theo nhóm con' : 'giá trị nhóm cha lặp lại mỗi dòng'}
                      </span>
                    </div>
                  )}

                  {isOpen && (() => {
                    const addCalcBtn = (
                        <button className="ghost sm" disabled={busy}
                          title={'Chèn một cột MỚI tính từ các cột khác bằng một hàm, vd. Thành tiền = [Đơn giá] * [Số lượng].\nĐặt tên cột, chọn vị trí, viết hàm ở khung ƒ.'}
                          onClick={() => {
                            const id = Math.random().toString(36).slice(2, 8);
                            const last = table.columns[table.columns.length - 1]?.id;
                            updatePrefs((pp) => ({ ...pp, calcs: { ...pp.calcs, [table.name]: [...(pp.calcs?.[table.name] ?? []), { id, after: last }] } }));
                            setFnOpen(`${table.name}\u0000${calcColId(id)}`);
                          }}>
                          ＋ Thêm cột tính toán
                        </button>
                    );
                    return (
                    <div className="aggx-cols">
                      {/* Cũng có ở đầu danh sách: thêm cột tiếp theo không phải cuộn xuống cuối. */}
                      <div className="xrow">{addCalcBtn}</div>
                      {full.columns.flatMap((c) => {
                        // Cột nối đứng ngay sau cột khoá của nó, như trong file.
                        if (c.kind !== 'key') return [c];
                        const at = table.columns.findIndex((tc) => tc.id === c.id);
                        const extra: AggColumn[] = [];
                        for (let k = at + 1; at >= 0 && k < table.columns.length && table.columns[k].kind === 'join'; k++) extra.push(table.columns[k]);
                        return [c, ...extra];
                      }).reduce<AggColumn[]>((list, c, _i, src) => {
                        // Lượt đầu: chép danh sách gốc; cột tính toán được chèn ở dưới (sau cột đứng ngay trước nó trong bảng).
                        if (list.length === 0) {
                          list.push(...src);
                          table.columns.forEach((tc, k) => {
                            if (tc.kind !== 'calc') return;
                            const prev = k > 0 ? list.findIndex((x) => x.id === table.columns[k - 1].id) : -1;
                            if (prev >= 0) list.splice(prev + 1, 0, tc); else list.push(tc);
                          });
                        }
                        return list;
                      }, []).map((c) => {
                        const p = colPref(table.name, c.id);
                        const isGroup = c.kind === 'key';
                        // Nằm dưới một nhóm đã bỏ (không tính chính cột nhóm đó — nó là công tắc bật lại).
                        const gone = cut.some((b) => underBucket(c.id, b) && c.id !== `${b}#key`);
                        const header = table.columns.find((tc) => tc.id === c.id)?.header ?? c.header;
                        const tKey = `${table.name}\u0000${c.id}`;
                        const tOpen = timeOpen === tKey;
                        const fOpen = fnOpen === tKey;
                        /** Giá trị GỐC đầu tiên của cột (trước khi đổi) làm ví dụ. */
                        const sample = tOpen ? outTables.find((t) => t.name === table.name)?.rows.map((r) => r.cells[c.id]).find((v) => v !== undefined && v !== null && v !== '') : undefined;
                        return (
                          <div key={c.id} className="aggx-join-field">
                          <div className={`aggx-col${gone ? ' gone' : ''}`} style={{ paddingLeft: 6 + Math.max(0, c.level - 1) * 14 }}>
                            <input type="checkbox" checked={!p.off && !gone} disabled={busy || gone}
                              title={gone
                                ? 'Nhóm cha của cột này đang bị bỏ — tick lại nhóm cha trước'
                                : c.kind === 'join'
                                  ? (p.off ? 'Đưa cột nối vào file' : 'Bỏ cột nối khỏi file (tên cột sửa ở khung Nối bảng hoặc ngay đây)')
                                : isGroup
                                  ? (p.off ? 'Đi sâu vào nhóm này' : 'Không đi sâu vào nhóm này: bỏ cả các cột con, dòng thu về nhóm cha')
                                  : (p.off ? 'Đưa cột vào file' : 'Bỏ cột khỏi file')}
                              onChange={(e) => setColPref(table.name, c.id, { off: !e.target.checked })} />
                            <input className="input" value={p.header ?? header} disabled={busy || p.off || gone}
                              placeholder={header}
                              onChange={(e) => setColPref(table.name, c.id, { header: e.target.value })} />
                            <button className={`chip-btn${p.time ? ' on' : ''}`} disabled={busy || p.off || gone || c.kind === 'calc'} aria-expanded={tOpen}
                              title={p.time ? `Đang đổi sang thời gian: ${p.time.pattern || DEFAULT_TIME_PATTERN} — bấm để sửa` : 'Đổi giá trị cột sang thời gian theo pattern (vd. 1788220800000 → 09/2026)'}
                              onClick={() => {
                                if (!p.time) setColPref(table.name, c.id, { time: { unit: 'auto', pattern: DEFAULT_TIME_PATTERN } });
                                setTimeOpen(tOpen ? null : tKey);
                              }}>🕒</button>
                            <button className={`chip-btn export-fillbtn${p.fn?.code.trim() ? ' on' : ''}`} disabled={busy || p.off || gone} aria-expanded={fOpen}
                              title={p.fn?.code.trim() ? 'Cột đang có hàm — bấm để sửa' : 'Viết hàm (kiểu Java) nhận giá trị đang có của ô và trả giá trị mới, vd. v.toUpperCase() hoặc date(v, "MM/yyyy")'}
                              onClick={() => setFnOpen(fOpen ? null : tKey)}>ƒ</button>
                            {prefs.sum && (() => {
                              const fc = table.columns.find((tc) => tc.id === c.id);
                              const numeric = !!fc && aggColumnSum(table, fc) !== null;
                              const on = numeric && sumWanted(c, p);
                              return (
                                <button className={`chip-btn${on ? ' on' : ''}`} disabled={busy || p.off || gone || !numeric} aria-pressed={on}
                                  title={!numeric ? 'Cột này không phải dạng số — không cộng được, bỏ qua ở dòng tổng'
                                    : on ? 'Đang cộng cột này ở dòng tổng — bấm để bỏ' : 'Cộng cột này ở dòng tổng'}
                                  onClick={() => setColPref(table.name, c.id, { sum: !on })}>Σ</button>
                              );
                            })()}
                            <span className={`aggx-kind ${c.kind}`}>{KIND_LABEL[c.kind]}{c.level > 0 ? ` · cấp ${c.level}` : ''}</span>
                            {c.kind === 'calc' && (() => {
                              const cid = c.id.slice('calc:'.length);
                              const mine = prefs.calcs?.[table.name] ?? [];
                              const setCalcs = (next: AggCalc[]) => updatePrefs((pp) => ({ ...pp, calcs: { ...pp.calcs, [table.name]: next } }));
                              return (
                                <>
                                  <select className="input" style={{ flex: '0 1 170px', minWidth: 0 }} disabled={busy}
                                    title="Vị trí của cột tính toán trong file: đứng ngay sau cột nào"
                                    value={mine.find((x) => x.id === cid)?.after ?? ''}
                                    onChange={(e) => setCalcs(mine.map((x) => (x.id === cid ? { ...x, after: e.target.value || undefined } : x)))}>
                                    <option value="">ở cuối bảng</option>
                                    {table.columns.filter((x) => x.kind !== 'calc').map((x) => <option key={x.id} value={x.id}>sau: {headerOf(table.name, x)}</option>)}
                                  </select>
                                  <button className="chip-btn" disabled={busy} title="Xoá cột tính toán này"
                                    onClick={() => {
                                      setCalcs(mine.filter((x) => x.id !== cid));
                                      updatePrefs((pp) => { const cols = { ...pp.cols?.[table.name] }; delete cols[c.id]; return { ...pp, cols: { ...pp.cols, [table.name]: cols } }; });
                                      if (fOpen) setFnOpen(null);
                                    }}>✕</button>
                                </>
                              );
                            })()}
                          </div>
                          {fOpen && (
                            <ColFnPanel
                              indent={6 + Math.max(0, c.level - 1) * 14 + 24}
                              colName={headerOf(table.name, c)} timed={!!p.time} disabled={busy} calc={c.kind === 'calc'}
                              others={table.columns.filter((x) => x.id !== c.id).map((x) => headerOf(table.name, x))}
                              value={p.fn}
                              onCommit={(fn) => setColPref(table.name, c.id, { fn })}
                              onClose={() => setFnOpen(null)}
                              onRemove={() => { setColPref(table.name, c.id, { fn: undefined }); setFnOpen(null); }} />
                          )}
                          {tOpen && p.time && (
                            <div className="xrow export-time" style={{ paddingLeft: 6 + Math.max(0, c.level - 1) * 14 + 24 }}>
                              <span className="xhint">Giá trị gốc</span>
                              <select className="input" style={{ flex: '0 0 140px' }} value={p.time.unit ?? 'auto'} disabled={busy}
                                title="Tự nhận: đoán theo độ lớn của số (giây / mili giây / micro giây / nano giây); chuỗi ISO cũng nhận."
                                onChange={(e) => setColPref(table.name, c.id, { time: { ...p.time, unit: e.target.value as TimeUnit } })}>
                                {TIME_UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                              </select>
                              <span className="xhint">→ pattern</span>
                              <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                                <SuggestInput className="input mono" value={p.time.pattern ?? ''} options={PATTERN_OPTIONS} showWhenEmpty disabled={busy}
                                  placeholder={DEFAULT_TIME_PATTERN} title={"yyyy yy MM M dd d HH H hh h mm m ss s SSS a — chữ cố định đặt trong 'nháy đơn'"}
                                  onChange={(v) => setColPref(table.name, c.id, { time: { ...p.time, pattern: v } })} />
                              </div>
                              <span className="xhint">múi giờ</span>
                              <div style={{ flex: '0 1 170px', minWidth: 0 }}>
                                <SuggestInput className={`input mono${isValidTimeZone(p.time.tz ?? '') ? '' : ' bad'}`} value={p.time.tz ?? ''} options={TZ_OPTIONS} showWhenEmpty disabled={busy}
                                  placeholder="giờ máy" title="Múi giờ IANA, vd. Asia/Ho_Chi_Minh, UTC. Bỏ trống = múi giờ của máy đang xuất."
                                  onChange={(v) => setColPref(table.name, c.id, { time: { ...p.time, tz: v } })} />
                              </div>
                              <button className="ghost sm" disabled={busy} title="Thôi không đổi — giữ giá trị gốc"
                                onClick={() => { setColPref(table.name, c.id, { time: undefined }); setTimeOpen(null); }}>Bỏ đổi</button>
                              {sample !== undefined && (
                                <span className="xhint" style={{ flexBasis: '100%' }}>
                                  vd. <code>{String(sample)}</code> → <code>{String(timeCell(sample, p.time))}</code>
                                  {timeCell(sample, p.time) === sample ? ' — giá trị này không phải thời gian nên giữ nguyên' : ''}
                                </span>
                              )}
                            </div>
                          )}
                          </div>
                        );
                      })}
                      <div className="xrow" style={{ justifyContent: 'flex-end' }}>
                        {addCalcBtn}
                        <span style={{ flex: 1 }} />
                        <button className="ghost sm" disabled={busy} onClick={() => updatePrefs((p) => ({ ...p, calcs: { ...p.calcs, [table.name]: [] }, cols: { ...p.cols, [table.name]: {} } }))}>
                          ↺ Về mặc định
                        </button>
                      </div>
                    </div>
                    );
                  })()}

                  <Preview table={table} columns={columns} merge={merge} totals={blocks.find((b) => b.table.name === table.name)?.totals} />
                  {table.notes.map((n) => <p key={n} className="xhint">ⓘ {n}</p>)}
                </div>
              );
            })}

            {blocks.length === 0 && <p className="xhint">Chọn ít nhất một aggregation để xuất.</p>}
            {emptyBlock && <span className="xerr">Σ {emptyBlock.table.name}: đã bỏ hết cột — giữ lại ít nhất một cột.</span>}
            {fnError && <span className="xerr">Hàm của cột lỗi — sửa hoặc bỏ hàm rồi mới xuất: {fnError}</span>}
            {(joinPending || joinSkipped) && <span className="xerr">Còn phép nối bảng chưa dùng được — khai cho đủ hoặc xoá nó rồi mới xuất.</span>}
          </>
        )}

        {error && <span className="xerr">{error}</span>}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' }}>
          {!loading && aggs && <span className="xhint" style={{ marginRight: 'auto' }}>{blocks.length} agg · {fmtCount(totalRows)} dòng · 1 sheet</span>}
          <button className="ghost sm" onClick={onClose} disabled={busy}>Huỷ</button>
          <button className="sm" disabled={!canExport} onClick={() => void doExport()}>
            {busy ? <span className="spinner" aria-hidden /> : '⬇'} Xuất .xlsx
          </button>
        </div>
      </div>
    </div>
  );
}

/** Xem trước vài dòng đầu — gộp ô bằng rowSpan y như file Excel sẽ ra. */
function Preview({ table, columns, merge, totals }: { table: AggTable; columns: AggExportBlock['columns']; merge: boolean; totals?: Record<string, number> }) {
  const rows = table.rows.slice(0, PREVIEW_ROWS);
  const info = columns.map((c) => table.columns.find((tc) => tc.id === c.id)!);

  // span[ci][ri]: >1 = ô đầu của vùng gộp, 0 = ô bị gộp (không vẽ), undefined = ô thường.
  const spans = useMemo(() => info.map((c) => {
    const s: number[] = [];
    if (!merge || !c) return s;
    for (const [a, b] of mergeRuns(rows, c.level)) {
      s[a] = b - a + 1;
      for (let i = a + 1; i <= b; i++) s[i] = 0;
    }
    return s;
  }), [info, rows, merge]);

  if (!columns.length) return null;
  return (
    <div className="aggx-preview">
      <table className="es-table aggx-table">
        <thead>
          <tr>{columns.map((c) => <th key={c.id}>{c.header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>
              {columns.map((c, ci) => {
                const span = spans[ci][ri];
                if (span === 0) return null;
                const v = r.cells[c.id];
                return (
                  <td key={c.id} rowSpan={span && span > 1 ? span : undefined}
                    className={span && span > 1 ? 'merged' : undefined}
                    style={{ textAlign: typeof v === 'number' ? 'right' : 'left' }}>
                    {fmtCell(v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {(() => {
          // Dòng tổng như trong file: nhãn gộp các ô đứng trước cột tổng đầu tiên. Tổng là của TOÀN BỘ dòng, không chỉ phần xem trước.
          const first = totals ? columns.findIndex((c) => totals[c.id] !== undefined) : -1;
          if (!totals || first < 0 || !table.rows.length) return null;
          return (
            <tfoot>
              <tr className="aggx-total">
                {first > 0 && <td colSpan={first}>{TOTAL_LABEL}</td>}
                {columns.slice(first).map((c) => <td key={c.id} style={{ textAlign: 'right' }}>{totals[c.id] !== undefined ? fmtCell(totals[c.id]) : ''}</td>)}
              </tr>
            </tfoot>
          );
        })()}
      </table>
      {table.rows.length > PREVIEW_ROWS && (
        <p className="xhint" style={{ padding: '4px 8px' }}>Xem trước {PREVIEW_ROWS}/{fmtCount(table.rows.length)} dòng — file sẽ có đủ.</p>
      )}
      {table.rows.length === 0 && <p className="xhint" style={{ padding: '4px 8px' }}>Không có bucket nào.</p>}
    </div>
  );
}

/** Mẫu hàm bấm-là-chèn: [nhãn, mã, giải thích]. Viết đúng cú pháp Java để chép sang chỗ khác vẫn đúng. */
const FN_CHIPS: Array<[string, string, string]> = [
  ['Math.ceil', 'Math.ceil(num(v))', 'làm tròn lên — 2.1 → 3'],
  ['Math.floor', 'Math.floor(num(v))', 'làm tròn xuống — 2.9 → 2'],
  ['Math.round', 'Math.round(num(v))', 'làm tròn gần nhất — 2.5 → 3'],
  ['String.format', 'String.format("%.2f", num(v))', 'giữ 2 số lẻ — 3.14159 → 3.14'],
  ['Math.floorDiv', 'Math.floorDiv(num(v), 60)', 'chia lấy phần nguyên — 125 giây → 2 phút'],
  ['Math.abs', 'Math.abs(num(v))', 'trị tuyệt đối — -5 → 5'],
  ['Integer.parseInt', 'Integer.parseInt(str(v))', 'chuỗi → số nguyên'],
  ['equals', '"true".equals(str(v)) ? "Đang hoạt động" : "Ngừng hoạt động"', 'so sánh rồi đổi giá trị'],
  ['if … return', 'if (num(v) > 1000) return "Cao";\nreturn "Thấp";', 'phân loại theo ngưỡng'],
  ['toUpperCase', 'str(v).toUpperCase()', 'abc → ABC'],
  ['substring', 'str(v).substring(0, 10)', 'lấy 10 ký tự đầu'],
  ['date', 'date(v, "dd/MM/yyyy", "Asia/Ho_Chi_Minh")', 'epoch → ngày (hàm riêng của app)'],
  ['money', 'money(v)', '1234567.5 → 1.234.567,5 (hàm riêng của app)'],
];

/**
 * Khung viết hàm của MỘT cột. Giữ chữ đang gõ ở state RIÊNG và chỉ báo lên hộp thoại sau khi ngừng gõ: báo lên từng
 * phím thì cả hộp thoại (bảng xem trước vài trăm ô, mọi khung nối) vẽ lại mỗi ký tự — ô soạn giật thấy rõ.
 */
function ColFnPanel({ indent, colName, timed, others, value, disabled, calc, onCommit, onRemove, onClose }: {
  indent: number;
  colName: string;
  /** Cột đang bật 🕒 — `v` là chuỗi thời gian đã đổi. */
  timed: boolean;
  /** Tên các cột khác (cho gợi ý [Tên cột]). */
  others: string[];
  value?: AggColFn;
  disabled?: boolean;
  /** Cột TÍNH TOÁN: không có giá trị gốc (`v` rỗng) — hàm viết bằng [Tên cột] của các cột khác. */
  calc?: boolean;
  onCommit: (fn: AggColFn | undefined) => void;
  onRemove: () => void;
  /** Thu gọn khung hàm (hàm vẫn giữ — chữ đang gõ được ghi lại lúc đóng). */
  onClose: () => void;
}) {
  const [code, setCode] = useState(value?.code ?? '');
  const [onEmpty, setOnEmpty] = useState(!!value?.onEmpty);
  const edRef = useRef<CellFnEditorHandle>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ code, onEmpty, onCommit });
  latest.current = { code, onEmpty, onCommit };
  const flush = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const { code: c, onEmpty: e, onCommit: commit } = latest.current;
    commit(c.trim() ? { code: c, onEmpty: e } : undefined);
  };
  const schedule = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  };
  // Đóng khung lúc còn chữ chưa báo lên → báo nốt, không mất.
  useEffect(() => () => { if (timer.current) flush(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const othersKey = others.join('\u0000');
  const meta = useMemo(() => ({ fields: [], joins: [], hasV: true, columns: others.map((name) => ({ name })) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [othersKey]);

  return (
    <div className="aggx-fn" style={{ marginLeft: indent }}>
      <div className="xrow">
        <span className="xhint" style={{ flex: 1, minWidth: 0 }}>
          {calc
            ? <>Cột tính toán <b>{colName}</b> — viết hàm từ các cột khác bằng <code>[Tên cột]</code>, vd. <code>[Đơn giá] * [Số lượng]</code>. Gõ <code>[</code> để chọn cột.</>
            : <>Hàm cho cột <b>{colName}</b> — <code>v</code> là giá trị đang có của ô{timed ? ' (đã đổi sang thời gian)' : ''}; trả về giá trị mới.</>}{' '}
          Gõ vài chữ để có gợi ý hàm Java: <code>ceil</code>, <code>parseInt</code>, <code>format</code>, <code>Math.</code>, <code>v.</code>, <code>[</code>…
        </span>
        <button className="chip-btn" onClick={onClose} title="Thu gọn khung hàm — hàm vẫn giữ nguyên; bấm ƒ ở cột để mở lại">▲ Thu gọn</button>
        <HelpTip label="?" title="Viết hàm cho cột — cách dùng" width={600}>
          <p>Hàm viết <b>kiểu Java</b>, chạy cho <b>từng ô</b> của cột này và ghi kết quả ra file thay cho giá trị cũ.</p>
          <table className="qv-syntax"><tbody>
            <tr><td><code>v</code></td><td>Giá trị <b>đang có</b> của ô — sau nối bảng, sau ⇄ đổi giá trị, sau 🕒 đổi thời gian.</td></tr>
            <tr><td><code>[Tên cột]</code></td><td>Ô cùng dòng của cột khác, theo tên cột trong file. Gõ <code>[</code> để chọn. Cột đứng trước có hàm thì thấy kết quả của hàm đó.</td></tr>
            <tr><td>Kết quả</td><td>Viết <b>một biểu thức</b> (<code>v.toUpperCase()</code>) hoặc <b>thân hàm có <code>return</code></b> (nhiều dòng, có <code>if</code>, biến tạm).</td></tr>
          </tbody></table>
          <p><b>Làm tròn số</b> (Math của Java)</p>
          <ul className="qv-notes">
            <li>Lên: <code>Math.ceil(num(v))</code> — 2.1 → 3 · Xuống: <code>Math.floor(num(v))</code> — 2.9 → 2 · Gần nhất: <code>Math.round(num(v))</code></li>
            <li>Giữ 2 số lẻ: <code>Math.round(num(v) * 100.0) / 100.0</code> · Giây → phút, tròn lên: <code>Math.ceil(num(v) / 60.0)</code></li>
          </ul>
          <p><b>Ví dụ khác</b></p>
          <ul className="qv-notes">
            <li>Epoch → tháng: <code>date(v, "MM/yyyy", "Asia/Ho_Chi_Minh")</code></li>
            <li>Phân loại: <code>{'if (num(v) > 1000) return "Cao"; return "Thấp";'}</code></li>
            <li>Trạng thái: <code>{'"true".equals(str(v)) ? "Đang hoạt động" : "Ngừng hoạt động"'}</code></li>
            <li>Ghép hai cột: <code>{'str(v) + " (" + [Số lượng] + ")"'}</code></li>
          </ul>
          <p><b>Hàm có sẵn</b>: <code>num(v)</code> (về số, bỏ dấu phẩy) · <code>str(v)</code> (null → "") · <code>date(v, pattern, múi_giờ)</code> ·
            {' '}<code>money(v)</code> (1.234.567,5) · <code>pad(v, 6)</code> (000042) · <code>empty(v)</code> · <code>Math.ceil / floor / round / abs / max / min</code> ·
            {' '}<code>StringUtils.isBlank(v)</code> · phương thức chuỗi của Java: <code>substring</code>, <code>contains</code>, <code>replace</code>, <code>trim</code>, <code>equals</code>…</p>
          <ul className="qv-notes">
            <li><b>Gợi ý tự điền</b> (tên và chữ ký gốc của Java): gõ tên hàm (<code>ceil</code>, <code>parseInt</code>, <code>format</code>…), tên lớp + chấm (<code>Math.</code>, <code>String.</code>, <code>Integer.</code>, <code>Long.</code>, <code>Double.</code>, <code>Boolean.</code>, <code>Objects.</code>, <code>StringUtils.</code>), hoặc <code>str(v).</code> để ra phương thức của String; Enter / Tab để nhận, Ctrl+Space để mở danh sách.</li>
            <li><b>Ô trống</b> mặc định giữ nguyên, hàm không chạy — tick “Chạy cả với ô trống” nếu muốn xử lý cả chúng.</li>
            <li>Kết quả hiện ở <b>bảng xem trước</b> bên dưới sau khi ngừng gõ. Hàm lỗi thì báo tên cột + dòng và chưa cho Xuất.</li>
            <li>Chỉ cần đổi epoch sang ngày giờ thì nút <b>🕒</b> nhanh hơn; đổi cố định vài giá trị của cột nối thì dùng <b>⇄</b>.</li>
          </ul>
        </HelpTip>
      </div>
      <div className="export-fill-samples">
        {(calc
          ? [
            ...(others.length >= 2 ? [
              ['A * B', `[${others[others.length - 2]}] * [${others[others.length - 1]}]`, 'nhân hai cột (vd. đơn giá × số lượng)'],
              ['A + B', `[${others[others.length - 2]}] + [${others[others.length - 1]}]`, 'cộng hai cột'],
              ['A / B', `[${others[others.length - 1]}] == 0 ? null : [${others[others.length - 2]}] / [${others[others.length - 1]}]`, 'chia hai cột, tránh chia cho 0'],
              ['Math.round', `Math.round([${others[others.length - 2]}] * [${others[others.length - 1]}])`, 'nhân rồi làm tròn'],
              ['%', `String.format("%.1f%%", [${others[others.length - 2]}] * 100.0 / [${others[others.length - 1]}])`, 'tỉ lệ phần trăm (ra chữ, không cộng tổng được)'],
            ] as Array<[string, string, string]> : []),
          ]
          : FN_CHIPS).map(([label, snippet, hint]) => (
          <button key={label} className="chip-btn" disabled={disabled} title={`${snippet}\n${hint}`}
            onClick={() => {
              // Ô đang trống thì điền nguyên mẫu; đã có chữ thì chèn vào chỗ con trỏ.
              if (code.trim()) edRef.current?.insert(snippet);
              else { setCode(snippet); latest.current.code = snippet; schedule(); edRef.current?.focus(); }
            }}>{label}</button>
        ))}
      </div>
      <CellFnEditor ref={edRef} value={code} disabled={disabled} meta={meta}
        onChange={(next) => { setCode(next); schedule(); }}
        placeholder={'vd.  Math.ceil(num(v) / 60.0)\nhoặc:  if (num(v) > 1000) return "Cao";\n       return "Thấp";\n\nBấm một mẫu ở trên, hoặc gõ vài chữ để có gợi ý'} />
      <div className="xrow">
        <label className="xchk" style={calc ? { display: 'none' } : undefined} title="Mặc định ô trống được giữ nguyên, hàm không chạy. Bật khi hàm cần xử lý cả ô trống (vd. ghi “-”).">
          <input type="checkbox" checked={onEmpty} disabled={disabled || !code.trim()}
            onChange={(e) => { setOnEmpty(e.target.checked); latest.current.onEmpty = e.target.checked; flush(); }} />
          Chạy cả với ô trống
        </label>
        <span style={{ flex: 1 }} />
        <button className="ghost sm" disabled={disabled || !code.trim()}
          onClick={() => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } onRemove(); }}>Bỏ hàm</button>
        <button className="chip-btn on" onClick={onClose} title="Xong — thu gọn khung hàm, hàm vẫn giữ nguyên">✓ Xong, thu gọn</button>
      </div>
    </div>
  );
}
