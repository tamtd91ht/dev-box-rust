'use client';

// Chạy hàm tự viết của cột xuất Excel trong Web Worker, có hạn giờ (xem lib/cellFnCore cho hợp đồng của hàm).

import { fnErrorOf, runCellFnJob, type CellFnJob, type CellFnReply } from './cellFnCore';

/** Hạn cho cả lô khi xuất (100.000 dòng × vài cột chạy chưa tới 1 giây — quá hạn gần như chắc là vòng lặp vô hạn). */
export const CELL_FN_TIMEOUT_MS = 30_000;
/** Hạn cho xem trước lúc gõ. */
export const CELL_FN_PREVIEW_TIMEOUT_MS = 1_500;

function makeWorker(): Worker | null {
  try { return new Worker(new URL('./cellFn.worker.ts', import.meta.url)); }
  catch { return null; }
}

/** Chạy lô trong worker; không tạo được worker thì chạy tại chỗ (mất bảo vệ vòng lặp vô hạn, vẫn đúng kết quả). */
export function runCellFns(job: CellFnJob, timeoutMs = CELL_FN_TIMEOUT_MS): Promise<CellFnReply> {
  const w = makeWorker();
  if (!w) return Promise.resolve(runCellFnJob(job));
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      w.terminate();
      resolve({ ok: false, error: `Hàm của cột chạy quá ${Math.round(timeoutMs / 1000)} giây — có vòng lặp vô hạn không? (${job.cols.map((c) => `"${c.label}"`).join(', ')})` });
    }, timeoutMs);
    w.onmessage = (e: MessageEvent<CellFnReply>) => { clearTimeout(timer); w.terminate(); resolve(e.data); };
    w.onerror = (e) => { clearTimeout(timer); w.terminate(); resolve({ ok: false, error: e.message || 'worker lỗi' }); };
    w.postMessage(job);
  });
}

/** Xem trước trên nhiều dòng một lượt (một worker): mỗi ô là giá trị hoặc lỗi của riêng dòng đó. */
export async function previewCellFnRows(code: string, values: unknown[], rows: unknown[], onEmpty: boolean, aliases: string[] = []): Promise<Array<{ value: unknown } | { error: string }> | { error: string }> {
  const r = await runCellFns({ cols: [{ id: 0, label: 'xem trước', code, onEmpty, values }], rows, aliases, perRow: true }, CELL_FN_PREVIEW_TIMEOUT_MS * 2);
  if (!r.ok) return { error: r.error.replace(/^Cột "xem trước": /, '') };
  return r.out[0].values.map((v) => (fnErrorOf(v) !== null ? { error: fnErrorOf(v)! } : { value: v }));
}

/** Xem trước một giá trị (lúc đang gõ hàm). */
export async function previewCellFn(code: string, value: unknown, row: unknown, onEmpty: boolean, aliases: string[] = []): Promise<{ value: unknown } | { error: string }> {
  const r = await runCellFns({ cols: [{ id: 0, label: 'xem trước', code, onEmpty, values: [value] }], rows: [row], aliases }, CELL_FN_PREVIEW_TIMEOUT_MS);
  if (!r.ok) return { error: r.error.replace(/^Cột "xem trước": (hàm lỗi ở dòng 1 \([^)]*\): )?/, '') };
  return { value: r.out[0].values[0] };
}
