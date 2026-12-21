// Kiểm tra tab Team: ngày làm việc, tải theo tuần, dự báo trễ, cảnh báo, what-if,
// validate, và kho LOCAL (file). Chạy: npm run check:team. Không đụng Mongo — kho
// chọn local vì tool Mongo tắt; file ghi vào đường dẫn tạm (WORK_TEAM_PATH).

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = path.join(os.tmpdir(), `workteam-${Date.now()}.json`);
process.env.WORK_TEAM_PATH = tmp;
delete process.env.MONGO_TOOL_ENABLED;

import {
  addWorkdays, isWorkday, toWorkday, workdays, remaining, dayDemand, weekLoad, loadLevel, simulate, slipDays,
  warnings, impact, buildMember, patchMember, buildCommit, patchCommit, normalizeCommit, cleanAliases,
  type TeamCommit, type TeamMember,
} from '../lib/workTeamCore';

let n = 0;
const ok = (name: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { n++; console.log('  ✓', name); });

// Lịch dùng trong test: 11/01/2027 là THỨ HAI.
const MON = '2027-01-11';
const member = (over: Record<string, unknown> = {}): TeamMember => ({ ...buildMember({ name: 'Thức', role: 'BE', ...over }), id: 'm1' });
let seq = 0;
const commit = (raw: Record<string, unknown>, m = member()): TeamCommit =>
  ({ ...buildCommit({ memberId: m.id, title: 'việc', start: MON, effort: 1, ...raw }, m.daysPerWeek, ++seq), id: `c${seq}` });

