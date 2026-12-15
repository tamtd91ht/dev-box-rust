// scripts/check-incidents.ts — luật đếm sự cố của báo cáo Automation (lib/automation/incidents.ts).
//
//   npm run check:incidents
//
// Luật cần giữ (port từ check-report của vhs-infrastructure-monitor): 1 sự cố = 1 lần vượt ngưỡng; vi phạm kéo dài
// / nhiều quy tắc cùng ghi vẫn là 1; thời gian ảnh hưởng gộp theo sự cố; sự cố từ kỳ trước không đếm nhưng có thời
// gian; nhiễu lúc khởi động không đếm; dòng cũ không có mã sự cố đếm theo từng dòng.

import { incidentIdOf, isStartupNoise, summarizeIncidents, type IncidentRow } from '../lib/automation/incidents';

let failures = 0;
const check = (cond: boolean, m: string): void => {
  if (cond) console.log(`✓ ${m}`);
  else {
    failures += 1;
    console.error(`✗ ${m}`);
  }
};

const MIN = 60_000;
const t0 = Date.UTC(2026, 11, 15, 8);
const W = { watchId: 'w-ram', watch: 'Redis RAM > 90%', instance: 'redis-prod' };
const breach = (at: number, id: string, extra: Partial<IncidentRow> = {}): IncidentRow => ({ ...W, at, type: 'infra.metric', severity: 'critical', incidentId: id, ...extra });
const back = (at: number, id: string, downSec: number, extra: Partial<IncidentRow> = {}): IncidentRow => ({ ...W, at, type: 'infra.recovered', incidentId: id, downSec, ...extra });

// ── Một sự cố kéo dài 2 giờ, nhắc mỗi 5 phút, hai quy tắc cùng ghi ──
{
  const id = incidentIdOf('w-ram', t0);
  const rows: IncidentRow[] = [];
  for (let k = 0; k < 24; k++) rows.push(breach(t0 + k * 5 * MIN, id), breach(t0 + k * 5 * MIN, id));
  rows.push(back(t0 + 120 * MIN, id, 7200), back(t0 + 120 * MIN, id, 7200));
  const r = summarizeIncidents(rows).rows[0];
  check(r?.incidents === 1, `48 tin của cùng một lần vượt ngưỡng → 1 sự cố (được ${r?.incidents})`);
  check(r?.notifications === 48, 'vẫn giữ số tin đã ghi (48) để thấy độ ồn');
  check(r?.recovered === 1 && r.totalSec === 7200 && r.maxSec === 7200, 'hai quy tắc ghi cùng lần hồi phục → tính thời gian ảnh hưởng một lần (2 giờ)');
  check(r?.critical === 1 && r.open === 0, 'mức độ tính theo sự cố; đã hồi phục → không còn mở');
}

// ── Hai sự cố khác nhau + một sự cố còn mở ──
{
  const a = incidentIdOf('w-ram', t0);
  const b = incidentIdOf('w-ram', t0 + 60 * MIN);
  const c = incidentIdOf('w-ram', t0 + 180 * MIN);
  const r = summarizeIncidents([breach(t0, a), back(t0 + 10 * MIN, a, 600), breach(t0 + 60 * MIN, b), back(t0 + 90 * MIN, b, 1800), breach(t0 + 180 * MIN, c)]).rows[0];
  check(r?.incidents === 3 && r.recovered === 2 && r.open === 1, '3 lần vượt ngưỡng → 3 sự cố, 2 đã hồi phục, 1 chưa');
  check(r?.totalSec === 2400 && r.avgSec === 1200 && r.maxSec === 1800, 'ảnh hưởng: tổng 40 phút, TB 20 phút, lâu nhất 30 phút');
}

// ── Sự cố bắt đầu từ kỳ trước: chỉ thấy hồi phục trong khoảng ──
{
  const r = summarizeIncidents([back(t0, incidentIdOf('w-ram', t0 - 300 * MIN), 18000)]).rows[0];
  check(r?.incidents === 0 && r.recovered === 1 && r.totalSec === 18000, 'sự cố từ kỳ trước: không đếm là sự cố mới, vẫn tính thời gian ảnh hưởng');
}

// ── Nhiễu lúc khởi động ──
{
  const start = t0;
  check(isStartupNoise(start, start + 10_000, start + 90_000), 'bắt đầu 10s và tự hết sau 90s kể từ khi watcher chạy → nhiễu khởi động');
  check(!isStartupNoise(start, start + 10_000, start + 20 * MIN), 'bắt đầu lúc khởi động nhưng còn lỗi sau 5 phút → sự cố thật');
  check(!isStartupNoise(start, start + 30 * MIN, start + 31 * MIN), 'bắt đầu sau cửa sổ khởi động → sự cố thật');
  check(!isStartupNoise(0, 1, 2), 'chưa biết lúc watcher chạy → không coi là nhiễu');
  const n = incidentIdOf('w-ram', t0);
  const real = incidentIdOf('w-ram', t0 + 60 * MIN);
  const rep = summarizeIncidents([breach(t0, n), back(t0 + MIN, n, 60, { startupNoise: true }), breach(t0 + 60 * MIN, real), back(t0 + 70 * MIN, real, 600)]);
  check(rep.rows[0]?.incidents === 1 && rep.rows[0].totalSec === 600 && rep.startupNoise === 1, 'nhiễu khởi động không đếm, không tính thời gian; báo riêng số đã bỏ');
}

// ── Dòng log cũ chưa có mã sự cố ──
{
  const r = summarizeIncidents([
    { ...W, at: t0, type: 'infra.metric', severity: 'warning', rowKey: 'a' },
    { ...W, at: t0 + MIN, type: 'infra.metric', severity: 'warning', rowKey: 'b' },
  ]).rows[0];
  check(r?.incidents === 2 && r.warning === 2, 'dòng cũ không có mã sự cố → mỗi dòng là một sự cố (như báo cáo cũ)');
}

// ── Tách theo watch × kết nối ──
{
  const rep = summarizeIncidents([breach(t0, 'x:1'), breach(t0, 'y:1', { watchId: 'w-disk', watch: 'Đĩa > 90%' }), breach(t0 + MIN, 'z:1', { instance: 'redis-dev' })]);
  check(rep.rows.length === 3, 'mỗi watch × kết nối một dòng');
}

if (failures) {
  console.error(`\n${failures} kiểm tra thất bại`);
  process.exit(1);
}
console.log('\nTất cả kiểm tra đều đạt');
