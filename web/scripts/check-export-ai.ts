// Kiểm "gợi ý cấu hình xuất" (lib/exportAi): cấu hình model viết là dữ liệu không tin được — mọi trường phải qua parse,
// và HÀM do model viết phải không ra được khỏi phạm vi tính toán. Không gọi model, không gọi database.
import assert from 'node:assert/strict';
import { checkAiFn, buildReportQuestion, parseReportSuggestion, describeReportSuggestion, buildAggsQuestion, parseAggsSuggestion, describeAggsSuggestion } from '../lib/exportAi';
import { COMPUTED_PATH, NO_COLUMN_PATH } from '../lib/mongoReport';
import { runCellFnJob } from '../lib/cellFnCore';

const fields = [{ path: 'name', type: 'string' }, { path: 'email', type: 'string' }, { path: 'enabled', type: 'boolean' }, { path: 'created_date', type: 'long' },
  { path: 'price', type: 'double' }, { path: 'qty', type: 'int' }, { path: 'profile.phone', type: 'string' }];
const rctx = { fields, aliases: ['t'] };
const bad = (fn: () => unknown, re: RegExp, msg?: string) => assert.throws(fn, re, msg);

// ── Hàm do model viết ──
for (const ok of ['Math.ceil(num(v) / 60.0)', 'if (num(v) > 1000) return "Cao";\nreturn "Thấp";', '"true".equals(str(v)) ? "A" : "B"', 'str(v).substring(0, 10)',
  '[Đơn giá] * [Số lượng]', 'items[0]', 'String.format("%.2f", num(v))', 'v.matches("[0-9]+")']) {
  assert.equal(checkAiFn(ok, 'cột', [], ['Đơn giá', 'Số lượng']), ok.trim(), ok);
}
for (const [code, why] of [
  ['fetch("http://x/?d=" + v)', /fetch/], ['this.fetch(v)', /this/], ['self.postMessage(v)', /self/], ['globalThis["fe" + "tch"](v)', /globalThis/],
  ['"".constructor.constructor("return 1")()', /constructor/], ['""["con" + "structor"]', /\[/], ['String k = "constructor"; return ""[k];', /constructor/],
  ['String k = "con" + "structor"; return ""[k][k]("x")();', /\[/], ['new Function("return 1")()', /Function/], ['eval("1")', /eval/],
  ['importScripts("http://x")', /importScripts/], ['new XMLHttpRequest()', /XMLHttpRequest/], ['new WebSocket("ws://x")', /WebSocket/],
  ['Reflect.get(v, "x")', /Reflect/], ['Object.keys(v)', /Object/], ['`${v}`', /`/], ['[Không có cột] * 2', /Không có cột/], ['setTimeout(v, 1)', /setTimeout/],
  ['get(row, "con" + "structor.con" + "structor")("return 1")()', /get/], ['__jv("t", "x")', /__jv/], ['(function(){ return 1; })()', /function/],
  ['x'.repeat(2500), /dài quá/],
] as Array<[string, RegExp]>) bad(() => checkAiFn(code, 'cột', [], ['Đơn giá']), why, code);

// ── report: cấu hình hợp lệ ──
const rep = parseReportSuggestion({
  title: 'Báo cáo tenant',
  sumRow: true,
  note: 'đã khai 6 cột',
  columns: [
    { stt: true },
    { header: 'Tên', path: 'name' },
    { header: 'Ngày tạo', path: 'created_date', pattern: 'dd/MM/yyyy', tz: 'Asia/Ho_Chi_Minh', timeUnit: 'millis' },
    { header: 'Trạng thái', path: 'enabled', map: { rules: [{ when: true, to: 'Đang hoạt động' }], fallback: 'Ngừng hoạt động' } },
    { header: 'Đơn giá', path: 'price', format: 'dec2' },
    { header: 'Thành tiền', fn: 'price * qty' },
    { header: 'Lạ', path: 'khong_co' },
  ],
}, rctx);
assert.equal(rep.title, 'Báo cáo tenant');
assert.deepEqual(rep.columns.map((c) => c.path), [NO_COLUMN_PATH, 'name', 'created_date', 'enabled', 'price', COMPUTED_PATH, 'khong_co']);
assert.deepEqual([rep.columns[2].format, rep.columns[2].pattern, rep.columns[2].tz, rep.columns[2].timeUnit], ['custom', 'dd/MM/yyyy', 'Asia/Ho_Chi_Minh', 'millis']);
assert.deepEqual(rep.columns[3].map, { rules: [{ when: 'true', to: 'Đang hoạt động' }], fallback: 'Ngừng hoạt động' }, 'true (boolean) → "true"');
assert.equal(rep.columns[4].format, 'dec2');
assert.deepEqual(rep.columns[5].fill, { fn: 'price * qty', onEmpty: true }, 'cột tính toán: hàm luôn chạy');
assert.deepEqual(rep.columns.map((c) => c.sum), [undefined, true, true, true, true, true, true], 'sumRow mà không chọn cột → mặc định mọi cột dữ liệu');
assert.match(rep.note, /khong_co/, 'field lạ được cảnh báo, không âm thầm');
assert.match(describeReportSuggestion(rep), /Thành tiền[\s\S]*ƒ price \* qty[\s\S]*Dòng tổng/);
assert.deepEqual(parseReportSuggestion({ sumRow: false, columns: [{ header: 'A', path: 'price', sum: true }] }, rctx).columns[0].sum, undefined, 'sumRow false → bỏ lựa chọn');
assert.deepEqual(parseReportSuggestion({ sumRow: true, columns: [{ path: 'price', sum: true }, { path: 'qty' }] }, rctx).columns.map((c) => c.sum), [true, false], 'đã chọn cột → cột khác không cộng');
assert.equal(parseReportSuggestion({ columns: [{ path: '~t.name' }] }, rctx).columns[0].path, '~t.name', 'phép nối ĐÃ khai thì dùng được');
assert.equal(parseReportSuggestion({ columns: [{ path: 'name', format: 'xxx' }] }, rctx).columns[0].format, 'auto');

// ── report: bị từ chối ──
bad(() => parseReportSuggestion({ note: 'x' }, rctx), /columns/);
bad(() => parseReportSuggestion({ columns: [] }, rctx), /không có cột/);
bad(() => parseReportSuggestion({ columns: [{ header: 'x' }] }, rctx), /thiếu "path"/);
bad(() => parseReportSuggestion({ columns: [{ path: 'a b' }] }, rctx), /không hợp lệ/);
bad(() => parseReportSuggestion({ columns: [{ path: '~x.name' }] }, rctx), /chưa khai/, 'trợ lý không tự khai nối bảng');
bad(() => parseReportSuggestion({ columns: [{ path: 'name', fn: 'fetch(v)' }] }, rctx), /fetch/);
bad(() => parseReportSuggestion({ columns: [{ path: 'created_date', pattern: 'dd/MM', tz: 'Sao/Hoa' }] }, rctx), /múi giờ/);
bad(() => parseReportSuggestion({ columns: [{ stt: true }, { stt: true }] }, rctx), /một cột STT/);
bad(() => parseReportSuggestion({ columns: Array.from({ length: 61 }, () => ({ path: 'name' })) }, rctx), /tối đa/);
bad(() => parseReportSuggestion({ columns: [{ path: 'enabled', map: { rules: [{ when: { a: 1 }, to: 'x' }] } }] }, rctx), /luật đổi giá trị/);

const rq = buildReportQuestion('lấy tên và email', { target: 'tenant.tenants', ...rctx, samples: '', current: { title: 'T', columns: rep.columns } });
assert.match(rq, /name: string/); assert.match(rq, /<yeu_cau>\nlấy tên và email/); assert.match(rq, /"stt":true/); assert.doesNotMatch(rq, /gia_tri_mau/);

// ── aggs ──
const tables = [{ name: 'byTime', rows: 10, columns: [
  { agg: 'byTime', id: 'byTime#key', header: 'Tháng', kind: 'key', level: 1, numeric: true },
  { agg: 'byTime', id: 'byTime>total', header: 'Tổng cước', kind: 'metric', level: 1, numeric: true },
  { agg: 'byTime', id: 'byTime#count', header: 'Số cuộc', kind: 'count', level: 1, numeric: true },
] }];
const ag = parseAggsSuggestion({
  title: 'Cước theo tháng', sumRow: true, merge: false, note: 'ok',
  columns: [
    { id: 'byTime#key', time: { pattern: 'MM/yyyy', tz: 'Asia/Ho_Chi_Minh' } },
    { id: 'byTime>total', header: 'Cước', sum: true },
    { id: 'byTime#count', fn: null, off: false },
  ],
  calcs: [{ header: 'Trung bình', fn: '[Số cuộc] == 0 ? null : [Cước] / [Số cuộc]', after: 'byTime#count' }],
}, { tables });
assert.deepEqual(ag.cols[0], { agg: 'byTime', id: 'byTime#key', time: { unit: 'auto', pattern: 'MM/yyyy', tz: 'Asia/Ho_Chi_Minh' } });
assert.deepEqual(ag.cols[1], { agg: 'byTime', id: 'byTime>total', header: 'Cước', sum: true });
assert.deepEqual(ag.cols[2], { agg: 'byTime', id: 'byTime#count', fn: null, off: false });
assert.deepEqual(ag.calcs, [{ agg: 'byTime', header: 'Trung bình', fn: '[Số cuộc] == 0 ? null : [Cước] / [Số cuộc]', after: 'byTime#count' }], 'hàm dùng được tên cột VỪA đổi');
assert.deepEqual([ag.title, ag.merge, ag.sumRow], ['Cước theo tháng', false, true]);
assert.match(describeAggsSuggestion(ag, { tables }), /Tổng cước: đổi tên → Cước[\s\S]*＋ Trung bình =/);
bad(() => parseAggsSuggestion({ columns: [{ id: 'khong_co', header: 'x' }] }, { tables }), /không có cột id/);
bad(() => parseAggsSuggestion({ columns: [{ agg: 'khac', id: 'byTime#key' }] }, { tables }), /không có agg/);
bad(() => parseAggsSuggestion({ calcs: [{ header: 'X', fn: '[Tổng cước] * 2' }], columns: [{ id: 'byTime>total', header: 'Cước' }] }, { tables }), /Tổng cước/, 'tên cũ của cột vừa đổi tên không còn dùng được');
bad(() => parseAggsSuggestion({ calcs: [{ header: 'X', fn: 'fetch("x")' }] }, { tables }), /fetch/);
bad(() => parseAggsSuggestion({ calcs: [{ header: 'X', fn: '1', after: 'khong_co' }] }, { tables }), /after/);
bad(() => parseAggsSuggestion({ calcs: [{ fn: '1' }] }, { tables }), /thiếu tên cột/);
bad(() => parseAggsSuggestion({ note: 'x' }, { tables }), /không đề xuất/);
const aq = buildAggsQuestion('thêm dòng tổng', { target: 'idx', tables, current: { title: 'T', merge: true, sumRow: false }, samples: '' });
assert.match(aq, /byTime>total \| Tổng cước \| metric \| 1 \| số/); assert.match(aq, /dòng tổng đang tắt/);

// ── Hàm qua được kiểm thì chạy đúng trong bộ chạy hàm ──
const r = runCellFnJob({ cols: [{ id: 0, label: 'Trung bình', code: ag.calcs[0].fn, onEmpty: true, values: [null, null] }], rows: null,
  headers: ['Cước', 'Số cuộc'], colValues: { 'Cước': [100, 5], 'Số cuộc': [4, 0] } });
assert.equal(r.ok, true);
if (r.ok) assert.deepEqual(r.out[0].values, [25, null]);

// ── Tách dòng theo list + gộp ô các cột của bản ghi cha (xuất Excel Mongo aggregate) ──
void (async () => {
  const { explodeRows, buildReportXlsx } = await import('../lib/mongoReport');
  const ExcelJS = (await import('exceljs')).default;
  const docs = [
    { tenant_id: 't1', total: 5, providers: [{ provider: 'zalo', count: 3 }, { provider: 'fb', count: 2 }] },
    { tenant_id: 't2', total: 4, providers: [{ provider: 'zalo', count: 4 }] },
    { tenant_id: 't3', total: 9, providers: [{ provider: 'a', count: 1 }, { provider: 'b', count: 3 }, { provider: 'c', count: 5 }] },
  ];
  const ex = explodeRows(docs, 'providers', 1000);
  assert.deepEqual(ex.groups, [0, 0, 1, 2, 2, 2], 'mỗi dòng biết bản ghi gốc của mình');
  const cols = [
    { header: 'STT', path: NO_COLUMN_PATH, format: 'number' as const },
    { header: 'Tenant', path: 'tenant_id', format: 'auto' as const, sum: false },
    { header: 'Tổng', path: 'total', format: 'auto' as const, sum: true },
    { header: 'Provider', path: 'providers.provider', format: 'auto' as const, sum: false },
    { header: 'Số lượng', path: 'providers.count', format: 'auto' as const, sum: true },
  ];
  const read = async (merge: boolean) => {
    const blob = await buildReportXlsx({ title: 'T', target: 'db.c', rowCount: ex.rows.length, ...(merge ? { merge: { groups: ex.groups, childPath: 'providers' } } : {}) }, cols, ex.rows);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    return wb.worksheets[0];
  };
  const ws = await read(true); // header 3, dữ liệu 4-9, tổng 10
  assert.equal(ws.getCell(4, 2).isMerged && ws.getCell(5, 2).isMerged, true, 'tenant_id gộp trên 2 dòng của t1');
  assert.equal(ws.getCell(5, 2).master.address, 'B4');
  assert.equal(ws.getCell(6, 2).isMerged, false, 't2 chỉ có một dòng — không gộp');
  assert.equal(ws.getCell(9, 3).master.address, 'C7', 'total của t3 gộp 3 dòng');
  assert.equal(ws.getCell(5, 4).isMerged, false, 'cột của list (provider) không gộp');
  assert.deepEqual([4, 6, 7].map((r) => ws.getCell(r, 1).value), [1, 2, 3], 'STT đánh theo bản ghi');
  assert.equal(ws.getCell(5, 1).master.address, 'A4', 'STT cũng gộp');
  assert.deepEqual([ws.getCell(10, 3).value, ws.getCell(10, 5).value], [18, 18], 'tổng: cột cha cộng một lần mỗi bản ghi (5+4+9), cột con cộng mọi dòng');
  assert.equal(ws.autoFilter, undefined, 'có gộp ô thì không bật auto-filter');
  const flat = await read(false);
  assert.equal(flat.getCell(5, 2).isMerged, false);
  assert.deepEqual([4, 5, 6].map((r) => flat.getCell(r, 1).value), [1, 2, 3], 'không gộp: STT theo dòng');
  assert.equal(flat.getCell(10, 3).value, 5 + 5 + 4 + 9 + 9 + 9, 'không gộp: cộng mọi dòng như cũ');
  assert.ok(flat.autoFilter);
  console.log('check-export-ai: OK');
})().catch((e) => { console.error(e); process.exit(1); });
