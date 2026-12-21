'use client';

// Biểu đồ gốc của Excel trong tab Excel. Univer bản mã nguồn mở không có biểu đồ, nên server đọc
// xl/charts/*.xml (lib/xlsxCharts) và ở đây vẽ lại bằng SVG thuần trong một ngăn bên phải lưới, theo sheet đang
// mở. Sửa ô (kể cả ô công thức được tính lại) thì biểu đồ vẽ lại ngay: mỗi chuỗi giữ công thức tham chiếu ô
// (`refs`), ở đây đọc lại các vùng đó từ Univer sau mỗi đợt thay đổi giá trị. Lưu từ app vẫn không ghi lại biểu đồ
// (ExcelJS không hỗ trợ).

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SheetChart, ChartSeries } from '@/lib/xlsxCharts';
import { parseRef } from '@/lib/chartRef';
import type { UniverHandle } from './UniverSheet';

type Api = UniverHandle['api'];

/** Đọc một vùng tham chiếu từ Univer → mảng phẳng (dòng rồi cột). null nếu không đọc được. */
function readLive(api: Api, f: string, chartSheet: string): (string | number | null)[] | null {
  const r = parseRef(f);
  if (!r) return null;
  try {
    const ws = api.getActiveWorkbook()?.getSheetByName(r.sheet ?? chartSheet);
    if (!ws) return null;
    const rows = ws.getRange(r.r1 - 1, r.c1 - 1, r.r2 - r.r1 + 1, r.c2 - r.c1 + 1).getValues();
    return rows.flat().map((v) => (v == null || v === '' ? null : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v));
  } catch {
    return null;
  }
}

const num = (v: string | number | null): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v == null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Số liệu hiện tại trong lưới cho mọi chuỗi có tham chiếu ô; chuỗi / vùng không đọc được giữ số liệu lúc mở. */
export function liveCharts(charts: SheetChart[], api: Api): SheetChart[] {
  return charts.map((c) => ({
    ...c,
    series: c.series.map((s) => {
      if (!s.refs) return s;
      const name = s.refs.name ? readLive(api, s.refs.name, c.sheet) : null;
      const cats = s.refs.cat ? readLive(api, s.refs.cat, c.sheet) : null;
      const vals = s.refs.val ? readLive(api, s.refs.val, c.sheet) : null;
      return {
        ...s,
        name: name?.[0] != null ? String(name[0]) : s.name,
        categories: cats ? cats.map((v) => (v == null ? '' : String(v))) : s.categories,
        values: vals ? vals.map(num) : s.values,
      };
    }),
  }));
}

/** Bảng màu mặc định của Office. */
const PALETTE = ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#264478', '#9E480E', '#636363', '#997300'];
const W = 360;
const H = 220;
const PAD = { l: 44, r: 10, t: 8, b: 34 };

