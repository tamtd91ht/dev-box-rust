'use client';

// Khung bao quanh giao diện Univer trong tab Excel: gọi server lấy dữ liệu workbook
// (action 'openUniver'), hiện trạng thái tải / lỗi, dựng UniverSheet, theo dõi số
// thay đổi chưa lưu và có nút 💾 Lưu.
//
// LƯU = so bản chụp hiện tại với mốc lúc nạp → "bản vá" chỉ gồm ô/định dạng/gộp ô/
// kích thước/freeze đã đổi → server đọc lại file từ đĩa, ghi đúng phần đó
// (xem lib/sheetUniverDiff + lib/sheetUniverSave). CSV gửi cả lưới giá trị.
//
// `version` đổi (vd file vừa được nạp lại vì bị sửa ngoài app) thì tải lại workbook;
// riêng version do CHÍNH LẦN LƯU của ta tạo ra thì bỏ qua (state đang đúng rồi).

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openUniverSheet, saveUniverSheet, fmtBytes, type UniverOpened } from '@/lib/sheet';
import type { DiffResult } from '@/lib/sheetUniverDiff';
import type { UniverHandle } from './UniverSheet';
import ExcelRibbon from './ExcelRibbon';
import SheetCharts, { type ChartActions } from './SheetCharts';
import ChartEditor from './ChartEditor';
import { colName, shiftRef, type GridShift } from '@/lib/chartRef';
import type { SheetChart } from '@/lib/xlsxCharts';
import {
  chartFromSpec, onlyTitleDiffers, specFromChart, specFromSelection, validateSpec,
  type ChartChange, type ChartPos, type ChartSpec,
} from '@/lib/chartSpec';

/**
 * Một biểu đồ sửa / thêm / xoá trong app, chưa lưu. `at` = số lần chèn/xoá/dời dòng-cột đã có lúc sửa: vùng trong
 * spec là toạ độ ở thời điểm đó, chỉ các lần dời SAU mới áp lên.
 */
interface ChartEdit {
  /** id biểu đồ có sẵn (part trong file) hoặc `new:N`. */
  key: string;
  sheet: string;
  isNew: boolean;
  deleted?: boolean;
  spec?: ChartSpec;
  titleOnly?: boolean;
  pos?: ChartPos;
  at: number;
}

/** Dời mọi vùng của spec theo các lần chèn/xoá/di chuyển (vùng bị xoá hết → bỏ chuỗi đó / bỏ nhãn). */
function shiftSpec(spec: ChartSpec, sheet: string, shifts: GridShift[]): ChartSpec {
  if (!shifts.length) return spec;
  const sh = (f: string | undefined) => {
    let x: string | null | undefined = f;
    for (const s of shifts) { if (x == null) break; x = shiftRef(x, sheet, s); }
    return x ?? undefined;
  };
  return {
    ...spec,
    series: spec.series
      .map((s) => ({ ...s, nameRef: sh(s.nameRef), cat: sh(s.cat), val: sh(s.val)! }))
      .filter((s) => s.val)
      .map(({ nameRef, cat, ...rest }) => ({ ...rest, ...(nameRef ? { nameRef } : { name: rest.name ?? '' }), ...(cat ? { cat } : {}) })),
  };
}

/** Mutation chèn/xoá/di chuyển dòng-cột của Univer → kiểu dời tham chiếu biểu đồ. */
const SHIFT_MUTATIONS: Record<string, Pick<GridShift, 'axis' | 'op'>> = {
  'sheet.mutation.insert-row': { axis: 'row', op: 'insert' },
  'sheet.mutation.remove-rows': { axis: 'row', op: 'remove' },
  'sheet.mutation.insert-col': { axis: 'col', op: 'insert' },
  'sheet.mutation.remove-col': { axis: 'col', op: 'remove' },
  // params: sourceRange = khối bị kéo, targetRange.start = đặt trước dòng/cột này (đánh số lúc chưa dời).
  'sheet.mutation.move-rows': { axis: 'row', op: 'move' },
  'sheet.mutation.move-columns': { axis: 'col', op: 'move' },
};

