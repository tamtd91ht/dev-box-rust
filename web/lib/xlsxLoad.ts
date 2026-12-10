// Nạp .xlsx bằng ExcelJS (phía server), chịu được file mà ExcelJS 4.4 tự làm vỡ.
//
// ExcelJS tra hình vẽ / ghi chú của sheet bằng tên + đường dẫn cố định mà không kiểm tra, nên nhiều file do
// Excel bản mới / WPS / Google Sheets xuất ra làm nó vỡ:
//   · "Cannot read properties of undefined (reading 'anchors')"  — <drawing> trỏ tới file nó không nạp
//   · "Cannot read properties of undefined (reading 'comments')" — ghi chú (comment / note) đặt tên / thư mục khác
// Cách xử lý: thử nạp bình thường trước (không đổi gì với file lành). Chỉ khi gặp đúng các lỗi này mới sửa cấu
// trúc zip trong bộ nhớ (lib/xlsxRepair.ts — chi tiết ở đó; ghi chú giữ nguyên) rồi nạp lại.

import ExcelJS from 'exceljs';
import { promises as fs } from 'fs';
import { isRepairableXlsxError, repairXlsx } from './xlsxRepair';

/** Thay cho `wb.xlsx.load(buf)` — tự sửa zip nếu ExcelJS vỡ vì 'anchors' / 'comments'. */
export async function loadXlsx(wb: ExcelJS.Workbook, buf: Buffer | ArrayBuffer | Uint8Array): Promise<ExcelJS.Workbook> {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf as ArrayBuffer);
  try {
    await wb.xlsx.load(b as unknown as ArrayBuffer);
    return wb;
  } catch (e) {
    if (!isRepairableXlsxError(e)) throw e;
    const fixed = await repairXlsx(b);
    if (!fixed) throw e;
    const fresh = new ExcelJS.Workbook();
    await fresh.xlsx.load(Buffer.from(fixed) as unknown as ArrayBuffer);
    // Chép kết quả sang workbook người gọi đang giữ (gọi lại trên `wb` đã nạp dở sẽ dính sheet thừa).
    wb.model = fresh.model;
    return wb;
  }
}

/** Thay cho `wb.xlsx.readFile(path)`. */
export async function readXlsxFile(wb: ExcelJS.Workbook, abs: string): Promise<ExcelJS.Workbook> {
  return loadXlsx(wb, await fs.readFile(abs));
}
