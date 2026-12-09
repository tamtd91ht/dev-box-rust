// Lập lô chạy HÀM của các cột xuất Excel — dùng chung cho lúc xuất (ExportDialog) và ô xem trước (ColumnMapper).
//
// Hàm của cột được tham chiếu cột khác bằng [Tên cột] (như công thức Excel):
//     if ([Cột 1] != "") return [Cột 1];
//     return "https://" + [Cột 1] + "/" + [Cột 2];
// Giá trị của cột được tham chiếu = giá trị TRƯỚC định dạng cột và trước chuỗi thêm trái / phải: cột thường là giá trị
// field (đã qua bảng đổi giá trị), cột có hàm là kết quả hàm của nó, cột STT là số thứ tự. Cột có hàm chạy theo thứ tự
// phụ thuộc; tham chiếu vòng (A dùng B, B dùng A) hoặc tự tham chiếu bị chặn trước khi chạy.

import { fnRefs, translateFn, unknownColRefs, type CellFnJob } from './cellFnCore';
import { COMPUTED_PATH, NO_COLUMN_PATH, columnInput, type ReportColumn } from './mongoReport';

export interface PlanItem { id: number; col: ReportColumn }

/** Lập lô: các cột có hàm (xếp theo phụ thuộc) + giá trị của cột thường được tham chiếu. `only` = chỉ cột đó và cột nó cần. */
export function planColumnFns(
  items: PlanItem[],
  rows: Record<string, unknown>[],
  aliases: string[],
  opts: { only?: number; perRow?: boolean } = {},
): { job: CellFnJob; ids: number[] } | { error: string } {
  const headers = items.map((x) => x.col.header.trim()).filter(Boolean);
  const byHeader = new Map<string, PlanItem>();
  for (const it of items) { const h = it.col.header.trim(); if (h && !byHeader.has(h)) byHeader.set(h, it); }
  const hasFn = (it: PlanItem) => it.col.path !== NO_COLUMN_PATH && !!it.col.fill?.fn?.trim();
  const deps = new Map<number, string[]>();
  for (const it of items) {
    if (!hasFn(it)) continue;
    // [Tên] không khớp cột nào (đổi tên cột sau khi viết hàm…) — chặn, đừng để ra giá trị rác.
    const bad = unknownColRefs(it.col.fill!.fn!, headers);
    if (bad.length && (opts.only === undefined || opts.only === it.id)) {
      return { error: `Cột "${it.col.header}": không có cột ${bad.map((b) => `[${b.name}]`).join(', ')} — tên cột đã đổi? Các cột: ${headers.map((h) => `[${h}]`).join(', ')}` };
    }
    deps.set(it.id, translateFn(it.col.fill!.fn!, aliases, headers).colRefs);
  }

  // Thứ tự chạy (DFS) + chặn vòng.
  const order: PlanItem[] = [];
  const state = new Map<number, 'doing' | 'done'>();
  const plainRefs = new Set<string>();
  const visit = (it: PlanItem, stack: string[]): string | null => {
    const st = state.get(it.id);
    if (st === 'done') return null;
    const name = it.col.header.trim();
    if (st === 'doing') return `Cột tham chiếu vòng: ${[...stack.slice(stack.indexOf(name)), name].map((x) => `[${x}]`).join(' → ')} — bỏ một chiều để hết vòng lặp`;
    state.set(it.id, 'doing');
    for (const d of deps.get(it.id) ?? []) {
      if (d === name) return `Cột [${name}] không dùng được chính nó`;
      const dep = byHeader.get(d);
      if (!dep) continue;
      if (hasFn(dep)) { const e = visit(dep, [...stack, name]); if (e) return e; }
      else plainRefs.add(d);
    }
    state.set(it.id, 'done');
    order.push(it);
    return null;
  };
  const roots = opts.only !== undefined ? items.filter((x) => x.id === opts.only && hasFn(x)) : items.filter(hasFn);
  for (const it of roots) { const e = visit(it, []); if (e) return { error: e }; }

  const colValues: Record<string, unknown[]> = {};
  for (const h of plainRefs) {
    const c = byHeader.get(h)!.col;
    colValues[h] = rows.map((d, i) => (c.path === NO_COLUMN_PATH ? i + 1 : columnInput(d, c)));
  }
  // Gửi nguyên dòng sang worker khi hàm cần (field / dữ liệu nối) — không thì chỉ gửi giá trị của ô.
  const needRow = order.some(({ col }) => {
    if (col.path === COMPUTED_PATH) return true;
    const r = fnRefs(col.fill!.fn!, aliases, headers);
    return r.fields.length > 0 || Object.keys(r.joins).length > 0 || r.dynamicRow || /\b(row|get|all)\b/.test(col.fill!.fn!);
  });
  return {
    ids: order.map((x) => x.id),
    job: {
      // Cột tính toán không có giá trị ô → hàm luôn chạy.
      cols: order.map(({ id, col }) => ({
        id, label: col.header.trim(), code: col.fill!.fn!, onEmpty: col.path === COMPUTED_PATH || !!col.fill!.onEmpty,
        values: rows.map((d) => columnInput(d, col)),
      })),
      rows: needRow ? rows : null,
      aliases,
      headers,
      colValues,
      perRow: opts.perRow,
    },
  };
}