async function main() {
  await ok('ngày làm việc: T2–T6 mặc định, 6 ngày/tuần thì thêm T7', () => {
    assert.ok(isWorkday('2027-01-11') && isWorkday('2027-01-15'));
    assert.ok(!isWorkday('2027-01-16') && !isWorkday('2027-01-17'));
    assert.ok(isWorkday('2027-01-16', 6) && !isWorkday('2027-01-17', 6));
    assert.equal(toWorkday('2027-01-16'), '2027-01-18');
    assert.deepEqual(workdays('2027-01-14', '2027-01-19'), ['2027-01-14', '2027-01-15', '2027-01-18', '2027-01-19']);
  });

  await ok('addWorkdays: "2 ngày từ ngày 11" = hết ngày 12; qua cuối tuần, cuối năm, nửa ngày', () => {
    assert.equal(addWorkdays(MON, 2), '2027-01-12');
    assert.equal(addWorkdays(MON, 1), MON);
    assert.equal(addWorkdays(MON, 0.5), MON);
    assert.equal(addWorkdays(MON, 1.5), '2027-01-12');
    assert.equal(addWorkdays('2027-01-15', 2), '2027-01-18'); // T6 + T2
    assert.equal(addWorkdays('2027-01-16', 1), '2027-01-18'); // bắt đầu T7 → dời sang T2
    assert.equal(addWorkdays('2026-12-31', 2), '2027-01-01'); // T5, T6
    assert.equal(addWorkdays('2026-12-31', 3), '2027-01-04'); // qua năm + qua cuối tuần
    assert.equal(addWorkdays('2027-01-15', 2, 6), '2027-01-16'); // 6 ngày/tuần
  });

  await ok('buildCommit: tự tính hạn, làm tròn công về 0,5, chặn dữ liệu sai', () => {
    const c = commit({ effort: 2 });
    assert.equal(c.end, '2027-01-12');
    assert.equal(c.origEnd, '2027-01-12');
    assert.equal(commit({ effort: '1,3' }).effort, 1.5);
    assert.equal(commit({ effort: 2, end: '2027-01-20' }).end, '2027-01-20');
    assert.throws(() => commit({ effort: 0 }), /ngày công/);
    assert.throws(() => commit({ effort: 2, end: '2027-01-08' }), /Hạn/);
    assert.throws(() => commit({ title: ' ' }), /Tên việc/);
    assert.throws(() => commit({ start: '2027-02-30' }), /bắt đầu/);
    const s = commit({ kind: 'sprint', end: '2027-01-22', allocPct: 50, interrupt: true });
    assert.equal(s.effort, 0);
    assert.equal(s.allocPct, 50);
    assert.equal(s.interrupt, false, 'sprint không thể là việc chen ngang');
    assert.throws(() => commit({ kind: 'sprint', allocPct: 50 }), /kết thúc sprint/);
    assert.throws(() => commit({ kind: 'sprint', end: '2027-01-22', allocPct: 150 }), /phân bổ/);
  });

  await ok('patchCommit: dời hạn ra sau thì đếm, hạn gốc giữ nguyên', () => {
    const c = commit({ effort: 2 });
    const a = patchCommit(c, { end: '2027-01-14' });
    assert.equal(a.moved, 1);
    assert.equal(a.origEnd, '2027-01-12');
    const b = patchCommit(a, { end: '2027-01-13' });
    assert.equal(b.moved, 1, 'kéo hạn về sớm hơn không tính là dời');
    assert.equal(patchCommit(b, { title: 'đổi tên' }).moved, 1);
    assert.throws(() => patchCommit(c, { end: '2027-01-01' }), /Hạn/);
    assert.equal(patchCommit(c, { status: 'done' }).status, 'done');
  });

  await ok('thành viên: mặc định 5 ngày + dự phòng 20%, alias không trùng', () => {
    const m = member();
    assert.equal(m.daysPerWeek, 5);
    assert.equal(m.bufferPct, 20);
    assert.deepEqual(cleanAliases('Thức BE, thuc, Thức be, '), ['Thức BE', 'thuc']);
    assert.equal(patchMember(m, { bufferPct: 30 }).bufferPct, 30);
    assert.throws(() => buildMember({ name: '' }), /Tên thành viên/);
    assert.throws(() => patchMember(m, { daysPerWeek: 9 }), /ngày làm việc/);
  });

  await ok('remaining: chưa làm = nguyên công; đang làm = theo tỉ lệ; đang làm quá hạn = 0,5', () => {
    const c = commit({ effort: 4, end: '2027-01-14' }); // T2–T5
    assert.equal(remaining(c, MON), 4);
    assert.equal(remaining({ ...c, status: 'doing' }, '2027-01-13'), 2);
    assert.equal(remaining(c, '2027-01-13'), 4, 'chưa bắt tay vào thì vẫn còn nguyên');
    assert.equal(remaining({ ...c, status: 'doing' }, '2027-01-20'), 0.5);
    assert.equal(remaining({ ...c, status: 'done' }, MON), 0);
  });

  await ok('weekLoad: 2 ngày công / tuần 5 ngày, dự phòng 20% → 50%', () => {
    const m = member();
    const d = dayDemand(m, [commit({ effort: 2 })], MON);
    const l = weekLoad(m, d, MON, MON)!;
    assert.equal(l.days, 5);
    assert.equal(l.cap, 4);
    assert.equal(l.buffer, 1);
    assert.equal(l.pct, 50);
    assert.equal(loadLevel(l.pct), 'ok');
  });

  await ok('weekLoad: việc chen ngang ăn vào dự phòng trước, vượt mới tính vào tải', () => {
    const m = member();
    const base = commit({ effort: 4, end: '2027-01-15' });
    const small = commit({ effort: 1, interrupt: true });
    const big = commit({ effort: 2, end: '2027-01-12', interrupt: true });
    assert.equal(weekLoad(m, dayDemand(m, [base], MON), MON, MON)!.pct, 100);
    assert.equal(weekLoad(m, dayDemand(m, [base, small], MON), MON, MON)!.pct, 100, '1 ngày chen ngang nằm gọn trong 1 ngày dự phòng');
    const l = weekLoad(m, dayDemand(m, [base, big], MON), MON, MON)!;
    assert.equal(l.pct, 125);
    assert.equal(l.interrupt, 2);
    assert.equal(loadLevel(l.pct), 'over');
  });

  await ok('weekLoad: sprint 50% chiếm nửa mỗi ngày; giữa tuần chỉ tính ngày còn lại; tuần đã qua → null', () => {
    const m = member();
    const s = commit({ kind: 'sprint', end: '2027-01-22', allocPct: 50 });
    const d = dayDemand(m, [s], MON);
    assert.equal(weekLoad(m, d, MON, MON)!.planned, 2.5);
    assert.equal(weekLoad(m, d, MON, MON)!.pct, 63);
    const mid = weekLoad(m, dayDemand(m, [s], '2027-01-14'), MON, '2027-01-14')!;
    assert.equal(mid.days, 2);
    assert.equal(mid.planned, 1);
    assert.equal(weekLoad(m, d, '2027-01-04', MON), null);
    assert.equal(weekLoad(m, d, MON, '2027-01-16'), null, 'cuối tuần: không còn ngày làm việc nào');
  });

  await ok('simulate: việc xếp khít thì KHÔNG báo trễ (không trừ dự phòng)', () => {
    const m = member();
    const c = commit({ effort: 2 });
    const sim = simulate(m, [c], MON);
    assert.equal(sim.get(c.id), '2027-01-12');
    assert.equal(slipDays(c, sim.get(c.id)), 0);
  });

  await ok('simulate: hai việc trùng khoảng — cam kết cứng làm trước, việc dự kiến trễ', () => {
    const m = member();
    const soft = commit({ title: 'dự kiến', effort: 2 });
    const firm = commit({ title: 'cứng', effort: 2, firm: true });
    const sim = simulate(m, [soft, firm], MON);
    assert.equal(sim.get(firm.id), '2027-01-12');
    assert.equal(sim.get(soft.id), '2027-01-14');
    assert.equal(slipDays(soft, sim.get(soft.id)), 2);
  });

  await ok('simulate: sprint 50% làm việc 2 ngày công kéo thành 4 ngày lịch; sprint 100% → không xếp nổi', () => {
    const m = member();
    const c = commit({ effort: 2 });
    const half = commit({ kind: 'sprint', end: '2027-01-22', allocPct: 50 });
    assert.equal(simulate(m, [c, half], MON).get(c.id), '2027-01-14');
    const full = commit({ kind: 'sprint', end: '2028-12-31', allocPct: 100 });
    const sim = simulate(m, [c, full], MON);
    assert.equal(sim.get(c.id), null);
    assert.equal(slipDays(c, sim.get(c.id)), -1);
  });

  await ok('simulate: việc qua cuối tuần, việc chưa tới ngày bắt đầu không được làm sớm', () => {
    const m = member();
    const later = commit({ start: '2027-01-15', effort: 2 });
    assert.equal(simulate(m, [later], MON).get(later.id), '2027-01-18');
  });

  await ok('warnings: quá hạn, trễ dự kiến, quá tải, mốc dồn', () => {
    const m = member();
    const a = commit({ title: 'A', effort: 3, end: '2027-01-13', firm: true });
    const b = commit({ title: 'B', effort: 3, end: '2027-01-13' });
    const old = commit({ title: 'cũ', start: '2027-01-04', effort: 1, end: '2027-01-05' });
    const w = warnings(m, [a, b, old], MON);
    const overdue = w.find((x) => x.type === 'overdue');
    assert.ok(overdue && overdue.type === 'overdue' && overdue.commitId === old.id && overdue.days === 4);
    const slip = w.filter((x) => x.type === 'slip');
    assert.equal(slip.length, 1);
    assert.ok(slip[0].type === 'slip' && slip[0].commitId === b.id && slip[0].days > 0);
    assert.ok(w.some((x) => x.type === 'overload' && x.week === MON));
    const dense = w.find((x) => x.type === 'dense');
    assert.ok(dense && dense.type === 'dense' && dense.commitIds.length === 2);
    assert.deepEqual(warnings(m, [commit({ effort: 2 })], MON), [], 'một việc vừa sức thì không cảnh báo gì');
    assert.deepEqual(warnings(m, [{ ...a, status: 'done' }, { ...b, status: 'dropped' }], MON), [], 'việc đã xong / đã bỏ không sinh cảnh báo');
  });

  await ok('warnings: hai mốc cách xa nhau không phải "mốc dồn"; người khác không lẫn vào', () => {
    const m = member();
    const a = commit({ effort: 1, end: '2027-01-11' });
    const b = commit({ start: '2027-01-14', effort: 1 });
    assert.ok(!warnings(m, [a, b], MON).some((x) => x.type === 'dense'));
    const other = { ...commit({ effort: 5, end: '2027-01-11' }), memberId: 'm2' };
    assert.deepEqual(warnings(m, [a, other], MON), []);
  });

  await ok('impact: việc chen ngang đẩy việc dự kiến trễ, cam kết cứng xếp trước nó', () => {
    const m = member();
    const soft = commit({ title: 'CRUD ticket', effort: 2 });                         // hạn 12/01
    const firm = commit({ title: 'Báo cáo', start: '2027-01-13', effort: 1, firm: true }); // hạn 13/01
    const draft = commit({ title: 'Hotfix', effort: 1, interrupt: true });
    const r = impact(m, [soft, firm], draft, MON);
    assert.deepEqual(r.self, { finish: MON, days: 0 });
    assert.equal(r.pushed.length, 1);
    assert.equal(r.pushed[0].commit.id, soft.id);
    assert.equal(r.pushed[0].before, 0);
    assert.equal(r.pushed[0].after, 2); // xong 14/01 thay vì 12/01
    assert.equal(r.pushed[0].finish, '2027-01-14', 'cam kết cứng 13/01 chen lên trước phần còn lại');
    assert.equal(r.weeks.length, 1);
    assert.ok(r.weeks[0].after >= r.weeks[0].before);
  });

  await ok('impact: sửa việc đang có (cùng id) thì so với trạng thái KHÔNG có bản cũ', () => {
    const m = member();
    const a = commit({ effort: 2 });
    const r = impact(m, [a], { ...a, effort: 3, end: '2027-01-13' }, MON);
    assert.equal(r.pushed.length, 0);
    assert.equal(r.self?.days, 0);
    assert.equal(r.weeks[0].before, 0);
    assert.equal(r.weeks[0].after, 75);
  });

  await ok('normalizeCommit: bỏ dòng hỏng, vá field thiếu', () => {
    assert.equal(normalizeCommit({ id: 'x', start: 'bad', end: '2027-01-12' }), null);
    assert.equal(normalizeCommit({ id: 'x', start: '2027-01-12', end: '2027-01-11' }), null);
    const c = normalizeCommit({ id: 'x', memberId: 'm1', start: MON, end: MON })!;
    assert.equal(c.kind, 'task');
    assert.equal(c.effort, 1);
    assert.equal(c.origEnd, MON);
  });

  // ── Kho local ──────────────────────────────────────────────────────────────
  const store = await import('../lib/workTeam');

  await ok('kho local: thêm thành viên + cam kết, tự tính hạn theo ngày làm việc của người nhận', async () => {
    const m = await store.addMember({ name: 'Thức', role: 'BE', aliases: 'Thức BE' });
    await assert.rejects(store.addMember({ name: 'thức' }), /Đã có thành viên/);
    const c = await store.addCommit({ memberId: m.id, title: 'CRUD ticket', start: MON, effort: 2 });
    assert.equal(c.end, '2027-01-12');
    await assert.rejects(store.addCommit({ memberId: 'không-có', title: 'x', start: MON, effort: 1 }), /danh sách thành viên/);
    const r = await store.listTeam();
    assert.equal(r.storage.mode, 'local');
    assert.equal(r.members.length, 1);
    assert.equal(r.commits.length, 1);
    assert.equal(r.localPending, 0);
  });

  await ok('kho local: sửa / dời hạn / xoá; không xoá được thành viên còn cam kết', async () => {
    const { members, commits } = await store.listTeam();
    const up = await store.updateCommit(commits[0].id, { end: '2027-01-15', firm: true });
    assert.equal(up.moved, 1);
    assert.equal(up.firm, true);
    assert.equal(up.origEnd, '2027-01-12');
    await assert.rejects(store.removeMember(members[0].id), /còn 1 cam kết/);
    const m2 = await store.updateMember(members[0].id, { bufferPct: 30, daysPerWeek: 6 });
    assert.equal(m2.bufferPct, 30);
    await store.removeCommit(commits[0].id);
    await store.removeMember(members[0].id);
    const r = await store.listTeam();
    assert.equal(r.members.length + r.commits.length, 0);
  });

  await ok('kho local: ghi chồng nhau không mất dữ liệu', async () => {
    const m = await store.addMember({ name: 'An' });
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.addCommit({ memberId: m.id, title: `việc ${i}`, start: MON, effort: 1 })));
    assert.equal((await store.listTeam()).commits.length, 12);
  });

  await fs.rm(tmp, { force: true });
  console.log(`\n${n} kiểm tra đạt.`);
}

main().catch(async (e) => {
  await fs.rm(tmp, { force: true }).catch(() => undefined);
  console.error(e);
  process.exit(1);
});
