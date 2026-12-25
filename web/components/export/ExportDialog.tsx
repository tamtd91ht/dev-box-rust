'use client';

// Hộp thoại xuất Excel DÙNG CHUNG (Mongo/ES/PG/Redis/Kafka): đặt tiêu đề, khai cột (tên · field code · định dạng · phân cách ·
// đổi giá trị), lưu/nạp cấu hình theo tên, xác nhận số dòng rồi tải toàn bộ + dựng .xlsx ở trình duyệt (ExcelJS nạp động).
// Từng loại chỉ cung cấp: đếm (countRows) và cách tải hết các dòng (fetchRows) — phân trang tuỳ backend.
//
// HAI MÀN trong cùng hộp:
//   · DANH SÁCH (components/export/ConfigPicker) — mở hộp là thấy ngay, dạng thu gọn: bản đang làm dở của tab, cấu hình
//     đã lưu, lịch sử các lần xuất. Chọn một mục để mở, hoặc "＋ Cấu hình mới".
//   · KHAI CỘT — như cũ; thanh trên cùng có "← Danh sách" (thu gọn về danh sách), tên cấu hình, Lưu / Lưu bản mới.
// Chuyển sang cấu hình khác khi bản đang khai chưa lưu → bản đó được cất vào lịch sử (không mất).
// Mọi lần xuất thành công tự ghi vào lịch sử (lib/mongoExportConfigs `recordExportHistory`, cùng nội dung thì gộp).
// Xoá một mục trong danh sách KHÔNG bao giờ đóng hộp; có Hoàn tác. Lỗi render bên trong hộp bị chặn ở
// ExportErrorBoundary (báo lỗi tại chỗ) thay vì làm sập cả màn.

import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { buildReportXlsx, explodeRows, groupRowsByKey, reportFilename, columnInput, MAX_EXPORT_ROWS, NO_COLUMN_PATH, COMPUTED_PATH } from '@/lib/mongoReport';
import { runCellFns } from '@/lib/cellFn';
import { planColumnFns } from '@/lib/colFns';
import { fnRefs, mergeFnRefs } from '@/lib/cellFnCore';
import { pickSaveTarget } from '@/lib/saveFile';
import { loadQueryVars } from '@/lib/esQueryVars';
import { tabQueryVars } from '@/lib/tabVars';
import {
  configSignature,
  loadExportConfigs,
  recordExportHistory,
  removeExportConfig,
  renameExportConfig,
  restoreExportConfig,
  touchExportConfig,
  upsertExportConfig,
  type ExportConfigBody,
  type MongoExportConfig,
} from '@/lib/mongoExportConfigs';
import ConfigPicker, { type DraftSummary } from './ConfigPicker';
import ColumnMapper, { FnOverlayContext, effectivePath, normalizeColumns, fieldExpr, hasDataColumn, initialColumns, prettyHeader, toReportColumns, sumRowOn, setSumRow, type ColumnDraft } from './ColumnMapper';
import ConfirmExportModal from './ConfirmExportModal';
import SuggestInput, { type SuggestOption } from '../SuggestInput';

