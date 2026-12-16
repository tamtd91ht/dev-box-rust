'use client';

// Hộp thoại xuất Excel DÙNG CHUNG (Mongo/ES/PG/Redis/Kafka): đặt tiêu đề, khai cột (tên · field code · định dạng · phân cách ·
// đổi giá trị), lưu/nạp cấu hình theo tên, xác nhận số dòng rồi tải toàn bộ + dựng .xlsx ở trình duyệt (ExcelJS nạp động).
// Từng loại chỉ cung cấp: đếm (countRows) và cách tải hết các dòng (fetchRows) — phân trang tuỳ backend.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { buildReportXlsx, explodeRows, reportFilename, columnInput, MAX_EXPORT_ROWS, NO_COLUMN_PATH, COMPUTED_PATH } from '@/lib/mongoReport';
import { runCellFns } from '@/lib/cellFn';
import { planColumnFns } from '@/lib/colFns';
import { fnRefs, mergeFnRefs } from '@/lib/cellFnCore';
import { pickSaveTarget } from '@/lib/saveFile';
import { loadQueryVars } from '@/lib/esQueryVars';
import { tabQueryVars } from '@/lib/tabVars';
import {
  loadExportConfigs,
  removeExportConfig,
  saveExportConfig,
  type MongoExportConfig,
} from '@/lib/mongoExportConfigs';
import ColumnMapper, { FnOverlayContext, effectivePath, normalizeColumns, fieldExpr, hasDataColumn, initialColumns, prettyHeader, toReportColumns, type ColumnDraft } from './ColumnMapper';
import ConfirmExportModal from './ConfirmExportModal';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import JoinEditor from './JoinEditor';
import { enrichRows, isJoinPath, isStatsJoin, joinProblem, lookupAlias, newJoin, splitJoinPath, withJoinParents, type JoinCheck, type JoinDraft, type JoinKind } from '@/lib/exportJoin';
import { autoMetricHeader, metricFormat, metricPath, newMetric } from '@/lib/exportStats';
import type { StatColumnOps } from './StatsEditor';
import type { ColumnFormat } from '@/lib/mongoReport';
import { collectByPath } from '@/lib/mongoReport';
import { fnAliases } from '@/lib/cellFnCore';
import type { JoinRefInfo } from '@/lib/exportRefs';
import { loadExportDraft, saveExportDraft } from '@/lib/exportDrafts';

export interface ExportDialogProps {
  /** Đích hiển thị: "db.coll" / "index" / "topic"… — cũng là khoá nhóm cấu hình đã lưu. */
  target: string;
  /** Tóm tắt query đang xuất (hiện ở hộp xác nhận). */
  querySummary: string;
  /** Mô tả sắp xếp, vd "created_at ↓". */
  sortSummary?: string;
  /** Gợi ý field code (Tab/Enter để điền). */
  fieldSuggestions: Array<string | SuggestOption>;
  defaultTitle: string;
  /** Đếm số dòng sẽ xuất; null = không đếm được (vẫn cho xuất). */
  countRows: () => Promise<number | null>;
  /**
   * Tải toàn bộ tập kết quả, tối đa `max` dòng. `paths` là các field cấp 1 cột đang dùng (để backend chỉ lấy phần cần).
   * `capped` = còn dữ liệu bị bỏ lại do chạm trần.
   */
  fetchRows: (ctx: { paths: string[]; max: number; onProgress: (loaded: number) => void }) => Promise<{ rows: Record<string, unknown>[]; capped: boolean }>;
  placeholder?: string;
  /** Hiện tuỳ chọn "tách field list thành nhiều dòng" (ES, Mongo bật). */
  allowExplode?: boolean;
  /** Hiện phần "nối cột từ bảng/index khác" (ES, Mongo, PG bật). */
  allowJoin?: boolean;
  /** Khối riêng của từng loại (vd. ô sort của ES) — đặt ngay trên bảng cột. */
  extra?: React.ReactNode;
  /** true = khối `extra` đang không hợp lệ, chặn nút Xuất. */
  blocked?: boolean;
  /**
   * Query đang xuất, nguyên văn CÒN `{{biến}}` (filter Mongo / body ES) — để phần "lấy thêm cột" đề nghị sẵn các biến
   * mà query dùng. Không truyền = vẫn lấy cột từ biến được, chỉ là phải tự chọn biến và cặp field.
   */
  queryText?: string;
  /** Kết nối của dữ liệu đang xuất — phép nối mở từ nút 🔗 điền sẵn kết nối / db này (thường bảng tra ở cùng chỗ). */
  joinDefaults?: { connectionId: string; kind: JoinKind; db?: string };
  /** Tên biến của chính tab đang xuất (`@tên`) — không cho lấy cột từ chính nó (tự tham chiếu). */
  selfVar?: string;
  /**
   * Khoá bản nháp của tab query đang xuất (lib/exportDrafts `exportDraftKey`). Có thì hộp mở lại đúng tiêu đề / cột /
   * phép nối / tách dòng đã khai lần trước cho cùng tab + `target`, và mỗi lần sửa được ghi lại; đóng tab mới mất.
   * Vắng (màn không có tab, vd. Tìm nhanh) = mở trống như cũ.
   */
  draftKey?: string;
  onClose: () => void;
  onDone: (rows: number, filename: string) => void;
}

