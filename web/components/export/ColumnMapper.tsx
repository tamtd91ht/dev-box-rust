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

import { useEffect, useState } from 'react';
import SuggestInput, { type SuggestOption } from '../SuggestInput';
import HelpTip from '../HelpTip';
import { previewCellFn } from '@/lib/cellFn';
import {
  COLUMN_FORMATS, DEFAULT_SEP, DEFAULT_TIME_PATTERN, NO_COLUMN_PATH, TIME_UNITS, hasFill, hasValueMap, isValidTimeZone,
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
  return columns.some((c) => c.path.trim() && c.path.trim() !== NO_COLUMN_PATH);
}

/** Draft → ReportColumn sạch để đưa vào buildReportXlsx. */
export function toReportColumns(columns: ColumnDraft[]): ReportColumn[] {
  return columns
    .filter((c) => c.path.trim())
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
}

export default function ColumnMapper(props: ColumnMapperProps) {
  const { columns, setColumns, fieldSuggestions, placeholder, disabled } = props;
  /** Cột đang mở bảng đổi giá trị — mỗi lúc chỉ một, modal không đủ chỗ cho nhiều. */
  const [openMap, setOpenMap] = useState<number | null>(null);
  /** Cột đang mở khung "Bổ sung dữ liệu cho ô". */
  const [openFill, setOpenFill] = useState<number | null>(null);

  const patch = (key: number, p: Partial<ColumnDraft>) =>
    setColumns((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));

  const addColumn = () =>
    setColumns((cs) => [...cs, { key: Math.max(0, ...cs.map((c) => c.key)) + 1, header: '', path: '', format: 'auto' }]);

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
                <input className="input" style={{ flex: "1 1 140px" }} value={c.header} placeholder="Tên cột (vd. Ngày tạo)"
                  disabled={disabled}
                  onChange={(e) => patch(c.key, { header: e.target.value })} />
                <div style={{ flex: "1.2 1 180px", minWidth: 0 }}>
                  <SuggestInput className="input mono" value={c.path} options={fieldSuggestions} placeholder={placeholder} disabled={disabled} showWhenEmpty
                    // Tên cột tự điền theo field; chỉ coi là "người dùng đã sửa tay" khi khác tên suy ra từ field hiện tại —
                    // nếu không, chữ đầu gõ dở ("c" → "C") sẽ khoá tên cột và chọn gợi ý xong không điền lại được.
                    onChange={(v) => patch(c.key, { path: v, header: !c.header || c.header === prettyHeader(c.path) ? prettyHeader(v) : c.header })} />
                </div>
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
                  disabled={disabled || c.path === NO_COLUMN_PATH}
                  title={'Ký tự phân cách khi field là list object.\nVD "deviceInfos.deviceId" có 3 phần tử, gõ "-" → ô Excel ra: id1-id2-id3.\nBỏ trống = ", "'}
                  onChange={(e) => patch(c.key, { sep: e.target.value })} />
                <button
                  className={`chip-btn export-mapbtn${mapped || c.wrap ? ' on' : ''}`}
                  disabled={disabled || c.path === NO_COLUMN_PATH}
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
                <button className="chip-btn" title="Bỏ cột" disabled={disabled || columns.length <= 1}
                  onClick={() => {
                    setColumns((cs) => cs.filter((x) => x.key !== c.key));
                    setOpenMap((k) => (k === c.key ? null : k));
                    setOpenFill((k) => (k === c.key ? null : k));
                  }}>✕</button>
              </div>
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
                  path={c.path}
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
      <div><button className="ghost sm" onClick={addColumn} disabled={disabled}>+ Thêm cột</button></div>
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
const FN_SAMPLES: Array<{ label: string; code: string; hint: string }> = [
  { label: 'VIẾT HOA', code: 'str(v).toUpperCase()', hint: 'abc → ABC' },
  { label: 'Bỏ khoảng trắng', code: 'str(v).trim()', hint: '"  a b  " → "a b"' },
  { label: 'Đệm số 0', code: 'pad(v, 6)', hint: '42 → 000042' },
  { label: 'Định dạng ngày', code: 'date(v, "dd/MM/yyyy HH:mm", "Asia/Ho_Chi_Minh")', hint: 'epoch / ISO → 09/12/2026 14:05' },
  { label: 'Tiền VN', code: 'money(v)', hint: '1234567.5 → 1.234.567,5' },
  { label: 'Che bớt', code: 'str(v).slice(0, 3) + "****" + str(v).slice(-3)', hint: '0912345678 → 091****678' },
  { label: 'Ghép field khác', code: 'v + " - " + str(get(row, "name"))', hint: 'lấy thêm field của cùng dòng' },
  { label: 'Nếu… thì…', code: 'v === "active" ? "Đang dùng" : "Ngừng"', hint: 'điều kiện ba ngôi' },
  { label: 'Nhiều dòng', code: 'if (num(v) === null) return "?";\nif (num(v) >= 1000000) return "Lớn";\nreturn "Nhỏ";', hint: 'thân hàm có return' },
];

/** Giá trị thử: gõ số / true / [..] / {..} thì hiểu theo JSON, còn lại là chuỗi. */
function parseTestValue(s: string): unknown {
  if (s === '') return '';
  try { return JSON.parse(s); } catch { return s; }
}

const showValue = (v: unknown) => (v === null || v === undefined ? '(trống)' : typeof v === 'string' ? v : JSON.stringify(v));

/**
 * Khung "Bổ sung dữ liệu cho ô": thêm trái / phải + hàm JS, xem trước ngay lúc gõ (chạy trong worker có hạn giờ).
 */
function FillEditor({ value, path, disabled, onChange, onClose }: {
  value?: CellFill;
  path: string;
  disabled?: boolean;
  onChange: (fill: CellFill) => void;
  onClose: () => void;
}) {
  const fill = value ?? {};
  const set = (p: Partial<CellFill>) => onChange({ ...fill, ...p });
  const [test, setTest] = useState('');
  const [out, setOut] = useState<{ value: unknown } | { error: string } | null>(null);
  const code = fill.fn ?? '';

  // Xem trước: debounce nhẹ, chạy trong worker (vòng lặp vô hạn chỉ làm ô xem trước báo quá giờ, không treo app).
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      const v = parseTestValue(test);
      const row = path ? { [path.split('.')[0]]: v } : {};
      const r = code.trim() ? await previewCellFn(code, v, row, !!fill.onEmpty) : { value: v };
      if (alive) setOut(r);
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [code, test, path, fill.onEmpty]);

  const finalText = out && 'value' in out
    ? (out.value === null || out.value === '' || out.value === undefined) && !fill.onEmpty
      ? '(trống)'
      : `${fill.prefix ?? ''}${out.value === null || out.value === undefined ? '' : typeof out.value === 'string' ? out.value : JSON.stringify(out.value)}${fill.suffix ?? ''}`
    : null;

  return (
    <div className="export-map export-fill">
      <div className="export-map-head">
        <b>Bổ sung dữ liệu cho ô</b>
        <span>thêm chuỗi trái / phải, hoặc gọi hàm tự viết</span>
        <HelpTip title="Bổ sung dữ liệu cho ô — cách dùng" width={560}>
          <p><b>Thứ tự xử lý một ô:</b> giá trị gốc → đổi giá trị (⋯) → <b>hàm</b> → định dạng cột → <b>thêm trái / phải</b>.</p>
          <p><b>Hàm viết bằng JavaScript</b> — một biểu thức (<code>str(v).toUpperCase()</code>) hoặc nhiều dòng có <code>return</code>.
            Cú pháp gần Java: <code>v.substring(0, 3)</code>, <code>a ? b : c</code>, <code>if / else</code>; khác Java: chuỗi có
            <code>.length</code> (không có ngoặc), so sánh bằng <code>===</code>.</p>
          <table className="qv-syntax"><tbody>
            <tr><td><code>v</code></td><td>giá trị của ô (field là list thì <code>v</code> là mảng)</td></tr>
            <tr><td><code>row</code></td><td>nguyên dòng dữ liệu — <code>row.status</code>, <code>get(row, "profile.phone")</code></td></tr>
            <tr><td><code>i</code></td><td>số thứ tự dòng, từ 0</td></tr>
            <tr><td><code>str(v)</code> · <code>num(v)</code></td><td>chuỗi an toàn (trống → "") · số hoặc null</td></tr>
            <tr><td><code>pad(v, 6)</code></td><td>đệm số 0 bên trái → 000042</td></tr>
            <tr><td><code>date(v, "dd/MM/yyyy", tz)</code></td><td>epoch giây/ms hoặc chuỗi ISO → ngày theo pattern</td></tr>
            <tr><td><code>money(v)</code></td><td>số kiểu Việt Nam 1.234.567,5</td></tr>
            <tr><td><code>join(v, " | ")</code> · <code>empty(v)</code></td><td>nối mảng · kiểm ô rỗng</td></tr>
          </tbody></table>
          <ul className="qv-notes">
            <li>Ô <b>trống</b> mặc định giữ trống, hàm không chạy trên nó (khỏi phải kiểm null). Bật “áp cả ô trống” nếu muốn điền giá trị cho ô trống.</li>
            <li>Thêm chuỗi trái / phải biến ô thành <b>chữ</b> (cột số sẽ không cộng được trong Excel).</li>
            <li>Hàm lỗi ở dòng nào thì việc xuất dừng lại và báo đúng dòng + giá trị. Hàm chạy trong luồng riêng, quá 30 giây thì bị huỷ.</li>
            <li>Cấu hình (kể cả hàm) được lưu cùng “cấu hình xuất” để dùng lại.</li>
          </ul>
        </HelpTip>
        <span style={{ flex: 1 }} />
        <button className="chip-btn" onClick={onClose} title="Thu lại">▲</button>
      </div>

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
        <label className="export-fill-check" title="Mặc định ô trống giữ trống: không thêm chuỗi, không gọi hàm">
          <input type="checkbox" checked={!!fill.onEmpty} disabled={disabled} onChange={(e) => set({ onEmpty: e.target.checked })} />
          áp cả cho ô trống
        </label>
      </div>

      <div className="export-map-head">
        <b>Hàm</b>
        <span>JavaScript · biến <code>v</code>, <code>row</code>, <code>i</code> — bấm một mẫu để chèn</span>
      </div>
      <div className="export-fill-samples">
        {FN_SAMPLES.map((x) => (
          <button key={x.label} className="chip-btn" disabled={disabled} title={`${x.code}\n\n${x.hint}`}
            onClick={() => set({ fn: x.code })}>{x.label}</button>
        ))}
        {code && <button className="chip-btn" disabled={disabled} onClick={() => set({ fn: '' })} title="Bỏ hàm">✕ bỏ hàm</button>}
      </div>
      <textarea
        className="input mono export-fill-code"
        value={code}
        disabled={disabled}
        spellCheck={false}
        rows={Math.min(8, Math.max(2, code.split('\n').length + 1))}
        placeholder={'vd.  str(v).toUpperCase()\nhoặc nhiều dòng:  if (v > 100) return "Cao"; return "Thấp";'}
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

      <div className="export-fill-try">
        <span className="xhint">Thử với giá trị</span>
        <input className="input mono" value={test} disabled={disabled} placeholder='vd. 0912345678 · 1733720000 · "abc"'
          title="Gõ số / true / [..] / {..} thì hiểu theo JSON, còn lại là chuỗi"
          onChange={(e) => setTest(e.target.value)} />
        <span className="export-map-arrow">→</span>
        {out && 'error' in out
          ? <span className="export-fill-out err">⚠ {out.error}</span>
          : <span className="export-fill-out" title={out && 'value' in out ? showValue(out.value) : ''}>{finalText ?? '…'}</span>}
      </div>
    </div>
  );
}
