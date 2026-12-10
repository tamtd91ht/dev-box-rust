// Kiểm lib/sheetDigest.ts (bảng tính đính kèm Trợ lý AI) + decodeCsv của lib/speechBatch.
// Chạy: npm run check:sheet-digest
// Dựng .xlsx thật bằng ExcelJS và CSV Windows-1258 rồi đọc qua đúng đường của AiChat (sheetFileDigest).

import ExcelJS from 'exceljs';
import { dateOf, digestSheets, isSheetFile, numOf, sheetFileDigest } from '../lib/sheetDigest';
import { decodeCsv } from '../lib/speechBatch';

let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${extra}`}`);
  if (!cond) fail++;
};

async function main() {
  // ── numOf / dateOf ──
  ok('numOf số thật', numOf(12.5) === 12.5);
  ok('numOf 1,234.5', numOf('1,234.5') === 1234.5);
  ok('numOf 1.234,5', numOf('1.234,5') === 1234.5);
  ok('numOf 12,5', numOf('12,5') === 12.5);
  ok('numOf 15%', numOf('15%') === 0.15);
  ok('numOf chữ → null', numOf('abc') === null && numOf('12a') === null && numOf('') === null);
  ok('dateOf dd/mm/yyyy', dateOf('05/03/2026') === Date.UTC(2026, 2, 5));
  ok('dateOf yyyy-mm-dd', dateOf('2026-03-05') === Date.UTC(2026, 2, 5));
  ok('isSheetFile', isSheetFile('A.XLSX') && isSheetFile('b.csv') && !isSheetFile('c.xls') && !isSheetFile('d.txt'));

  // ── .xlsx thật: 2 sheet, sheet 1 có dòng trống đầu (tiêu đề ở dòng 2) ──
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Doanh thu');
  ws.addRow([]);
  ws.addRow(['Mã', 'Khách hàng', 'Số tiền', 'Trạng thái', 'Ngày', 'Ghi chú']);
  const statuses = ['Xong', 'Lỗi', 'Chờ'];
  let sum = 0;
  for (let i = 1; i <= 2000; i++) {
    const amount = i * 1000;
    sum += amount;
    ws.addRow([`KH${i}`, `Khách ${i}`, amount, statuses[i % 3], new Date(Date.UTC(2026, 0, 1 + (i % 90))), i === 7 ? 'có "ngoặc", dấu phẩy\nxuống dòng' : null]);
  }
  const ws2 = wb.addWorksheet('Tóm tắt');
  ws2.addRow(['Tháng', 'Tổng']);
  ws2.addRow(['01/2026', { formula: 'SUM(1,2)', result: 3 }]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const file = new File([buf], 'bao-cao.xlsx');

  const full = await sheetFileDigest(file);
  ok('xlsx: đủ 2 sheet', full.text.includes('Sheet "Doanh thu"') && full.text.includes('Sheet "Tóm tắt"'));
  ok('xlsx: tiêu đề ở dòng 2', full.text.includes('2.000 dòng dữ liệu × 6 cột (tiêu đề ở dòng 2)'), full.text.slice(0, 400));
  ok('xlsx: tổng cột số đúng', full.text.includes(`tổng ${sum.toLocaleString('vi-VN')}`));
  ok('xlsx: cột phân loại có đếm', /Trạng thái \| chữ \| 2\.000 \| 3 \| hay gặp: (Xong|Lỗi|Chờ) \(667\)/.test(full.text), full.text.split('\n').find((l) => l.includes('Trạng thái |')) ?? '');
  ok('xlsx: cột ngày có khoảng', full.text.includes('| E | Ngày | ngày |') && full.text.includes('từ 01/01/2026'));
  ok('xlsx: công thức lấy kết quả', /\n2,01\/2026,3(\n|$)/.test(full.text), (full.text.split('## Dữ liệu sheet "Tóm tắt"')[1] ?? '').slice(0, 200));
  ok('xlsx: ô có dấu phẩy / ngoặc / xuống dòng được bọc CSV', full.text.includes('"có ""ngoặc"", dấu phẩy\nxuống dòng"'));
  ok('xlsx: số dòng gốc ở cột #', full.text.includes('\n3,KH1,Khách 1,1000,'));
  ok('xlsx: không cắt khi đủ ngân sách', !full.truncated && full.note === '2 sheet · 2.001 dòng', full.note);

  // ── Ngân sách nhỏ → cắt phần CSV, hồ sơ vẫn tính trên mọi dòng ──
  const small = await sheetFileDigest(file, 20_000);
  ok('cắt: có ghi chú chỗ cắt', small.truncated && /\[… bỏ [\d.]+ dòng cuối \(từ dòng \d+\)/.test(small.text));
  ok('cắt: tổng vẫn đúng', small.text.includes(`tổng ${sum.toLocaleString('vi-VN')}`));
  ok('cắt: sheet sau vẫn có dữ liệu', (small.text.split('## Dữ liệu sheet "Tóm tắt"')[1] ?? '').includes('01/2026'));
  ok('cắt: gần ngân sách', small.text.length <= 22_000, String(small.text.length));

  // ── CSV Windows-1258 (Excel tiếng Việt cũ): 'Tên,So' / 'Bán hàng,12' mã hoá tay (ê=EA, á=E1, à=E0) ──
  const header = Uint8Array.from([0x54, 0xea, 0x6e, 0x2c, 0x53, 0x6f, 0x0a]);
  const body = Uint8Array.from([0x42, 0xe1, 0x6e, 0x20, 0x68, 0xe0, 0x6e, 0x67, 0x2c, 0x31, 0x32, 0x0a]);
  const cp1258 = new Uint8Array([...header, ...body]);
  ok('decodeCsv Windows-1258', decodeCsv(cp1258) === 'Tên,So\nBán hàng,12\n', JSON.stringify(decodeCsv(cp1258)));
  ok('decodeCsv UTF-8 + BOM', decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Hà Nội')])) === 'Hà Nội');
  const csv = await sheetFileDigest(new File([cp1258], 'cu.csv'));
  ok('CSV 1258 qua sheetFileDigest', csv.text.includes('Bán hàng') && csv.text.includes('| B | So | số |'), csv.text.slice(0, 500));

  // ── Sheet trống ──
  let threw = '';
  try { digestSheets('rong.xlsx', [{ name: 'S', rows: [[null, ''], []] }]); } catch (e) { threw = (e as Error).message; }
  ok('sheet trống → lỗi rõ', threw.includes('không có sheet nào có dữ liệu'), threw);

  console.log(fail ? `\nTHẤT BẠI: ${fail} ca` : '\nOK');
  process.exit(fail ? 1 : 0);
}

void main();
