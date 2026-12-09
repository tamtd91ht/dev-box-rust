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

import { useEffect, useMemo, useRef, useState } from 'react';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import HelpTip from '../HelpTip';
import { previewCellFn } from '@/lib/cellFn';
import { fnAliases, fnRefs } from '@/lib/cellFnCore';
import { fnRefHints, pathRefHint, type JoinRefInfo } from '@/lib/exportRefs';
import RefSyntaxHelp from './RefSyntaxHelp';
import {
  COLUMN_FORMATS, COMPUTED_PATH, DEFAULT_SEP, DEFAULT_TIME_PATTERN, NO_COLUMN_PATH, columnInput, TIME_UNITS, hasFill, hasValueMap, isValidTimeZone,
  type CellFill, type ColumnFormat, type ReportColumn, type TimeUnit, type ValueMap,
} from '@/lib/mongoReport';

const PATTERN_OPTIONS: SuggestOption[] = [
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

const TZ_OPTIONS: SuggestOption[] = [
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
export function hasDataColumn(columns: ColumnDraft[]): boolean {
  return columns.some((c) => c.path.trim() && c.path.trim() !== NO_COLUMN_PATH && (c.path !== COMPUTED_PATH || !!c.fill?.fn?.trim()));
}

/** Draft → ReportColumn sạch để đưa vào buildReportXlsx. */
export function toReportColumns(columns: ColumnDraft[]): ReportColumn[] {
  return columns
    // Cột tính toán chưa viết hàm thì chưa có gì để ghi — bỏ.
    .filter((c) => c.path.trim() && (c.path !== COMPUTED_PATH || !!c.fill?.fn?.trim()))
    .map(({ header, path, format, sep, map, timeUnit, pattern, tz, wrap, fill }) => ({
      header: header.trim() || path.trim(),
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
}

export interface SampleState { rows: Record<string, unknown>[] | null; loading: boolean; error: string | null }

export default function ColumnMapper(props: ColumnMapperProps) {
  const { columns, setColumns, fieldSuggestions, placeholder, disabled, aliases = [], sample, onWantSample, onLookup, joinInfo = [], varNames = [] } = props;
  /** Cột đang mở bảng đổi giá trị — mỗi lúc chỉ một, modal không đủ chỗ cho nhiều. */
  const [openMap, setOpenMap] = useState<number | null>(null);
  /** Cột đang mở khung "Bổ sung dữ liệu cho ô". */
  const [openFill, setOpenFill] = useState<number | null>(null);

  const patch = (key: number, p: Partial<ColumnDraft>) =>
    setColumns((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));

  const addColumn = () =>
    setColumns((cs) => [...cs, { key: Math.max(0, ...cs.map((c) => c.key)) + 1, header: '', path: '', format: 'auto' }]);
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
      <div className="export-colscroll">
        {columns.map((c) => {
          const mapped = hasValueMap(c.map);
          const nRules = c.map?.rules.filter((r) => r.when.trim() !== '' || r.to !== '').length ?? 0;
          return (
            <div key={c.key} className="export-col">
              <div className="xrow">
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
                <div style={{ flex: "1.2 1 180px", minWidth: 0 }}>
                  <SuggestInput className="input mono" value={c.path} options={fieldSuggestions} placeholder={placeholder} disabled={disabled} showWhenEmpty
                    // Tên cột tự điền theo field; chỉ coi là "người dùng đã sửa tay" khi khác tên suy ra từ field hiện tại —
                    // nếu không, chữ đầu gõ dở ("c" → "C") sẽ khoá tên cột và chọn gợi ý xong không điền lại được.
                    onChange={(v) => patch(c.key, { path: v, header: !c.header || c.header === prettyHeader(c.path) ? prettyHeader(v) : c.header })} />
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
                    disabled={disabled || !c.path.trim() || c.path === NO_COLUMN_PATH || c.path === COMPUTED_PATH || c.path.trim().startsWith('~')}
                    title={`Tra sang bảng khác: lấy giá trị ở bảng / collection khác theo ${c.path.trim() || 'field của cột này'}\nvd. tenantId → fullName của bảng tenant (khớp với _id, ObjectId tự nhận)`}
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
                  aliases={aliases}
                  fieldSuggestions={fieldSuggestions}
                  sample={sample}
                  joinInfo={joinInfo}
                  varNames={varNames}
                  disabled={disabled}
                  onChange={(fill) => patch(c.key, { fill })}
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
        <button className="ghost sm" onClick={addColumn} disabled={disabled}>+ Thêm cột</button>
        <button className="ghost sm" onClick={addComputed} disabled={disabled}
          title={'Cột không gắn field: giá trị tính bằng hàm từ NHIỀU field của dòng / của biến đang nối.\nVd. first(row.recordingFileName, row.fileName && "https://cdn/rec/" + row.fileName)'}>
          ƒ Thêm cột tính toán
        </button>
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

type PreviewRow = { n: number; input: unknown; out: { value: unknown } | { error: string } };

/**
 * Khung "Bổ sung dữ liệu cho ô": thêm trái / phải + hàm JS. Xem trước chạy hàm trên 5 dòng đầu của dữ liệu thật
 * (đã nối biến / tab) trong worker có hạn giờ; chưa có dữ liệu thì thử bằng giá trị gõ tay.
 */
function FillEditor({ value, column, aliases, fieldSuggestions, sample, joinInfo, varNames, disabled, onChange, onClose }: {
  value?: CellFill;
  column: ColumnDraft;
  aliases: string[];
  fieldSuggestions: Array<string | SuggestOption>;
  sample?: SampleState;
  joinInfo: JoinRefInfo[];
  varNames: string[];
  disabled?: boolean;
  onChange: (fill: CellFill) => void;
  onClose: () => void;
}) {
  const fill = value ?? {};
  const computed = column.path === COMPUTED_PATH;
  const onEmpty = computed || !!fill.onEmpty;
  const set = (p: Partial<CellFill>) => onChange({ ...fill, ...p });
  const [test, setTest] = useState('');
  const [manual, setManual] = useState<{ value: unknown } | { error: string } | null>(null);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const code = fill.fn ?? '';
  const taRef = useRef<HTMLTextAreaElement>(null);
  const aliasOk = useMemo(() => new Set(fnAliases(aliases)), [aliases]);
  const sampleRows = sample?.rows ?? null;

  // Chip field: field của dữ liệu đang xuất + field của từng biến / tab đang nối.
  const chips = useMemo(() => {
    const vals = fieldSuggestions.map((o) => (typeof o === 'string' ? o : o.value)).filter((v) => v && v !== NO_COLUMN_PATH && v !== COMPUTED_PATH);
    // Thêm field có thật trong dòng mẫu (kể cả field của bản ghi nối).
    for (const r of sampleRows ?? []) {
      for (const [k, x] of Object.entries(r)) {
        if (k.startsWith('~')) {
          const first = Array.isArray(x) ? x[0] : x;
          if (first && typeof first === 'object') for (const f of Object.keys(first)) vals.push(`${k}.${f}`);
        } else vals.push(k);
      }
    }
    const uniq = [...new Set(vals)];
    return {
      own: uniq.filter((v) => !v.startsWith('~')).slice(0, 40),
      joined: uniq.filter((v) => v.startsWith('~') && aliases.includes(v.slice(1).split('.')[0])).slice(0, 40),
    };
  }, [fieldSuggestions, sampleRows, aliases]);

  const refs = useMemo(() => (code.trim() ? fnRefs(code, aliases) : null), [code, aliases]);
  const hints = useMemo(() => (code.trim() ? fnRefHints(code, joinInfo, varNames) : []), [code, joinInfo, varNames]);
  const usedText = refs
    ? [...refs.fields, ...Object.entries(refs.joins).map(([a, f]) => (f === null ? `~${a}.* (mọi field)` : f.map((x) => `~${a}.${x}`).join(', ')))].join(', ')
    : '';

  /** Chèn vào chỗ con trỏ trong ô hàm. */
  const insert = (text: string) => {
    const ta = taRef.current;
    const a = ta ? ta.selectionStart : code.length;
    const b = ta ? ta.selectionEnd : code.length;
    set({ fn: `${code.slice(0, a)}${text}${code.slice(b)}` });
    requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(a + text.length, a + text.length); });
  };

  // Xem trước trên dòng thật.
  useEffect(() => {
    if (!sampleRows?.length) { setPreview(null); return; }
    let alive = true;
    const t = setTimeout(async () => {
      const out: PreviewRow[] = [];
      for (let n = 0; n < sampleRows.length; n++) {
        const row = sampleRows[n];
        const input = columnInput(row, column);
        const r = code.trim() && (onEmpty || !isBlank(input)) ? await previewCellFn(code, input, row, onEmpty, aliases) : { value: input };
        out.push({ n, input, out: r });
      }
      if (alive) setPreview(out);
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [code, sampleRows, column, onEmpty, aliases]);

  // Thử tay (khi chưa có dòng mẫu, hoặc muốn thử một giá trị cụ thể).
  useEffect(() => {
    if (computed) return;
    let alive = true;
    const t = setTimeout(async () => {
      const v = parseTestValue(test);
      const row = column.path ? { [column.path.split('.')[0]]: v } : {};
      const r = code.trim() ? await previewCellFn(code, v, row, onEmpty, aliases) : { value: v };
      if (alive) setManual(r);
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [code, test, column.path, onEmpty, aliases, computed]);

  const finalText = (r: { value: unknown } | { error: string } | null) => {
    if (!r || 'error' in r) return null;
    if (isBlank(r.value) && !onEmpty) return '(trống)';
    return `${fill.prefix ?? ''}${r.value === null || r.value === undefined ? '' : typeof r.value === 'string' ? r.value : JSON.stringify(r.value)}${fill.suffix ?? ''}`;
  };

  // Cột tính toán: mẫu dùng `row`; cột thường: đủ mẫu (kể cả mẫu nhiều field).
  const samples = computed ? FN_SAMPLES.filter((x) => x.computed) : FN_SAMPLES.filter((x) => !x.computed || x.label !== "Nếu… thì…");

  return (
    <div className="export-map export-fill">
      <div className="export-map-head">
        <b>{computed ? 'Cột tính toán' : 'Bổ sung dữ liệu cho ô'}</b>
        <span>{computed ? 'giá trị = hàm của nhiều field trong dòng / biến đang nối' : 'thêm chuỗi trái / phải, hoặc gọi hàm tự viết'}</span>
        <HelpTip title={computed ? 'Cột tính toán — cách dùng' : 'Bổ sung dữ liệu cho ô — cách dùng'} width={580}>
          <p><b>Thứ tự xử lý một ô:</b> {computed ? <>dòng dữ liệu → <b>hàm</b></> : <>giá trị gốc → đổi giá trị (⋯) → <b>hàm</b></>} → định dạng cột → <b>thêm trái / phải</b>.</p>
          <p><b>Viết như Java</b> — gọi field bằng <b>tên trần</b>, có <code>if</code> / <code>return</code>, khai biến kiểu Java:</p>
          <pre className="qv-pre">{'if (recordingFileCdn != null) return recordingFileCdn;\nString domain = ~b.domainFusion;\nreturn "https://cdn.abc.xyz/" + domain + "/" + recordingFileName;'}</pre>
          <table className="qv-syntax"><tbody>
            <tr><td><code>recordingFileName</code></td><td>field của dòng; field không có → <code>null</code>. Field lồng: <code>profile.phone</code>. Tên lạ (có dấu cách, gạch ngang): <code>get(row, &quot;call-id&quot;)</code></td></tr>
            <tr><td><code>~b.domainFusion</code></td><td>field của bảng / biến / tab đang nối tên <code>b</code> (bản ghi khớp đầu tiên). Viết được cả trong chuỗi: <code>&quot;/~b.domainFusion/&quot;</code></td></tr>
            {!computed && <tr><td><code>v</code></td><td>giá trị của chính ô này (field là list thì <code>v</code> là mảng)</td></tr>}
            <tr><td><code>String s = …;</code> · <code>int n = …;</code></td><td>khai biến tạm như Java</td></tr>
            <tr><td><code>a.equals(b)</code> · <code>s.isEmpty()</code> · <code>s.isBlank()</code> · <code>s.contains(&quot;x&quot;)</code> · <code>s.length()</code></td><td>như Java; còn có <code>substring</code>, <code>trim</code>, <code>toUpperCase</code>, <code>startsWith</code>, <code>indexOf</code>…</td></tr>
            <tr><td><code>StringUtils.isBlank(x)</code> · <code>Objects.equals(a, b)</code> · <code>Integer.parseInt(s)</code> · <code>String.valueOf(x)</code></td><td>lớp tiện ích quen thuộc</td></tr>
            <tr><td><code>first(a, b, …)</code></td><td>giá trị đầu tiên không rỗng</td></tr>
            <tr><td><code>str(x)</code> · <code>num(x)</code></td><td>chuỗi an toàn (null → &quot;&quot;) · số hoặc null</td></tr>
            <tr><td><code>date(x, &quot;dd/MM/yyyy&quot;, tz)</code> · <code>money(x)</code> · <code>pad(x, 6)</code></td><td>ngày theo pattern · số kiểu VN 1.234.567,5 · đệm số 0</td></tr>
          </tbody></table>
          <ul className="qv-notes">
            <li>Khác Java: không cần khai kiểu trả về / tên hàm; so sánh chuỗi bằng <code>==</code> cũng được; ghép chuỗi với <code>null</code> ra chữ <code>&quot;null&quot;</code> như Java (dùng <code>str(x)</code> nếu muốn rỗng). Một dòng không có <code>return</code> thì cả dòng là giá trị.</li>
            <li>Field nào hàm nhắc tới được <b>tự tải thêm</b> khi xuất, không cần khai cột riêng — xem dòng “Hàm dùng”.</li>
            {!computed && <li>Ô <b>trống</b> mặc định giữ trống, hàm không chạy trên nó. Bật “áp cả cho ô trống” nếu muốn điền giá trị cho ô trống.</li>}
            <li>Thêm chuỗi trái / phải biến ô thành <b>chữ</b> (cột số sẽ không cộng được trong Excel).</li>
            <li>Hàm lỗi ở dòng nào thì việc xuất dừng lại và báo đúng dòng + giá trị (vd. gọi <code>.trim()</code> trên null). Quá 30 giây thì bị huỷ.</li>
          </ul>
        </HelpTip>
        <span style={{ flex: 1 }} />
        <button className="chip-btn" onClick={onClose} title="Thu lại">▲</button>
      </div>

      <div className="export-map-head">
        <b>Hàm</b>
        <span>viết như Java — bấm một mẫu để thay, bấm một field để chèn vào chỗ con trỏ</span>
        <RefSyntaxHelp joins={joinInfo} label="📖 Dùng dữ liệu tab / bảng khác?" />
      </div>
      <div className="export-fill-samples">
        {samples.map((x, k) => (
          <button key={k} className="chip-btn" disabled={disabled} title={`${x.code}\n\n${x.hint}`}
            onClick={() => set({ fn: x.code })}>{x.label}</button>
        ))}
        {code && <button className="chip-btn" disabled={disabled} onClick={() => set({ fn: '' })} title="Bỏ hàm">✕ bỏ hàm</button>}
      </div>
      {(chips.own.length > 0 || chips.joined.length > 0) && (
        <div className="export-fill-fields">
          {chips.own.length > 0 && <span className="xhint">Field dòng:</span>}
          {chips.own.map((f) => (
            <button key={f} className="export-fill-field" disabled={disabled} title={`Chèn ${fieldExpr(f, aliasOk)}`} onClick={() => insert(fieldExpr(f, aliasOk))}>{f}</button>
          ))}
          {joinInfo.map((jn) => {
            const mine = chips.joined.filter((f) => f.startsWith(`~${jn.alias}.`));
            if (!mine.length) return null;
            return [
              <span key={`h-${jn.alias}`} className="xhint" title={`Phép nối tên ngắn "${jn.alias}" — viết ~${jn.alias}.field`}><code>~{jn.alias}</code> = {jn.label}:</span>,
              ...mine.map((f) => (
                <button key={f} className="export-fill-field join" disabled={disabled} title={`Chèn ${fieldExpr(f, aliasOk)}`} onClick={() => insert(fieldExpr(f, aliasOk))}>{f.slice(2 + jn.alias.length)}</button>
              )),
            ];
          })}
        </div>
      )}
      <textarea
        ref={taRef}
        className="input mono export-fill-code"
        value={code}
        disabled={disabled}
        spellCheck={false}
        rows={Math.min(8, Math.max(2, code.split('\n').length + 1))}
        placeholder={computed
          ? 'vd.\nif (recordingFileCdn != null) return recordingFileCdn;\nreturn "https://cdn.abc.xyz/" + ~b.domainFusion + "/" + recordingFileName;'
          : 'vd.  v.toUpperCase()\nhoặc nhiều dòng:  if (num(v) > 100) return "Cao"; return "Thấp";'}
        onChange={(e) => set({ fn: e.target.value })}
        onKeyDown={(e) => {
          // Tab chèn 2 dấu cách thay vì nhảy ô — đang viết code.
          if (e.key === 'Tab' && !e.shiftKey) {
            e.preventDefault();
            const ta = e.currentTarget;
            const a = ta.selectionStart; const b = ta.selectionEnd;
            set({ fn: `${code.slice(0, a)}  ${code.slice(b)}` });
            requestAnimationFrame(() => ta.setSelectionRange(a + 2, a + 2));
          }
        }}
      />
      {refs && (
        <div className="export-fill-used">
          {usedText ? <>Hàm dùng: <code>{usedText}</code> — tự tải thêm khi xuất.</> : 'Hàm không dùng field nào.'}
          {refs.dynamicRow && <span className="xwarn"> ⚠ Có chỗ đọc <code>row</code> kiểu không dò được (row[x]…) — field đó phải có cột riêng mới được tải.</span>}
        </div>
      )}
      {hints.map((h) => <div key={h} className="export-refhint">⚠ {h}</div>)}
      {!joinInfo.length && (
        <div className="export-fill-used">
          Cần dữ liệu của tab / bảng khác? Bấm <b>🔗</b> ở cột khoá (vd. <code>tenantId</code>) hoặc “+ Lấy cột từ biến / tab” bên dưới,
          rồi trong hàm viết <code>~tên_ngắn.field</code> (vd. <code>~tenant.fullName</code>).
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
        {!computed && (
          <label className="export-fill-check" title="Mặc định ô trống giữ trống: không thêm chuỗi, không gọi hàm">
            <input type="checkbox" checked={!!fill.onEmpty} disabled={disabled} onChange={(e) => set({ onEmpty: e.target.checked })} />
            áp cả cho ô trống
          </label>
        )}
      </div>

      <div className="export-fill-preview">
        <div className="export-map-head">
          <b>Xem trước</b>
          <span>
            {sample?.loading ? 'đang tải 5 dòng đầu của dữ liệu thật…'
              : sample?.error ? `không tải được dòng mẫu: ${sample.error}`
                : sampleRows ? (sampleRows.length ? `${sampleRows.length} dòng đầu của dữ liệu sẽ xuất` : 'query không ra dòng nào') : ''}
          </span>
        </div>
        {preview && preview.length > 0 && (
          <table className={`export-fill-table${sample?.loading ? ' stale' : ''}`} title={sample?.loading ? 'Kết quả cũ — đang tải lại dòng mẫu' : undefined}><tbody>
            {preview.map((p) => (
              <tr key={p.n}>
                <td className="n">{p.n + 1}</td>
                {!computed && <td className="in" title={showValue(p.input)}>{showValue(p.input)}</td>}
                {!computed && <td className="arrow">→</td>}
                {'error' in p.out
                  ? <td className="out err">⚠ {p.out.error}</td>
                  : <td className="out" title={finalText(p.out) ?? ''}>{finalText(p.out)}</td>}
              </tr>
            ))}
          </tbody></table>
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
  );
}
