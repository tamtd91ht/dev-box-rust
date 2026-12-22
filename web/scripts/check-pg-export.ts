// Kiểm đường lấy TOÀN BỘ kết quả PostgreSQL cho Gửi webhook (lib/pgClient exportSelect / exportRows).
//
// Chạy: npm run check:pg-export — chỉ kiểm phần dựng câu lệnh.
// Có PostgreSQL để thử thì thêm PG_TEST_PORT=<cổng trên 127.0.0.1> (user/db postgres): chạy cả cursor thật. Chỉ đọc,
// dữ liệu sinh bằng generate_series, không tạo bảng nào.

import { exportCount, exportRows, exportSelect } from '../lib/pgClient';
import type { PgConnection } from '../lib/pgConnections';

let failures = 0;
function eq(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : `\n    ra    ${JSON.stringify(got)}\n    muốn  ${JSON.stringify(want)}`}`);
  if (!ok) failures++;
}
const refused = (sql: string) => { try { exportSelect({ sql }); return false; } catch { return true; } };

eq('bỏ ; và comment cuối', exportSelect({ sql: "SELECT ';' AS a; -- hết" }).text, "SELECT ';' AS a");
eq('comment đầu câu, WITH, ngoặc', ['/* x */ with a as (select 1) table a', '(select 1) union (select 2)', 'VALUES (1)'].map(refused), [false, false, false]);
eq('từ chối nhiều câu / câu ghi / EXPLAIN / trống', ['select 1; commit', 'DELETE FROM t', 'explain select 1', ' '].map(refused), [true, true, true, true]);
eq('Tìm nhanh: tham số hoá + sort', exportSelect({
  schema: 'public', table: 'calls', entries: [{ column: 'status', type: 'text', value: "x' OR 1=1" }, { column: 'id', type: 'number', value: '1, 2', list: true }],
  sort: [{ column: 'id', dir: 'desc' }],
}), { text: 'SELECT * FROM "public"."calls" WHERE "status" = $1 AND "id" = ANY($2) ORDER BY "id" DESC', params: ["x' OR 1=1", [1, 2]] });

async function live(port: string) {
  const conn = { id: 't', name: 't', project: '', host: `127.0.0.1:${port}`, database: 'postgres', username: 'postgres', password: 'x', tls: false, readOnly: true } as unknown as PgConnection;
  const run = async (sql: string, max?: number) => {
    const r = await exportRows(conn, 'postgres', { sql }, max);
    return { rows: r.rows.map((x) => JSON.parse(x.json) as Record<string, unknown>), capped: r.capped };
  };
  const all = await run('SELECT g AS id FROM generate_series(1, 2500) g');
  eq('2500 dòng qua nhiều lần FETCH, đủ và không trùng', [all.rows.length, new Set(all.rows.map((r) => r.id)).size, all.capped], [2500, 2500, false]);
  const n = async (max: number) => { const r = await run('SELECT g FROM generate_series(1, 2000) g', max); return [r.rows.length, r.capped]; };
  eq('trần đúng ranh giới', [await n(2000), await n(1999), await n(10)], [[2000, false], [1999, true], [10, true]]);
  eq('kiểu dữ liệu', (await run(`SELECT 42::bigint AS a, 9007199254740993::bigint AS b, '2026-12-22'::date AS d, 10.50::numeric AS m, '{"x":[1]}'::jsonb AS j, NULL AS z`)).rows,
    [{ a: 42, b: '9007199254740993', d: '2026-12-22', m: '10.50', j: { x: [1] }, z: null }]);
  eq('dòng lớn hơn 200 KB không bị cắt', String((await run(`SELECT repeat('a', 300000) AS t`)).rows[0]?.t).length, 300000);
  eq('không ghi được qua WITH', await run('WITH d AS (DELETE FROM pg_class RETURNING 1) SELECT * FROM d').then(() => 'ghi được', () => 'từ chối'), 'từ chối');
  eq('sau lỗi vẫn chạy tiếp', (await run('SELECT 1 AS a;')).rows, [{ a: 1 }]);
  eq('đếm', (await exportCount(conn, 'postgres', { sql: 'SELECT g FROM generate_series(1, 777) g ORDER BY g -- x' })).count, 777);
  const q = { schema: 'pg_catalog', table: 'pg_class', entries: [{ column: 'relname', type: 'text' as const, value: 'pg_class, pg_type', list: true }], sort: [{ column: 'relname', dir: 'desc' as const }] };
  eq('Tìm nhanh có tham số qua cursor', (await exportRows(conn, 'postgres', q)).rows.map((r) => (JSON.parse(r.json) as { relname: string }).relname), ['pg_type', 'pg_class']);
  eq('Tìm nhanh đếm', (await exportCount(conn, 'postgres', q)).count, 2);
}

async function main() {
  if (process.env.PG_TEST_PORT) await live(process.env.PG_TEST_PORT);
  else console.log('· bỏ qua phần cần PostgreSQL (đặt PG_TEST_PORT để chạy)');
  console.log(failures ? `\n${failures} ca hỏng` : '\nTất cả đạt');
  process.exit(failures ? 1 : 0);
}
void main();
