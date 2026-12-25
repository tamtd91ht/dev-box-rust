'use client';

// Bảng cấu hình cột cho mọi modal xuất Excel (Mongo / ES / PG).
//
// Ba tab trước đây chép gần như nguyên xi khối JSX này; thêm một cột cấu hình
// (ô phân cách) phải sửa ba chỗ và rất dễ lệch nhau. Gom về một nơi.
//
// KHÔNG ĐIỀN SẴN CỘT THEO DỮ LIỆU: trước đây mở modal là có sẵn `_id` + 5-8
// field đầu tiên bắt gặp trong kết quả — gần như luôn là cột không ai cần, phải
// xoá từng dòng trước khi khai cột thật. Giờ chỉ dựng sẵn STT (cột hầu như báo
// cáo nào cũng có) + một dòng trống; tên field vẫn gợi ý qua datalist nên gõ
// vài chữ là xong.
//
// Ô PHÂN CÁCH: chỉ có nghĩa khi field code trỏ vào list object — khi đó một ô
// Excel nhận NHIỀU giá trị và phải nối lại bằng một ký tự. Bỏ trống = ", ".
// Không ẩn ô này theo path vì lúc khai báo ta chưa biết field có phải mảng hay
// không (phải đọc dữ liệu mới biết), ẩn/hiện nhấp nháy còn khó hiểu hơn.
//
// NÚT `⋯`: mở tuỳ chọn mở rộng của riêng cột đó — Wrap text (mặc định tắt) và
// bảng đổi giá trị (xem ValueMap trong lib/mongoReport.ts). Để trong ô mở rộng
// chứ không bày thẳng ra dòng vì phần lớn cột không cần tới, mà dòng cột thì đã
// chật sẵn. Nút hiện số luật + dấu ↵ khi đang bật wrap, khỏi phải mở ra xem.
//
// NÚT `ƒ+`: "Bổ sung dữ liệu cho ô" — thêm chuỗi bên trái / phải và/hoặc một hàm JavaScript tự viết (xem
// lib/cellFnCore: vì sao là JS, biến v / row / i, hàm tiện ích). Có mẫu bấm-là-chèn và ô XEM TRƯỚC chạy ngay lúc gõ.

import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CellFnEditor, { type CellFnEditorHandle, type CellFnMeta } from './CellFnEditor';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import HelpTip from '../HelpTip';
import { CELL_FN_PREVIEW_TIMEOUT_MS, previewCellFn, runCellFns } from '@/lib/cellFn';
import { planColumnFns } from '@/lib/colFns';
import { collectByPath } from '@/lib/mongoReport';
import { fnAliases, fnErrorOf, fnRefs } from '@/lib/cellFnCore';
import { fnRefHints, pathRefHint, type JoinRefInfo } from '@/lib/exportRefs';
import RefSyntaxHelp from './RefSyntaxHelp';
import {
  COLUMN_FORMATS, COMPUTED_PATH, DEFAULT_SEP, DEFAULT_TIME_PATTERN, NO_COLUMN_PATH, columnInput, TIME_UNITS, hasFill, hasValueMap, isValidTimeZone,
  type CellFill, type ColumnFormat, type ReportColumn, type TimeUnit, type ValueMap,
} from '@/lib/mongoReport';

export const PATTERN_OPTIONS: SuggestOption[] = [
  { value: 'dd/MM/yyyy', hint: 'ngày' },
  { value: 'dd/MM/yyyy HH:mm:ss', hint: 'ngày giờ' },
  { value: 'HH:mm:ss dd/MM/yyyy', hint: 'giờ ngày' },
  { value: 'yyyy-MM-dd', hint: 'ISO ngày' },
  { value: 'yyyy-MM-dd HH:mm:ss', hint: 'ISO ngày giờ' },
  { value: "yyyy-MM-dd'T'HH:mm:ss.SSS", hint: 'ISO + ms' },
  { value: 'MM/yyyy', hint: 'tháng' },
  { value: 'HH:mm:ss', hint: 'giờ' },
  { value: 'hh:mm a dd/MM/yyyy', hint: '12 giờ' },
];

export const TZ_OPTIONS: SuggestOption[] = [
  { value: 'Asia/Ho_Chi_Minh', hint: 'UTC+7' },
  { value: 'UTC', hint: 'UTC' },
  { value: 'Asia/Bangkok', hint: 'UTC+7' },
  { value: 'Asia/Singapore', hint: 'UTC+8' },
  { value: 'Asia/Tokyo', hint: 'UTC+9' },
  { value: 'Europe/London', hint: 'UTC+0/+1' },
  { value: 'America/New_York', hint: 'UTC-5/-4' },
];

export interface ColumnDraft extends ReportColumn { key: number }

