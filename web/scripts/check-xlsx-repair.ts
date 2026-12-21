// Kiểm lib/xlsxRepair.ts — mở được .xlsx mà ExcelJS 4.4 tự vỡ ('comments' / 'anchors'), giữ nguyên ghi chú.
// Chạy: npm run check:xlsx-repair
// Dựng .xlsx có ghi chú bằng ExcelJS rồi "làm hỏng" zip giống file Excel bản mới / Google Sheets / WPS xuất ra.

import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { loadXlsx } from '../lib/xlsxLoad';
import { readWorkbook } from '../lib/speechBatch';
import { repairXlsx } from '../lib/xlsxRepair';
import { excelJsReader, readXlsxCharts } from '../lib/xlsxCharts';

let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${extra}`}`);
  if (!cond) fail++;
};

const RELS = 'xl/worksheets/_rels/sheet1.xml.rels';
const SHEET = 'xl/worksheets/sheet1.xml';

async function base(): Promise<JSZip> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Dữ liệu');
  ws.addRow(['Tên', 'Số']);
  ws.addRow(['Lan', 5]);
  ws.getCell('A2').note = 'Ghi chú cho Lan';
  ws.getCell('B2').note = 'Số tạm tính';
  return JSZip.loadAsync(await wb.xlsx.writeBuffer());
}
const edit = async (z: JSZip, part: string, fn: (s: string) => string) => z.file(part, fn(await z.file(part)!.async('string')));
const move = async (z: JSZip, from: string, to: string) => { z.file(to, await z.file(from)!.async('uint8array')); z.remove(from); };

const VARIANTS: [string, (z: JSZip) => Promise<unknown>, boolean][] = [
  ['ghi chú trong thư mục con (xl/comments/comment1.xml)', async (z) => {
    await move(z, 'xl/comments1.xml', 'xl/comments/comment1.xml');
    await edit(z, RELS, (s) => s.replace('Target="../comments1.xml"', 'Target="../comments/comment1.xml"'));
  }, true],
  ['ghi chú đường dẫn tuyệt đối (/xl/comments1.xml)', (z) => edit(z, RELS, (s) => s.replace('Target="../comments1.xml"', 'Target="/xl/comments1.xml"')), true],
  ['VML tên lạ (vmlDrawing_1.vml)', async (z) => {
    await move(z, 'xl/drawings/vmlDrawing1.vml', 'xl/drawings/vmlDrawing_1.vml');
    await edit(z, RELS, (s) => s.replace('Target="../drawings/vmlDrawing1.vml"', 'Target="../drawings/vmlDrawing_1.vml"'));
  }, true],
  ['VML đường dẫn tuyệt đối', (z) => edit(z, RELS, (s) => s.replace('Target="../drawings/vmlDrawing1.vml"', 'Target="/xl/drawings/vmlDrawing1.vml"')), true],
  ['file ghi chú bị thiếu (rels trỏ vào khoảng không)', async (z) => { z.remove('xl/comments1.xml'); }, false],
  ['<drawing> trỏ tới file không có (lỗi anchors)', async (z) => {
    await edit(z, RELS, (s) => s.replace('</Relationships>', '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing9.xml"/></Relationships>'));
    await edit(z, SHEET, (s) => s.replace(/<legacyDrawing\b/, '<drawing r:id="rId99"/><legacyDrawing'));
  }, true],
];

