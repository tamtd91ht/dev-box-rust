// Lưu từ tab Excel mà vẫn GIỮ biểu đồ (lib/xlsxChartKeep). Chạy: npm run check:xlsx-chart-keep
// Ghi vào thư mục tạm, không đụng file thật. Hai kiểu file:
//   A. kiểu openpyxl — drawing/chart không tiền tố, rels tuyệt đối, chart không có cache;
//   B. kiểu Excel — `xdr:`/`c:`, có numCache/strCache, ảnh và biểu đồ nằm CHUNG một drawing.

process.env.OFFICE_ALLOW_WRITE = 'true';

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { orphanMedia } from '../lib/xlsxChartKeep';
import { onlyTitleDiffers, shortRef, specFromChart, specFromSelection, validateSpec } from '../lib/chartSpec';

const dir = path.join(os.tmpdir(), `chart-keep-${Date.now()}`);
let n = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => { await fn(); n++; console.log('  ✓', name); };

const NS = 'http://schemas.openxmlformats.org/drawingml/2006';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

/** Workbook nền: sheet "Doanh thu" (A1:B4) + sheet thứ hai. */
function baseBook(withImage: boolean, otherSheetImage = false) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Doanh thu');
  ws.addRows([['Tháng', 'Số'], ['T1', 10], ['T2', 20], ['T3', 30]]);
  const other = wb.addWorksheet('Khác');
  other.getCell('A1').value = 'x';
  if (otherSheetImage) other.addImage(wb.addImage({ buffer: PNG as never, extension: 'png' }), 'B2:C3');
  if (withImage) ws.addImage(wb.addImage({ buffer: PNG as never, extension: 'png' }), 'H2:I4');
  return wb;
}

const edit = async (z: JSZip, part: string, fn: (s: string) => string) => z.file(part, fn(await z.file(part)!.async('string')));
const typesAdd = (z: JSZip, part: string, ct: string) => edit(z, '[Content_Types].xml', (s) => s.replace('</Types>', `<Override PartName="/${part}" ContentType="${ct}"/></Types>`));
const CT_CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const CT_DRAWING = 'application/vnd.openxmlformats-officedocument.drawing+xml';

