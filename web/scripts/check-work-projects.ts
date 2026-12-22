// Kiểm tra danh mục DỰ ÁN của tab Công việc (tab con ⚙ Cấu hình): validate, hành vi khi
// CHƯA cấu hình Mongo, và đổi tên dự án trong kho local của Trọng tâm + Team.
// Chạy: npm run check:projects. Không đụng Mongo (tool Mongo tắt) — nên KHÔNG kiểm được
// thêm / sửa / xoá / chuyển file cũ trên kho Mongo thật. File tạm ở WORK_*_PATH.

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const stamp = Date.now();
const tmp = (n: string) => path.join(os.tmpdir(), `${n}-${stamp}.json`);
process.env.WORK_PROJECTS_PATH = tmp('workprojects');
process.env.WORK_FOCUS_PATH = tmp('workfocus');
process.env.WORK_TEAM_PATH = tmp('workteam');
delete process.env.MONGO_TOOL_ENABLED;

import { buildProject, patchProject, normalizeProject, PROJECT_LIMITS } from '../lib/workProjectCore';

let n = 0;
const ok = (name: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { n++; console.log('  ✓', name); });

async function main() {
  // Import sau khi đặt env: các module kho đọc đường dẫn lúc nạp.
  const { listProjects, addProject, updateProject, removeProject, projectUsage } = await import('../lib/workProjects');
  const { addFocus, listFocus, renameFocusProject } = await import('../lib/workFocus');
  const { addMember, addCommit, listTeam, renameTeamProject } = await import('../lib/workTeam');
  const { keyOf } = await import('../lib/workFocusCore');

  await ok('validate: tên bắt buộc, gọn khoảng trắng, giới hạn độ dài, màu lạ → không màu', () => {
    assert.throws(() => buildProject({ name: '   ' }), /bắt buộc/);
    assert.throws(() => buildProject({}), /bắt buộc/);
    assert.throws(() => buildProject({ name: 'x'.repeat(PROJECT_LIMITS.name + 1) }), /quá dài/);
    assert.throws(() => buildProject({ name: 'A', desc: 'x'.repeat(PROJECT_LIMITS.desc + 1) }), /quá dài/);
    const p = buildProject({ name: '  Omi   CRM ', desc: ' mô tả ', color: 'blue' });
    assert.equal(p.name, 'Omi CRM'); assert.equal(p.desc, 'mô tả'); assert.equal(p.color, 'blue');
    assert.equal(buildProject({ name: 'A', color: 'hotpink' }).color, '');
    assert.equal(buildProject({ name: 'A' }).desc, '');
  });

  await ok('patch: chỉ sửa trường có gửi; tên rỗng bị từ chối', () => {
    const p = buildProject({ name: 'A', desc: 'd', color: 'red' }, 1);
    const q = patchProject(p, { desc: 'e' }, 2);
    assert.deepEqual([q.name, q.desc, q.color, q.createdAt, q.updatedAt], ['A', 'e', 'red', 1, 2]);
    assert.throws(() => patchProject(p, { name: '' }), /bắt buộc/);
    assert.equal(patchProject(p, { color: '' }).color, '');
  });

  await ok('normalize: thiếu id / tên thì bỏ', () => {
    assert.equal(normalizeProject({ name: 'A' }), null);
    assert.equal(normalizeProject({ id: '1', name: '  ' }), null);
    assert.equal(normalizeProject({ id: '1', name: 'A', color: 'zzz' as never })?.color, '');
  });

  await ok('chưa cấu hình Mongo: list trả configured=false, lệnh ghi báo lỗi, KHÔNG ghi file local', async () => {
    const r = await listProjects();
    assert.deepEqual(r, { projects: [], configured: false, storage: null, migrated: 0 });
    await assert.rejects(addProject({ name: 'Alpha' }), /MongoDB/);
    await assert.rejects(updateProject('x', { name: 'B' }), /MongoDB/);
    await assert.rejects(removeProject('x'), /MongoDB/);
    await assert.rejects(projectUsage(), /MongoDB/);
    await assert.rejects(fs.access(tmp('workprojects')));
  });

  await ok('đổi tên trong kho local của Trọng tâm + Team: chỉ bản ghi đúng tên cũ bị sửa', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await addFocus({ period: 'week', periodKey: keyOf('week', today), title: 'việc 1', project: 'Alpha' });
    await addFocus({ period: 'week', periodKey: keyOf('week', today), title: 'việc 2', project: 'Zeta' });
    const m = await addMember({ name: 'Thức', role: 'BE' });
    await addCommit({ memberId: m.id, title: 'cam kết', project: 'Alpha', start: '2027-01-11', effort: 1 });
    assert.equal(await renameFocusProject('Alpha', 'Alpha 2'), 1);
    assert.equal(await renameTeamProject('Alpha', 'Alpha 2'), 1);
    assert.equal(await renameFocusProject('Không có', 'X'), 0);
    assert.deepEqual((await listFocus()).items.map((i) => i.project).sort(), ['Alpha 2', 'Zeta']);
    assert.deepEqual((await listTeam()).commits.map((c) => c.project), ['Alpha 2']);
  });

  for (const k of ['workprojects', 'workfocus', 'workteam']) await fs.rm(tmp(k), { force: true });
  console.log(`\n${n} kiểm tra đạt.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