const fmt = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${+(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${+(n / 1e3).toFixed(1)}K`;
  return `${+n.toFixed(2)}`;
};

/** Mốc trục "đẹp" (1/2/5 × 10^k). */
function ticks(min: number, max: number, n = 5): number[] {
  if (min === max) { max = min + 1; }
  const raw = (max - min) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

const colorOf = (s: ChartSeries, i: number) => s.color ?? PALETTE[i % PALETTE.length];

function Legend({ items }: { items: { name: string; color: string }[] }) {
  if (items.length < 2) return null;
  return (
    <div className="xl-chart-legend">
      {items.map((it, i) => (
        <span key={i}><i style={{ background: it.color }} />{it.name}</span>
      ))}
    </div>
  );
}

/** Cột / thanh / đường / vùng — chung khung trục. */
function Cartesian({ chart }: { chart: SheetChart }) {
  const { series, kind, grouping } = chart;
  const horizontal = kind === 'bar';
  const stacked = grouping === 'stacked' || grouping === 'percentStacked';
  const percent = grouping === 'percentStacked';
  const n = Math.max(0, ...series.map((s) => s.values.length));
  const cats = Array.from({ length: n }, (_, i) => series.find((s) => s.categories[i])?.categories[i] ?? `${i + 1}`);

  // Giá trị vẽ (đã cộng dồn nếu stacked).
  const totals = Array.from({ length: n }, (_, i) => series.reduce((t, s) => t + Math.abs(s.values[i] ?? 0), 0));
  const base: number[][] = [];
  const top: number[][] = [];
  const acc = Array(n).fill(0);
  series.forEach((s, si) => {
    base[si] = []; top[si] = [];
    for (let i = 0; i < n; i++) {
      let v = s.values[i] ?? 0;
      if (percent) v = totals[i] ? (v / totals[i]) * 100 : 0;
      if (stacked && kind !== 'line') { base[si][i] = acc[i]; acc[i] += v; top[si][i] = acc[i]; }
      else { base[si][i] = 0; top[si][i] = v; }
    }
  });
  const all = top.flat().concat(base.flat(), [0]);
  const tk = ticks(Math.min(...all), Math.max(...all));
  const lo = tk[0], hi = tk[tk.length - 1];

  const pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
  const vPos = (v: number) => (horizontal ? PAD.l + ((v - lo) / (hi - lo)) * pw : PAD.t + ph - ((v - lo) / (hi - lo)) * ph);
  const band = (horizontal ? ph : pw) / Math.max(n, 1);
  const cPos = (i: number) => (horizontal ? PAD.t + band * (i + 0.5) : PAD.l + band * (i + 0.5));
  const bars = kind === 'column' || kind === 'bar';
  const groupW = band * 0.7;
  const barW = stacked ? groupW : groupW / Math.max(series.length, 1);
  const labelEvery = Math.ceil(n / (horizontal ? 12 : 8));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="xl-chart-svg" role="img" aria-label={chart.title || 'Biểu đồ'}>
      {tk.map((v) => {
        const p = vPos(v);
        return horizontal ? (
          <g key={v}><line x1={p} x2={p} y1={PAD.t} y2={PAD.t + ph} stroke="#e5e5e5" />
            <text x={p} y={H - PAD.b + 12} textAnchor="middle" className="xl-chart-tick">{fmt(v)}{percent ? '%' : ''}</text></g>
        ) : (
          <g key={v}><line x1={PAD.l} x2={PAD.l + pw} y1={p} y2={p} stroke="#e5e5e5" />
            <text x={PAD.l - 4} y={p + 3} textAnchor="end" className="xl-chart-tick">{fmt(v)}{percent ? '%' : ''}</text></g>
        );
      })}
      {cats.map((c, i) => (i % labelEvery ? null : horizontal ? (
        <text key={i} x={PAD.l - 4} y={cPos(i) + 3} textAnchor="end" className="xl-chart-tick">{c.length > 8 ? `${c.slice(0, 7)}…` : c}</text>
      ) : (
        <text key={i} x={cPos(i)} y={H - PAD.b + 12} textAnchor="middle" className="xl-chart-tick">{c.length > 10 ? `${c.slice(0, 9)}…` : c}</text>
      )))}
      {series.map((s, si) => {
        const color = colorOf(s, si);
        if (bars) {
          return s.values.map((raw, i) => {
            if (raw == null) return null;
            const a = vPos(base[si][i]), b = vPos(top[si][i]);
            const off = cPos(i) - groupW / 2 + (stacked ? 0 : barW * si);
            const tip = <title>{`${s.name} · ${cats[i]}: ${raw.toLocaleString('vi')}`}</title>;
            return horizontal
              ? <rect key={i} x={Math.min(a, b)} y={off} width={Math.abs(b - a)} height={barW * 0.92} fill={color}>{tip}</rect>
              : <rect key={i} x={off} y={Math.min(a, b)} width={barW * 0.92} height={Math.abs(b - a)} fill={color}>{tip}</rect>;
          });
        }
        const pts = s.values.map((v, i) => (v == null ? null : [cPos(i), vPos(top[si][i])] as const));
        const segs: string[] = [];
        let cur = '';
        pts.forEach((p) => { if (!p) { if (cur) segs.push(cur); cur = ''; } else cur += `${cur ? 'L' : 'M'}${p[0]},${p[1]}`; });
        if (cur) segs.push(cur);
        if (kind === 'area') {
          const lower = pts.map((p, i) => (p ? `L${p[0]},${vPos(base[si][i])}` : '')).reverse().join('');
          const first = pts.find(Boolean);
          return first ? <path key={si} d={`${segs.join('')}${lower}Z`} fill={color} fillOpacity={stacked ? 0.9 : 0.55} stroke={color} /> : null;
        }
        return (
          <g key={si}>
            {segs.map((d, k) => <path key={k} d={d} fill="none" stroke={color} strokeWidth={2} />)}
            {pts.map((p, i) => p && (
              <circle key={i} cx={p[0]} cy={p[1]} r={n > 40 ? 1.5 : 3} fill={color}>
                <title>{`${s.name} · ${cats[i]}: ${(s.values[i] ?? 0).toLocaleString('vi')}`}</title>
              </circle>
            ))}
          </g>
        );
      })}
      <line x1={PAD.l} x2={PAD.l} y1={PAD.t} y2={PAD.t + ph} stroke="#bfbfbf" />
      <line x1={PAD.l} x2={PAD.l + pw} y1={PAD.t + ph} y2={PAD.t + ph} stroke="#bfbfbf" />
    </svg>
  );
}

function Pie({ chart }: { chart: SheetChart }) {
  const s = chart.series[0];
  const vals = s.values.map((v) => Math.max(0, v ?? 0));
  const total = vals.reduce((a, b) => a + b, 0);
  const cx = W / 2, cy = H / 2, r = H / 2 - 12, inner = chart.kind === 'doughnut' ? r * 0.5 : 0;
  let ang = -Math.PI / 2;
  const pt = (a: number, rr: number) => `${cx + rr * Math.cos(a)},${cy + rr * Math.sin(a)}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="xl-chart-svg" role="img" aria-label={chart.title || 'Biểu đồ tròn'}>
      {total > 0 && vals.map((v, i) => {
        if (!v) return null;
        const a0 = ang, a1 = ang + (v / total) * Math.PI * 2;
        ang = a1;
        const large = a1 - a0 > Math.PI ? 1 : 0;
        const full = v === total;
        const d = full
          ? `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0${inner ? `M${cx - inner},${cy}a${inner},${inner} 0 1,1 ${2 * inner},0a${inner},${inner} 0 1,1 ${-2 * inner},0` : ''}`
          : inner
            ? `M${pt(a0, r)}A${r},${r} 0 ${large},1 ${pt(a1, r)}L${pt(a1, inner)}A${inner},${inner} 0 ${large},0 ${pt(a0, inner)}Z`
            : `M${cx},${cy}L${pt(a0, r)}A${r},${r} 0 ${large},1 ${pt(a1, r)}Z`;
        const mid = (a0 + a1) / 2;
        const pctv = (v / total) * 100;
        const lr = inner ? (r + inner) / 2 : r * 0.62;
        return (
          <g key={i}>
            <path d={d} fill={PALETTE[i % PALETTE.length]} stroke="#fff" strokeWidth={1} fillRule="evenodd">
              <title>{`${s.categories[i] || i + 1}: ${v.toLocaleString('vi')} (${pctv.toFixed(1)}%)`}</title>
            </path>
            {pctv >= 6 && <text x={cx + lr * Math.cos(mid)} y={cy + lr * Math.sin(mid) + 3} textAnchor="middle" className="xl-chart-pct">{pctv.toFixed(0)}%</text>}
          </g>
        );
      })}
    </svg>
  );
}