/**
 * Áp các lần chèn/xoá dòng-cột lên tham chiếu của biểu đồ (như Excel tự dời). Trả biểu đồ đã dời (để vẽ đúng vùng)
 * và bảng công thức cũ → mới cho từng chart (gửi lên khi lưu để ghi vào file).
 */
function shiftCharts(charts: SheetChart[], shifts: GridShift[]) {
  const edits: Record<string, Record<string, string | null>> = {};
  if (!shifts.length) return { charts, edits };
  const out = charts.map((c) => ({
    ...c,
    series: c.series.map((s) => {
      if (!s.refs) return s;
      const refs: NonNullable<typeof s.refs> = {};
      let gone = false;
      for (const k of ['name', 'cat', 'val'] as const) {
        const f0 = s.refs[k];
        if (!f0) continue;
        let f: string | null = f0;
        for (const sh of shifts) { if (f == null) break; f = shiftRef(f, c.sheet, sh); }
        if (f !== f0) (edits[c.id] ??= {})[f0] = f;
        if (f) refs[k] = f; else if (k === 'val') gone = true;
      }
      return { ...s, refs, ...(gone ? { values: [] } : {}) };
    }),
  }));
  return { charts: out, edits };
}
import { confirmDialog } from '@/lib/dialog';

// Univer chạm DOM/canvas ngay lúc import → chỉ nạp ở client, và chỉ khi thật sự cần
// (người dùng bật chế độ này) để không tăng dung lượng tải của các tab khác.
const UniverSheet = dynamic(() => import('./UniverSheet'), {
  ssr: false,
  loading: () => <div className="univer-state"><span className="spinner" aria-hidden /> Đang nạp giao diện bảng tính…</div>,
});

const EMPTY: DiffResult = { patch: { sheets: [] }, changed: 0, otherChanges: 0, blockers: [], warnings: [] };

