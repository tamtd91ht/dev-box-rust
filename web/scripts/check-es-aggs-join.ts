// npm run check:es-aggs-join — phần thuần của nối bảng khi xuất aggregations (lib/esAggsJoin.ts), không gọi database.
import assert from 'node:assert/strict';
import { flattenAggs, mergeRuns } from '../lib/esAggsFlatten';
import { runCellFnJob } from '../lib/cellFnCore';
import { aggJoinProblem, applyAggJoins, applyFnCols, applyTimeCols, joinCell, newAggJoin, timeCell, type AggJoin, type AggJoinCache } from '../lib/esAggsJoin';

const aggs = {
  by_tenant: {
    buckets: [
      { key: 't1', doc_count: 10, by_status: { buckets: [{ key: 'ok', doc_count: 7 }, { key: 'fail', doc_count: 3 }] } },
      { key: 't2', doc_count: 4, by_status: { buckets: [{ key: 'ok', doc_count: 4 }] } },
      { key: 't9', doc_count: 1, by_status: { buckets: [{ key: 'ok', doc_count: 1 }] } },
    ],
  },
};
const tables = flattenAggs(aggs);
const keyCol = tables[0].columns.find((c) => c.kind === 'key' && c.level === 1)!;
assert.ok(keyCol, 'có cột nhóm cấp 1');

const j: AggJoin = {
  ...newAggJoin([], 'by_tenant', keyCol.id), connectionId: 'c1', db: 'tenant', object: 'tenants', targetField: '_id',
  fields: [{ path: 'email', header: 'Email' }, { path: 'agency.name' }],
};
assert.equal(aggJoinProblem(j), null);
assert.match(aggJoinProblem({ ...j, fields: [] })!, /field cần lấy/);
assert.match(aggJoinProblem({ ...j, connectionId: '' })!, /kết nối/);
assert.equal(aggJoinProblem({ ...j, kind: 'es', db: '' }), null, 'ES không cần database');

const db: Record<string, Record<string, unknown>[]> = {
  t1: [{ _id: 't1', email: 'a@x.vn', agency: { name: 'HN' }, enabled: true, agency_id: 'a1' }],
  t2: [{ _id: 't2', email: 'b@x.vn', agency: [{ name: 'SG' }, { name: 'DN' }], enabled: null, agency_id: 'a2', is_deleted: true }],
};
let calls = 0;
const asked: unknown[][] = [];
const agencies: Record<string, Record<string, unknown>[]> = { a1: [{ _id: 'a1', name: 'Đại lý Bắc' }], a2: [{ _id: 'a2', name: 'Đại lý Nam' }] };
const tops: string[][] = [];
const fetch = async (jn: AggJoin, keys: unknown[], ctx: { tops: string[] }) => {
  calls++; asked.push(keys); tops.push(ctx.tops);
  const src = jn.object === 'agencies' ? agencies : db;
  const pass = (d: Record<string, unknown>) => (jn.filters ?? []).every((f) => f.op !== 'ne' || String(d[f.field]) !== f.value);
  return new Map(keys.map((k) => [String(k), (src[String(k)] ?? []).filter(pass)]));
};