function Scatter({ chart }: { chart: SheetChart }) {
  const pts = chart.series.map((s) => s.values.map((y, i) => {
    const x = Number(s.categories[i]);
    return y == null ? null : [Number.isFinite(x) && s.categories[i] !== '' ? x : i + 1, y] as const;
  }));
  const xs = pts.flat().filter(Boolean).map((p) => p![0]);
  const ys = pts.flat().filter(Boolean).map((p) => p![1]);
  if (!xs.length) return <Empty />;
  const tx = ticks(Math.min(...xs), Math.max(...xs)), ty = ticks(Math.min(0, ...ys), Math.max(...ys));
  const pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
  const X = (v: number) => PAD.l + ((v - tx[0]) / (tx[tx.length - 1] - tx[0])) * pw;
  const Y = (v: number) => PAD.t + ph - ((v - ty[0]) / (ty[ty.length - 1] - ty[0])) * ph;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="xl-chart-svg" role="img" aria-label={chart.title || 'Biểu đồ phân tán'}>
      {ty.map((v) => <g key={`y${v}`}><line x1={PAD.l} x2={PAD.l + pw} y1={Y(v)} y2={Y(v)} stroke="#e5e5e5" /><text x={PAD.l - 4} y={Y(v) + 3} textAnchor="end" className="xl-chart-tick">{fmt(v)}</text></g>)}
      {tx.map((v) => <text key={`x${v}`} x={X(v)} y={H - PAD.b + 12} textAnchor="middle" className="xl-chart-tick">{fmt(v)}</text>)}
      {pts.map((ser, si) => ser.map((p, i) => p && (
        <circle key={`${si}-${i}`} cx={X(p[0])} cy={Y(p[1])} r={3} fill={colorOf(chart.series[si], si)}>
          <title>{`${chart.series[si].name}: (${p[0]}, ${p[1]})`}</title>
        </circle>
      )))}
      <line x1={PAD.l} x2={PAD.l} y1={PAD.t} y2={PAD.t + ph} stroke="#bfbfbf" />
      <line x1={PAD.l} x2={PAD.l + pw} y1={PAD.t + ph} y2={PAD.t + ph} stroke="#bfbfbf" />
    </svg>
  );
}