async function main() {
  const healthy = await (await base()).generateAsync({ type: 'nodebuffer' });
  ok('file lành: repairXlsx không đổi gì', (await repairXlsx(healthy)) === null);

  for (const [label, mutate, keepsNotes] of VARIANTS) {
    const z = await base();
    await mutate(z);
    const buf = await z.generateAsync({ type: 'nodebuffer' });
    let raw = '';
    try { await new ExcelJS.Workbook().xlsx.load(buf as unknown as ArrayBuffer); } catch (e) { raw = (e as Error).message; }
    // Server (menu Office, Trợ lý AI…).
    let serverNotes = '';
    let serverErr = '';
    try {
      const wb = await loadXlsx(new ExcelJS.Workbook(), buf);
      const ws = wb.getWorksheet('Dữ liệu')!;
      const note = (c: string) => { const n = ws.getCell(c).note as unknown; return typeof n === 'string' ? n : ((n as { texts?: { text: string }[] })?.texts ?? []).map((t) => t.text).join(''); };
      serverNotes = `${ws.getCell('A2').value}|${note('A2')}|${note('B2')}`;
    } catch (e) { serverErr = (e as Error).message; }
    // Trình duyệt (Giọng nói › Import file, bảng tính đính kèm Trợ lý AI).
    let browserErr = '';
    let browserVal = '';
    try {
      const sheets = await readWorkbook(new File([buf], 'x.xlsx'));
      browserVal = String(sheets[0].rows[1][0]);
    } catch (e) { browserErr = (e as Error).message; }

    ok(`${label}: ExcelJS gốc vỡ đúng lỗi`, /reading '(comments|anchors)'/.test(raw), raw || '(không vỡ)');
    ok(`${label}: menu Office mở được`, !serverErr && serverNotes.startsWith('Lan|'), serverErr || serverNotes);
    if (keepsNotes) ok(`${label}: giữ nguyên ghi chú`, serverNotes === 'Lan|Ghi chú cho Lan|Số tạm tính', serverNotes);
    ok(`${label}: đọc trong trình duyệt được`, !browserErr && browserVal === 'Lan', browserErr || browserVal);
  }

  await chartCase();

  console.log(fail ? `\nTHẤT BẠI: ${fail} ca` : '\nOK');
  process.exit(fail ? 1 : 0);
}

void main();

// Biểu đồ kiểu openpyxl: drawing không tiền tố `xdr:` (ExcelJS vỡ 'anchors'), rels tuyệt đối, chart không có cache.
async function chartCase() {
  const z = await base();
  const NS = 'http://schemas.openxmlformats.org/drawingml/2006';
  z.file('xl/drawings/drawing1.xml', `<wsDr xmlns="${NS}/spreadsheetDrawing"><oneCellAnchor><from><col>3</col><colOff>0</colOff><row>1</row><rowOff>0</rowOff></from><ext cx="4762500" cy="2857500"/><graphicFrame><graphic xmlns="${NS}/main"><graphicData uri="${NS}/chart"><c:chart xmlns:c="${NS}/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></graphicData></graphic></graphicFrame><clientData/></oneCellAnchor></wsDr>`);
  z.file('xl/drawings/_rels/drawing1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="/xl/charts/chart1.xml" Id="rId1"/></Relationships>');
  z.file('xl/charts/chart1.xml', `<chartSpace xmlns="${NS}/chart"><chart><title><tx><rich><a:p xmlns:a="${NS}/main"><a:r><a:t>Số theo tên</a:t></a:r></a:p></rich></tx></title><plotArea><barChart><barDir val="col"/><grouping val="clustered"/><ser><idx val="0"/><tx><strRef><f>'Dữ liệu'!B1</f></strRef></tx><cat><strRef><f>'Dữ liệu'!$A$2:$A$2</f></strRef></cat><val><numRef><f>'Dữ liệu'!$B$2:$B$2</f></numRef></val></ser></barChart></plotArea></chart></chartSpace>`);
  await edit(z, RELS, (s) => s.replace('</Relationships>', '<Relationship Id="rId77" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="/xl/drawings/drawing1.xml"/></Relationships>'));
  await edit(z, SHEET, (s) => s.replace(/<legacyDrawing\b/, '<drawing r:id="rId77"/><legacyDrawing'));
  const buf = await z.generateAsync({ type: 'nodebuffer' });
  let raw = '';
  try { await new ExcelJS.Workbook().xlsx.load(buf as unknown as ArrayBuffer); } catch (e) { raw = (e as Error).message; }
  ok('biểu đồ openpyxl: ExcelJS gốc vỡ đúng lỗi', /reading 'anchors'/.test(raw), raw || '(không vỡ)');
  try {
    const wb = await loadXlsx(new ExcelJS.Workbook(), buf);
    ok('biểu đồ openpyxl: menu Office mở được', wb.getWorksheet('Dữ liệu')!.getCell('A2').value === 'Lan');
    const charts = await readXlsxCharts(buf, excelJsReader(wb));
    const c = charts[0];
    ok('biểu đồ openpyxl: đọc ra biểu đồ cột + số liệu từ ô', charts.length === 1 && c.kind === 'column' && c.title === 'Số theo tên'
      && c.anchor === 'D2' && c.series[0].name === 'Số' && c.series[0].categories[0] === 'Lan' && c.series[0].values[0] === 5, JSON.stringify(charts));
  } catch (e) { ok('biểu đồ openpyxl: menu Office mở được', false, (e as Error).message); }
}