const withKeys = (cols: MongoExportConfig['columns']): ColumnDraft[] => cols.map((c, i) => ({ ...c, key: i }));

export default function ExportDialog(props: ExportDialogProps) {
  const { target, querySummary, sortSummary, fieldSuggestions, defaultTitle, countRows, fetchRows, placeholder, allowExplode, allowJoin, extra, blocked, queryText, selfVar, joinDefaults, draftKey, onClose, onDone } = props;

  // Bản nháp của tab + nguồn này (đọc MỘT lần khi mở hộp) — có thì mở lại đúng như lúc đóng.
  const [draft] = useState(() => (draftKey ? loadExportDraft(draftKey, target) : null));
  const [title, setTitle] = useState(() => draft?.title || defaultTitle);
  const [columns, setColumns] = useState<ColumnDraft[]>(() => (draft?.columns.length ? withKeys(draft.columns) : initialColumns()));
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Tách dòng: bật + field list. Chỉ MỘT field — tách nhiều field cùng lúc là nhân chéo, báo cáo rối.
  const [explodeOn, setExplodeOn] = useState(() => draft?.explodeOn ?? false);
  const [explodePath, setExplodePath] = useState(() => draft?.explodePath ?? '');
  const explode = allowExplode && explodeOn ? explodePath.trim() : '';

  // Nối cột: các phép nối + field của bên nối (để gợi ý "~alias.field" ở bảng cột).
  const [joins, setJoins] = useState<JoinDraft[]>(() => draft?.joins ?? []);
  /** Phép nối vừa mở từ nút 🔗 / huy hiệu Σ — khung nối cuộn tới và mở sẵn. */
  const [focusJoin, setFocusJoin] = useState<string | null>(null);

  // Ghi bản nháp (trễ 400ms) mỗi khi đổi tiêu đề / cột / tách dòng / phép nối; đóng hộp giữa chừng thì ghi nốt.
  const draftRef = useRef<Parameters<typeof saveExportDraft>[2] | null>(null);
  useEffect(() => {
    if (!draftKey) return;
    // `key` của cột chỉ là khoá React — không lưu (nạp lại thì đánh số mới).
    draftRef.current = { title, columns: columns.map(({ key: _k, ...c }) => c), explodeOn, explodePath, joins };
    const t = setTimeout(() => { if (draftRef.current) saveExportDraft(draftKey, target, draftRef.current); draftRef.current = null; }, 400);
    return () => clearTimeout(t);
  }, [draftKey, target, title, columns, explodeOn, explodePath, joins]);
  useEffect(() => () => {
    if (draftKey && draftRef.current) saveExportDraft(draftKey, target, draftRef.current);
  }, [draftKey, target]);
  /** Biến truy vấn đã khai + các tab query đang mở (`@tên`) — đọc một lần khi mở hộp thoại (hộp Biến không mở chồng lên được). */
  // Bỏ chính tab đang xuất: lấy cột từ chính nó là tự tham chiếu, chọn vào chỉ để nhận lỗi.
  const [vars] = useState(() => [...loadQueryVars(), ...tabQueryVars()].filter((v) => v.name !== selfVar));
  const [joinFields, setJoinFields] = useState<Record<string, SuggestOption[]>>({});
  const onTargetFields = useCallback((id: string, f: SuggestOption[]) => setJoinFields((m) => (m[id] === f ? m : { ...m, [id]: f })), []);

  // Cấu hình đã lưu: cấu hình của đúng collection này xếp lên trước.
  const [configs, setConfigs] = useState<MongoExportConfig[]>(() =>
    loadExportConfigs().sort((a, b) => Number(b.target === target) - Number(a.target === target)),
  );
  const [cfgName, setCfgName] = useState('');
  const [cfgNote, setCfgNote] = useState<string | null>(null);

  // Cột trống field code nhưng có hàm = cột tính toán (normalizeColumns) — vẫn phải có trong file.
  const validColumns = useMemo(() => normalizeColumns(columns).filter((c) => c.path.trim()), [columns]);
  // Thêm cột "~alias.field" từ khung phép nối: chiếm dòng cột trống đầu tiên nếu có, không thì thêm cuối; không thêm trùng.
  const addJoinColumn = useCallback((path: string) => {
    setColumns((cs) => {
      if (cs.some((c) => c.path.trim() === path)) return cs;
      const header = prettyHeader(path);
      const blank = cs.findIndex((c) => !effectivePath(c));
      if (blank >= 0) return cs.map((c, i) => (i === blank ? { ...c, path, header: c.header || header } : c));
      return [...cs, { key: Math.max(0, ...cs.map((c) => c.key)) + 1, header, path, format: 'auto' }];
    });
  }, []);

  // ── Σ Thống kê từ nguồn khác: mỗi chỉ số là một cột `~alias.$tên` ─────────
  const statOps = useMemo<StatColumnOps>(() => ({
    add: (path: string, header: string, format: ColumnFormat) => setColumns((cs) => {
      if (cs.some((c) => c.path.trim() === path)) return cs;
      const blank = cs.findIndex((c) => !effectivePath(c));
      if (blank >= 0) return cs.map((c, i) => (i === blank ? { ...c, path, header: c.header || header, format } : c));
      return [...cs, { key: Math.max(0, ...cs.map((c) => c.key)) + 1, header, path, format }];
    }),
    remove: (pred: (path: string) => boolean) => setColumns((cs) => {
      const left = cs.filter((c) => !pred(c.path.trim()));
      return left.length ? left : initialColumns();
    }),
    rename: (oldPath: string, newPath: string, oldHeader: string, newHeader: string) => setColumns((cs) => cs.map((c) => {
      const p = c.path.trim();
      if (p === oldPath) return { ...c, path: newPath, header: !c.header || c.header === oldHeader ? newHeader : c.header };
      if (p.startsWith(`${oldPath}.`)) {
        const suf = p.slice(oldPath.length + 1);
        return { ...c, path: `${newPath}.${suf}`, header: c.header === `${oldHeader} – ${suf}` ? `${newHeader} – ${suf}` : c.header };
      }
      return c;
    })),
    renamePrefix: (oldPrefix: string, newPrefix: string) => setColumns((cs) => cs.map((c) => (c.path.trim().startsWith(oldPrefix) ? { ...c, path: newPrefix + c.path.trim().slice(oldPrefix.length) } : c))),
  }), []);
  /** Thêm cột thống kê: một phép nối `stats` mới (kết nối mặc định = kết nối đang xuất) + chỉ số "đếm" + cột của nó. */
  const addStats = useCallback(() => {
    const kind = joinDefaults?.kind ?? 'mongo';
    let alias = 'stats';
    for (let n = 2; joins.some((x) => x.alias === alias); n++) alias = `stats${n}`;
    const m = newMetric([], 'count');
    const j: JoinDraft = {
      ...newJoin(joins), alias, mode: 'stats',
      connectionId: joinDefaults?.connectionId ?? '', kind, db: kind === 'es' ? '' : joinDefaults?.db ?? '',
      object: '', sourceField: '', targetField: '', metrics: [m], timePreset: 'all', timeKind: 'date',
    };
    setJoins((js) => [...js, j]);
    setFocusJoin(j.id);
    statOps.add(metricPath(alias, m), autoMetricHeader(m, j), metricFormat(m.op));
  }, [joins, joinDefaults, statOps]);
  const statAliases = useMemo(() => joins.filter(isStatsJoin).map((j) => j.alias), [joins]);
  const openStats = useCallback((alias: string) => {
    const j = joins.find((x) => x.alias === alias);
    if (j) setFocusJoin(j.id);
  }, [joins]);

  // Field / phép nối mà HÀM của các cột nhắc tới (`row.fileName`, `q1.callId`) — phải tải về dù không cột nào khai.
  const aliases = useMemo(() => joins.map((j) => j.alias), [joins]);
  const fnUse = useMemo(
    () => mergeFnRefs(validColumns.map((c) => (c.fill?.fn?.trim() ? fnRefs(c.fill.fn, aliases) : null))),
    [validColumns, aliases],
  );
  // Phép nối được dùng = có cột trỏ vào "~alias…" hoặc hàm của cột dùng tới; khai mà không dùng thì bỏ qua (không tốn request).
  const usedJoins = useMemo(() => {
    if (!allowJoin) return [];
    const used = new Set(validColumns.map((c) => splitJoinPath(c.path.trim())?.alias).filter((a): a is string => !!a));
    for (const a of Object.keys(fnUse.joins)) used.add(a);
    // Nối chuỗi (A → B → C): dùng cột của C thì B cũng phải chạy, và chạy trước.
    return withJoinParents(joins.filter((j) => used.has(j.alias)), joins);
  }, [allowJoin, joins, validColumns, fnUse]);
  /** Field cấp 1 cần tải của dữ liệu đang xuất + field cần của từng phép nối (null = mọi field). */
  const fetchPlan = useMemo(() => {
    // __no là số thứ tự dựng ở client, __fn là cột tính toán — không phải field của dữ liệu.
    // Field list cần tách cũng phải được tải về dù không có cột nào trỏ vào nó.
    // Cột "~alias.…" là cột nối (lấy từ bên kia), không phải field của dữ liệu này — thay bằng field khoá của phép nối.
    const paths = [...new Set([
      ...validColumns.map((c) => c.path).filter((p) => !isJoinPath(p)),
      ...(explode ? [explode] : []),
      // Khoá "~b.x" (nối chuỗi) là field của phép nối b, không phải của dữ liệu này.
      ...usedJoins.map((j) => j.sourceField).filter((p) => !isJoinPath(p.trim())),
      ...fnUse.fields,
    ].map((p) => p.trim().split('.')[0]))].filter((t) => t !== NO_COLUMN_PATH && t !== COMPUTED_PATH && t);
    const need: Record<string, string[] | null> = {};
    for (const j of usedJoins) {
      const mine = validColumns.map((c) => splitJoinPath(c.path.trim())).filter((s) => s && s.alias === j.alias);
      const fromFn = fnUse.joins[j.alias];
      need[j.alias] = mine.some((s) => s && !s.rest) || fromFn === null
        ? null
        : [...new Set([...mine.map((s) => s!.rest.split('.')[0]), ...(fromFn ?? []).map((f) => f.split('.')[0])])];
    }
    return { paths, need };
  }, [validColumns, explode, usedJoins, fnUse]);

  // DÒNG MẪU cho ô xem trước của hàm: 5 dòng đầu của đúng tập sẽ xuất, đã nối dữ liệu biến / tab. Chỉ tải khi có
  // khung hàm đang mở (wantSample), và tải lại khi field / phép nối cần đổi.
  const [wantSample, setWantSample] = useState(false);
  const [sample, setSample] = useState<{ rows: Record<string, unknown>[] | null; loading: boolean; error: string | null }>({ rows: null, loading: false, error: null });
  const sampleKey = useMemo(() => JSON.stringify({ p: fetchPlan.paths, n: fetchPlan.need, j: usedJoins }), [fetchPlan, usedJoins]);
  const fetchRowsRef = useRef(fetchRows);
  fetchRowsRef.current = fetchRows;
  useEffect(() => {
    if (!wantSample) return;
    let alive = true;
    // Đánh dấu đang tải NGAY (không đợi hết debounce): dòng mẫu cũ không còn khớp phép nối / field mới.
    setSample((s) => ({ ...s, loading: true, error: null }));
    const t = setTimeout(async () => {
      try {
        const got = await fetchRowsRef.current({ paths: fetchPlan.paths, max: 10, onProgress: () => {} });
        const rows = got.rows.slice(0, 10);
        if (usedJoins.length) await enrichRows(rows, usedJoins, fetchPlan.need, { vars });
        if (alive) setSample({ rows, loading: false, error: null });
      } catch (e) {
        if (alive) setSample({ rows: null, loading: false, error: (e as Error).message });
      }
    }, 700);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantSample, sampleKey]);
  const unknownJoinCols = useMemo(
    () => (allowJoin ? validColumns.filter((c) => { const a = splitJoinPath(c.path.trim())?.alias; return a !== undefined && !joins.some((j) => j.alias === a); }) : []),
    [allowJoin, joins, validColumns],
  );
  const joinError = useMemo(() => {
    for (const j of usedJoins) { const p = joinProblem(j, joins); if (p) return `Nối cột "${j.alias}": ${p}`; }
    if (unknownJoinCols.length) return `Cột "${unknownJoinCols[0].path}" trỏ vào phép nối chưa khai báo`;
    return null;
  }, [usedJoins, unknownJoinCols, joins]);
  // Gợi ý field code: field của dữ liệu đang xuất + "~alias.field" của từng phép nối đã chọn bảng.
  const allSuggestions = useMemo<Array<string | SuggestOption>>(() => [
    ...fieldSuggestions,
    ...(allowJoin ? joins.flatMap((j) => (isStatsJoin(j)
      ? (j.metrics ?? []).map((m) => ({ value: metricPath(j.alias, m), hint: `Σ ${autoMetricHeader(m, j)}` }))
      : (joinFields[j.id] ?? []).map((f) => ({ value: `~${j.alias}.${f.value}`, hint: f.hint ? `${j.alias} · ${f.hint}` : j.alias })))) : []),
  ], [fieldSuggestions, allowJoin, joins, joinFields]);
  // Gợi ý cho ô "khoá ở bên xuất" của phép nối: field của dữ liệu đang xuất + field của các phép nối khác (nối chuỗi).
  const joinSrcSuggestions = useMemo<Array<string | SuggestOption>>(() => [
    ...fieldSuggestions,
    ...joins.filter((j) => !isStatsJoin(j)).flatMap((j) => (joinFields[j.id] ?? []).map((f) => ({ value: `~${j.alias}.${f.value}`, hint: `nối tiếp từ ~${j.alias}${f.hint ? ` · ${f.hint}` : ''}` }))),
  ], [fieldSuggestions, joins, joinFields]);

  // Phép nối nhìn từ phía người viết field code / hàm — để gợi ý cách viết đúng (lib/exportRefs).
  const joinInfo = useMemo<JoinRefInfo[]>(() => (allowJoin ? joins : []).map((j) => ({
    alias: j.alias,
    varName: j.varName,
    label: j.varName
      ? `${j.varName.startsWith('@') ? 'tab' : 'biến'} ${j.varName}`
      : j.object ? `${j.db ? `${j.db}.` : ''}${j.object}` : '(chưa chọn bảng)',
  })), [allowJoin, joins]);
  const varNames = useMemo(() => vars.map((v) => v.name), [vars]);

  // ── 🔗 Tra sang bảng khác ─────────────────────────────────────────────────
  const startLookup = useCallback((key: number) => {
    const c = columns.find((x) => x.key === key);
    if (!c || !c.path.trim()) return;
    const path = c.path.trim();
    // Đã có phép nối tra từ đúng field này (chưa áp dụng) → chỉ cuộn tới, không tạo trùng.
    const open = joins.find((j) => j.lookupFor === path);
    if (open) { setFocusJoin(open.id); return; }
    const kind = joinDefaults?.kind ?? 'mongo';
    const j: JoinDraft = {
      ...newJoin(joins),
      alias: lookupAlias(path, joins),
      connectionId: joinDefaults?.connectionId ?? '',
      kind,
      db: kind === 'es' ? '' : joinDefaults?.db ?? '',
      sourceField: path,
      targetField: kind === 'pg' ? 'id' : '_id',
      lookupFor: path,
    };
    setJoins((js) => [...js, j]);
    setFocusJoin(j.id);
  }, [columns, joins, joinDefaults]);

  /** Áp dụng bảng tra: thay cột / thêm cột bên cạnh / ghép "tên (id)". */
  const applyLookup = useCallback((j: JoinDraft, field: string, mode: 'replace' | 'beside' | 'combine', keepRaw: boolean) => {
    const src = j.lookupFor ?? j.sourceField;
    const f = field.trim();
    if (!f) return;
    // Cột gốc có thể là cột của phép nối khác ("~b.companyId" — tra tiếp từ B sang C) → alias của nó cũng phải hợp lệ.
    const okAliases = new Set(fnAliases([...aliases, j.alias]));
    const look = fieldExpr(`~${j.alias}.${f}`, okAliases);
    const raw = fieldExpr(src, okAliases);
    const joined = `~${j.alias}.${f}`;
    setColumns((cs) => {
      const idx = cs.findIndex((c) => c.path.trim() === src);
      const nextKey = Math.max(0, ...cs.map((c) => c.key)) + 1;
      if (idx < 0 || mode === 'beside') {
        const col: ColumnDraft = { key: nextKey, header: prettyHeader(f), path: joined, format: 'auto' };
        return idx < 0 ? [...cs, col] : [...cs.slice(0, idx + 1), col, ...cs.slice(idx + 1)];
      }
      const c = cs[idx];
      const autoHeader = !c.header || c.header === prettyHeader(c.path);
      let next: ColumnDraft;
      if (mode === 'replace' && !keepRaw) {
        next = { ...c, path: joined, header: autoHeader ? prettyHeader(f) : c.header, map: undefined };
      } else {
        const fn = mode === 'replace'
          ? `first(${look}, ${raw})`
          : `if (${look} == null) return str(${raw});\nreturn ${look} + " (" + ${raw} + ")";`;
        next = { ...c, path: COMPUTED_PATH, header: autoHeader ? prettyHeader(f) : c.header, map: undefined, sep: undefined, fill: { ...(c.fill ?? {}), fn } };
      }
      return cs.map((x, k) => (k === idx ? next : x));
    });
    // Áp dụng xong: phép nối thành phép nối thường (không còn bước "tra").
    setJoins((js) => js.map((x) => (x.id === j.id ? { ...x, lookupFor: undefined } : x)));
  }, [aliases]);

  // ── Thử khớp trên dòng mẫu ────────────────────────────────────────────────
  // Mỗi phép nối đã khai đủ: chạy thử trên 20 dòng đầu → "18/20 dòng tìm thấy". Sai kiểu khoá / sai field thấy ngay,
  // không phải đợi xuất xong mới thấy cột trống.
  const [joinChecks, setJoinChecks] = useState<Record<string, JoinCheck>>({});
  const checkable = useMemo(() => joins.filter((j) => !joinProblem(j, joins)), [joins]);
  // Cột đầu có dữ liệu của file — làm nhãn dòng trong bảng xem trước của chỉ số thống kê ("VIHAT → 1.250").
  const labelPath = useMemo(
    () => validColumns.map((c) => c.path.trim()).find((p) => p !== NO_COLUMN_PATH && p !== COMPUTED_PATH && !isJoinPath(p)) ?? '',
    [validColumns],
  );
  const checkKey = useMemo(() => JSON.stringify({ j: checkable.map(({ lookupFor: _l, ...j }) => j), l: checkable.some(isStatsJoin) ? labelPath : '' }), [checkable, labelPath]);
  useEffect(() => {
    if (!allowJoin || !checkable.length) { setJoinChecks({}); return; }
    let alive = true;
    setJoinChecks((m) => Object.fromEntries(checkable.map((j) => [j.id, { ...(m[j.id] ?? { total: 0, matched: 0, noKey: 0, unmatched: [] }), loading: true }])));
    const t = setTimeout(async () => {
      let base: Record<string, unknown>[] = [];
      try {
        const tops = [...new Set([...checkable.map((j) => j.sourceField.trim()).filter((p) => !isJoinPath(p)).map((p) => p.split('.')[0]), ...(labelPath ? [labelPath.split('.')[0]] : [])])];
        base = (await fetchRowsRef.current({ paths: tops, max: 20, onProgress: () => {} })).rows.slice(0, 20);
      } catch (e) {
        if (alive) setJoinChecks(Object.fromEntries(checkable.map((j) => [j.id, { loading: false, total: 0, matched: 0, noKey: 0, unmatched: [], error: (e as Error).message }])));
        return;
      }
      for (const j of checkable) {
        const rows = base.map((r) => ({ ...r }));
        let res: JoinCheck;
        try {
          // Nối chuỗi: chạy các phép nối cho khoá trước (chỉ kéo field khoá của chúng), rồi mới thử phép nối này.
          const chain = withJoinParents([j], joins);
          const parents = chain.filter((x) => x.id !== j.id);
          const badParent = parents.find((x) => joinProblem(x, joins));
          if (badParent) throw new Error(`phép nối ~${badParent.alias} (nơi lấy khoá) chưa khai xong`);
          const parentNeed = Object.fromEntries(parents.map((x) => [x.alias, [] as string[]]));
          if (isStatsJoin(j)) {
            const st = (await enrichRows(rows, chain, parentNeed, { vars })).find((s) => s.alias === j.alias);
            const isBlank = (x: unknown) => x === null || x === undefined || x === '' || (Array.isArray(x) && x.length === 0);
            const show = (x: unknown) => { const s = x === undefined || x === null ? '' : typeof x === 'string' ? x : JSON.stringify(x); return s.length > 40 ? `${s.slice(0, 40)}…` : s; };
            const keyOf = (r: Record<string, unknown>) => collectByPath(r, j.sourceField.trim());
            const hits = st?.hits ?? [];
            res = {
              loading: false,
              total: rows.length,
              matched: hits.filter(Boolean).length,
              noKey: rows.filter((r) => isBlank(keyOf(r))).length,
              unmatched: [...new Set(rows.filter((r, i) => !hits[i] && !isBlank(keyOf(r))).map((r) => show(keyOf(r))))].slice(0, 3),
              stats: rows.slice(0, 5).map((r) => {
                const o = (r[`~${j.alias}`] ?? {}) as Record<string, unknown>;
                return {
                  label: show(collectByPath(r, labelPath || j.sourceField.trim())),
                  values: Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/^\$/, ''), v])),
                };
              }),
            };
            if (!alive) return;
            setJoinChecks((m) => ({ ...m, [j.id]: res }));
            continue;
          }
          await enrichRows(rows, chain, { ...parentNeed, [j.alias]: null }, { vars });
          const key = `~${j.alias}`;
          const isBlank = (x: unknown) => x === null || x === undefined || x === '' || (Array.isArray(x) && x.length === 0);
          const noKey = rows.filter((r) => isBlank(collectByPath(r, j.sourceField.trim()))).length;
          const hit = rows.filter((r) => Array.isArray(r[key]) && (r[key] as unknown[]).length > 0);
          const miss = rows.filter((r) => !isBlank(collectByPath(r, j.sourceField.trim())) && !(Array.isArray(r[key]) && (r[key] as unknown[]).length > 0));
          const show = (x: unknown) => { const s = typeof x === 'string' ? x : JSON.stringify(x); return s && s.length > 40 ? `${s.slice(0, 40)}…` : s ?? ''; };
          const ex = hit[0];
          const exDoc = ex ? (ex[key] as Record<string, unknown>[])[0] : undefined;
          res = {
            loading: false,
            total: rows.length,
            matched: hit.length,
            noKey,
            unmatched: [...new Set(miss.map((r) => show(collectByPath(r, j.sourceField.trim()))))].slice(0, 3),
            example: ex && exDoc ? {
              key: show(collectByPath(ex, j.sourceField.trim())),
              doc: Object.entries(exDoc).filter(([k]) => k !== '_id').slice(0, 3).map(([k, v]) => `${k}: ${show(v)}`).join(' · '),
            } : undefined,
          };
        } catch (e) {
          res = { loading: false, total: rows.length, matched: 0, noKey: 0, unmatched: [], error: (e as Error).message };
        }
        if (!alive) return;
        setJoinChecks((m) => ({ ...m, [j.id]: res }));
      }
    }, 800);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowJoin, checkKey]);

  const canExport = !busy && !!title.trim() && hasDataColumn(columns) && !(allowExplode && explodeOn && !explode) && !joinError && !blocked;

  const loadConfig = (c: MongoExportConfig) => {
    setTitle(c.title || defaultTitle);
    setColumns(c.columns.length ? withKeys(c.columns) : initialColumns());
    if (allowExplode) { setExplodeOn(!!c.explode); setExplodePath(c.explode ?? ''); }
    if (allowJoin) setJoins(c.joins ?? []);
    setCfgName(c.name);
    setCfgNote(`Đã nạp cấu hình "${c.name}"`);
  };

  const saveConfig = () => {
    const name = cfgName.trim();
    if (!name || !hasDataColumn(columns)) return;
    setConfigs(saveExportConfig({ name, target, title, columns: toReportColumns(columns), explode: explode || undefined, joins: allowJoin && joins.length ? joins : undefined }));
    setCfgNote(`Đã lưu cấu hình "${name}"`);
  };

  const doExport = async () => {
    setConfirming(false);
    setError(null);
    // HỎI NƠI LƯU TRƯỚC, ngay trong cú bấm xác nhận: hộp lưu chỉ mở được trong vài giây sau cú bấm, và bấm Huỷ ở
    // đây thì chưa request nào bị bắn đi (xem lib/saveFile).
    const save = await pickSaveTarget(reportFilename(title));
    if (!save) return;
    setBusy(true);
    try {
      const { paths, need } = fetchPlan;
      const fetched = await fetchRows({
        paths,
        max: MAX_EXPORT_ROWS,
        onProgress: (n) => setProgress(`Đang tải dữ liệu… ${n.toLocaleString('en-US')} dòng`),
      });

      // Nối cột: gom khoá khác nhau của A, hỏi bên kia theo lô, gắn kết quả vào từng dòng (trước khi tách dòng).
      let joinNote = '';
      if (usedJoins.length) {
        const stats = await enrichRows(fetched.rows, usedJoins, need, { onProgress: setProgress, vars });
        joinNote = stats.map((s) => `${s.hits ? 'thống kê' : 'nối'} ${s.alias}: ${s.matched.toLocaleString('en-US')}/${fetched.rows.length.toLocaleString('en-US')} dòng ${s.hits ? 'có dữ liệu' : 'khớp'}${s.truncated ? ' (có khoá khớp quá nhiều, đã cắt)' : ''}`).join(' · ');
      }

      // Tách dòng sau khi tải xong: trần MAX_EXPORT_ROWS áp cho số dòng RA (sau tách), không phải số bản ghi.
      const records = fetched.rows.length;
      const { rows, capped: explodeCapped, exploded } = explode
        ? explodeRows(fetched.rows, explode, MAX_EXPORT_ROWS)
        : { rows: fetched.rows, capped: false, exploded: 0 };
      const capped = fetched.capped || explodeCapped;
      const notes = [
        explode ? `tách theo ${explode} từ ${records.toLocaleString('en-US')} bản ghi` : '',
        joinNote,
        explode && exploded === 0 ? `⚠ không bản ghi nào có list tại "${explode}" nên chưa tách` : '',
        capped ? `đã cắt tại ${MAX_EXPORT_ROWS.toLocaleString('en-US')} dòng` : '',
      ].filter(Boolean);

      // Hàm tự viết của cột (⋯ › Bổ sung dữ liệu): chạy cả lô trong worker, có hạn giờ — lỗi thì dừng và chỉ rõ dòng.
      const reportCols = toReportColumns(columns);
      let fnValues: Map<number, unknown[]> | undefined;
      // Hàm của cột (kể cả tham chiếu [Tên cột] sang cột khác — chạy theo thứ tự phụ thuộc, chặn vòng).
      const plan = planColumnFns(reportCols.map((col, id) => ({ id, col })), rows, aliases);
      if ('error' in plan) throw new Error(plan.error);
      if (plan.ids.length) {
        setProgress(`Đang chạy hàm của ${plan.ids.length} cột… ${rows.length.toLocaleString('en-US')} dòng`);
        const r = await runCellFns(plan.job);
        if (!r.ok) throw new Error(r.error);
        fnValues = new Map(r.out.map((o) => [o.id, o.values]));
      }

      setProgress(`Đang dựng file Excel… ${rows.length.toLocaleString('en-US')} dòng`);
      const blob = await buildReportXlsx(
        {
          title: title.trim(),
          target,
          rowCount: rows.length,
          note: notes.length ? notes.join('   ·   ') : undefined,
        },
        reportCols,
        rows,
        fnValues,
      );
      setProgress(`Đang ghi file ${save.name}…`);
      await save.write(blob);
      onDone(rows.length, save.picked ? save.name : `${save.name} (thư mục Downloads)`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  // Lớp phủ CHỈ phủ vùng của màn hiện tại (pane-backdrop, position:absolute) chứ không phủ cả cửa sổ: menu vẫn bấm
  // được, chuyển sang menu khác rồi quay lại thì hộp xuất (và mọi thứ đang khai dở) vẫn còn nguyên — các màn được giữ
  // mount khi ẩn (app/page.tsx). Bấm ra ngoài hộp KHÔNG đóng nữa: lỡ tay là mất cả cấu hình đang khai.
  //
  // Lớp phủ được PORTAL thẳng vào `.workspace` của màn: hộp xuất thường nằm sâu trong một khung có position /
  // overflow riêng (vd. bảng dữ liệu Mongo) — để nguyên chỗ đó thì lớp phủ absolute bám vào khung con và đáy hộp
  // (nút Xuất) bị khung cắt mất. Không tìm thấy `.workspace` (cửa sổ rời…) thì phủ cả cửa sổ như modal thường.
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const host = useMemo(() => (anchor?.closest('.workspace') as HTMLElement | null) ?? null, [anchor]);
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null);
  // Màn (.workspace) có thể đang cuộn: lớp phủ absolute sẽ nằm ở đầu NỘI DUNG chứ không ở phần đang nhìn thấy. Ghim
  // nó vào đúng khung nhìn của màn và khoá cuộn màn trong lúc hộp mở (trả lại khi đóng).
  useEffect(() => {
    const ws = host;
    if (!overlayEl || !ws) return;
    const prev = ws.style.overflowY;
    const place = () => {
      overlayEl.style.top = `${ws.scrollTop}px`;
      overlayEl.style.height = `${ws.clientHeight}px`;
      overlayEl.style.bottom = 'auto';
    };
    place();
    ws.style.overflowY = 'hidden';
    const ro = new ResizeObserver(place);
    ro.observe(ws);
    return () => { ro.disconnect(); ws.style.overflowY = prev; };
  }, [overlayEl, host]);
  if (!anchor) return <span ref={setAnchor} hidden />;
  return (
    <>
    <span ref={setAnchor} hidden />
    {createPortal(
    <FnOverlayContext.Provider value={overlayEl}>
      <div className={`modal-backdrop${host ? ' pane-backdrop' : ''}`} ref={setOverlayEl}>
        <div className="modal export-modal" onClick={(e) => e.stopPropagation()}
          style={{ width: 'min(860px, 96%)', maxHeight: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="status-line">
            <h3 style={{ margin: 0, flex: 1 }}>📄 Xuất báo cáo — {target}</h3>
            <button className="ghost sm" onClick={onClose} disabled={busy}>✕</button>
          </div>

          <label className="mongo-field">
            <span>Tiêu đề báo cáo (hiện trên đầu sheet + tên file)</span>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} placeholder="Báo cáo tenant theo domain" />
          </label>

          <div className="mongo-field">
            <span>Cấu hình đã lưu</span>
            <div className="xrow">
              <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                <SuggestInput
                  value={cfgName}
                  onChange={setCfgName}
                  options={configs.map((c) => ({ value: c.name, hint: c.target }))}
                  placeholder="Tên cấu hình (gõ để tìm, Tab/Enter để nạp)"
                  showWhenEmpty
                  disabled={busy}
                  onPick={(name) => {
                    const c = configs.find((x) => x.name === name);
                    if (c) loadConfig(c);
                  }}
                />
              </div>
              <button className="ghost sm" disabled={busy || !cfgName.trim() || !hasDataColumn(columns)} onClick={saveConfig}
                title="Lưu tiêu đề + các cột đang khai với tên này">💾 Lưu</button>
              <button className="ghost sm" disabled={busy || !configs.some((c) => c.name === cfgName)}
                onClick={() => {
                  const c = configs.find((x) => x.name === cfgName);
                  if (c) { setConfigs(removeExportConfig(c.id)); setCfgNote(`Đã xoá cấu hình "${c.name}"`); setCfgName(''); }
                }}>🗑 Xoá</button>
            </div>
            {cfgNote && <span className="xhint">{cfgNote}</span>}
          </div>

          {extra}

          <div className="mongo-field">
            <span>Cột báo cáo (tên cột · field code · định dạng · phân cách · ⋯ đổi giá trị)</span>
            <ColumnMapper
              columns={columns}
              setColumns={setColumns}
              fieldSuggestions={allSuggestions}
              placeholder={placeholder ?? 'field code (vd. user.name)'}
              disabled={busy}
              aliases={allowJoin ? aliases : []}
              sample={sample}
              onWantSample={setWantSample}
              onLookup={allowJoin ? startLookup : undefined}
              joinInfo={joinInfo}
              varNames={varNames}
              onAddStats={allowJoin ? addStats : undefined}
              statAliases={statAliases}
              onOpenStats={openStats}
            />
          </div>

          {allowJoin && (
            <JoinEditor joins={joins} setJoins={setJoins} srcSuggestions={joinSrcSuggestions} onTargetFields={onTargetFields} onAddColumn={addJoinColumn}
              columnPaths={validColumns.map((c) => c.path.trim())} disabled={busy} vars={vars} queryText={queryText}
              checks={joinChecks} joinInfo={joinInfo} fnUsedAliases={Object.keys(fnUse.joins)} focusId={focusJoin} onFocused={() => setFocusJoin(null)} onApplyLookup={applyLookup}
              statOps={statOps} onAddStats={addStats} />
          )}
          {joinError && <span className="xerr">{joinError}</span>}

          {allowExplode && (
            <div className="mongo-field">
              <span>Tách list thành nhiều dòng</span>
              <div className="xrow">
                <label className="xchk" title="Mỗi phần tử của field list thành một dòng riêng, các cột khác lặp lại giá trị của bản ghi">
                  <input type="checkbox" checked={explodeOn} disabled={busy} onChange={(e) => setExplodeOn(e.target.checked)} /> Bật tách dòng
                </label>
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <SuggestInput className="input mono" value={explodePath} onChange={setExplodePath} options={fieldSuggestions}
                    placeholder="field list cần tách (vd. items hoặc childs.name)" disabled={busy || !explodeOn} showWhenEmpty />
                </div>
              </div>
              {explodeOn && (
                <span className="xhint">
                  Bản ghi có list N phần tử → N dòng; cột trỏ vào <code>{explode || 'field'}</code> (hoặc <code>{explode || 'field'}.con</code> nếu là list object)
                  nhận từng phần tử. Bản ghi không có list / list rỗng vẫn giữ 1 dòng.
                </span>
              )}
            </div>
          )}

          <p className="xhint">
            Xuất <b>toàn bộ</b> kết quả khớp <code>{querySummary || 'toàn bộ'}</code> (không chỉ trang đang xem, trần{' '}
            {MAX_EXPORT_ROWS.toLocaleString('en-US')} dòng). Field trong <b>mảng object</b> khai dạng <code>a.b</code> — các giá trị nối bằng ký tự ở ô phân cách (mặc định <code>, </code>).
          </p>

          {error && <span className="xerr">{error}</span>}

          {/* Hàng nút ghim ở đáy hộp: danh sách cột / phép nối dài đến đâu nút Xuất vẫn luôn thấy. */}
          <div className="export-modal-foot">
            {progress && <span className="badge"><span className="spinner" aria-hidden /> {progress}</span>}
            <button className="ghost sm" onClick={onClose} disabled={busy}>Huỷ</button>
            <button className="sm" disabled={!canExport} onClick={() => setConfirming(true)}
              title={canExport ? 'Xem số lượng → xác nhận → chọn nơi lưu file' : 'Cần tiêu đề + ít nhất 1 cột có field code (+ field list nếu bật tách dòng)'}>
              {busy ? <span className="spinner" aria-hidden /> : '⬇'} Xuất .xlsx
            </button>
          </div>
        </div>

        {confirming && (
          <ConfirmExportModal
            target={target}
            querySummary={querySummary}
            columnCount={validColumns.length}
            sortSummary={sortSummary}
            count={countRows}
            onCancel={() => setConfirming(false)}
            onConfirm={() => void doExport()}
          />
        )}
      </div>
    </FnOverlayContext.Provider>,
    host ?? document.body,
    )}
    </>
  );
}
