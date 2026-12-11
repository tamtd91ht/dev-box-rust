// Kiểm logic "🕘 Chèn thời gian" (lib/timeInsert.ts): mốc trọn kỳ, đọc giờ theo pattern,
// đoán field / toán tử ở con trỏ, chuỗi chèn ES / Mongo. Chạy: npm run check:time-insert
import assert from 'node:assert/strict';
import {
  buildInsert, caretContext, defaultEdge, defaultMode, padInsert, parseTimeInput, periodBounds,
} from '../lib/timeInsert';

const Z = 'Asia/Ho_Chi_Minh';
const iso = (ms: number) => new Date(ms + 7 * 3600_000).toISOString().replace('Z', '+07');
// Thứ Năm 2026-12-10 15:30 giờ VN
const NOW = Date.UTC(2026, 11, 10, 8, 30);

const exp: Record<string, [string, string]> = {
  today: ['2026-12-10T00:00:00.000+07', '2026-12-10T23:59:59.999+07'],
  yesterday: ['2026-12-09T00:00:00.000+07', '2026-12-09T23:59:59.999+07'],
  thisWeek: ['2026-12-07T00:00:00.000+07', '2026-12-13T23:59:59.999+07'],
  lastWeek: ['2026-11-30T00:00:00.000+07', '2026-12-06T23:59:59.999+07'],
  thisMonth: ['2026-12-01T00:00:00.000+07', '2026-12-31T23:59:59.999+07'],
  lastMonth: ['2026-11-01T00:00:00.000+07', '2026-11-30T23:59:59.999+07'],
};
for (const [k, [f, t]] of Object.entries(exp)) {
  const b = periodBounds(k as keyof typeof exp & never, Z, NOW);
  assert.equal(iso(b.from), f, `${k} from`);
  assert.equal(iso(b.to), t, `${k} to`);
}
// Tháng 2 năm thường, đầu năm (tuần trước vắt qua năm cũ)
const feb = periodBounds('thisMonth', Z, Date.UTC(2027, 1, 10));
assert.equal(iso(feb.to), '2027-02-28T23:59:59.999+07');
const jan = periodBounds('lastWeek', Z, Date.UTC(2027, 0, 2, 5));
assert.equal(iso(jan.from), '2026-12-21T00:00:00.000+07');

// Ví dụ của người dùng: 10:00:00 20/11/2026
const t = parseTimeInput('10:00:00 20/11/2026', 'HH:mm:ss dd/MM/yyyy', Z, 'start');
assert.equal(t, Date.UTC(2026, 10, 20, 3, 0, 0));
assert.equal(buildInsert({ mode: 'single', dialect: 'es', unit: 's', single: t }), '1795143600');
assert.equal(buildInsert({ mode: 'single', dialect: 'es', unit: 'ms', single: t }), '1795143600000');
// Chỉ ngày → đầu / cuối ngày theo edge
assert.equal(iso(parseTimeInput('20/11/2026', 'dd/MM/yyyy', Z, 'end')!), '2026-11-20T23:59:59.999+07');
// Không khớp pattern → dạng quen; số epoch dán thẳng
assert.equal(parseTimeInput('2026-11-20 10:00', 'HH:mm:ss dd/MM/yyyy', Z, 'start'), t);
assert.equal(parseTimeInput('1795143600', 'dd/MM/yyyy', Z, 'start'), t);
assert.equal(parseTimeInput('rác', 'dd/MM/yyyy', Z, 'start'), null);
// Cuối ngày ở đơn vị giây: làm tròn xuống
assert.equal(buildInsert({ mode: 'range', dialect: 'mongo', unit: 's', from: t, to: t! + 999 }),
  '{"$gte": 1795143600, "$lte": 1795143600}');
assert.equal(buildInsert({ mode: 'range', dialect: 'es', unit: 'ms', from: 1, to: 2 }), '{"gte": 1, "lte": 2}');
assert.equal(buildInsert({ mode: 'range', dialect: 'es', unit: 'ms', from: 1, to: null }), null);

// Đoán field / toán tử ở con trỏ
const at = (s: string) => caretContext(s.replace('│', ''), s.indexOf('│'));
let c = at('{"query": {"range": {"createdDate": │');
assert.deepEqual(c, { field: 'createdDate', op: null });
assert.equal(defaultMode(c), 'range');
c = at('{"query": {"range": {"createdDate": {"gte": 1, "lte": │');
assert.deepEqual(c, { field: 'createdDate', op: 'lte' });
assert.equal(defaultMode(c), 'single');
assert.equal(defaultEdge(c), 'end');
c = at('{"status": "A", "createdAt": {"$gte": │');
assert.deepEqual(c, { field: 'createdAt', op: '$gte' });
assert.equal(defaultEdge(c), 'start');
c = at('{"$and": [{"x": 1}, {"ts": │');
assert.deepEqual(c, { field: 'ts', op: null });
c = at('{"a": {"b": 1}, │');
assert.equal(c.field, null);
c = at("{createdDate: {$lt: │");
assert.deepEqual(c, { field: 'createdDate', op: '$lt' });

assert.equal(padInsert('{"a":', 5, '1'), ' 1');
assert.equal(padInsert('{"a": ', 6, '1'), '1');

console.log('check-time-insert: OK');
