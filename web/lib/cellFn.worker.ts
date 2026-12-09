// Web Worker chạy hàm tự viết của các cột xuất Excel (lib/cellFnCore). Tách luồng để hàm chậm / lặp vô hạn không
// treo giao diện — luồng chính đặt giờ và huỷ worker khi quá hạn.

import { runCellFnJob, type CellFnJob } from './cellFnCore';

self.onmessage = (e: MessageEvent<CellFnJob>) => {
  let reply;
  try { reply = runCellFnJob(e.data); }
  catch (err) { reply = { ok: false as const, error: (err as Error).message }; }
  (self as unknown as Worker).postMessage(reply);
};