const Empty = () => <div className="xl-chart-empty">Biểu đồ không có số liệu đọc được.</div>;

/** Nút sửa/xoá trên mỗi thẻ (chỉ khi file ghi được). */
export interface ChartActions {
  onEdit: (c: SheetChart) => void;
  onDelete: (c: SheetChart) => void;
  /** Biểu đồ này sửa được không (loại lạ / chuỗi không có vùng ô thì chỉ xoá được). */
  editable: (c: SheetChart) => boolean;
  /** Đã sửa trong app mà chưa lưu. */
  pending: (c: SheetChart) => boolean;
}

function ChartCard({ chart, actions }: { chart: SheetChart; actions?: ChartActions }) {
  const hasData = chart.series.some((s) => s.values.some((v) => v != null));
  const pie = chart.kind === 'pie' || chart.kind === 'doughnut';
  // Radar / loại chưa hỗ trợ: vẽ tạm dạng cột để vẫn xem được số liệu.
  const shown: SheetChart = chart.kind === 'radar' || chart.kind === 'other' ? { ...chart, kind: 'column' } : chart;
  const legend = pie
    ? (chart.series[0]?.categories ?? []).map((c, i) => ({ name: c || `${i + 1}`, color: PALETTE[i % PALETTE.length] }))
    : chart.series.map((s, i) => ({ name: s.name, color: colorOf(s, i) }));
  return (
    <figure className="xl-chart-card">
      <figcaption>
        <b>{chart.title || 'Biểu đồ'}</b>
        {actions?.pending(chart) && <span className="xl-chart-pending" title="Đã sửa, chưa lưu vào file">●</span>}
        {chart.anchor && <span className="xl-chart-at">ô {chart.anchor}</span>}
        {actions && (
          <span className="xl-chart-btns">
            <button type="button" onClick={() => actions.onEdit(chart)} disabled={!actions.editable(chart)}
              title={actions.editable(chart) ? 'Sửa biểu đồ' : 'Biểu đồ này không sửa được trong app (loại lạ hoặc số liệu không lấy từ vùng ô) — chỉ xoá được'}>✎</button>
            <button type="button" onClick={() => actions.onDelete(chart)} title="Xoá biểu đồ">🗑</button>
          </span>
        )}
      </figcaption>
      {!hasData ? <Empty /> : pie ? <Pie chart={shown} /> : shown.kind === 'scatter' ? <Scatter chart={shown} /> : <Cartesian chart={shown} />}
      <Legend items={pie && legend.length === 1 ? [] : legend} />
      {shown !== chart && <div className="xl-chart-note">Loại “{chart.rawType}” chưa hỗ trợ — hiển thị tạm dạng cột.</div>}
    </figure>
  );
}