async function fileA(f: string) {
  const z = await JSZip.loadAsync(await baseBook(false).xlsx.writeBuffer());
  z.file('xl/drawings/drawing1.xml', `<wsDr xmlns="${NS}/spreadsheetDrawing"><oneCellAnchor><from><col>3</col><colOff>0</colOff><row>1</row><rowOff>0</rowOff></from><ext cx="4762500" cy="2857500"/><graphicFrame><nvGraphicFramePr><cNvPr id="1" name="Chart 1"/><cNvGraphicFramePr/></nvGraphicFramePr><xfrm/><graphic xmlns="${NS}/main"><graphicData uri="${NS}/chart"><c:chart xmlns:c="${NS}/chart" xmlns:r="${R}" r:id="rId1"/></graphicData></graphic></graphicFrame><clientData/></oneCellAnchor></wsDr>`);
  z.file('xl/drawings/_rels/drawing1.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="${R}/chart" Target="/xl/charts/chart1.xml" Id="rId1"/></Relationships>`);
  z.file('xl/charts/chart1.xml', `<chartSpace xmlns="${NS}/chart"><chart><title><tx><rich><a:p xmlns:a="${NS}/main"><a:r><a:t>Doanh số</a:t></a:r></a:p></rich></tx></title><plotArea><barChart><barDir val="col"/><grouping val="clustered"/><ser><idx val="0"/><order val="0"/><tx><strRef><f>'Doanh thu'!B1</f></strRef></tx><cat><strRef><f>'Doanh thu'!$A$2:$A$4</f></strRef></cat><val><numRef><f>'Doanh thu'!$B$2:$B$4</f></numRef></val></ser><axId val="10"/><axId val="100"/></barChart><catAx><axId val="10"/><crossAx val="100"/></catAx><valAx><axId val="100"/><crossAx val="10"/></valAx></plotArea></chart></chartSpace>`);
  await typesAdd(z, 'xl/drawings/drawing1.xml', CT_DRAWING);
  await typesAdd(z, 'xl/charts/chart1.xml', CT_CHART);
  z.file('xl/worksheets/_rels/sheet1.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="${R}/drawing" Target="/xl/drawings/drawing1.xml" Id="rId1"/></Relationships>`);
  await edit(z, 'xl/worksheets/sheet1.xml', (s) => s.replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>'));
  await fs.writeFile(f, await z.generateAsync({ type: 'nodebuffer' }));
}

async function fileB(f: string, otherSheetImage = false) {
  const z = await JSZip.loadAsync(await baseBook(true, otherSheetImage).xlsx.writeBuffer());
  // Drawing ExcelJS ghi cho sheet 1 (có ảnh, `xdr:`) — thêm một biểu đồ vào CHÍNH drawing đó, như file Excel thật.
  const sheetRels = await z.file('xl/worksheets/_rels/sheet1.xml.rels')!.async('string');
  const drawingPart = 'xl/drawings/' + /Target="\.\.\/drawings\/([^"]+)"/.exec(sheetRels)![1];
  const relsPart = drawingPart.replace('xl/drawings/', 'xl/drawings/_rels/') + '.rels';
  await edit(z, drawingPart, (s) => s.replace(/<\/xdr:wsDr>/, `<xdr:twoCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>20</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="9" name="Chart 9"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS}/chart"><c:chart xmlns:c="${NS}/chart" xmlns:r="${R}" r:id="rIdC9"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`));
  await edit(z, relsPart, (s) => s.replace('</Relationships>', `<Relationship Id="rIdC9" Type="${R}/chart" Target="../charts/chart1.xml"/></Relationships>`));
  z.file('xl/charts/chart1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="${NS}/chart" xmlns:a="${NS}/main" xmlns:r="${R}"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Xu hướng</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>'Doanh thu'!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Số</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>'Doanh thu'!$A$2:$A$3</c:f><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>T1</c:v></c:pt><c:pt idx="1"><c:v>T2</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>'Doanh thu'!$B$2:$B$3</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`);
  z.file('xl/charts/_rels/chart1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.microsoft.com/office/2011/relationships/chartStyle" Target="style1.xml"/></Relationships>`);
  z.file('xl/charts/style1.xml', `<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" id="227"/>`);
  await typesAdd(z, 'xl/charts/chart1.xml', CT_CHART);
  await typesAdd(z, 'xl/charts/style1.xml', 'application/vnd.ms-office.chartstyle+xml');
  await fs.writeFile(f, await z.generateAsync({ type: 'nodebuffer' }));
}

/** Bản vá sửa một ô của sheet đầu. */
const patchCell = (r: number, c: number, v: number) => ({ sheets: [{ index: 0, name: 'Doanh thu', cells: [{ r, c, value: { v, t: 2 } }] }] });

async function zipOf(f: string) { return JSZip.loadAsync(await fs.readFile(f)); }
async function chartXml(z: JSZip) {
  const names = Object.keys(z.files).filter((x) => /^xl\/charts\/chart[^/]*\.xml$/.test(x));
  return Promise.all(names.map((x) => z.file(x)!.async('string')));
}

async function main() {
  // Import ĐỘNG: import tĩnh bị đẩy lên trước dòng đặt OFFICE_ALLOW_WRITE nên cổng ghi vẫn tắt.
  const { saveUniverFile } = await import('../lib/sheetUniverSave');
  const { openUniverFile } = await import('../lib/sheetUniver');
  await fs.mkdir(dir, { recursive: true });

  console.log('A. kiểu openpyxl');
  const a = path.join(dir, 'a.xlsx');
  await fileA(a);
  const A0 = await openUniverFile(a);
  await ok('mở được, đọc ra 1 biểu đồ', () => assert.equal(A0.charts?.length, 1));
  const ra = await saveUniverFile({ path: a, mtimeMs: A0.mtimeMs, patch: patchCell(2, 1, 77) });
  await ok('lưu trả lại biểu đồ đọc từ file mới', () => assert.deepEqual(ra.charts?.[0].series[0].values, [10, 77, 30]));
  const A1 = await openUniverFile(a);
  await ok('mở lại: vẫn còn biểu đồ, số liệu mới', () => {
    assert.equal(A1.charts?.length, 1);
    assert.equal(A1.charts![0].title, 'Doanh số');
    assert.deepEqual(A1.charts![0].series[0].values, [10, 77, 30]);
  });
  const za = await zipOf(a);
  const [ca] = await chartXml(za);
  await ok('chart có cache mới (Excel thấy ngay số mới)', () => {
    assert.match(ca, /<numCache>.*<pt idx="1"><v>77<\/v><\/pt>/);
    assert.match(ca, /<strCache><ptCount val="3"\/><pt idx="0"><v>T1<\/v>/);
  });
  await ok('[Content_Types] khai chart + drawing', async () => {
    const t = await za.file('[Content_Types].xml')!.async('string');
    assert.match(t, /PartName="\/xl\/charts\/[^"]+" ContentType="[^"]*chart\+xml"/);
    assert.match(t, /PartName="\/xl\/drawings\/[^"]+" ContentType="[^"]*drawing\+xml"/);
  });
  // Lưu lần 2 (id chart đã đổi theo part mới) + dời tham chiếu như khi chèn 1 dòng ở trên cùng của trình xem.
  const id = A1.charts![0].id;
  const ra2 = await saveUniverFile({
    path: a, mtimeMs: A1.mtimeMs, patch: patchCell(4, 1, 40),
    chartRefs: { [id]: { "'Doanh thu'!$B$2:$B$4": "'Doanh thu'!$B$2:$B$5", "'Doanh thu'!$A$2:$A$4": "'Doanh thu'!$A$2:$A$5" } },
  });
  await ok('lưu lần 2 + vùng mới: biểu đồ theo vùng đã dời', () => {
    assert.equal(ra2.charts?.length, 1);
    assert.deepEqual(ra2.charts![0].series[0].values, [10, 77, 30, 40]);
    assert.equal(ra2.charts![0].series[0].refs?.val, "'Doanh thu'!$B$2:$B$5");
  });
  await ok('không sinh drawing/chart thừa sau 2 lần lưu', async () => {
    const z = await zipOf(a);
    assert.equal(Object.keys(z.files).filter((x) => /^xl\/charts\/chart[^/]*\.xml$/.test(x)).length, 1);
    assert.equal(Object.keys(z.files).filter((x) => /^xl\/drawings\/[^/]+\.xml$/.test(x)).length, 1);
  });

  console.log('B. kiểu Excel (xdr:/c:, cache, ảnh chung drawing)');
  const b = path.join(dir, 'b.xlsx');
  await fileB(b);
  const B0 = await openUniverFile(b);
  await ok('mở được, đọc ra 1 biểu đồ', () => assert.equal(B0.charts?.length, 1));
  await saveUniverFile({ path: b, mtimeMs: B0.mtimeMs, patch: patchCell(1, 1, 15) });
  const zb = await zipOf(b);
  const [cb] = await chartXml(zb);
  await ok('chart giữ tiền tố c:, formatCode, cache mới', () => {
    assert.match(cb, /<c:numCache><c:formatCode>#,##0<\/c:formatCode><c:ptCount val="2"\/><c:pt idx="0"><c:v>15<\/c:v>/);
    assert.match(cb, /<c:title>/);
  });
  await ok('style của chart được chép theo (rels trỏ đúng)', async () => {
    const rels = Object.keys(zb.files).filter((x) => /^xl\/charts\/_rels\/.+\.rels$/.test(x));
    assert.equal(rels.length, 1);
    const t = /Target="([^"]+)"/.exec(await zb.file(rels[0])!.async('string'))![1];
    assert.ok(zb.file(`xl/charts/${t}`), `thiếu xl/charts/${t}`);
  });
  await ok('ảnh còn đúng MỘT bản, cùng drawing với biểu đồ', async () => {
    const drawings = Object.keys(zb.files).filter((x) => /^xl\/drawings\/[^/]+\.xml$/.test(x));
    assert.equal(drawings.length, 1);
    const d = await zb.file(drawings[0])!.async('string');
    assert.equal((d.match(/<xdr:pic>/g) ?? []).length, 1);
    assert.equal((d.match(/<c:chart\b/g) ?? []).length, 1);
    const rels = await zb.file(drawings[0].replace('xl/drawings/', 'xl/drawings/_rels/') + '.rels')!.async('string');
    for (const t of [...rels.matchAll(/Target="([^"]+)"/g)].map((m) => m[1])) {
      assert.ok(zb.file(path.posix.normalize(`xl/drawings/${t}`)), `rels trỏ tới part không có: ${t}`);
    }
  });
  await ok('xl/media không còn ảnh thừa, [Content_Types] không khai part đã xoá', async () => {
    const media = Object.keys(zb.files).filter((x) => /^xl\/media\/[^/]+$/.test(x));
    assert.equal(media.length, 1, media.join(', '));
    assert.equal((await orphanMedia(zb)).length, 0);
    const t = await zb.file('[Content_Types].xml')!.async('string');
    for (const pn of [...t.matchAll(/PartName="\/([^"]+)"/g)].map((m) => m[1])) assert.ok(zb.file(pn), `khai part không có: ${pn}`);
  });
  await ok('ExcelJS đọc lại file đã lưu (không cần sửa zip), ảnh còn', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await fs.readFile(b) as unknown as ArrayBuffer);
    assert.equal(wb.getWorksheet('Doanh thu')!.getImages().length, 1);
    assert.equal(wb.getWorksheet('Doanh thu')!.getCell('B2').value, 15);
  });
  console.log('C. sheet khác có ảnh riêng (không biểu đồ)');
  const c = path.join(dir, 'c.xlsx');
  await fileB(c, true);
  const C0 = await openUniverFile(c);
  await saveUniverFile({ path: c, mtimeMs: C0.mtimeMs, patch: patchCell(1, 1, 16) });
  await ok('ảnh của sheet kia còn nguyên, xl/media vẫn đủ 2 ảnh', async () => {
    const zc = await zipOf(c);
    assert.equal(Object.keys(zc.files).filter((x) => /^xl\/media\/[^/]+$/.test(x)).length, 2);
    assert.equal((await orphanMedia(zc)).length, 0);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await fs.readFile(c) as unknown as ArrayBuffer);
    assert.equal(wb.getWorksheet('Khác')!.getImages().length, 1);
    assert.equal(wb.getWorksheet('Doanh thu')!.getImages().length, 1);
  });

  const B1 = await openUniverFile(b);
  await ok('mở lại: biểu đồ đường, số liệu mới', () => {
    assert.equal(B1.charts?.[0].kind, 'line');
    assert.deepEqual(B1.charts![0].series[0].values, [15, 20]);
  });

  console.log('D. sửa / xoá / dời / thêm biểu đồ trong app');
  const noCells = { sheets: [] };
  // Chỉ đổi tiêu đề → giữ định dạng gốc (formatCode #,##0 của file kiểu Excel còn nguyên).
  const d = path.join(dir, 'd.xlsx');
  await fileB(d);
  const D0 = await openUniverFile(d);
  const specD = specFromChart(D0.charts![0])!;
  await saveUniverFile({ path: d, mtimeMs: D0.mtimeMs, patch: noCells, chartChanges: [{ id: D0.charts![0].id, sheet: 'Doanh thu', spec: { ...specD, title: 'Tiêu đề mới' }, titleOnly: true }] });
  const D1 = await openUniverFile(d);
  await ok('chỉ đổi tiêu đề (không sửa ô nào): tiêu đề mới, định dạng gốc giữ nguyên', async () => {
    assert.equal(D1.charts![0].title, 'Tiêu đề mới');
    assert.equal(D1.charts![0].kind, 'line');
    const [x] = await chartXml(await zipOf(d));
    assert.match(x, /<c:formatCode>#,##0<\/c:formatCode>/);
    assert.equal((x.match(/<c:title>/g) ?? []).length, 1);
  });
  // Đổi loại + màu + thêm chuỗi → dựng lại biểu đồ.
  const specD2 = { ...specFromChart(D1.charts![0])!, kind: 'column' as const, legend: true };
  specD2.series = [{ ...specD2.series[0], color: '#FF0000' }, { name: 'Gấp đôi', cat: "'Doanh thu'!$A$2:$A$4", val: "'Doanh thu'!B2:B4" }];
  await saveUniverFile({ path: d, mtimeMs: D1.mtimeMs, patch: noCells, chartChanges: [{ id: D1.charts![0].id, sheet: 'Doanh thu', spec: specD2 }] });
  const D2 = await openUniverFile(d);
  await ok('đổi loại / màu / thêm chuỗi: đọc lại đúng như đã sửa', () => {
    const c = D2.charts![0];
    assert.equal(c.kind, 'column');
    assert.equal(c.title, 'Tiêu đề mới');
    assert.equal(c.legend, true);
    assert.equal(c.series.length, 2);
    assert.equal(c.series[0].color, '#FF0000');
    assert.equal(c.series[1].name, 'Gấp đôi');
    assert.deepEqual(c.series[1].values, [10, 20, 30]);
    assert.deepEqual(c.series[1].categories, ['T1', 'T2', 'T3']);
  });
  // Dời vị trí, rồi thêm biểu đồ mới vào sheet đang có drawing + sheet chưa có drawing.
  await saveUniverFile({
    path: d, mtimeMs: D2.mtimeMs, patch: noCells, chartChanges: [
      { id: D2.charts![0].id, sheet: 'Doanh thu', pos: { col: 10, row: 3 } },
      { sheet: 'Doanh thu', pos: { col: 4, row: 25 }, spec: { title: 'Tròn', kind: 'pie', grouping: 'standard', legend: true, series: [{ nameRef: "'Doanh thu'!$B$1", cat: 'A2:A4', val: 'B2:B4' }] } },
      { sheet: 'Khác', pos: { col: 2, row: 1 }, spec: { title: 'Ở sheet khác', kind: 'scatter', grouping: 'standard', legend: false, series: [{ name: 'XY', cat: "'Doanh thu'!B2:B4", val: "'Doanh thu'!B2:B4" }] } },
    ],
  });
  const D3 = await openUniverFile(d);
  await ok('dời vị trí + thêm 2 biểu đồ (sheet có drawing / chưa có drawing)', () => {
    assert.equal(D3.charts!.length, 3);
    const moved = D3.charts!.find((c) => c.kind === 'column')!;
    assert.equal(moved.anchor, 'K4');
    const pie = D3.charts!.find((c) => c.kind === 'pie')!;
    assert.equal(pie.anchor, 'E26');
    assert.equal(pie.series[0].name, 'Số');
    assert.deepEqual(pie.series[0].values, [10, 20, 30]);
    const xy = D3.charts!.find((c) => c.sheet === 'Khác')!;
    assert.equal(xy.kind, 'scatter');
    assert.equal(xy.legend, false);
    assert.deepEqual(xy.series[0].values, [10, 20, 30]);
  });
  await ok('file sau khi thêm: ExcelJS đọc được, ảnh còn, [Content_Types] khai đủ', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await fs.readFile(d) as unknown as ArrayBuffer);
    assert.equal(wb.getWorksheet('Doanh thu')!.getImages().length, 1);
    const z = await zipOf(d);
    const t = await z.file('[Content_Types].xml')!.async('string');
    for (const x of Object.keys(z.files).filter((n) => /^xl\/(charts\/chart|drawings\/drawing)[^/]*\.xml$/.test(n))) assert.ok(t.includes(`PartName="/${x}"`), `thiếu khai ${x}`);
    for (const pn of [...t.matchAll(/PartName="\/([^"]+)"/g)].map((m) => m[1])) assert.ok(z.file(pn), `khai part không có: ${pn}`);
  });
  // Xoá biểu đồ ở sheet đầu: ảnh chung drawing phải còn.
  await saveUniverFile({ path: d, mtimeMs: D3.mtimeMs, patch: noCells, chartChanges: D3.charts!.filter((c) => c.sheet === 'Doanh thu').map((c) => ({ id: c.id, sheet: c.sheet, delete: true })) });
  const D4 = await openUniverFile(d);
  await ok('xoá biểu đồ: hết biểu đồ ở sheet đó, ảnh chung drawing vẫn còn, không sót part chart', async () => {
    assert.deepEqual(D4.charts!.map((c) => c.sheet), ['Khác']);
    const z = await zipOf(d);
    assert.equal(Object.keys(z.files).filter((x) => /^xl\/charts\/chart[^/]*\.xml$/.test(x)).length, 1);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await fs.readFile(d) as unknown as ArrayBuffer);
    assert.equal(wb.getWorksheet('Doanh thu')!.getImages().length, 1);
  });
  await ok('từ chối: vùng sai, sheet không có, xoá biểu đồ chưa có', async () => {
    const st = await fs.stat(d);
    const run = (chartChanges: unknown) => saveUniverFile({ path: d, mtimeMs: st.mtimeMs, patch: noCells, chartChanges });
    await assert.rejects(() => run([{ sheet: 'Khác', spec: { kind: 'column', series: [{ val: 'không phải ô' }] } }]), /không phải vùng ô/);
    await assert.rejects(() => run([{ sheet: 'Không có', spec: { kind: 'column', series: [{ val: 'B2:B3' }] } }]), /không có trong file/);
    await assert.rejects(() => run([{ sheet: 'Khác', delete: true }]), /xoá biểu đồ chưa có/);
    await assert.rejects(() => run([{ sheet: 'Khác', spec: { kind: 'radar', series: [{ val: 'B2:B3' }] } }]), /Loại biểu đồ/);
  });
  await ok('khung sửa: chỉ gõ lại tiêu đề → nhận ra là "chỉ đổi tiêu đề" (file openpyxl: B1 không có $)', async () => {
    const e = path.join(dir, 'e.xlsx');
    await fileA(e);
    const c = (await openUniverFile(e)).charts![0];
    const orig = validateSpec(specFromChart(c)!, c.sheet);
    // Như ChartEditor: ô nhập hiện vùng rút gọn, tên từ ô hiện "=B1", màu chỉ ghi khi có sẵn / người dùng chọn.
    const edited = validateSpec({
      ...orig, title: 'Mới',
      series: orig.series.map((s) => ({ ...(s.nameRef ? { nameRef: shortRef(s.nameRef, c.sheet) } : { name: s.name }), cat: shortRef(s.cat, c.sheet), val: shortRef(s.val, c.sheet), ...(s.color ? { color: s.color } : {}) })),
    }, c.sheet);
    assert.ok(onlyTitleDiffers(orig, edited), JSON.stringify({ orig, edited }));
  });
  await ok('biểu đồ mới từ vùng chọn (như Excel): hàng đầu là tên chuỗi, cột đầu là nhãn', () => {
    const grid = [['Tháng', 'HN', 'HCM'], ['T1', 1, 2], ['T2', 3, 4]];
    const sp = specFromSelection('Doanh thu', { startRow: 0, endRow: 2, startColumn: 0, endColumn: 2 }, (r, c) => grid[r]?.[c]);
    assert.ok(sp);
    assert.deepEqual(sp!.series.map((s) => [s.nameRef, s.cat, s.val]), [
      ["'Doanh thu'!$B$1", "'Doanh thu'!$A$2:$A$3", "'Doanh thu'!$B$2:$B$3"],
      ["'Doanh thu'!$C$1", "'Doanh thu'!$A$2:$A$3", "'Doanh thu'!$C$2:$C$3"],
    ]);
  });

  await fs.rm(dir, { recursive: true, force: true });
  console.log(`\n${n} kiểm tra đạt.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