/** Chặn lỗi render bên trong hộp xuất: báo tại chỗ + nút quay về danh sách, thay vì làm sập (và văng khỏi) cả màn. */
class ExportErrorBoundary extends Component<{ children: ReactNode; onReset: () => void; onClose: () => void }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('[export] lỗi hiển thị hộp xuất', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="modal export-modal" style={{ width: 'min(560px, 96%)', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 style={{ margin: 0 }}>⚠ Hộp xuất gặp lỗi</h3>
        <pre className="code" style={{ whiteSpace: 'pre-wrap', color: 'var(--err)' }}>{this.state.error.message}</pre>
        <span className="xhint">Cấu hình đang khai vẫn được giữ ở bản nháp / lịch sử. Quay về danh sách để mở lại.</span>
        <div className="export-modal-foot">
          <button className="ghost sm" onClick={this.props.onClose}>Đóng</button>
          <button className="sm" onClick={() => { this.setState({ error: null }); this.props.onReset(); }}>← Về danh sách cấu hình</button>
        </div>
      </div>
    );
  }
}
import JoinEditor from './JoinEditor';
import AiQueryButton from '../AiQueryChat';
import { buildReportQuestion, describeReportSuggestion, parseReportSuggestion, type AiReportSuggestion } from '@/lib/exportAi';
import { sampleValuesText } from '@/lib/mongoAi';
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
  /** Lưu ý về phạm vi dữ liệu (vd. SQL có LIMIT) — chỉ hộp Gửi webhook hiện. */
  scopeNote?: string;
  /** Mô tả sắp xếp, vd "created_at ↓". */
  sortSummary?: string;
  /** Gợi ý field code (Tab/Enter để điền). */
  fieldSuggestions: Array<string | SuggestOption>;
  defaultTitle: string;
  /** Đếm số dòng sẽ xuất; null = không đếm được (vẫn cho xuất). */
  countRows: () => Promise<number | null>;
  /**
   * Tải toàn bộ tập kết quả, tối đa `max` dòng. `paths` là các field cấp 1 cột đang dùng (để backend chỉ lấy phần cần).
   * `capped` = còn dữ liệu bị bỏ lại do chạm trần. `all` = cần nguyên bản ghi (Gửi webhook dùng), bỏ qua `paths`.
   */
  fetchRows: (ctx: { paths: string[]; all?: boolean; max: number; onProgress: (loaded: number) => void }) => Promise<{ rows: Record<string, unknown>[]; capped: boolean }>;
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
  /** Tách dòng xong thì gộp ô các cột của bản ghi cha (nhớ chung, mặc định bật). */
  const [explodeMerge, setExplodeMerge] = useState(() => { try { return localStorage.getItem('devbox.export.explodeMerge') !== '0'; } catch { return true; } });

  // Nối cột: các phép nối + field của bên nối (để gợi ý "~alias.field" ở bảng cột).
  const [joins, setJoins] = useState<JoinDraft[]>(() => draft?.joins ?? []);
  /** Phép nối vừa mở từ nút 🔗 / huy hiệu Σ — khung nối cuộn tới và mở sẵn. */
  const [focusJoin, setFocusJoin] = useState<string | null>(null);
  /** Đang mở bảng chọn cột của dòng tổng. */
  const [sumOpen, setSumOpen] = useState(false);
  /** Gộp ô theo nhóm: khoá nhóm (path) + có gom các dòng cùng khoá lại liền nhau không. Cột nào gộp nằm ở `columns[].merge`. */
  const [mergeBy, setMergeByRaw] = useState<string[]>(() => draft?.mergeBy ?? []);
  const [mergeGather, setMergeGather] = useState(() => !!draft?.mergeGather);
  /** Đổi khoá nhóm: cột TRÙNG khoá mới thêm thì tự tick gộp; bỏ hết khoá thì bỏ luôn cờ gộp của mọi cột. */
  const setMergeBy = (next: string[]) => {
    const added = next.filter((k) => !mergeBy.includes(k));
    setMergeByRaw(next);
    if (!next.length) setColumns((cur) => (cur.some((c) => c.merge) ? cur.map(({ merge: _m, ...c }) => c) : cur));
    else if (added.length) setColumns((cur) => cur.map((c) => (added.includes(c.path.trim()) ? { ...c, merge: true } : c)));
  };
  /** Phần nối bảng đang thu gọn (nhớ giữa các lần mở). Có yêu cầu nhảy tới một phép nối thì tự mở ra. */
  const [joinsFolded, setJoinsFolded] = useState(() => { try { return localStorage.getItem('devbox.export.joinsFolded') === '1'; } catch { return false; } });
  useEffect(() => { if (focusJoin) setJoinsFolded(false); }, [focusJoin]);

  // Ghi bản nháp (trễ 400ms) mỗi khi đổi tiêu đề / cột / tách dòng / phép nối; đóng hộp giữa chừng thì ghi nốt.
  const draftRef = useRef<Parameters<typeof saveExportDraft>[2] | null>(null);
  useEffect(() => {
    if (!draftKey) return;
    // `key` của cột chỉ là khoá React — không lưu (nạp lại thì đánh số mới).
    draftRef.current = { title, columns: columns.map(({ key: _k, ...c }) => c), explodeOn, explodePath, joins, mergeBy, mergeGather };
    const t = setTimeout(() => { if (draftRef.current) saveExportDraft(draftKey, target, draftRef.current); draftRef.current = null; }, 400);
    return () => clearTimeout(t);
  }, [draftKey, target, title, columns, explodeOn, explodePath, joins, mergeBy, mergeGather]);
  useEffect(() => () => {
    if (draftKey && draftRef.current) saveExportDraft(draftKey, target, draftRef.current);
  }, [draftKey, target]);
  /** Biến truy vấn đã khai + các tab query đang mở (`@tên`) — đọc một lần khi mở hộp thoại (hộp Biến không mở chồng lên được). */
  // Bỏ chính tab đang xuất: lấy cột từ chính nó là tự tham chiếu, chọn vào chỉ để nhận lỗi.
  const [vars] = useState(() => [...loadQueryVars(), ...tabQueryVars()].filter((v) => v.name !== selfVar));
  const [joinFields, setJoinFields] = useState<Record<string, SuggestOption[]>>({});
  const onTargetFields = useCallback((id: string, f: SuggestOption[]) => setJoinFields((m) => (m[id] === f ? m : { ...m, [id]: f })), []);

  // Cấu hình đã lưu + lịch sử xuất (ConfigPicker tự xếp: của nguồn này trước, dùng gần nhất trước).
  const [configs, setConfigs] = useState<MongoExportConfig[]>(() => loadExportConfigs());
  const [cfgName, setCfgName] = useState('');
  const [cfgNote, setCfgNote] = useState<string | null>(null);
  /** Hoàn tác lần xoá gần nhất. */
  const [undo, setUndo] = useState<MongoExportConfig | null>(null);
  /** Cấu hình đang mở trong màn khai cột (null = cấu hình mới / bản nháp chưa lưu). */
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Màn đang hiện — mở hộp là DANH SÁCH nếu có gì để chọn; chưa có gì thì vào thẳng màn khai cột. */
  const [view, setView] = useState<'list' | 'edit'>('edit');
  /** Lần sửa cuối của bản đang khai (cho dòng "Đang làm dở · x phút trước"). */
  const [editedAt, setEditedAt] = useState(() => draft?.at || Date.now());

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
      ...mergeBy,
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
  }, [validColumns, explode, usedJoins, fnUse, mergeBy]);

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

  // ── Cấu hình: danh sách / mở / lưu / xoá ─────────────────────────────────
  /** Nội dung đang khai, dạng lưu được — dùng để lưu, so "đã sửa", ghi lịch sử. */
  const currentBody = useMemo<ExportConfigBody>(() => ({
    target, title, columns: toReportColumns(columns),
    explode: explode || undefined, joins: allowJoin && joins.length ? joins : undefined,
    ...(mergeBy.length ? { mergeBy, ...(mergeGather ? { mergeGather: true } : {}) } : {}),
  }), [target, title, columns, explode, allowJoin, joins, mergeBy, mergeGather]);
  const currentSig = useMemo(() => configSignature(currentBody), [currentBody]);
  const active = activeId ? configs.find((c) => c.id === activeId) ?? null : null;
  const dirty = active ? configSignature(active) !== currentSig : hasDataColumn(columns);

  // Mở hộp: bản nháp trùng nội dung một cấu hình → coi như đang mở cấu hình đó. Có gì để chọn → màn danh sách.
  const initDone = useRef(false);
  useEffect(() => {
    if (initDone.current) return;
    initDone.current = true;
    const same = configs.find((c) => configSignature(c) === currentSig);
    if (same) { setActiveId(same.id); setCfgName(same.name); }
    if (configs.length || hasDataColumn(columns)) setView('list');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const lastSig = useRef(currentSig);
  useEffect(() => {
    if (lastSig.current === currentSig) return;
    lastSig.current = currentSig;
    setEditedAt(Date.now());
  }, [currentSig]);

  /** Bản đang làm dở hiện trên danh sách: có cột dữ liệu và (chưa gắn cấu hình nào, hoặc đã sửa khác cấu hình gốc). */
  const draftSummary = useMemo<DraftSummary | null>(() => (hasDataColumn(columns) && (!active || dirty) ? {
    title, columns: currentBody.columns, explode: currentBody.explode ?? '', joins: currentBody.joins ?? [], at: editedAt, fromName: active?.name,
  } : null), [columns, active, dirty, title, currentBody, editedAt]);

  /** Sắp thay nội dung đang khai: chưa lưu ở đâu thì cất vào lịch sử để không mất. */
  const stashIfUnsaved = () => {
    if (!hasDataColumn(columns) || configs.some((c) => configSignature(c) === currentSig)) return;
    const r = recordExportHistory(currentBody, { name: `Bản nháp — ${title.trim() || target}` });
    setConfigs(r.list);
  };

  const fill = (c: Pick<MongoExportConfig, 'title' | 'columns' | 'explode' | 'joins' | 'mergeBy' | 'mergeGather'>) => {
    setTitle(c.title || defaultTitle);
    setColumns(c.columns.length ? withKeys(c.columns) : initialColumns());
    setExplodeOn(allowExplode ? !!c.explode : false);
    setExplodePath(allowExplode ? c.explode ?? '' : '');
    setJoins(allowJoin ? c.joins ?? [] : []);
    setMergeByRaw(c.mergeBy ?? []);
    setMergeGather(!!c.mergeGather);
    setFocusJoin(null);
    setError(null);
  };

  const openConfig = (c: MongoExportConfig) => {
    if (c.id !== activeId || dirty) stashIfUnsaved();
    fill(c);
    setActiveId(c.id);
    setCfgName(c.auto ? '' : c.name);
    setConfigs(touchExportConfig(c.id));
    setCfgNote(c.target !== target ? `Cấu hình này của "${c.target}" — kiểm lại field code cho khớp "${target}".` : null);
    setView('edit');
  };

  const startNew = () => {
    stashIfUnsaved();
    fill({ title: defaultTitle, columns: [], explode: undefined, joins: [] });
    setActiveId(null);
    setCfgName('');
    setCfgNote(null);
    setView('edit');
  };

  /** Lưu: đang mở cấu hình đã lưu → cập nhật nó; còn lại (mới / lịch sử) → lưu thành cấu hình theo tên. */
  const saveConfig = (asNew = false) => {
    const name = cfgName.trim();
    if (!name || !hasDataColumn(columns)) return;
    const updating = !asNew && active && (!active.auto || active.name === name);
    const r = upsertExportConfig({ ...currentBody, name, id: updating ? active!.id : undefined });
    setConfigs(r.list);
    setActiveId(r.id);
    setCfgNote(updating ? `Đã cập nhật "${name}"` : `Đã lưu cấu hình "${name}"`);
  };

  const removeConfig = (c: MongoExportConfig) => {
    setConfigs(removeExportConfig(c.id));
    if (c.id === activeId) setActiveId(null);
    setUndo(c);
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
      const ex = explode
        ? explodeRows(fetched.rows, explode, MAX_EXPORT_ROWS)
        : { rows: fetched.rows, capped: false, exploded: 0, groups: [] as number[] };
      const { capped: explodeCapped, exploded } = ex;
      // Gộp ô theo khoá nhóm (sau tách dòng, trước khi chạy hàm của cột — hàm phải thấy đúng thứ tự dòng cuối cùng).
      const keyed = mergeBy.length ? groupRowsByKey(ex.rows, mergeBy, mergeGather) : null;
      const rows = keyed ? keyed.rows : ex.rows;
      const groups = keyed ? keyed.groups : ex.groups;
      const mergeWarn: string[] = [];
      if (keyed?.split) mergeWarn.push(`${keyed.split.toLocaleString('en-US')} khoá nhóm nằm ở nhiều đoạn rời nhau nên không gộp được hết — bật "Gom các dòng cùng khoá" hoặc sort theo khoá trong query`);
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
          ...(keyed
            ? { merge: { groups, explicit: true, onMismatch: (bad: Array<{ header: string; groups: number }>) => mergeWarn.push(`cột gộp có giá trị lệch trong nhóm (đã lấy dòng đầu): ${bad.map((b) => `${b.header} — ${b.groups} nhóm`).join(', ')}`) } }
            : explode && explodeMerge && exploded > 0 ? { merge: { groups, childPath: explode } } : {}),
        },
        reportCols,
        rows,
        fnValues,
      );
      setProgress(`Đang ghi file ${save.name}…`);
      await save.write(blob);
      // Ghi lịch sử: cùng nội dung với cấu hình nào thì chỉ cập nhật thời điểm + số dòng của mục đó.
      try { recordExportHistory(currentBody, { rows: rows.length }); } catch { /* lịch sử là phụ */ }
      // Cảnh báo gộp ô đi kèm thông báo kết quả (không ghi vào file).
      onDone(rows.length, `${save.picked ? save.name : `${save.name} (thư mục Downloads)`}${mergeWarn.length ? ` · ⚠ ${mergeWarn.join('; ')}` : ''}`);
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
        <ExportErrorBoundary onReset={() => setView('list')} onClose={onClose}>
        <div className="modal export-modal" onClick={(e) => e.stopPropagation()}
          style={{ width: 'min(860px, 96%)', maxHeight: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="status-line">
            <h3 style={{ margin: 0, flex: 1 }}>📄 Xuất báo cáo — {target}</h3>
            <button className="ghost sm" onClick={onClose} disabled={busy}>✕</button>
          </div>

          {undo && (
            <div className="xcfg-undo">
              Đã xoá “{undo.name}”.
              <button className="ghost sm" onClick={() => { setConfigs(restoreExportConfig(undo)); setUndo(null); }}>↶ Hoàn tác</button>
              <button className="ghost sm" onClick={() => setUndo(null)} aria-label="Ẩn">✕</button>
            </div>
          )}

          {view === 'list' ? (
            <>
              <ConfigPicker
                target={target}
                configs={configs}
                draft={draftSummary}
                activeId={activeId}
                disabled={busy}
                onOpen={openConfig}
                onOpenDraft={() => setView('edit')}
                onNew={startNew}
                onRemove={removeConfig}
                onRename={(id, name) => { setConfigs(renameExportConfig(id, name)); if (id === activeId) setCfgName(name.trim()); }}
              />
              <div className="export-modal-foot">
                {active && !dirty && (
                  <button className="ghost sm" onClick={() => setView('edit')} title="Quay lại màn khai cột của cấu hình đang mở">
                    Tiếp tục “{active.name}” →
                  </button>
                )}
                <button className="ghost sm" onClick={onClose} disabled={busy}>Đóng</button>
              </div>
            </>
          ) : (
          <>
          <div className="xcfg-bar">
            <button className="ghost sm" onClick={() => setView('list')} disabled={busy} title="Thu gọn — về danh sách cấu hình (bản đang khai được giữ)">
              ← Danh sách
            </button>
            <span className="xcfg-bar-name">
              {active ? (active.auto ? '🕘' : '📌') : '✏️'}{' '}
              <b>{active ? active.name : 'Cấu hình mới'}</b>
              {active && dirty && <span className="badge warn" title="Đã sửa so với bản đã lưu">đã sửa</span>}
            </span>
            <span style={{ flex: 1 }} />
            <input className="input xcfg-bar-input" value={cfgName} onChange={(e) => setCfgName(e.target.value)} disabled={busy}
              placeholder="Tên để lưu cấu hình…"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveConfig(); } }} />
            <button className="ghost sm" disabled={busy || !cfgName.trim() || !hasDataColumn(columns)} onClick={() => saveConfig()}
              title={active && !active.auto ? `Cập nhật "${active.name}" (đổi tên thì lưu thành tên mới)` : 'Lưu tiêu đề + các cột đang khai với tên này'}>
              💾 {active && !active.auto && active.name === cfgName.trim() ? 'Cập nhật' : 'Lưu'}
            </button>
            {active && !active.auto && (
              <button className="ghost sm" disabled={busy || !cfgName.trim() || !hasDataColumn(columns)} onClick={() => saveConfig(true)}
                title="Giữ nguyên bản cũ, lưu thành một cấu hình mới">Lưu bản mới</button>
            )}
          </div>
          {cfgNote && <span className="xhint">{cfgNote}</span>}

          {joinDefaults && (() => {
            // Field của nguồn (không gồm field của bảng nối) + kiểu nếu màn hình có gợi ý kiểu.
            const aiFields = fieldSuggestions.map((f) => (typeof f === 'string' ? { path: f } : { path: f.value, type: f.hint }));
            const aiCtx = { fields: aiFields, aliases, mergeBy };
            return (
              <AiQueryButton<AiReportSuggestion>
                stack={joinDefaults.kind}
                connId={joinDefaults.connectionId}
                target={`xuất Excel · ${target}`}
                title={`Xuất Excel · ${target}`}
                screen="Xuất Excel — gợi ý cấu hình cột"
                placeholder="Mô tả file cần xuất — vd: lấy tên, email, ngày tạo dạng dd/MM/yyyy; trạng thái true thành Đang hoạt động; thêm dòng tổng"
                examples={['Lấy các field chính, đặt tên cột tiếng Việt, thêm cột STT', 'Đổi field ngày tạo sang dd/MM/yyyy HH:mm giờ Việt Nam', 'Thêm cột thành tiền = đơn giá × số lượng và dòng tổng ở cuối']}
                texts={{
                  off: 'Chỉ gửi tên field, kiểu và cấu hình cột đang có — không gửi dữ liệu.',
                  on: 'Đang gửi: tên field, kiểu, cấu hình cột và vài giá trị mẫu của 5 dòng đầu.',
                  title: 'TẮT (mặc định): chỉ gửi cho trợ lý TÊN FIELD, KIỂU và cấu hình cột đang có.\nBẬT: gửi thêm vài giá trị ngắn của 5 dòng đầu (dữ liệu thật) để trợ lý biết field chứa gì.',
                }}
                after="Cấu hình được điền vào hộp xuất — bạn xem lại rồi bấm Xuất."
                applyLabel="Dùng cấu hình này"
                wording={{
                  button: '✨ Gợi ý cấu hình', heading: 'Gợi ý cấu hình xuất', noun: 'cấu hình xuất', resultKeys: ['columns'],
                  intro: 'Mô tả file cần xuất, trợ lý khai các cột: tên cột, định dạng, đổi giá trị, hàm, cột tính toán, dòng tổng, gộp ô theo nhóm. Hỏi tiếp để sửa — “bỏ cột…”, “đổi tên…”. Trợ lý không khai nối bảng.',
                }}
                buildQuestion={async (ask, samples) => {
                  let sampleText = '';
                  if (samples) {
                    try {
                      const got = await fetchRows({ paths: [], all: true, max: 5, onProgress: () => undefined });
                      sampleText = sampleValuesText(got.rows.slice(0, 5).map((r) => ({ json: JSON.stringify(r) })));
                    } catch { /* không lấy được mẫu → vẫn gợi ý được bằng tên field */ }
                  }
                  return buildReportQuestion(ask, { target, ...aiCtx, samples: sampleText, current: { title, columns: toReportColumns(columns), mergeBy, mergeGather } });
                }}
                parse={(o) => { const sug = parseReportSuggestion(o, aiCtx); return { code: describeReportSuggestion(sug), note: sug.note, payload: sug }; }}
                apply={(sug) => {
                  const prev = { title, columns, mergeBy, mergeGather };
                  // Giữ các thiết lập trợ lý không biết tới (phân cách, wrap, thêm trái / phải) của cột cùng field.
                  const pool = [...columns];
                  setColumns(sug.columns.map((c, i) => {
                    const at = pool.findIndex((x) => x.path.trim() === c.path && c.path !== COMPUTED_PATH);
                    const old = at >= 0 ? pool.splice(at, 1)[0] : undefined;
                    const fill = { ...(old?.fill?.prefix ? { prefix: old.fill.prefix } : {}), ...(old?.fill?.suffix ? { suffix: old.fill.suffix } : {}), ...c.fill };
                    return { ...c, key: i, ...(old?.sep ? { sep: old.sep } : {}), ...(old?.wrap ? { wrap: true } : {}), ...(Object.keys(fill).length ? { fill } : {}) };
                  }));
                  if (sug.title) setTitle(sug.title);
                  // Khoá gộp ô: ghi thẳng (không qua setMergeBy — cờ gộp của từng cột đã do trợ lý khai).
                  if (sug.mergeBy) setMergeByRaw(sug.mergeBy);
                  if (sug.mergeGather !== undefined) setMergeGather(sug.mergeGather);
                  return { what: `${sug.columns.length} cột vào hộp xuất`, state: 'chưa xuất', undo: () => { setColumns(prev.columns); setTitle(prev.title); setMergeByRaw(prev.mergeBy); setMergeGather(prev.mergeGather); } };
                }}
              />
            );
          })()}

          <label className="mongo-field">
            <span>Tiêu đề báo cáo (hiện trên đầu sheet + tên file)</span>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} placeholder="Báo cáo tenant theo domain" />
          </label>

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
            <label className="xchk" title={'Thêm MỘT dòng ở cuối bảng, cộng các cột dạng số: in đậm, chữ đỏ, nền xám.\n'
              + 'Bật là chọn mọi cột; bỏ bớt bằng nút Σ ở từng cột. Cột không phải dạng số (có ô là chữ / ngày) thì tự bỏ qua.\n'
              + 'Tổng tính trên giá trị ghi vào file (sau đổi giá trị, hàm ƒ, định dạng).'}>
              <input type="checkbox" checked={sumRowOn(columns)} disabled={busy}
                onChange={(e) => setColumns((cur) => setSumRow(cur, e.target.checked))} />
              <b>Σ Thêm dòng tổng ở cuối bảng</b>
              <span className="xhint">— cộng các cột dạng số, in đậm · đỏ · nền xám</span>
            </label>
            {sumRowOn(columns) && (
              <div className="xsum">
                <button type="button" className="chip-btn xfold" aria-expanded={sumOpen} onClick={() => setSumOpen((v) => !v)}
                  title="Mặc định cộng mọi cột dạng số. Mở ra để chọn đúng những cột muốn cộng.">
                  {sumOpen ? '▾' : '▸'} Chọn cột cộng
                  <span className="xhint"> — {columns.every((c) => c.sum !== false) ? 'mặc định: mọi cột dạng số' : `đã bỏ ${columns.filter((c) => c.sum === false).length} cột`}</span>
                </button>
                {sumOpen && (
                  <div className="xsum-row">
                    {normalizeColumns(columns).filter((c) => c.path.trim() && c.path.trim() !== NO_COLUMN_PATH).map((c) => (
                      <button key={c.key} type="button" className={`chip-btn${c.sum !== false ? ' on' : ''}`} disabled={busy} aria-pressed={c.sum !== false}
                        title={c.sum !== false ? 'Đang chọn cộng — bấm để bỏ. Nếu cột không phải dạng số thì tự bỏ qua khi xuất.' : 'Bấm để cộng cột này'}
                        onClick={() => setColumns((cur) => cur.map((x) => (x.key === c.key ? { ...x, sum: x.sum === false } : x)))}>
                        {c.sum !== false ? '✓ ' : ''}{c.header.trim() || prettyHeader(c.path.trim())}
                      </button>
                    ))}
                    <button type="button" className="ghost sm" disabled={busy} title="Về mặc định: mọi cột dạng số"
                      onClick={() => setColumns((cur) => setSumRow(cur, true))}>↺ mặc định</button>
                    {/* ── Gộp ô theo nhóm ── */}
            {(() => {
              const dataCols = normalizeColumns(columns).filter((c) => c.path.trim() && c.path.trim() !== NO_COLUMN_PATH);
              const keyChoices = [...new Set(dataCols.map((c) => c.path.trim()).filter((x) => x !== COMPUTED_PATH && !mergeBy.includes(x)))];
              const nameOf = (path: string) => { const c = dataCols.find((x) => x.path.trim() === path); return c?.header.trim() ? `${c.header.trim()} (${path})` : path; };
              return (
                <div className="xsum" style={{ paddingLeft: 0 }}>
                  <div className="xsum-row">
                    <b title={'Các dòng LIỀN NHAU có cùng khoá là một nhóm; ở những cột bạn chọn, cả nhóm gộp thành một ô (lấy giá trị dòng đầu).\n'
                      + 'Vd. mỗi dòng là một cặp tenant – provider: gộp theo tenant_id, tick các cột Tenant ID / Email / Domain.\n'
                      + 'STT đếm theo nhóm. Cột gộp mà có cộng ở dòng tổng thì cộng một lần mỗi nhóm. File có ô gộp không bật auto-filter.'}>⊞ Gộp ô theo</b>
                    {mergeBy.map((k) => (
                      <span key={k} className="chip-btn on" style={{ cursor: 'default' }}>
                        {nameOf(k)}{' '}
                        <button type="button" className="tp-chip-x" disabled={busy} title="Bỏ khoá này" onClick={() => setMergeBy(mergeBy.filter((x) => x !== k))}>✕</button>
                      </span>
                    ))}
                    <select className="input" style={{ flex: '0 1 240px', width: 'auto', minWidth: 0 }} value="" disabled={busy || keyChoices.length === 0}
                      title="Khoá nhóm: chọn trong các cột đang khai (vd. tenant_id). Chọn thêm lần nữa để khoá gồm nhiều field."
                      onChange={(e) => { if (e.target.value) setMergeBy([...mergeBy, e.target.value]); }}>
                      <option value="">{mergeBy.length ? '＋ thêm field vào khoá…' : 'không gộp — chọn field làm khoá nhóm…'}</option>
                      {keyChoices.map((k) => <option key={k} value={k}>{nameOf(k)}</option>)}
                    </select>
                    {mergeBy.length > 0 && (
                      <label className="xchk" title={'Dữ liệu chưa sắp theo khoá thì cùng một khoá có thể nằm ở nhiều chỗ và không gộp được hết.\nBật: gom các dòng cùng khoá lại liền nhau; nhóm xếp theo lần xuất hiện đầu tiên, thứ tự trong nhóm giữ nguyên.'}>
                        <input type="checkbox" checked={mergeGather} disabled={busy} onChange={(e) => setMergeGather(e.target.checked)} />
                        Gom các dòng cùng khoá lại liền nhau
                      </label>
                    )}
                  </div>
                  {mergeBy.length > 0 && (
                    <div className="xsum-row">
                      <span className="xsum-name">Cột gộp theo nhóm:</span>
                      {dataCols.map((c) => (
                        <button key={c.key} type="button" className={`chip-btn${c.merge ? ' on' : ''}`} disabled={busy} aria-pressed={!!c.merge}
                          title={c.merge ? 'Đang gộp theo nhóm — bấm để bỏ (mỗi dòng một ô)' : 'Bấm để gộp cột này theo nhóm. Chỉ nên gộp cột có CÙNG giá trị trong cả nhóm — lệch thì lấy dòng đầu và có cảnh báo sau khi xuất.'}
                          onClick={() => setColumns((cur) => cur.map((x) => (x.key === c.key ? { ...x, merge: !x.merge } : x)))}>
                          {c.merge ? '✓ ' : ''}{c.header.trim() || prettyHeader(c.path.trim())}
                        </button>
                      ))}
                      <span className="xhint">STT tự gộp và đếm theo nhóm.</span>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
                )}
              </div>
            )}
          </div>

          {allowJoin && (
            <>
              <button type="button" className="chip-btn xfold" aria-expanded={!joinsFolded}
                title={joinsFolded ? 'Mở lại phần nối bảng' : 'Thu gọn phần nối bảng để nhường chỗ cho các phần khác (khai báo vẫn giữ nguyên)'}
                onClick={() => { const v = !joinsFolded; setJoinsFolded(v); try { localStorage.setItem('devbox.export.joinsFolded', v ? '1' : '0'); } catch { /* không nhớ được thì thôi */ } }}>
                {joinsFolded ? '▸' : '▾'} Nối bảng{joins.length ? ` (${joins.length})` : ''}{joinsFolded ? ' — đang thu gọn' : ''}
              </button>
              <div style={joinsFolded ? { display: 'none' } : undefined}>
            <JoinEditor joins={joins} setJoins={setJoins} srcSuggestions={joinSrcSuggestions} onTargetFields={onTargetFields} onAddColumn={addJoinColumn}
                columnPaths={validColumns.map((c) => c.path.trim())} disabled={busy} vars={vars} queryText={queryText}
                checks={joinChecks} joinInfo={joinInfo} fnUsedAliases={Object.keys(fnUse.joins)} focusId={focusJoin} onFocused={() => setFocusJoin(null)} onApplyLookup={applyLookup}
                statOps={statOps} onAddStats={addStats} />
              </div>
            </>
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
                <label className="xchk" title={'Các cột KHÔNG thuộc field list (vd. tenant_id, total của bản ghi) được gộp thành một ô cho mọi dòng con của bản ghi đó — đọc như bảng phân cấp.\n'
                  + 'STT đánh theo bản ghi, dòng tổng chỉ cộng các cột này một lần mỗi bản ghi. Tắt = lặp giá trị ở mỗi dòng (tiện lọc / pivot; file có auto-filter).'}>
                  <input type="checkbox" checked={explodeMerge} disabled={busy}
                    onChange={(e) => { setExplodeMerge(e.target.checked); try { localStorage.setItem('devbox.export.explodeMerge', e.target.checked ? '1' : '0'); } catch { /* không nhớ được thì thôi */ } }} />
                  Gộp ô các cột của bản ghi cha
                  <span className="xhint">— {explodeMerge ? 'cột cấp bản ghi gộp theo các dòng con, như bảng phân cấp' : 'giá trị bản ghi lặp lại ở mỗi dòng'}</span>
                </label>
              )}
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
          </>
          )}
        </div>
        </ExportErrorBoundary>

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