/**
 * Ngăn biểu đồ bên phải lưới. `sheet` = tên sheet đang mở (null = chưa biết → hiện tất cả). `api` = Univer đã sẵn
 * sàng → số liệu theo lưới hiện tại; null → số liệu lúc mở file.
 */
export default function SheetCharts({ charts, sheet, api, actions, onAdd, editor, defaultOpen = true }: {
  charts: SheetChart[];
  sheet: string | null;
  api: Api | null;
  /** Có = cho sửa / xoá (file .xlsx, ghi được). */
  actions?: ChartActions;
  /** Có = nút "+ Biểu đồ mới". */
  onAdd?: () => void;
  /** Khung sửa đang mở — hiện thay danh sách. */
  editor?: ReactNode;
  /** Mở sẵn ngăn (file không có biểu đồ thì để thu gọn). */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => { if (editor) setOpen(true); }, [editor]);
  /** Tăng sau mỗi đợt đổi giá trị ô (gõ, dán, xoá, công thức tính lại) — gom 250 ms rồi đọc lại một lần. */
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!api) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    try {
      const sub = api.addEvent(api.Event.SheetValueChanged, () => {
        if (t) clearTimeout(t);
        t = setTimeout(() => setTick((n) => n + 1), 250);
      });
      return () => { sub.dispose(); if (t) clearTimeout(t); };
    } catch {
      return undefined; // không theo dõi được → giữ số liệu lúc mở
    }
  }, [api]);
  const live = useMemo(() => (api ? liveCharts(charts, api) : charts),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tick: đọc lại khi ô đổi
    [charts, api, tick]);
  const mine = useMemo(() => (sheet == null ? live : live.filter((c) => c.sheet === sheet)), [live, sheet]);
  const others = charts.length - mine.length;
  if (!open) {
    return (
      <button type="button" className="xl-charts-tab" onClick={() => setOpen(true)} title="Hiện biểu đồ">
        📊 Biểu đồ ({mine.length})
      </button>
    );
  }
  return (
    <aside className="xl-charts" aria-label="Biểu đồ trong sheet">
      <header>
        <span>📊 Biểu đồ {sheet != null && <>— {sheet}</>} ({mine.length})</span>
        {onAdd && !editor && <button type="button" className="xl-charts-add" onClick={onAdd} title="Tạo biểu đồ từ vùng đang chọn trên lưới">+ Mới</button>}
        <button type="button" onClick={() => setOpen(false)} title="Ẩn ngăn biểu đồ" aria-label="Ẩn ngăn biểu đồ">×</button>
      </header>
      <div className="xl-charts-list">
        {editor ?? (
          <>
            {mine.map((c) => <ChartCard key={c.id} chart={c} actions={actions} />)}
            {!mine.length && <div className="xl-chart-empty">Sheet này không có biểu đồ.{others ? ` ${others} biểu đồ ở sheet khác.` : ''}{onAdd ? ' Chọn vùng số liệu trên lưới rồi bấm “+ Mới”.' : ''}</div>}
          </>
        )}
      </div>
      <footer>{api ? 'Cập nhật theo ô đang sửa' : 'Số liệu lúc mở file'}{actions ? ' · sửa xong bấm Lưu để ghi vào file' : ''}</footer>
    </aside>
  );
}