(async () => {
  const cache: AggJoinCache = new Map();
  const r = await applyAggJoins(tables, [j], cache, { fetch });
  const t = r.tables[0];
  const ids = t.columns.map((c) => c.id);
  const at = ids.indexOf(keyCol.id);
  assert.deepEqual(ids.slice(at + 1, at + 3), ['~j1.email', '~j1.agency.name'], 'cột nối đứng ngay sau cột khoá');
  assert.equal(t.columns[at + 1].header, 'Email');
  assert.equal(t.columns[at + 2].header, 'agency.name');
  assert.equal(t.columns[at + 1].level, keyCol.level, 'cùng cấp cột khoá → gộp ô giống nhau');
  assert.deepEqual(mergeRuns(t.rows, t.columns[at + 1].level), mergeRuns(t.rows, keyCol.level));
  assert.deepEqual(asked, [['t1', 't2', 't9']], 'chỉ hỏi các khoá KHÁC NHAU, một lần');
  assert.equal(t.rows[0].cells['~j1.email'], 'a@x.vn');
  assert.equal(t.rows[1].cells['~j1.email'], 'a@x.vn', 'dòng con của cùng tenant nhận cùng giá trị');
  assert.equal(t.rows[2].cells['~j1.agency.name'], 'SG, DN', 'nhiều giá trị nối bằng dấu phẩy');
  assert.equal(t.rows[3].cells['~j1.email'], '', 'khoá không tìm thấy → ô trống');
  assert.deepEqual(r.stats[j.id], { keys: 3, matched: 2 });
  assert.equal(tables[0].columns.length + 2, t.columns.length, 'bảng gốc không bị sửa');
  assert.equal('~j1.email' in tables[0].rows[0].cells, false);

  // Chạy lại (đổi độ sâu / tên cột) không hỏi lại database.
  await applyAggJoins(tables, [{ ...j, fields: [{ path: 'email', header: 'Thư' }, { path: 'agency.name' }] }], cache, { fetch });
  assert.equal(calls, 1, 'đổi tên cột dùng lại kết quả đã tra');
  // Cột khoá bị bỏ khỏi bảng → bỏ qua, có lý do.
  const cut = flattenAggs(aggs, (_t, id) => `${id}#key` === keyCol.id);
  const r2 = await applyAggJoins(cut, [j], cache, { fetch });
  assert.match(r2.skipped[j.id] ?? '', /cột khoá/);
  // Phép nối khai dở → không đụng bảng.
  const r3 = await applyAggJoins(tables, [{ ...j, object: '' }], cache, { fetch });
  assert.equal(r3.tables[0], tables[0]);

  assert.equal(joinCell([{ n: 5 }], 'n'), 5, 'một giá trị số giữ kiểu số');
  assert.equal(joinCell([{ n: 'a' }, { n: 'a' }], 'n'), 'a', 'bỏ trùng');
  assert.equal(joinCell([], 'n'), '');

  // ── Đổi giá trị: true → Đang hoạt động, còn lại (false / null / thiếu field) → Ngừng; khoá không thấy → ô trống ──
  const map = { rules: [{ when: 'true', to: 'Đang hoạt động' }], fallback: 'Ngừng hoạt động' };
  const jm: AggJoin = { ...j, id: 'm', alias: 'm', fields: [{ path: 'enabled', header: 'Trạng thái', map }] };
  const rm = await applyAggJoins(tables, [jm], new Map(), { fetch });
  const cellsM = rm.tables[0].rows.map((x) => x.cells['~m.enabled']);
  assert.deepEqual(cellsM, ['Đang hoạt động', 'Đang hoạt động', 'Ngừng hoạt động', ''], 'null → Còn lại; không có document → trống');
  assert.equal(joinCell([{ enabled: false }], 'enabled', map), 'Ngừng hoạt động');
  assert.equal(joinCell([{}], 'enabled', map), 'Ngừng hoạt động', 'thiếu field cũng là "còn lại"');

  // ── Lọc bảng nối: điều kiện đi theo phép nối xuống tận chỗ hỏi database, và đổi điều kiện thì hỏi lại ──
  const jf: AggJoin = { ...j, id: 'f', alias: 'f', filters: [{ field: 'is_deleted', op: 'ne', value: 'true', type: 'boolean' }] };
  const cacheF: AggJoinCache = new Map();
  const before = calls;
  const rf = await applyAggJoins(tables, [jf], cacheF, { fetch });
  assert.equal(rf.tables[0].rows[2].cells['~f.email'], '', 't2 đã xoá → bị lọc khỏi bảng nối');
  assert.deepEqual(rf.stats.f, { keys: 3, matched: 1 });
  await applyAggJoins(tables, [{ ...jf, filters: [] }], cacheF, { fetch });
  assert.equal(calls, before + 2, 'đổi điều kiện lọc = hỏi lại, không dùng nhầm kết quả cũ');
  assert.match(aggJoinProblem({ ...jf, filters: [{ field: '', op: 'eq', value: 'x', type: 'text' }] })!, /điều kiện lọc/);

  // ── Nối chuỗi: tenantId → tenants (agency_id) → agencies (name) ──
  const jp: AggJoin = { ...j, id: 'p', alias: 'p', fields: [] };
  const jc: AggJoin = { ...newAggJoin([jp], '', ''), id: 'c', alias: 'c', parent: 'p', parentField: 'agency_id', connectionId: 'c1', db: 'tenant', object: 'agencies', targetField: '_id', fields: [{ path: 'name', header: 'Đại lý' }] };
  assert.equal(aggJoinProblem(jp, [jp, jc]), null, 'phép nối chỉ làm cầu thì không cần field');
  assert.match(aggJoinProblem(jp, [jp])!, /field cần lấy/);
  assert.equal(aggJoinProblem(jc, [jp, jc]), null);
  assert.match(aggJoinProblem(jc, [jc])!, /phép nối cha không còn/);
  assert.match(aggJoinProblem({ ...jc, parentField: '' }, [jp, jc])!, /làm khoá/);
  const loopA: AggJoin = { ...jp, parent: 'c', parentField: 'x' };
  assert.match(aggJoinProblem(loopA, [loopA, jc])!, /vòng lặp/);
  tops.length = 0;
  // Khai con TRƯỚC cha vẫn chạy đúng thứ tự.
  const rc = await applyAggJoins(tables, [jc, jp], new Map(), { fetch });
  const tc = rc.tables[0];
  assert.deepEqual(tops[0], ['agency_id'], 'cha phải kéo field khoá của con về dù không cột nào dùng');
  assert.deepEqual(tc.rows.map((x) => x.cells['~c.name']), ['Đại lý Bắc', 'Đại lý Bắc', 'Đại lý Nam', '']);
  assert.equal(tc.columns[tc.columns.findIndex((c) => c.id === keyCol.id) + 1].id, '~c.name', 'cột của phép nối con đứng sau cột khoá gốc');
  assert.deepEqual(rc.stats.c, { keys: 2, matched: 2 });

  // ── Đổi sang thời gian theo pattern ──
  const ms = Date.UTC(2026, 8, 1, 0, 0, 0); // 01/09/2026 00:00 UTC
  assert.equal(timeCell(ms, { pattern: 'MM/yyyy', tz: 'UTC' }), '09/2026', 'long millis → pattern');
  assert.equal(timeCell(ms / 1000, { pattern: 'dd/MM/yyyy HH:mm', tz: 'Asia/Ho_Chi_Minh' }), '01/09/2026 07:00', 'giây tự nhận + múi giờ');
  assert.equal(timeCell(String(ms), { pattern: 'yyyy-MM-dd', tz: 'UTC' }), '2026-09-01', 'chuỗi số');
  assert.equal(timeCell('2026-09-01T00:00:00Z', { pattern: 'dd/MM/yyyy', tz: 'UTC' }), '01/09/2026', 'ISO');
  assert.equal(timeCell('abc', { pattern: 'dd/MM/yyyy' }), 'abc', 'không phải thời gian → giữ nguyên');
  assert.equal(timeCell('', {}), '');
  assert.equal(timeCell(`${ms}, ${ms + 86_400_000}`, { pattern: 'dd/MM', tz: 'UTC' }), '01/09, 02/09', 'ô nhiều giá trị đổi từng cái');
  const tt = applyTimeCols({ ...tables[0], rows: [{ cells: { a: ms, b: 5 }, groups: [] }], columns: [{ id: 'a', header: 'a', kind: 'key', level: 1 }, { id: 'b', header: 'b', kind: 'count', level: 1 }] }, { a: { pattern: 'MM/yyyy', tz: 'UTC' } });
  assert.deepEqual(tt.rows[0].cells, { a: '09/2026', b: 5 });
  assert.equal(applyTimeCols(tables[0], {}), tables[0], 'không cột nào đổi → trả nguyên bảng');

  // ── Hàm kiểu Java trên giá trị đang có ──
  const ft = { ...tables[0], columns: [{ id: 'a', header: 'a', kind: 'key' as const, level: 1 }, { id: 'b', header: 'b', kind: 'count' as const, level: 1 }, { id: 'c', header: 'c', kind: 'metric' as const, level: 1 }],
    rows: [{ cells: { a: ms, b: 5, c: 'x' }, groups: [] }, { cells: { a: ms + 86_400_000, b: 200, c: '' }, groups: [] }] };
  const heads = { a: 'Ngày', b: 'Số cuộc', c: 'Ghi chú' };
  const f1 = await applyFnCols(ft, heads, {
    a: { code: 'date(v, "dd/MM/yyyy", "UTC")' },
    b: { code: 'if (num(v) > 100) return "Cao";\nreturn "Thấp";' },
    c: { code: 'v.toUpperCase() + "-" + [Số cuộc]' },
  }, runCellFnJob);
  assert.deepEqual(f1.rows.map((r) => r.cells), [{ a: '01/09/2026', b: 'Thấp', c: 'X-Thấp' }, { a: '02/09/2026', b: 'Cao', c: '' }], 'v = giá trị đang có; [Tên cột] thấy kết quả hàm trước; ô trống bỏ qua');
  assert.equal(ft.rows[0].cells.a, ms, 'bảng gốc không bị sửa');
  const f2 = await applyFnCols(ft, heads, { c: { code: 'empty(v) ? "(trống)" : v', onEmpty: true } }, runCellFnJob);
  assert.equal(f2.rows[1].cells.c, '(trống)', 'bật "chạy cả ô trống"');
  assert.equal(await applyFnCols(ft, heads, { a: { code: '  ' } }, runCellFnJob), ft, 'hàm rỗng → trả nguyên bảng');
  await assert.rejects(applyFnCols(ft, heads, { b: { code: 'v.khongCo()' } }, runCellFnJob), /Số cuộc/, 'hàm lỗi → ném lỗi có tên cột');

  // ── Mẫu làm tròn (chip + gợi ý tự điền) chạy đúng qua bộ dịch Java → JS ──
  const nt = { ...tables[0], columns: [{ id: 'n', header: 'n', kind: 'metric' as const, level: 1 }], rows: [{ cells: { n: 125.456 }, groups: [] }, { cells: { n: '2,001.2' }, groups: [] }] };
  const roundOf = async (code: string) => (await applyFnCols(nt, { n: 'n' }, { n: { code } }, runCellFnJob)).rows.map((r) => r.cells.n);
  assert.deepEqual(await roundOf('Math.ceil(num(v))'), [126, 2002], 'làm tròn lên (chuỗi "2,001.2" cũng ra số)');
  assert.deepEqual(await roundOf('Math.floor(num(v))'), [125, 2001], 'làm tròn xuống');
  assert.deepEqual(await roundOf('Math.round(num(v))'), [125, 2001], 'làm tròn gần nhất');
  assert.deepEqual(await roundOf('Math.round(num(v) * 100.0) / 100.0'), [125.46, 2001.2], '2 số lẻ');
  assert.deepEqual(await roundOf('Math.ceil(num(v) / 60.0)'), [3, 34], 'giây → phút, tròn lên');
  assert.deepEqual(await roundOf('"true".equals(str(v)) ? "Đang hoạt động" : "Ngừng hoạt động"'), ['Ngừng hoạt động', 'Ngừng hoạt động']);

  // ── Hàm Java gốc được gợi ý phải chạy đúng ──
  assert.deepEqual(await roundOf('String.format("%.2f", num(v))'), ['125.46', '2001.20']);
  assert.deepEqual(await roundOf('String.format("%05d|%,d|%s", 42, 1234567, "a")'), ['00042|1,234,567|a', '00042|1,234,567|a']);
  assert.deepEqual(await roundOf('Math.floorDiv(Math.round(num(v)), 60)'), [2, 33]);
  assert.deepEqual(await roundOf('Math.floorMod(-7, 3)'), [2, 2]);
  assert.deepEqual(await roundOf('str(v).matches("[0-9.]+")'), [true, false]);
  assert.deepEqual(await roundOf('"a-b-c".replaceFirst("-", "+") + "x".repeat(2) + "Ab".compareToIgnoreCase("aB")'), ['a+b-cxx0', 'a+b-cxx0']);
  assert.deepEqual(await roundOf('Boolean.parseBoolean("TRUE") && Integer.parseInt("12") == 12 && Double.isNaN(Double.parseDouble("x"))'), [true, true]);

  // ── Dòng tổng ──
  {
    const { aggColumnSum, aggTotals, buildAggsXlsx, TOTAL_LABEL } = await import('../lib/esAggsXlsx');
    // 2 tháng × 2 tenant: cột "month_total" là của cấp cha (lặp trên 2 dòng con) → chỉ cộng một lần mỗi tháng.
    const st = {
      name: 'byTime', levels: 3, notes: [],
      columns: [
        { id: 'm', header: 'Tháng', kind: 'key' as const, level: 1 },
        { id: 'mt', header: 'Tổng tháng', kind: 'metric' as const, level: 1 },
        { id: 't', header: 'Tenant', kind: 'key' as const, level: 2 },
        { id: 'c', header: 'Cước', kind: 'metric' as const, level: 2 },
        { id: 'mix', header: 'Lẫn', kind: 'metric' as const, level: 2 },
      ],
      rows: [
        { cells: { m: '09/2026', mt: 300, t: 'a', c: 100.1, mix: 1 }, groups: [0, 1, 11] },
        { cells: { m: '09/2026', mt: 300, t: 'b', c: 200.2, mix: 'x' }, groups: [0, 1, 12] },
        { cells: { m: '10/2026', mt: 50, t: 'a', c: null, mix: 2 }, groups: [0, 2, 21] },
        { cells: { m: '10/2026', mt: 50, t: 'c', c: 50, mix: 3 }, groups: [0, 2, 22] },
      ],
    };
    assert.equal(aggColumnSum(st, st.columns[1]), 350, 'cột cấp cha: mỗi nhóm cộng một lần (300 + 50), không phải 700');
    assert.equal(aggColumnSum(st, st.columns[3]), 350.3, 'ô rỗng bỏ qua, không có đuôi sai số');
    assert.equal(aggColumnSum(st, st.columns[4]), null, 'có ô chữ → không phải cột số');
    assert.equal(aggColumnSum(st, st.columns[0]), null, 'cột chữ');
    assert.deepEqual(aggTotals(st, ['m', 'mt', 'c', 'mix']), { mt: 350, c: 350.3 }, 'cột không phải số bị bỏ qua');

    const cols = st.columns.map((c) => ({ id: c.id, header: c.header }));
    const ExcelJS = (await import('exceljs')).default;
    const read = async (totals?: Record<string, number>) => {
      const blob = await buildAggsXlsx({ title: 'T', target: 'idx', merge: true }, [{ table: st, columns: cols, totals }]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await blob.arrayBuffer());
      return wb.worksheets[0];
    };
    const ws = await read({ c: 350.3 });
    const last = ws.getRow(ws.rowCount); // tiêu đề 1-2, trống 3, header 4, dữ liệu 5-8, tổng 9
    assert.equal(ws.rowCount, 9);
    assert.equal(last.getCell(1).value, TOTAL_LABEL);
    assert.equal(last.getCell(4).value, 350.3);
    assert.equal(last.getCell(1).isMerged && last.getCell(3).isMerged, true, 'nhãn gộp các ô trước cột tổng đầu tiên');
    assert.equal(last.getCell(5).value ?? '', '', 'cột không cộng để trống');
    for (const k of [1, 4, 5]) {
      const cell = last.getCell(k);
      assert.equal(cell.font?.bold, true);
      assert.equal(cell.font?.color?.argb, 'FFC00000', 'chữ đỏ');
      assert.equal((cell.fill as { fgColor?: { argb?: string } }).fgColor?.argb, 'FFD9D9D9', 'nền xám');
    }
    assert.equal((await read()).rowCount, 8, 'không bật → không có dòng tổng');
    assert.equal((await read({})).rowCount, 8, 'không cột nào cộng được → không có dòng tổng');
  }

  // ── Cột tính toán: Thành tiền = [Đơn giá] * [Số lượng] ──
  {
    const { addCalcCols, calcColId } = await import('../lib/esAggsJoin');
    const { aggTotals } = await import('../lib/esAggsXlsx');
    const base = {
      name: 'byItem', levels: 3, notes: [],
      columns: [
        { id: 'g', header: 'Nhóm', kind: 'key' as const, level: 1 },
        { id: 'gt', header: 'Phí nhóm', kind: 'metric' as const, level: 1 },
        { id: 'p', header: 'Đơn giá', kind: 'metric' as const, level: 2 },
        { id: 'q', header: 'Số lượng', kind: 'metric' as const, level: 2 },
      ],
      rows: [
        { cells: { g: 'A', gt: 10, p: 1000, q: 3 }, groups: [0, 1, 11] },
        { cells: { g: 'A', gt: 10, p: 250.5, q: 2 }, groups: [0, 1, 12] },
        { cells: { g: 'B', gt: 7, p: 40, q: null }, groups: [0, 2, 21] },
      ],
    };
    const names = { g: 'Nhóm', gt: 'Phí nhóm', p: 'Đơn giá', q: 'Số lượng', [calcColId('c1')]: 'Thành tiền', [calcColId('c2')]: 'Phí x2', [calcColId('c3')]: 'Cuối' };
    const codes = { [calcColId('c1')]: '[Đơn giá] * [Số lượng]', [calcColId('c2')]: '[Phí nhóm] * 2', [calcColId('c3')]: undefined };
    const ct = addCalcCols(base, [{ id: 'c1', after: 'q' }, { id: 'c2', after: 'gt' }, { id: 'c3', after: 'khong_co' }], names, codes);
    assert.deepEqual(ct.columns.map((c) => c.id), ['g', 'gt', 'calc:c2', 'p', 'q', 'calc:c1', 'calc:c3'], 'chèn đúng vị trí; cột neo không còn → cuối bảng');
    assert.deepEqual(ct.columns.filter((c) => c.kind === 'calc').map((c) => c.level), [1, 2, 2], 'cấp = cấp sâu nhất của cột được nhắc tới');
    assert.equal(addCalcCols(base, [], names, codes), base, 'không có cột tính toán → nguyên bảng');
    const done = await applyFnCols(ct, names, Object.fromEntries(Object.entries(codes).map(([id, code]) => [id, code ? { code, onEmpty: true } : undefined])), runCellFnJob);
    assert.deepEqual(done.rows.map((r) => r.cells['calc:c1']), [3000, 501, 0], 'A * B từng dòng (ô rỗng coi như 0, như JS)');
    assert.deepEqual(done.rows.map((r) => r.cells['calc:c2']), [20, 20, 14]);
    assert.deepEqual(aggTotals(done, ['calc:c1', 'calc:c2']), { 'calc:c1': 3501, 'calc:c2': 34 }, 'cột tính từ nhóm cha chỉ cộng một lần mỗi nhóm (20 + 14)');
  }

  // ── Dòng tổng của hộp xuất Excel dùng chung (Mongo · PG · ES documents) ──
  {
    const { buildReportXlsx, TOTAL_LABEL, NO_COLUMN_PATH } = await import('../lib/mongoReport');
    const { setSumRow, sumRowOn, toReportColumns } = await import('../components/export/ColumnMapper');
    const ExcelJS = (await import('exceljs')).default;
    const docs = [{ name: 'a', price: 1000, qty: 3, code: 'x1' }, { name: 'b', price: 250.5, qty: null, code: 7 }, { name: 'c', price: 40, qty: 2, code: 9 }];
    const cols: Array<import('../components/export/ColumnMapper').ColumnDraft> = [
      { key: 0, header: 'STT', path: NO_COLUMN_PATH, format: 'auto' as const },
      { key: 1, header: 'Tên', path: 'name', format: 'auto' as const },
      { key: 2, header: 'Đơn giá', path: 'price', format: 'auto' as const },
      { key: 3, header: 'Số lượng', path: 'qty', format: 'auto' as const },
      { key: 4, header: 'Mã', path: 'code', format: 'auto' as const },
    ];
    assert.equal(sumRowOn(cols), false);
    const on = setSumRow(cols, true);
    assert.deepEqual(on.map((c) => c.sum), [undefined, true, true, true, true], 'bật: mọi cột dữ liệu, trừ STT');
    assert.equal(sumRowOn(on), true);
    assert.equal(sumRowOn(setSumRow(on, false)), false, 'tắt: xoá hẳn lựa chọn');
    const picked = on.map((c) => (c.path === 'qty' ? { ...c, sum: false } : c));
    assert.deepEqual(toReportColumns(picked).map((c) => c.sum), [undefined, true, true, false, true], 'giữ cả lựa chọn "bỏ cột này"');
    const read = async (columns: typeof cols) => {
      const blob = await buildReportXlsx({ title: 'T', target: 'db.c', rowCount: docs.length }, toReportColumns(columns), docs);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await blob.arrayBuffer());
      return wb.worksheets[0];
    };
    const ws = await read(picked); // tiêu đề 1-2, header 3, dữ liệu 4-6, tổng 7
    assert.equal(ws.rowCount, 7);
    const last = ws.getRow(7);
    assert.equal(last.getCell(1).value, TOTAL_LABEL);
    assert.equal(last.getCell(1).isMerged && last.getCell(2).isMerged, true, 'nhãn gộp STT + Tên');
    assert.equal(last.getCell(3).value, 1290.5, 'cộng cột số');
    assert.equal(last.getCell(4).value ?? '', '', 'cột bị bỏ chọn');
    assert.equal(last.getCell(5).value ?? '', '', 'cột lẫn chữ ("x1") không phải dạng số → bỏ qua');
    for (const k of [1, 3, 5]) {
      assert.equal(last.getCell(k).font?.bold, true);
      assert.equal(last.getCell(k).font?.color?.argb, 'FFC00000');
      assert.equal((last.getCell(k).fill as { fgColor?: { argb?: string } }).fgColor?.argb, 'FFD9D9D9');
    }
    assert.equal((await read(cols)).rowCount, 6, 'không bật → không có dòng tổng');
    assert.equal((await read(setSumRow(cols, true).map((c) => (c.path === 'price' ? { ...c, sum: false } : c)))).getRow(7).getCell(4).value, 5, 'ô rỗng không tính');
  }

  console.log('check-es-aggs-join: OK');
})().catch((e) => { console.error(e); process.exit(1); });