/** "is_deleted" / "createdAt" → "Is Deleted" / "Created At" — vẫn sửa tay được. */
export function prettyHeader(path: string): string {
  if (path === NO_COLUMN_PATH) return 'STT';
  if (path === COMPUTED_PATH) return 'Cột tính toán';
  const last = path.split('.').pop() ?? path;
  return last
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

/**
 * Cột lúc mới mở modal: STT (bỏ được như mọi cột khác) + một dòng trống sẵn để
 * gõ ngay. Không đoán cột theo dữ liệu nữa — xem ghi chú đầu file.
 */
export function initialColumns(): ColumnDraft[] {
  return [
    { key: 0, header: 'STT', path: NO_COLUMN_PATH, format: 'number' },
    { key: 1, header: '', path: '', format: 'auto' },
  ];
}

/**
 * Đã khai ít nhất một cột DỮ LIỆU THẬT chưa?
 *
 * Cột STT không tính: file chỉ có mỗi dãy số 1..n thì chẳng để làm gì, mà từ
 * khi bảng khai cột mở ra chỉ với STT thì bấm nhầm "Xuất" ngay là rất dễ.
 */
/**
 * Field code thật của cột: cột để TRỐNG field code nhưng có hàm = cột tính toán (giá trị chính là kết quả của hàm).
 * Không có bước này thì cột đó bị coi là "chưa khai" và rơi khỏi file xuất.
 */
export function effectivePath(c: Pick<ColumnDraft, 'path' | 'fill'>): string {
  return c.path.trim() || (c.fill?.fn?.trim() ? COMPUTED_PATH : '');
}
export function normalizeColumns(columns: ColumnDraft[]): ColumnDraft[] {
  return columns.map((c) => (c.path.trim() || !c.fill?.fn?.trim() ? c : { ...c, path: COMPUTED_PATH }));
}

/** Chèn một cột trống vào vị trí `index` (kẹp trong [0, số cột]) — không đụng tới các cột đang có. */
export function insertColumnAt(columns: ColumnDraft[], index: number, key: number): ColumnDraft[] {
  const at = Math.max(0, Math.min(columns.length, Math.trunc(index)));
  return [...columns.slice(0, at), { key, header: '', path: '', format: 'auto' }, ...columns.slice(at)];
}

/**
 * Dời cột `key` tới vị trí chèn `index` — tính trên bảng HIỆN TẠI (0 = trước cột đầu, số cột = sau cột cuối),
 * tức "thả vào khe phía trên dòng thứ index". Thả vào ngay trên / ngay dưới chính nó thì bảng giữ nguyên (cùng tham chiếu).
 */
export function moveColumn(columns: ColumnDraft[], key: number, index: number): ColumnDraft[] {
  const from = columns.findIndex((c) => c.key === key);
  if (from < 0) return columns;
  const at = Math.max(0, Math.min(columns.length, Math.trunc(index)));
  if (at === from || at === from + 1) return columns;
  const rest = columns.filter((c) => c.key !== key);
  const to = at > from ? at - 1 : at;
  return [...rest.slice(0, to), columns[from], ...rest.slice(to)];
}

export function hasDataColumn(columns: ColumnDraft[]): boolean {
  columns = normalizeColumns(columns);
  return columns.some((c) => c.path.trim() && c.path.trim() !== NO_COLUMN_PATH && (c.path !== COMPUTED_PATH || !!c.fill?.fn?.trim()));
}

/** Đang bật dòng tổng? — có cột nào đã khai `sum` (true hoặc false). */
export function sumRowOn(columns: Pick<ReportColumn, 'sum'>[]): boolean {
  return columns.some((c) => c.sum !== undefined);
}
/**
 * Bật / tắt dòng tổng. Bật: mọi cột dữ liệu được chọn cộng (cột không phải số tự bị bỏ qua lúc xuất), bỏ bớt bằng nút
 * Σ ở từng cột. Tắt: xoá hẳn lựa chọn.
 */
export function setSumRow<T extends ReportColumn>(columns: T[], on: boolean): T[] {
  return columns.map((c) => {
    const { sum: _s, ...rest } = c;
    return (on && c.path.trim() !== NO_COLUMN_PATH ? { ...rest, sum: true } : rest) as T;
  });
}

/** Draft → ReportColumn sạch để đưa vào buildReportXlsx. */
export function toReportColumns(columns: ColumnDraft[]): ReportColumn[] {
  return normalizeColumns(columns)
    // Cột tính toán chưa viết hàm thì chưa có gì để ghi — bỏ.
    .filter((c) => c.path.trim() && (c.path !== COMPUTED_PATH || !!c.fill?.fn?.trim()))
    .map(({ header, path, format, sep, map, timeUnit, pattern, tz, wrap, fill, sum, merge }) => ({
      header: header.trim() || (path === COMPUTED_PATH ? 'Cột tính toán' : path.trim()),
      path: path.trim(),
      format,
      // Tuỳ chọn thời gian chỉ mang theo khi cột thật sự chọn "theo pattern".
      ...(format === 'custom'
        ? { timeUnit: timeUnit ?? 'auto', pattern: pattern?.trim() || DEFAULT_TIME_PATTERN, ...(tz?.trim() ? { tz: tz.trim() } : {}) }
        : {}),
      // sep giữ NGUYÊN chuỗi người dùng gõ, kể cả khoảng trắng (" / " là hợp lệ).
      // Chỉ chuỗi rỗng mới coi là "không khai".
      ...(sep ? { sep } : {}),
      // Luật trống (chưa gõ gì) bị loại ở đây, không mang xuống tầng xuất file.
      ...(hasValueMap(map) && map
        ? { map: { rules: map.rules.filter((r) => r.when.trim() !== '' || r.to !== ''), fallback: map.fallback } }
        : {}),
      ...(wrap ? { wrap: true } : {}),
      // Dòng tổng: giữ cả `false` (đã bật dòng tổng nhưng bỏ cột này); STT không bao giờ cộng.
      ...(sum !== undefined && path.trim() !== NO_COLUMN_PATH ? { sum } : {}),
      // Gộp ô theo nhóm — chỉ mang cờ bật (STT tự gộp theo nhóm, không cần cờ).
      ...(merge && path.trim() !== NO_COLUMN_PATH ? { merge: true } : {}),
      // Bổ sung dữ liệu: giữ nguyên chuỗi trái/phải (khoảng trắng có nghĩa), bỏ phần trống.
      ...(hasFill(fill) && fill
        ? { fill: { ...(fill.prefix ? { prefix: fill.prefix } : {}), ...(fill.suffix ? { suffix: fill.suffix } : {}), ...(fill.fn?.trim() ? { fn: fill.fn } : {}), ...(fill.onEmpty ? { onEmpty: true } : {}) } }
        : {}),
    }));
}

export interface ColumnMapperProps {
  columns: ColumnDraft[];
  setColumns: React.Dispatch<React.SetStateAction<ColumnDraft[]>>;
  /** Gợi ý field code (Tab/Enter để điền). */
  fieldSuggestions: Array<string | SuggestOption>;
  placeholder: string;
  disabled?: boolean;
  /** Alias các phép nối / biến / tab đang khai — thành biến trong hàm (`q1.fileName`). */
  aliases?: string[];
  /** Vài dòng đầu của tập sẽ xuất (đã nối) để xem trước hàm; null = chưa tải. */
  sample?: SampleState;
  /** Báo cho hộp xuất biết có khung hàm đang mở → tải dòng mẫu. */
  onWantSample?: (want: boolean) => void;
  /** Nút 🔗 "tra sang bảng khác" của một cột (không truyền = không hiện nút). */
  onLookup?: (key: number) => void;
  /** Phép nối đang khai + tên biến / tab đang có — để bắt cách viết tham chiếu sai và gợi ý cách đúng. */
  joinInfo?: JoinRefInfo[];
  varNames?: string[];
  /** Nút "Σ Thống kê từ nguồn khác" (không truyền = không hiện). */
  onAddStats?: () => void;
  /** Tên ngắn của các phép nối thống kê — cột `~alias.$…` của chúng có huy hiệu Σ mở lại thẻ cấu hình. */
  statAliases?: string[];
  onOpenStats?: (alias: string) => void;
}

export interface SampleState { rows: Record<string, unknown>[] | null; loading: boolean; error: string | null }

export default function ColumnMapper(props: ColumnMapperProps) {
  const { columns, setColumns, fieldSuggestions, placeholder, disabled, aliases = [], sample, onWantSample, onLookup, joinInfo = [], varNames = [], onAddStats, statAliases = [], onOpenStats } = props;
  /** Cột đang mở bảng đổi giá trị — mỗi lúc chỉ một, modal không đủ chỗ cho nhiều. */
  const [openMap, setOpenMap] = useState<number | null>(null);
  /** Cột đang mở khung "Bổ sung dữ liệu cho ô". */
  const [openFill, setOpenFill] = useState<number | null>(null);

  const patch = (key: number, p: Partial<ColumnDraft>) =>
    setColumns((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));

  /** Dòng vừa thêm — đưa con trỏ vào ô "Tên cột" của nó để gõ ngay (nhất là khi chèn vào giữa bảng dài). */
  const [focusKey, setFocusKey] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusKey === null) return;
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-colkey="${focusKey}"]`);
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLInputElement>('input')?.focus();
    setFocusKey(null);
  }, [focusKey]);

  /** Thêm một cột trống vào vị trí `index` (bỏ trống = cuối bảng). Thứ tự dòng ở đây chính là thứ tự cột trong file. */
  const insertColumn = (index?: number) => {
    const key = Math.max(0, ...columns.map((c) => c.key)) + 1;
    setColumns((cs) => insertColumnAt(cs, index ?? cs.length, key));
    setFocusKey(key);
  };
  const addColumn = () => insertColumn();

  // ── Kéo thả đổi thứ tự cột ────────────────────────────────────────────────
  // Dùng pointer event chứ KHÔNG dùng drag & drop của HTML5: trong vỏ Tauri / WebView2 sự kiện drag bị lớp nhận
  // file thả vào cửa sổ giữ mất. Vị trí thả = khe phía trên dòng đầu tiên mà con trỏ còn nằm trên nửa trên của nó.
  const [drag, setDrag] = useState<{ key: number; index: number } | null>(null);
  const dragRef = useRef<{ key: number; y: number; index: number; timer: ReturnType<typeof setInterval> } | null>(null);
  const dropIndexAt = (y: number) => {
    const rows = [...(scrollRef.current?.querySelectorAll<HTMLElement>(':scope > [data-colkey]') ?? [])];
    const i = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
    return i < 0 ? rows.length : i;
  };
  const endDrag = (commit: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    clearInterval(d.timer);
    dragRef.current = null;
    setDrag(null);
    if (commit) setColumns((cs) => moveColumn(cs, d.key, d.index));
  };
  const startDrag = (e: React.PointerEvent<HTMLElement>, key: number) => {
    if (disabled || e.button !== 0 || dragRef.current) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    const tick = () => {
      const d = dragRef.current, box = scrollRef.current;
      if (!d || !box) return;
      // Bảng dài: đưa con trỏ sát mép trên / dưới thì bảng tự cuộn.
      const b = box.getBoundingClientRect();
      if (d.y < b.top + 28) box.scrollTop -= 10;
      else if (d.y > b.bottom - 28) box.scrollTop += 10;
      const index = dropIndexAt(d.y);
      if (index !== d.index) { d.index = index; setDrag({ key: d.key, index }); }
    };
    const index = dropIndexAt(e.clientY);
    dragRef.current = { key, y: e.clientY, index, timer: setInterval(tick, 30) };
    setDrag({ key, index });
  };
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); endDrag(false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null]);
  useEffect(() => () => { if (dragRef.current) clearInterval(dragRef.current.timer); }, []);
  /** Bàn phím: ↑ / ↓ khi đang đứng ở tay nắm = dời cột lên / xuống một bậc. */
  const nudge = (key: number, dir: -1 | 1) => {
    setColumns((cs) => { const i = cs.findIndex((c) => c.key === key); return moveColumn(cs, key, dir < 0 ? i - 1 : i + 2); });
  };
  // Cột tính toán: không gắn field, giá trị do hàm tính từ cả dòng — mở luôn khung hàm để viết.
  const addComputed = () => {
    const key = Math.max(0, ...columns.map((c) => c.key)) + 1;
    setColumns((cs) => [...cs, { key, header: '', path: COMPUTED_PATH, format: 'auto', fill: { fn: '' } }]);
    setOpenMap(null);
    setOpenFill(key);
  };
  useEffect(() => { onWantSample?.(openFill !== null); }, [openFill, onWantSample]);

  return (
    <>
      {/* Các dòng cột cuộn BÊN TRONG modal — collection nhiều field không được
          đẩy tiêu đề/nút bấm ra khỏi khung nhìn. */}
      <div className={`export-colscroll${drag ? ' dragging' : ''}`} ref={scrollRef}>
        {columns.map((c, idx) => {
          const mapped = hasValueMap(c.map);
          const nRules = c.map?.rules.filter((r) => r.when.trim() !== '' || r.to !== '').length ?? 0;
          const statAlias = /^~([A-Za-z0-9_]+)\.\$/.exec(c.path.trim())?.[1];
          const isStat = !!statAlias && statAliases.includes(statAlias);
          return (
            <div key={c.key} data-colkey={c.key}
              className={`export-col${drag?.key === c.key ? ' moving' : ''}${drag && drag.index === idx && moveColumn(columns, drag.key, drag.index) !== columns ? ' drop-before' : ''}${drag && drag.index === columns.length && idx === columns.length - 1 && drag.key !== c.key ? ' drop-after' : ''}`}>
              {/* Khe chèn: rê chuột vào mép trên của dòng → hiện vạch + nút "+", bấm để chèn cột vào đúng chỗ đó.
                  Không đặt thêm nút vào dòng vì dòng đã chật; tabIndex -1 để Tab vẫn đi thẳng từ cột này sang cột kế. */}
              <button type="button" className="export-colins" tabIndex={-1} disabled={disabled}
                title={idx === 0 ? 'Chèn cột vào đầu bảng' : 'Chèn cột vào đây (giữa hai cột)'}
                aria-label={idx === 0 ? 'Chèn cột vào đầu bảng' : `Chèn cột vào trước cột thứ ${idx + 1}`}
                onClick={() => insertColumn(idx)}><span>+</span></button>
              <div className="xrow">
                <button type="button" className="export-colgrip" tabIndex={-1} disabled={disabled || columns.length <= 1}
                  title={'Kéo để đổi vị trí cột (thả vào trước / sau cột khác).\nHoặc bấm vào đây rồi dùng ↑ / ↓. Esc khi đang kéo = huỷ.'}
                  aria-label={`Đổi vị trí cột ${c.header || idx + 1}`}
                  onPointerDown={(e) => startDrag(e, c.key)}
                  onPointerMove={(e) => { if (dragRef.current) dragRef.current.y = e.clientY; }}
                  onPointerUp={() => endDrag(true)}
                  onPointerCancel={() => endDrag(false)}
                  onLostPointerCapture={() => endDrag(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') { e.preventDefault(); nudge(c.key, -1); }
                    else if (e.key === 'ArrowDown') { e.preventDefault(); nudge(c.key, 1); }
                  }}>⠿</button>
                <input className="input" style={{ flex: "1 1 140px" }} value={c.header} placeholder={c.path === COMPUTED_PATH ? 'Tên cột (vd. File ghi âm)' : 'Tên cột (vd. Ngày tạo)'}
                  disabled={disabled}
                  onChange={(e) => patch(c.key, { header: e.target.value })} />
                {c.path === COMPUTED_PATH ? (
                  <button type="button" className="export-computed" disabled={disabled}
                    title={c.fill?.fn?.trim() ? `Hàm: ${c.fill.fn.trim().slice(0, 200)}` : 'Chưa viết hàm — bấm để viết'}
                    onClick={() => setOpenFill((k) => (k === c.key ? null : c.key))}>
                    <b>ƒ</b> {c.fill?.fn?.trim() ? <code>{c.fill.fn.trim().replace(/\s+/g, ' ').slice(0, 60)}</code> : <i>cột tính toán — bấm để viết hàm</i>}
                  </button>
                ) : (
                <div style={{ flex: "1.2 1 180px", minWidth: 0, display: 'flex', gap: 4 }}>
                  {isStat && (
                    <button type="button" className="chip-btn export-statbtn" disabled={disabled}
                      title={`Cột thống kê (Σ) từ phép nối ~${statAlias} — bấm để mở thẻ cấu hình (phép tính, điều kiện, thời gian)`}
                      onClick={() => onOpenStats?.(statAlias!)}>Σ</button>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                  <SuggestInput className="input mono" value={c.path} options={fieldSuggestions} placeholder={placeholder} disabled={disabled} showWhenEmpty
                    // Tên cột tự điền theo field; chỉ coi là "người dùng đã sửa tay" khi khác tên suy ra từ field hiện tại —
                    // nếu không, chữ đầu gõ dở ("c" → "C") sẽ khoá tên cột và chọn gợi ý xong không điền lại được.
                    onChange={(v) => patch(c.key, { path: v, header: !c.header || c.header === prettyHeader(c.path) ? prettyHeader(v) : c.header })} />
                  </div>
                </div>
                )}
                <select className="input" style={{ flex: '0 0 130px' }} value={c.format} disabled={disabled}
                  onChange={(e) => {
                    const format = e.target.value as ColumnFormat;
                    // Chọn "theo pattern" lần đầu → điền sẵn pattern + đơn vị tự nhận để dùng được ngay.
                    patch(c.key, format === 'custom' ? { format, pattern: c.pattern || DEFAULT_TIME_PATTERN, timeUnit: c.timeUnit ?? 'auto' } : { format });
                  }}>
                  {COLUMN_FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
                <input
                  className="input mono export-sep"
                  value={c.sep ?? ''}
                  placeholder={DEFAULT_SEP}
                  disabled={disabled || c.path === NO_COLUMN_PATH || c.path === COMPUTED_PATH}
                  title={'Ký tự phân cách khi field là list object.\nVD "deviceInfos.deviceId" có 3 phần tử, gõ "-" → ô Excel ra: id1-id2-id3.\nBỏ trống = ", "'}
                  onChange={(e) => patch(c.key, { sep: e.target.value })} />
                <button
                  className={`chip-btn export-mapbtn${mapped || c.wrap ? ' on' : ''}`}
                  disabled={disabled || c.path === NO_COLUMN_PATH || c.path === COMPUTED_PATH}
                  aria-expanded={openMap === c.key}
                  title={[
                    'Tuỳ chọn cột: wrap text, đổi giá trị trước khi ghi ra Excel (vd. true → Đã xoá)',
                    c.wrap ? '· đang bật wrap text' : '',
                    mapped ? `· đang có ${nRules} luật đổi giá trị` : '',
                  ].filter(Boolean).join('\n')}
                  onClick={() => setOpenMap((k) => (k === c.key ? null : c.key))}
                >⋯{nRules > 0 ? ` ${nRules}` : ''}{c.wrap ? ' ↵' : ''}</button>
                {sumRowOn(columns) && (
                  <button
                    className={`chip-btn${c.sum !== false && c.path !== NO_COLUMN_PATH ? ' on' : ''}`}
                    disabled={disabled || c.path === NO_COLUMN_PATH}
                    aria-pressed={c.sum !== false}
                    title={c.path === NO_COLUMN_PATH ? 'Cột STT không cộng'
                      : c.sum !== false ? 'Đang cộng cột này ở dòng tổng — bấm để bỏ.\nNếu cột không phải dạng số (có ô là chữ / ngày) thì tự bỏ qua khi xuất.'
                        : 'Cộng cột này ở dòng tổng cuối bảng'}
                    onClick={() => patch(c.key, { sum: c.sum === false })}
                  >Σ</button>
                )}
                <button
                  className={`chip-btn export-fillbtn${hasFill(c.fill) ? ' on' : ''}`}
                  disabled={disabled || c.path === NO_COLUMN_PATH}
                  aria-expanded={openFill === c.key}
                  title={hasFill(c.fill)
                    ? `Bổ sung dữ liệu cho ô:${c.fill?.prefix ? `\n· thêm trái "${c.fill.prefix}"` : ''}${c.fill?.suffix ? `\n· thêm phải "${c.fill.suffix}"` : ''}${c.fill?.fn?.trim() ? `\n· hàm: ${c.fill.fn.trim().slice(0, 80)}` : ''}`
                    : 'Bổ sung dữ liệu cho ô: thêm chuỗi bên trái / phải, hoặc gọi hàm tự viết (JavaScript)'}
                  onClick={() => setOpenFill((k) => (k === c.key ? null : c.key))}
                >{hasFill(c.fill) ? (c.fill?.fn?.trim() ? 'ƒ ✓' : '+ ✓') : 'ƒ+'}</button>
                {onLookup && (
                  <button
                    className="chip-btn export-lookbtn"
                    // Cột của phép nối ("~b.companyId") cũng tra tiếp được (A → B → C); cột thống kê Σ và "~b" trần thì không.
                    disabled={disabled || !c.path.trim() || c.path === NO_COLUMN_PATH || c.path === COMPUTED_PATH || isStat || /^~[^.]*\.?$/.test(c.path.trim()) || /^~[^.]*\.\$/.test(c.path.trim())}
                    title={`Tra sang bảng khác: lấy giá trị ở bảng / collection khác theo ${c.path.trim() || 'field của cột này'}\nvd. tenantId → fullName của bảng tenant (khớp với _id, ObjectId tự nhận)${c.path.trim().startsWith('~') ? '\nCột này lấy từ một phép nối → tra tiếp sang bảng thứ ba (nối chuỗi).' : ''}`}
                    onClick={() => onLookup(c.key)}
                  >🔗</button>
                )}
                <button className="chip-btn" title="Bỏ cột" disabled={disabled || columns.length <= 1}
                  onClick={() => {
                    setColumns((cs) => cs.filter((x) => x.key !== c.key));
                    setOpenMap((k) => (k === c.key ? null : k));
                    setOpenFill((k) => (k === c.key ? null : k));
                  }}>✕</button>
              </div>
              {(() => {
                const h = c.path === COMPUTED_PATH || c.path === NO_COLUMN_PATH ? null : pathRefHint(c.path, joinInfo, varNames);
                return h ? <div className="export-refhint">⚠ {h}</div> : null;
              })()}
              {c.format === 'custom' && (
                <div className="xrow export-time">
                  <span className="xhint">Timestamp gốc</span>
                  <select className="input" style={{ flex: '0 0 140px' }} value={c.timeUnit ?? 'auto'} disabled={disabled}
                    title={'Tự nhận: đoán theo độ lớn của số (giây / mili giây / micro giây / nano giây). Chọn tay nếu dữ liệu có giá trị bất thường.'}
                    onChange={(e) => patch(c.key, { timeUnit: e.target.value as TimeUnit })}>
                    {TIME_UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                  </select>
                  <span className="xhint">→ pattern</span>
                  <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                    <SuggestInput className="input mono" value={c.pattern ?? ''} options={PATTERN_OPTIONS} showWhenEmpty disabled={disabled}
                      placeholder={DEFAULT_TIME_PATTERN} title={"yyyy yy MM M dd d HH H hh h mm m ss s SSS a — chữ cố định đặt trong 'nháy đơn'"}
                      onChange={(v) => patch(c.key, { pattern: v })} />
                  </div>
                  <span className="xhint">múi giờ</span>
                  <div style={{ flex: '0 1 180px', minWidth: 0 }}>
                    <SuggestInput className={`input mono${isValidTimeZone(c.tz ?? '') ? '' : ' bad'}`} value={c.tz ?? ''} options={TZ_OPTIONS} showWhenEmpty disabled={disabled}
                      placeholder="giờ máy" title="Múi giờ IANA, vd. Asia/Ho_Chi_Minh, UTC. Bỏ trống = múi giờ của máy đang xuất."
                      onChange={(v) => patch(c.key, { tz: v })} />
                  </div>
                </div>
              )}
              {openFill === c.key && (
                <FillEditor
                  value={c.fill}
                  column={c}
                  allColumns={columns}
                  aliases={aliases}
                  fieldSuggestions={fieldSuggestions}
                  sample={sample}
                  joinInfo={joinInfo}
                  varNames={varNames}
                  disabled={disabled}
                  onChange={(fill) => patch(c.key, !c.path.trim() && fill.fn?.trim() ? { fill, path: COMPUTED_PATH } : { fill })}
                  onHeader={(header) => patch(c.key, { header })}
                  onClose={() => setOpenFill(null)}
                />
              )}
              {openMap === c.key && (
                <ValueMapEditor
                  value={c.map}
                  disabled={disabled}
                  onChange={(map) => patch(c.key, { map })}
                  onClose={() => setOpenMap(null)}
                  wrap={!!c.wrap}
                  onWrap={(wrap) => patch(c.key, { wrap })}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="xrow" style={{ gap: 8, alignItems: 'center' }}>
        <button className="ghost sm" onClick={addColumn} disabled={disabled}
          title={'Thêm cột vào CUỐI bảng.\nMuốn chèn vào giữa: rê chuột vào khe giữa hai dòng cột rồi bấm nút + hiện ra.'}>+ Thêm cột</button>
        <button className="ghost sm" onClick={addComputed} disabled={disabled}
          title={'Cột không gắn field: giá trị tính bằng hàm từ NHIỀU field của dòng / của biến đang nối.\nVd. first(row.recordingFileName, row.fileName && "https://cdn/rec/" + row.fileName)'}>
          ƒ Thêm cột tính toán
        </button>
        {onAddStats && (
          <button className="ghost sm" onClick={onAddStats} disabled={disabled}
            title={'Cột là KẾT QUẢ ĐẾM / TỔNG HỢP trên nguồn khác cho từng dòng của file.\nVd. tenant này có bao nhiêu cuộc gọi tháng này, tổng phút gọi, lần gọi gần nhất.'}>
            Σ Thống kê từ nguồn khác
          </button>
        )}
        <HelpTip title="Cột tính toán — cột = f(field A, field B…)" width={540}>
          <p>Dùng khi giá trị của cột phải <b>ghép / chọn từ nhiều field</b>. Vd. file ghi âm lúc nằm ở <code>recordingFileName</code>,
            lúc phải dựng từ <code>fileName</code>:</p>
          <pre className="qv-pre">{'first(row.recordingFileName,\n      row.fileName && "https://cdn/rec/" + row.fileName)'}</pre>
          <ul className="qv-notes">
            <li><code>row.x</code> — field của dòng đang xuất. <code>first(a, b, …)</code> trả giá trị đầu tiên không rỗng.</li>
            <li>Dữ liệu của <b>biến / tab đang nối</b> (mục “Lấy cột từ biến / tab” bên dưới) dùng thẳng theo tên: <code>q1.fileName</code>,
              tab <code>@orders</code> → <code>orders.total</code> (bản ghi khớp đầu tiên). Cần mọi bản ghi khớp: <code>all.q1</code>.</li>
            <li>Không cần khai cột cho field chỉ dùng trong hàm — app tự dò và tải thêm (xem dòng “Hàm dùng”).</li>
            <li>Ô xem trước chạy hàm trên <b>5 dòng đầu của dữ liệu thật</b>.</li>
          </ul>
        </HelpTip>
      </div>
    </>
  );
}

/**
 * Ô mở rộng của một cột: Wrap text + bảng đổi giá trị.
 *
 * Luôn để sẵn MỘT dòng trống ở cuối để gõ luật mới — bắt bấm "+ Thêm luật"
 * trước rồi mới gõ được là thừa một nhịp cho việc người ta làm liên tục.
 */
function ValueMapEditor({ value, disabled, onChange, onClose, wrap, onWrap }: {
  value?: ValueMap;
  disabled?: boolean;
  onChange: (map: ValueMap) => void;
  onClose: () => void;
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
}) {
  const rules = value?.rules ?? [];
  const shown = [...rules, { when: '', to: '' }];

  const patchRule = (i: number, p: Partial<{ when: string; to: string }>) => {
    const next = shown.map((r, j) => (j === i ? { ...r, ...p } : r));
    // Dòng trống cuối cùng chỉ được giữ lại khi người dùng đã gõ gì vào đó.
    onChange({ rules: next.filter((r) => r.when !== '' || r.to !== ''), fallback: value?.fallback });
  };

  return (
    <div className="export-map">
      <div className="export-map-head">
        <b>Wrap text</b>
        <select className="input" style={{ flex: '0 0 auto', width: 'auto' }} value={wrap ? 'on' : 'off'} disabled={disabled}
          onChange={(e) => onWrap(e.target.value === 'on')}>
          <option value="off">Tắt</option>
          <option value="on">Bật</option>
        </select>
        <span>bật thì nội dung dài xuống dòng trong ô (độ rộng cột vẫn tối đa ~50 ký tự)</span>
        <button className="chip-btn" onClick={onClose} title="Thu lại">▲</button>
      </div>

      <div className="export-map-head">
        <b>Đổi giá trị</b>
        <span>gặp giá trị bên trái thì ô Excel ghi giá trị bên phải</span>
      </div>

      {shown.map((r, i) => (
        <div key={i} className="export-map-rule">
          <input className="input mono" value={r.when} disabled={disabled}
            placeholder="giá trị gốc (vd. true)"
            onChange={(e) => patchRule(i, { when: e.target.value })} />
          <span className="export-map-arrow">→</span>
          <input className="input" value={r.to} disabled={disabled}
            placeholder="ghi ra Excel (vd. Đã xoá)"
            onChange={(e) => patchRule(i, { to: e.target.value })} />
          <button className="chip-btn" title="Bỏ luật"
            disabled={disabled || i >= rules.length}
            onClick={() => onChange({ rules: rules.filter((_, j) => j !== i), fallback: value?.fallback })}
          >✕</button>
        </div>
      ))}

      <div className="export-map-rule">
        <span className="export-map-else">Còn lại</span>
        <span className="export-map-arrow">→</span>
        <input className="input" value={value?.fallback ?? ''} disabled={disabled}
          placeholder="giữ nguyên giá trị gốc"
          title="Bỏ trống thì mọi giá trị không khớp luật nào được giữ nguyên."
          onChange={(e) => onChange({ rules, fallback: e.target.value })} />
        <span style={{ width: 24 }} />
      </div>

      <p className="export-map-hint">
        So khớp bỏ qua hoa/thường và khoảng trắng hai đầu. Ô <b>giá trị gốc</b> để trống = khớp ô rỗng
        (thiếu field); ô <b>ghi ra Excel</b> để trống = ghi ô rỗng. Field là list object thì đổi từng phần tử
        rồi mới nối.
      </p>
    </div>
  );
}

/** Mẫu hàm bấm-là-chèn — phủ các nhu cầu hay gặp, sửa tiếp được. */
const FN_SAMPLES: Array<{ label: string; code: string; hint: string; computed?: boolean }> = [
  { label: 'Field A, thiếu thì dựng từ B', code: 'if (recordingFileCdn != null) return recordingFileCdn;\nreturn "https://cdn.abc.xyz/" + recordingFileName;', hint: 'có recordingFileCdn thì lấy, không thì ghép link từ recordingFileName', computed: true },
  { label: 'Ghép nhiều field', code: 'str(firstName) + " " + str(lastName)', hint: 'str() đổi null thành "" (Java ghép chuỗi với null ra chữ "null")', computed: true },
  { label: 'Nếu… thì…', code: 'if ("active".equals(status)) return "Đang dùng";\nreturn "Ngừng";', hint: 'if / else như Java', computed: true },
  { label: 'VIẾT HOA', code: 'v.toUpperCase()', hint: 'abc → ABC' },
  { label: 'Bỏ khoảng trắng', code: 'v.trim()', hint: '"  a b  " → "a b"' },
  { label: 'Đệm số 0', code: 'pad(v, 6)', hint: '42 → 000042' },
  { label: 'Định dạng ngày', code: 'date(v, "dd/MM/yyyy HH:mm", "Asia/Ho_Chi_Minh")', hint: 'epoch / ISO → 09/12/2026 14:05' },
  { label: 'Tiền VN', code: 'money(v)', hint: '1234567.5 → 1.234.567,5' },
  { label: 'Che bớt', code: 'String s = str(v);\nreturn s.substring(0, 3) + "****" + s.substring(s.length() - 3);', hint: '0912345678 → 091****678' },
  { label: 'Nếu… thì… (ô)', code: '"active".equals(v) ? "Đang dùng" : "Ngừng"', hint: 'toán tử ba ngôi' },
]

/** Giá trị thử: gõ số / true / [..] / {..} thì hiểu theo JSON, còn lại là chuỗi. */
function parseTestValue(s: string): unknown {
  if (s === '') return '';
  try { return JSON.parse(s); } catch { return s; }
}

const showValue = (v: unknown) => (v === null || v === undefined ? '(trống)' : typeof v === 'string' ? v : JSON.stringify(v));
const isBlank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const JS_IDENT = /^[A-Za-z_$][\w$]*$/;
/** Tên không dùng trần được (trùng tham số / hàm tiện ích / từ khoá) — phải viết row.x. */
const NOT_BARE = new Set(['v', 'row', 'i', 'all', 'str', 'num', 'pad', 'date', 'money', 'get', 'join', 'empty', 'first', 'Integer', 'Long', 'Double',
  'Objects', 'StringUtils', 'Math', 'JSON', 'String', 'Number', 'Date', 'Array', 'Object', 'Boolean', 'null', 'true', 'false', 'new', 'this',
  'if', 'else', 'return', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'function', 'let', 'const', 'var', 'in', 'of',
  'typeof', 'instanceof', 'delete', 'void', 'with', 'class', 'try', 'catch', 'finally', 'throw', 'undefined', 'NaN', 'Infinity']);
/** Field → cách viết trong hàm: tên trần `recordingFileName`, `~b.fullName`, hoặc get(...) khi tên không phải định danh. */
export function fieldExpr(path: string, aliasOk: Set<string>): string {
  if (path.startsWith('~')) {
    const [a, ...rest] = path.slice(1).split('.');
    const f = rest.join('.');
    if (aliasOk.has(a) && f.split('.').every((x) => JS_IDENT.test(x))) return `~${a}.${f}`;
    return `get(row, "${path}")`;
  }
  const segs = path.split('.');
  if (segs.every((x) => JS_IDENT.test(x))) return NOT_BARE.has(segs[0]) ? `row.${path}` : path;
  return `get(row, "${path}")`;
}

type PreviewOut = { value: unknown } | { error: string };
type PreviewRow = { n: number; input: unknown; used: string[]; out: PreviewOut };

/** Nơi đặt cửa sổ hàm (lớp phủ của hộp xuất, nằm trong vùng của màn hiện tại) — ExportDialog cung cấp. */
export const FnOverlayContext = createContext<HTMLElement | null>(null);

/**
 * Cửa sổ "Hàm của cột": trái = ô hàm (Monaco, gợi ý field / ~phép nối / phương thức), phải = xem trước trên 10 dòng
 * thật (kèm giá trị các field mà hàm dùng) + thêm chuỗi trái / phải. Mở lớn trong vùng của hộp xuất để không phải
 * cuộn bảng cột mới thấy chỗ nhập.
 */
function FillEditor(props: {
  value?: CellFill;
  column: ColumnDraft;
  allColumns: ColumnDraft[];
  aliases: string[];
  fieldSuggestions: Array<string | SuggestOption>;
  sample?: SampleState;
  joinInfo: JoinRefInfo[];
  varNames: string[];
  disabled?: boolean;
  onChange: (fill: CellFill) => void;
  onHeader: (header: string) => void;
  onClose: () => void;
}) {
  const host = useContext(FnOverlayContext);
  const body = <FillEditorBody {...props} />;
  return createPortal(
    <div className="fnmodal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="fnmodal" role="dialog" aria-label="Hàm của cột">{body}</div>
    </div>,
    host ?? document.body,
  );
}

function FillEditorBody({ value, column, allColumns, aliases, fieldSuggestions, sample, joinInfo, varNames, disabled, onChange, onHeader, onClose }: {
  value?: CellFill;
  column: ColumnDraft;
  allColumns: ColumnDraft[];
  aliases: string[];
  fieldSuggestions: Array<string | SuggestOption>;
  sample?: SampleState;
  joinInfo: JoinRefInfo[];
  varNames: string[];
  disabled?: boolean;
  onChange: (fill: CellFill) => void;
  onHeader: (header: string) => void;
  onClose: () => void;
}) {
  const fill = value ?? {};
  const computed = column.path === COMPUTED_PATH;
  const onEmpty = computed || !!fill.onEmpty;
  const set = (p: Partial<CellFill>) => onChange({ ...fill, ...p });
  const [test, setTest] = useState('');
  const [manual, setManual] = useState<PreviewOut | null>(null);
  const [preview, setPreview] = useState<PreviewRow[] | { error: string } | null>(null);
  const code = fill.fn ?? '';
  const edRef = useRef<CellFnEditorHandle>(null);
  const aliasOk = useMemo(() => new Set(fnAliases(aliases)), [aliases]);
  const sampleRows = sample?.rows ?? null;

  // Field của dòng (+ kiểu) và field của từng phép nối — cho gợi ý, chip, gạch chân field lạ.
  const known = useMemo(() => {
    const own = new Map<string, string | undefined>();
    for (const o of fieldSuggestions) {
      const v = typeof o === 'string' ? o : o.value;
      if (v && v !== NO_COLUMN_PATH && v !== COMPUTED_PATH && !v.startsWith('~')) own.set(v, typeof o === 'string' ? undefined : o.hint);
    }
    const joined = new Map<string, Set<string>>(aliases.map((a) => [a, new Set<string>()]));
    for (const o of fieldSuggestions) {
      const v = typeof o === 'string' ? o : o.value;
      const m = /^~([^.]+)\.(.+)$/.exec(v ?? '');
      if (m && joined.has(m[1])) joined.get(m[1])!.add(m[2]);
    }
    for (const r of sampleRows ?? []) {
      for (const [k, x] of Object.entries(r)) {
        if (k.startsWith('~')) {
          const first = Array.isArray(x) ? x[0] : x;
          if (first && typeof first === 'object' && joined.has(k.slice(1))) for (const f of Object.keys(first)) joined.get(k.slice(1))!.add(f);
        } else if (!own.has(k)) own.set(k, undefined);
      }
    }
    return { own, joined };
  }, [fieldSuggestions, sampleRows, aliases]);

  // Cột của file (đúng tên sẽ ghi ra) — để hàm tham chiếu [Tên cột]. Chính cột này không tự tham chiếu được.
  const reportItems = useMemo(() => allColumns.flatMap((c) => {
    const r = toReportColumns([c])[0];
    return r ? [{ id: c.key, col: r }] : [];
  }), [allColumns]);
  const selfHeader = reportItems.find((x) => x.id === column.key)?.col.header ?? column.header.trim();
  const headers = useMemo(() => reportItems.map((x) => x.col.header), [reportItems]);
  const otherCols = useMemo(() => reportItems.filter((x) => x.id !== column.key)
    .map((x) => ({ name: x.col.header, hint: x.col.path === NO_COLUMN_PATH ? 'số thứ tự' : x.col.path === COMPUTED_PATH ? 'cột tính toán (kết quả hàm)' : x.col.fill?.fn?.trim() ? `${x.col.path} → hàm` : x.col.path })), [reportItems, column.key]);

  const meta = useMemo<CellFnMeta>(() => ({
    columns: otherCols,
    fields: [...known.own].map(([path, hint]) => ({ path, hint })),
    joins: joinInfo.filter((j) => aliasOk.has(j.alias)).map((j) => ({ alias: j.alias, label: j.label, fields: [...(known.joined.get(j.alias) ?? [])] })),
    hasV: !computed,
  }), [known, joinInfo, aliasOk, computed, otherCols]);

  const refs = useMemo(() => (code.trim() ? fnRefs(code, aliases, headers) : null), [code, aliases, headers]);
  const hints = useMemo(() => (code.trim() ? fnRefHints(code, joinInfo, varNames) : []), [code, joinInfo, varNames]);
  /** Tham chiếu mà hàm dùng — thành cột trong bảng xem trước (tối đa 3). */
  const usedRefs = useMemo(() => (refs
    ? [...refs.columns.filter((h) => h !== selfHeader).map((h) => `[${h}]`), ...refs.fields, ...Object.entries(refs.joins).flatMap(([a, f]) => (f ?? []).map((x) => `~${a}.${x}`))].slice(0, 4)
    : []), [refs, selfHeader]);
  const insert = (text: string) => edRef.current?.insert(text);

  // Xem trước trên dòng thật — một lượt trong worker, lỗi riêng từng dòng.
  useEffect(() => {
    if (!sampleRows?.length) { setPreview(null); return; }
    let alive = true;
    const t = setTimeout(async () => {
      const inputs = sampleRows.map((row) => columnInput(row, column));
      // Cột khác (tham chiếu [Tên cột]) chạy cùng lô, theo thứ tự phụ thuộc — giá trị của chúng hiện thành cột xem trước.
      let colVals: Record<string, unknown[]> = {};
      let res: PreviewOut[] | { error: string };
      if (code.trim()) {
        const plan = planColumnFns(reportItems, sampleRows, aliases, { only: column.key, perRow: true });
        if ('error' in plan) res = { error: plan.error };
        else {
          const r = await runCellFns(plan.job, CELL_FN_PREVIEW_TIMEOUT_MS * 2);
          if (!r.ok) res = { error: r.error };
          else {
            colVals = { ...(plan.job.colValues ?? {}) };
            for (const o of r.out) { const it = reportItems.find((x) => x.id === o.id); if (it) colVals[it.col.header] = o.values; }
            const mine = r.out.find((o) => o.id === column.key)?.values ?? [];
            res = mine.map((v) => (fnErrorOf(v) !== null ? { error: fnErrorOf(v)! } : { value: v }));
          }
        }
      } else res = inputs.map((v) => ({ value: v }));
      const usedOf = (row: Record<string, unknown>, n: number) => usedRefs.map((p) => {
        if (p.startsWith('[')) { const x = colVals[p.slice(1, -1)]?.[n]; return fnErrorOf(x) !== null ? `⚠ ${fnErrorOf(x)}` : showValue(x === undefined ? null : x); }
        const x = p.startsWith('~') ? (() => { const [a, ...f] = p.slice(1).split('.'); const jx = row[`~${a}`]; const rec = Array.isArray(jx) ? jx[0] : jx; return rec ? collectByPath(rec, f.join('.')) : null; })() : collectByPath(row, p);
        return showValue(x === undefined ? null : x);
      });
      if (!alive) return;
      if ('error' in res) { setPreview({ error: res.error }); return; }
      const out = res;
      setPreview(sampleRows.map((row, n) => ({ n, input: inputs[n], used: usedOf(row, n), out: out[n] ?? { value: null } })));
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [code, sampleRows, column, aliases, usedRefs, reportItems]);

  // Thử tay (cột thường).
  useEffect(() => {
    if (computed) return;
    let alive = true;
    const t = setTimeout(async () => {
      const v = parseTestValue(test);
      const row = column.path ? { [column.path.split('.')[0]]: v } : {};
      const r = !code.trim() ? { value: v }
        : refs?.columns.length ? { error: 'hàm dùng [cột khác] — xem kết quả ở bảng xem trước' }
          : await previewCellFn(code, v, row, onEmpty, aliases);
      if (alive) setManual(r);
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [code, test, column.path, onEmpty, aliases, computed, refs]);

  const finalText = (r: PreviewOut | null) => {
    if (!r || 'error' in r) return null;
    if (isBlank(r.value) && !onEmpty) return '(trống)';
    return `${fill.prefix ?? ''}${r.value === null || r.value === undefined ? '' : typeof r.value === 'string' ? r.value : JSON.stringify(r.value)}${fill.suffix ?? ''}`;
  };

  const samples = computed ? FN_SAMPLES.filter((x) => x.computed) : FN_SAMPLES.filter((x) => !x.computed || x.label !== 'Nếu… thì…');
  const okCount = Array.isArray(preview) ? preview.filter((p) => !('error' in p.out)).length : 0;
  const errCount = Array.isArray(preview) ? preview.length - okCount : 0;

  return (
    <>
      <div className="fnmodal-head">
        <b>ƒ {computed ? 'Cột tính toán' : 'Hàm của cột'}</b>
        <input className="input" style={{ flex: '0 1 260px' }} value={column.header} placeholder="Tên cột" disabled={disabled}
          title="Tên cột trong file Excel" onChange={(e) => onHeader(e.target.value)} />
        {!computed && <span className="xhint">giá trị gốc: <code>{column.path}</code> (biến <code>v</code>)</span>}
        <span style={{ flex: 1 }} />
        <RefSyntaxHelp joins={joinInfo} label="📖 Dùng dữ liệu tab / bảng khác?" />
        <HelpTip title={computed ? 'Cột tính toán — cách dùng' : 'Hàm của cột — cách dùng'} width={580}>
          <p><b>Thứ tự xử lý một ô:</b> {computed ? <>dòng dữ liệu → <b>hàm</b></> : <>giá trị gốc → đổi giá trị (⋯) → <b>hàm</b></>} → định dạng cột → <b>thêm trái / phải</b>.</p>
          <p><b>Viết như Java</b> — gọi field bằng <b>tên trần</b>, có <code>if</code> / <code>return</code>, khai biến kiểu Java:</p>
          <pre className="qv-pre">{'if (recordingFileCdn != null) return recordingFileCdn;\nString domain = ~b.domainFusion;\nreturn "https://cdn.abc.xyz/" + domain + "/" + recordingFileName;'}</pre>
          <table className="qv-syntax"><tbody>
            <tr><td><code>recordingFileName</code></td><td>field của dòng; không có → <code>null</code>. Field lồng: <code>profile.phone</code>. Tên lạ: <code>get(row, &quot;call-id&quot;)</code></td></tr>
            <tr><td><code>[Cột 1]</code></td><td>giá trị của <b>cột khác trong file</b> (đúng tên cột), cùng dòng — như công thức Excel. Cột đó có hàm thì lấy kết quả hàm; chưa định dạng, chưa thêm trái / phải. Tham chiếu vòng bị chặn.</td></tr>
            <tr><td><code>~b.domainFusion</code></td><td>field của bảng / tab đang nối tên ngắn <code>b</code> (bản ghi khớp đầu tiên); viết được cả trong chuỗi</td></tr>
            {!computed && <tr><td><code>v</code></td><td>giá trị của chính ô này</td></tr>}
            <tr><td><code>String s = …;</code></td><td>khai biến tạm như Java</td></tr>
            <tr><td><code>a.equals(b)</code> · <code>s.isBlank()</code> · <code>s.length()</code></td><td>như Java; gõ <code>.</code> sau một giá trị để xem danh sách</td></tr>
            <tr><td><code>StringUtils.isBlank(x)</code> · <code>Objects.equals(a, b)</code></td><td>lớp tiện ích quen thuộc</td></tr>
            <tr><td><code>first(a, b)</code> · <code>str(x)</code> · <code>date(x, &quot;dd/MM/yyyy&quot;)</code> · <code>money(x)</code></td><td>hàm tiện ích</td></tr>
          </tbody></table>
          <ul className="qv-notes">
            <li><b>Gợi ý:</b> gõ <code>[</code> → các cột khác của file; gõ vài chữ → field của dòng; gõ <code>~</code> → các bảng / tab đang nối; gõ <code>~b.</code> → field của <code>b</code>; <code>Ctrl+Space</code> mở gợi ý bất kỳ lúc nào.</li>
            <li>Field không có trong dữ liệu / phép nối chưa khai bị <b>gạch chân vàng</b> — rê chuột để xem lý do.</li>
            <li>Ghép chuỗi với <code>null</code> ra chữ <code>&quot;null&quot;</code> như Java (dùng <code>str(x)</code> nếu muốn rỗng).</li>
            <li>Hàm lỗi ở dòng nào thì việc xuất dừng lại và báo đúng dòng + giá trị. Quá 30 giây thì bị huỷ.</li>
          </ul>
        </HelpTip>
        <button className="sm" onClick={onClose} title="Đóng cửa sổ (hàm đã được lưu vào cột)">✓ Xong</button>
      </div>

      <div className="fnmodal-body">
        <div className="fnmodal-left">
          <div className="export-fill-samples">
            <span className="xhint">Mẫu:</span>
            {samples.map((x, k) => (
              <button key={k} className="chip-btn" disabled={disabled} title={`${x.code}\n\n${x.hint}`}
                onClick={() => set({ fn: x.code })}>{x.label}</button>
            ))}
            {code && <button className="chip-btn" disabled={disabled} onClick={() => set({ fn: '' })} title="Xoá hàm">✕ xoá hàm</button>}
          </div>
          <CellFnEditor
            ref={edRef}
            value={code}
            onChange={(fn) => set({ fn })}
            meta={meta}
            disabled={disabled}
            placeholder={computed
              ? 'vd.  if (StringUtils.isNotBlank([Cột 1])) return [Cột 1];\n     return "https://" + [Cột 1] + "/" + [Cột 2];\nhoặc:\nif (recordingFileCdn != null) return recordingFileCdn;\nreturn "https://cdn.abc.xyz/" + ~b.domainFusion + "/" + recordingFileName;\n\nGõ [ để chọn cột khác · gõ vài chữ để gợi ý field · gõ ~ để chọn bảng / tab đang nối'
              : 'vd.  v.toUpperCase()\nhoặc:  if (num(v) > 100) return "Cao"; return "Thấp";\n\nGõ [ để chọn cột khác · gõ vài chữ để gợi ý field · gõ ~ để chọn bảng / tab đang nối'}
          />
          {refs && (
            <div className="export-fill-used">
              {(refs.fields.length || refs.columns.length || Object.keys(refs.joins).length)
                ? <>Hàm dùng: <code>{[...refs.columns.map((h) => `[${h}]`), ...refs.fields, ...Object.entries(refs.joins).map(([a, f]) => (f === null ? `~${a}.*` : f.map((x) => `~${a}.${x}`).join(', ')))].join(', ')}</code> — tự tải thêm khi xuất.</>
                : 'Hàm không dùng field nào.'}
              {refs.dynamicRow && <span className="xwarn"> ⚠ Có chỗ đọc <code>row</code> kiểu không dò được (row[x]…) — field đó phải có cột riêng mới được tải.</span>}
            </div>
          )}
          {hints.map((h) => <div key={h} className="export-refhint">⚠ {h}</div>)}
          <details className="fnmodal-fields" open={!code}>
            <summary>Field dùng được — bấm để chèn vào chỗ con trỏ</summary>
            {otherCols.length > 0 && (
              <div className="export-fill-fields">
                <span className="xhint" title="Giá trị của cột khác trên CÙNG dòng (trước định dạng / thêm trái phải), như công thức Excel">Cột khác của file:</span>
                {otherCols.map((c) => (
                  <button key={c.name} className="export-fill-field col" disabled={disabled} title={`Chèn [${c.name}] — ${c.hint}`} onClick={() => insert(`[${c.name}]`)}>[{c.name}]</button>
                ))}
              </div>
            )}
            <div className="export-fill-fields">
              <span className="xhint">Dòng đang xuất:</span>
              {[...known.own.keys()].slice(0, 60).map((f) => (
                <button key={f} className="export-fill-field" disabled={disabled} title={`Chèn ${fieldExpr(f, aliasOk)}`} onClick={() => insert(fieldExpr(f, aliasOk))}>{f}</button>
              ))}
            </div>
            {meta.joins.map((j) => (
              <div key={j.alias} className="export-fill-fields">
                <span className="xhint" title={`Phép nối tên ngắn "${j.alias}"`}><code>~{j.alias}</code> = {j.label}:</span>
                {j.fields.length
                  ? j.fields.slice(0, 60).map((f) => (
                    <button key={f} className="export-fill-field join" disabled={disabled} title={`Chèn ~${j.alias}.${f}`} onClick={() => insert(fieldExpr(`~${j.alias}.${f}`, aliasOk))}>{f}</button>
                  ))
                  : <span className="xhint">(chưa có mẫu — khai xong khoá của phép nối)</span>}
              </div>
            ))}
            {!meta.joins.length && (
              <div className="export-fill-used">
                Cần dữ liệu của tab / bảng khác? Đóng cửa sổ này, bấm <b>🔗</b> ở cột khoá (vd. <code>tenantId</code>) hoặc “+ Lấy cột từ biến / tab”,
                rồi viết <code>~tên_ngắn.field</code> (vd. <code>~tenant.fullName</code>).
              </div>
            )}
          </details>
        </div>

        <div className="fnmodal-right">
          <div className="export-map-head">
            <b>Xem trước</b>
            <span>
              {sample?.loading ? 'đang tải dòng mẫu…'
                : sample?.error ? `không tải được dòng mẫu: ${sample.error}`
                  : sampleRows ? (sampleRows.length ? `${sampleRows.length} dòng đầu của dữ liệu sẽ xuất` : 'query không ra dòng nào') : ''}
              {Array.isArray(preview) && code.trim() && <> · <span className={errCount ? 'xwarn' : 'xok'}>{okCount} ok{errCount ? ` · ${errCount} lỗi` : ''}</span></>}
            </span>
          </div>
          {preview && 'error' in preview && <div className="export-fill-out err">⚠ {preview.error}</div>}
          {Array.isArray(preview) && preview.length > 0 && (
            <div className="fnmodal-table">
              <table className={`export-fill-table${sample?.loading ? ' stale' : ''}`}>
                <thead><tr>
                  <th className="n">#</th>
                  {!computed && <th>{column.path} (v)</th>}
                  {usedRefs.map((u) => <th key={u}>{u}</th>)}
                  <th>→ kết quả</th>
                </tr></thead>
                <tbody>
                  {preview.map((p) => (
                    <tr key={p.n}>
                      <td className="n">{p.n + 1}</td>
                      {!computed && <td className="in" title={showValue(p.input)}>{showValue(p.input)}</td>}
                      {p.used.map((u, k) => <td key={k} className="in" title={u}>{u}</td>)}
                      {'error' in p.out
                        ? <td className="out err">⚠ {p.out.error}</td>
                        : <td className="out" title={finalText(p.out) ?? ''}>{finalText(p.out)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="export-fill-affix">
            <label>Thêm bên trái
              <input className="input mono" value={fill.prefix ?? ''} disabled={disabled} placeholder='vd. "+84 " hoặc "KH-"'
                onChange={(e) => set({ prefix: e.target.value })} />
            </label>
            <span className="export-fill-cell">giá trị</span>
            <label>Thêm bên phải
              <input className="input mono" value={fill.suffix ?? ''} disabled={disabled} placeholder='vd. " đ" hoặc "%"'
                onChange={(e) => set({ suffix: e.target.value })} />
            </label>
          </div>
          {!computed && (
            <label className="export-fill-check" title="Mặc định ô trống giữ trống: không thêm chuỗi, không gọi hàm">
              <input type="checkbox" checked={!!fill.onEmpty} disabled={disabled} onChange={(e) => set({ onEmpty: e.target.checked })} />
              áp cả cho ô trống
            </label>
          )}
          {!computed && (
            <div className="export-fill-try">
              <span className="xhint">Thử với giá trị</span>
              <input className="input mono" value={test} disabled={disabled} placeholder='vd. 0912345678 · 1733720000 · "abc"'
                title="Gõ số / true / [..] / {..} thì hiểu theo JSON, còn lại là chuỗi"
                onChange={(e) => setTest(e.target.value)} />
              <span className="export-map-arrow">→</span>
              {manual && 'error' in manual
                ? <span className="export-fill-out err">⚠ {manual.error}</span>
                : <span className="export-fill-out" title={manual && 'value' in manual ? showValue(manual.value) : ''}>{finalText(manual) ?? '…'}</span>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
