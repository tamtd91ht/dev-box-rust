// Kéo di chuyển dòng/cột trong Univer THẬT (headless) → shiftRef (lib/chartRef) phải đưa từng tham chiếu biểu đồ
// tới đúng ô đang chứa giá trị cũ của nó. Chạy: npm run check:chart-ref

import { Univer, LocaleType, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import '@univerjs/sheets/facade';
import { shiftRef, parseRef, type GridShift } from '../lib/chartRef';

(async () => {
  let bad = 0, total = 0;
  const cases: [number, number, number][] = [[1, 2, 5], [3, 4, 0], [0, 0, 6], [2, 2, 3], [4, 5, 1], [0, 2, 8], [5, 7, 2]];
  for (const axis of ['row', 'col'] as const) {
    for (const [s, e, dest] of cases) {
      const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } });
      univer.registerPlugin(UniverSheetsPlugin);
      const cellData: Record<number, Record<number, { v: number }>> = {};
      for (let i = 0; i < 10; i++) {
        if (axis === 'row') cellData[i] = { 0: { v: i + 1 } };
        else (cellData[0] ??= {})[i] = { v: i + 1 };
      }
      univer.createUnit(UniverInstanceType.UNIVER_SHEET, { id: 'w', sheetOrder: ['s'], sheets: { s: { id: 's', name: 'S', rowCount: 30, columnCount: 30, cellData } } } as never);
      const api = FUniver.newAPI(univer);
      const wb = api.getActiveWorkbook()!;
      const ws = wb.getActiveSheet();
      let shift: GridShift | null = null;
      wb.onCommandExecuted((c) => {
        if (c.id !== `sheet.mutation.move-${axis === 'row' ? 'rows' : 'columns'}`) return;
        const p = c.params as { sourceRange: { startRow: number; endRow: number; startColumn: number; endColumn: number }; targetRange: { startRow: number; startColumn: number } };
        shift = axis === 'row'
          ? { sheet: 'S', axis, op: 'move', start: p.sourceRange.startRow, end: p.sourceRange.endRow, to: p.targetRange.startRow }
          : { sheet: 'S', axis, op: 'move', start: p.sourceRange.startColumn, end: p.sourceRange.endColumn, to: p.targetRange.startColumn };
      });
      if (axis === 'row') await ws.moveRows(ws.getRange(s, 0, e - s + 1, 1), dest);
      else await ws.moveColumns(ws.getRange(0, s, 1, e - s + 1), dest);
      if (!shift) { console.log('✗ không bắt được mutation', axis, s, e, dest); bad++; continue; }
      for (let k = 1; k <= 10; k++) {
        total++;
        const f = axis === 'row' ? `S!$A$${k}` : `S!$${String.fromCharCode(64 + k)}$1`;
        const g = shiftRef(f, 'S', shift)!;
        const r = parseRef(g)!;
        const v = ws.getRange(r.r1 - 1, r.c1 - 1).getValue();
        if (v !== k) { bad++; console.log(`✗ ${axis} move ${s}..${e}→${dest}: ${f} → ${g} chứa ${v}, cần ${k}`); }
      }
      univer.dispose();
    }
  }
  console.log(bad ? `THẤT BẠI ${bad}/${total}` : `OK ${total} tham chiếu đi đúng theo ô`);
  process.exit(bad ? 1 : 0);
})();