export default function UniverPane({
  path, version, sizeBytes, allowWrite, recent, onDirty, onSaved, onOpenExternal, onOpenFile, onOpenPath, onNew, onClose, onReload,
}: {
  path: string;
  version: number;
  /** Dung lượng file trên đĩa (trang File › Info). */
  sizeBytes: number;
  allowWrite: boolean;
  /** File gần đây cho trang File › Open. */
  recent: string[];
  /** Mở bằng Excel/WPS trên máy. */
  onOpenExternal: () => void;
  /** Chọn file khác (hộp chọn file). */
  onOpenFile: () => void;
  /** Mở một file trong danh sách gần đây. */
  onOpenPath: (p: string) => void;
  /** Tạo bảng tính mới. */
  onNew: () => void;
  /** Đóng file, về màn hình chào. */
  onClose: () => void;
  /** Đọc lại file từ đĩa. */
  onReload: () => void;
  /** Số thay đổi chưa lưu (ô + khác) — cha dùng để cảnh báo khi tải lại / đóng. */
  onDirty: (n: number) => void;
  /** Đã lưu xong: cha cập nhật mtime để không tưởng là file bị sửa ngoài app. */
  onSaved: (r: { mtimeMs: number; sizeBytes: number; cells: number }) => void;
}) {
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; doc: UniverOpened }
  >({ kind: 'loading' });
  const [diff, setDiff] = useState<DiffResult>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const handle = useRef<UniverHandle | null>(null);
  /** Facade API của Univer cho ribbon — state (không phải ref) để ribbon bật nút khi sẵn sàng. */
  const [api, setApi] = useState<UniverHandle['api'] | null>(null);
  /** Tên sheet đang mở — ngăn biểu đồ chỉ hiện biểu đồ của sheet này. */
  const [activeSheet, setActiveSheet] = useState<string | null>(null);
  /** Chèn/xoá dòng-cột từ lúc nạp / lần lưu gần nhất — để dời tham chiếu biểu đồ. */
  const [shifts, setShifts] = useState<GridShift[]>([]);
  /** Biểu đồ sửa / thêm / xoá chưa lưu. */
  const [chartEdits, setChartEdits] = useState<ChartEdit[]>([]);
  /** Khung sửa đang mở. */
  const [editing, setEditing] = useState<{ key: string; sheet: string; spec: ChartSpec; pos?: ChartPos; isNew: boolean } | null>(null);
  const newSeq = useRef(0);
  const chartDirty = useRef(0);
  chartDirty.current = chartEdits.length;
  /** mtime mà file đang có theo hiểu biết của pane (đổi sau mỗi lần lưu). */
  const mtime = useRef(0);
  /** mtime do chính lần lưu của ta tạo ra — để effect tải bỏ qua. */
  const ownMtime = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(() => {
    const h = handle.current;
    if (!h) return;
    const d = h.diff();
    setDiff(d);
    onDirty(d.changed + d.otherChanges + chartDirty.current);
  }, [onDirty]);

  /** Mỗi lệnh sửa đến dồn dập (gõ, kéo, dán): đợi ngơi tay rồi mới so sánh một lần. */
  const scheduleRefresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(refresh, 600);
  }, [refresh]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  useEffect(() => {
    if (ownMtime.current === version) return; // version vừa do chính ta lưu ra
    let alive = true;
    setState({ kind: 'loading' });
    setApi(null);
    setDiff(EMPTY); onDirty(0); setErr(null);
    openUniverSheet(path)
      .then((doc) => { if (alive) { mtime.current = doc.mtimeMs; setShifts([]); setChartEdits([]); setEditing(null); setState({ kind: 'ready', doc }); } })
      .catch((e) => { if (alive) setState({ kind: 'error', message: (e as Error).message }); });
    return () => { alive = false; };
  }, [path, version, onDirty]);

  useEffect(() => {
    if (!api) { setActiveSheet(null); return; }
    try {
      setActiveSheet(api.getActiveWorkbook()?.getActiveSheet()?.getSheetName() ?? null);
      const sub = api.addEvent(api.Event.ActiveSheetChanged, (p) => setActiveSheet(p.activeSheet.getSheetName()));
      return () => sub.dispose();
    } catch {
      setActiveSheet(null); // không theo dõi được → ngăn biểu đồ hiện tất cả
    }
  }, [api]);

  const dirty = diff.changed + diff.otherChanges + chartEdits.length;
  // Thêm / bỏ một thay đổi biểu đồ cũng là thay đổi chưa lưu (cha dùng để cảnh báo khi đóng / tải lại).
  useEffect(() => { onDirty(diff.changed + diff.otherChanges + chartEdits.length); }, [chartEdits.length, diff, onDirty]);

  const save = async () => {
    const h = handle.current;
    if (!h || state.kind !== 'ready') return;
    // Tính lại ngay trước khi lưu: số trên nút có thể trễ 600ms so với lần sửa cuối.
    const d = h.diff();
    setDiff(d);
    if (d.blockers.length) { setErr(d.blockers.join('\n')); return; }
    const csv = state.doc.kind === 'csv';
    const nCharts = csv ? 0 : chartEdits.length;
    if (d.changed + d.otherChanges + nCharts === 0) { setNote('Chưa có thay đổi nào để lưu.'); return; }
    const lines = [
      `Ghi đè file ${csv ? 'CSV' : 'Excel'} này với ${d.changed.toLocaleString('vi')} ô${d.otherChanges ? ` + ${d.otherChanges} thay đổi khác (gộp ô/kích thước/freeze)` : ''}${nCharts ? ` + ${nCharts} thay đổi biểu đồ` : ''}?`,
      'Không tạo bản sao lưu — bản gốc bị ghi đè.',
      ...(csv ? ['CSV không có định dạng/công thức: công thức được lưu thành giá trị đang hiển thị.'] : []),
      ...d.warnings,
    ];
    if (!(await confirmDialog(lines.join('\n\n'), { danger: true }))) return;
    setSaving(true); setErr(null); setNote(null);
    try {
      const chartRefs = Object.keys(shifted.edits).length ? shifted.edits : undefined;
      const chartChanges: ChartChange[] = chartEdits.map((e) => ({
        ...(e.isNew ? {} : { id: e.key }),
        sheet: e.sheet,
        ...(e.deleted ? { delete: true } : {}),
        ...(e.spec && !e.deleted ? { spec: shiftSpec(e.spec, e.sheet, shifts.slice(e.at)) } : {}),
        ...(e.titleOnly ? { titleOnly: true } : {}),
        ...(e.pos && !e.deleted ? { pos: e.pos } : {}),
      }));
      const r = await saveUniverSheet(path, mtime.current, csv ? { grid: h.grid() } : {
        patch: d.patch, chartRefs, ...(chartChanges.length ? { chartChanges } : {}),
      });
      // File mới: biểu đồ có id (part) mới và tham chiếu đã dời sẵn → nhận bản server đọc lại, xoá lịch sử dời.
      if (r.charts) {
        const charts = r.charts;
        setState((s) => (s.kind === 'ready' ? { kind: 'ready', doc: { ...s.doc, charts } } : s));
        setShifts([]);
      }
      setChartEdits([]); setEditing(null);
      mtime.current = r.mtimeMs;
      ownMtime.current = r.mtimeMs;
      h.rebase();
      setDiff(EMPTY); onDirty(0);
      onSaved({ mtimeMs: r.mtimeMs, sizeBytes: r.sizeBytes, cells: r.cells });
      setNote(`Đã lưu ${r.cells.toLocaleString('vi')} ô${nCharts ? ` + ${nCharts} thay đổi biểu đồ` : ''}.`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const doc = state.kind === 'ready' ? state.doc : null;
  const docRef = useRef(doc);
  docRef.current = doc;
  /** Mọi lệnh sửa: lên lịch so sánh; chèn/xoá/di chuyển dòng-cột thì ghi lại để dời tham chiếu biểu đồ. */
  const onEdited = useCallback((cmd: { id: string; params?: unknown }) => {
    scheduleRefresh();
    const kind = SHIFT_MUTATIONS[cmd.id];
    if (!kind) return;
    const d = docRef.current;
    if (!d || d.kind !== 'xlsx') return; // biểu đồ (có sẵn hoặc sắp thêm) chỉ có ở .xlsx
    type R = { startRow: number; endRow: number; startColumn: number; endColumn: number };
    const p = cmd.params as { subUnitId?: string; range?: R; sourceRange?: R; targetRange?: R };
    const sheet = p?.subUnitId ? d.workbook.sheets[p.subUnitId]?.name : undefined;
    const src = kind.op === 'move' ? p?.sourceRange : p?.range;
    if (!sheet || !src || (kind.op === 'move' && !p.targetRange)) return;
    const row = kind.axis === 'row';
    const [start, end] = row ? [src.startRow, src.endRow] : [src.startColumn, src.endColumn];
    const to = kind.op === 'move' ? (row ? p.targetRange!.startRow : p.targetRange!.startColumn) : undefined;
    setShifts((xs) => [...xs, { sheet, ...kind, start, end, ...(to != null ? { to } : {}) }]);
  }, [scheduleRefresh]);
  const shifted = useMemo(() => shiftCharts(doc?.charts ?? [], shifts), [doc?.charts, shifts]);

  /** Biểu đồ để vẽ: bản trong file (đã dời) + các sửa đổi chưa lưu + biểu đồ mới. */
  const shownCharts = useMemo(() => {
    const byKey = new Map(chartEdits.map((e) => [e.key, e]));
    const label = (p?: ChartPos) => (p ? `${colName(p.col)}${p.row + 1}` : undefined);
    const out: SheetChart[] = [];
    for (const c of shifted.charts) {
      const e = byKey.get(c.id);
      if (!e) { out.push(c); continue; }
      if (e.deleted) continue;
      const pos = e.pos ?? (c.col != null && c.row != null ? { col: c.col, row: c.row } : undefined);
      const base = e.spec ? chartFromSpec(shiftSpec(e.spec, c.sheet, shifts.slice(e.at)), { id: c.id, sheet: c.sheet }) : c;
      out.push({ ...base, anchor: label(pos) ?? c.anchor, col: pos?.col, row: pos?.row });
    }
    for (const e of chartEdits) {
      if (!e.isNew || !e.spec) continue;
      out.push({ ...chartFromSpec(shiftSpec(e.spec, e.sheet, shifts.slice(e.at)), { id: e.key, sheet: e.sheet, anchor: label(e.pos) }), col: e.pos?.col, row: e.pos?.row });
    }
    return out;
  }, [shifted.charts, chartEdits, shifts]);

  const canEditCharts = !!doc && doc.kind === 'xlsx' && allowWrite;
  /** Ghi một thay đổi biểu đồ (thay bản cũ cùng key). Sửa mà trùng hẳn bản trong file → bỏ thay đổi. */
  const putEdit = (e: ChartEdit | null, key: string) => setChartEdits((xs) => [...xs.filter((x) => x.key !== key), ...(e ? [e] : [])]);

  const chartActions: ChartActions | undefined = canEditCharts ? {
    editable: (c) => !!specFromChart(c),
    pending: (c) => chartEdits.some((e) => e.key === c.id),
    onEdit: (c) => {
      const spec = specFromChart(c);
      if (spec) setEditing({ key: c.id, sheet: c.sheet, spec, pos: c.col != null && c.row != null ? { col: c.col, row: c.row } : undefined, isNew: c.id.startsWith('new:') });
    },
    onDelete: async (c) => {
      if (!(await confirmDialog(`Xoá biểu đồ “${c.title || 'không tên'}”? (Ghi vào file khi bấm Lưu.)`, { danger: true }))) return;
      if (c.id.startsWith('new:')) putEdit(null, c.id);
      else putEdit({ key: c.id, sheet: c.sheet, isNew: false, deleted: true, at: shifts.length }, c.id);
    },
  } : undefined;

  const addChart = () => {
    if (!api) return;
    try {
      const wb = api.getActiveWorkbook();
      const ws = wb?.getActiveSheet();
      const sel = wb?.getActiveRange()?.getRange();
      const sheet = ws?.getSheetName();
      if (!ws || !sheet) return;
      const spec = (sel && specFromSelection(sheet, sel, (r, c) => ws.getRange(r, c).getValue()))
        ?? { title: '', kind: 'column' as const, grouping: 'standard' as const, legend: false, series: [{ name: '', val: '' }] };
      // Đặt cạnh vùng đã chọn (bên phải, cách 1 cột) như Excel.
      const pos = sel ? { col: sel.endColumn + 2, row: sel.startRow } : { col: 1, row: 1 };
      setEditing({ key: `new:${++newSeq.current}`, sheet, spec, pos, isNew: true });
    } catch {
      /* Univer chưa sẵn sàng */
    }
  };

  const applyEdit = (spec: ChartSpec, pos?: ChartPos) => {
    const ed = editing;
    if (!ed) return;
    const prev = chartEdits.find((e) => e.key === ed.key);
    if (ed.isNew) {
      putEdit({ key: ed.key, sheet: ed.sheet, isNew: true, spec, pos: pos ?? ed.pos ?? prev?.pos, at: shifts.length }, ed.key);
    } else {
      // So với bản TRONG FILE (đã dời theo chèn/xoá dòng-cột): chỉ khác tiêu đề → sửa tiêu đề tại chỗ, giữ định dạng.
      const orig = shifted.charts.find((c) => c.id === ed.key);
      // Chuẩn hoá bản gốc qua cùng bộ kiểm (B1 → $B$1…) để so sánh công bằng với bản vừa sửa.
      let origSpec: ChartSpec | null = null;
      try { const o = orig ? specFromChart(orig) : null; origSpec = o ? validateSpec(o, ed.sheet) : null; } catch { origSpec = null; }
      const same = origSpec && JSON.stringify(origSpec) === JSON.stringify(spec);
      const newPos = pos ?? prev?.pos;
      if (same && !newPos) putEdit(null, ed.key);
      else putEdit({
        key: ed.key, sheet: ed.sheet, isNew: false, at: shifts.length,
        ...(same ? {} : { spec, ...(origSpec && onlyTitleDiffers(origSpec, spec) ? { titleOnly: true } : {}) }),
        ...(newPos ? { pos: newPos } : {}),
      }, ed.key);
    }
    setEditing(null);
  };
  const blocked = diff.blockers.length > 0;
  const fileName = path.split(/[\\/]/).pop() ?? path;
  return (
    <div className="univer-wrap">
      <ExcelRibbon
        api={api}
        fileName={fileName}
        filePath={path}
        recent={recent}
        allowWrite={allowWrite}
        kind={doc?.kind ?? (/\.csv$/i.test(path) ? 'csv' : 'xlsx')}
        dirty={dirty}
        saving={saving}
        canSave={!saving && dirty > 0 && !blocked && allowWrite && !!doc}
        saveTitle={!allowWrite
          ? 'Saving is disabled — set OFFICE_ALLOW_WRITE=true in .env.local'
          : blocked ? diff.blockers.join(' ') : dirty === 0 ? 'No changes to save' : `Save (Ctrl+S) — overwrite the file`}
        onSave={() => void save()}
        onOpenExternal={onOpenExternal}
        onOpenFile={onOpenFile}
        onOpenPath={onOpenPath}
        onNew={onNew}
        onClose={onClose}
        onReload={onReload}
        info={(
          <>
            <dl className="xl-bs-props">
              <dt>Size</dt><dd>{fmtBytes(doc?.sizeBytes ?? sizeBytes)}</dd>
              {doc && <><dt>Cells</dt><dd>{doc.cells.toLocaleString('en')}</dd></>}
              <dt>Type</dt><dd>{doc?.kind === 'csv' || /\.csv$/i.test(path) ? 'CSV (comma-separated values)' : 'Excel Workbook (.xlsx)'}</dd>
              <dt>Saving</dt><dd>{allowWrite ? 'Overwrites the file on disk (no backup copy)' : 'Disabled — set OFFICE_ALLOW_WRITE=true in .env.local'}</dd>
            </dl>
            {doc?.truncated && <p className="xl-bs-warn">The file is very large — only the first part was loaded.</p>}
            <p>Saved to the file: <b>values, formulas, font / colour / borders / alignment, number formats, merged cells, row &amp; column sizes, freeze panes</b>.</p>
            <p>Not saved yet: conditional formatting, data validation (checkbox, dropdown), notes, hyperlinks, protected ranges.</p>
          </>
        )}
      />
      {state.kind === 'loading' && <div className="univer-state"><span className="spinner" aria-hidden /> Đang đọc file…</div>}
      {state.kind === 'error' && <div className="univer-state"><pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap' }}>{state.message}</pre></div>}
      {blocked && <div className="sheet-extbar" role="alert">{diff.blockers.join(' ')}</div>}
      {diff.warnings.length > 0 && !blocked && <div className="sheet-extbar" role="status">⚠ {diff.warnings.join(' ')}</div>}
      {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: 0 }}>{err}</pre>}
      {note && <div className="badge" style={{ color: 'var(--ok)', alignSelf: 'flex-start' }}>{note}</div>}
      {doc && (
        <div className="univer-body">
          <div className="univer-grid">
            <UniverSheet workbook={doc.workbook} onReady={(h) => { handle.current = h; setApi(() => h.api); }} onEdited={onEdited} />
          </div>
          {(shownCharts.length > 0 || canEditCharts) && (
            <SheetCharts
              charts={shownCharts}
              sheet={activeSheet}
              api={api}
              actions={chartActions}
              onAdd={canEditCharts && api ? addChart : undefined}
              defaultOpen={(doc.charts?.length ?? 0) > 0}
              editor={editing ? (
                <ChartEditor key={editing.key} sheet={editing.sheet} spec={editing.spec} pos={editing.pos} isNew={editing.isNew}
                  api={api} onApply={applyEdit} onCancel={() => setEditing(null)} />
              ) : undefined}
            />
          )}
        </div>
      )}
    </div>
  );
}
