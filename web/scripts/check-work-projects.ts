// Kiểm tra danh mục DỰ ÁN của tab Công việc (tab con ⚙ Cấu hình): validate, kho LOCAL
// (file), đổi tên lan sang nhiệm vụ trọng tâm + cam kết Team, đếm "đang dùng".
// Chạy: npm run check:projects. Không đụng Mongo — tool Mongo tắt nên mọi kho chọn
// local; file ghi vào đường dẫn tạm (WORK_*_PATH).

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
  const { addFocus, listFocus } = await import('../lib/workFocus');
  const { addMember, addCommit, listTeam } = await import('../lib/workTeam');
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

  let aId = '';
  await ok('kho local: thêm, liệt kê xếp theo tên, chặn trùng tên (không phân biệt hoa/thường)', async () => {
    assert.deepEqual((await listProjects()).projects, []);
    await addProject({ name: 'Zeta', color: 'green' });
    aId = (await addProject({ name: 'Alpha', desc: 'dự án A', color: 'blue' })).id;
    const r = await listProjects();
    assert.equal(r.storage.mode, 'local');
    assert.deepEqual(r.projects.map((p) => p.name), ['Alpha', 'Zeta']);
    await assert.rejects(addProject({ name: 'alpha' }), /Đã có dự án/);
    await assert.rejects(addProject({ name: '' }), /bắt buộc/);
  });

  await ok('đổi tên: lan sang nhiệm vụ trọng tâm + cam kết Team, bản ghi dự án khác không đổi', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await addFocus({ period: 'week', periodKey: keyOf('week', today), title: 'việc 1', project: 'Alpha' });
    await addFocus({ period: 'week', periodKey: keyOf('week', today), title: 'việc 2', project: 'Zeta' });
    const m = await addMember({ name: 'Thức', role: 'BE' });
    await addCommit({ memberId: m.id, title: 'cam kết', project: 'Alpha', start: '2027-01-11', effort: 1 });
    assert.deepEqual((await projectUsage()).usage, { Alpha: 2, Zeta: 1 });

    await assert.rejects(updateProject(aId, { name: 'ZETA' }), /Đã có dự án/);
    const r = await updateProject(aId, { name: 'Alpha 2', desc: 'mới' });
    assert.equal(r.renamed, 2);
    assert.equal(r.project.color, 'blue'); // trường không gửi giữ nguyên
    assert.deepEqual((await listFocus()).items.map((i) => i.project).sort(), ['Alpha 2', 'Zeta']);
    assert.deepEqual((await listTeam()).commits.map((c) => c.project), ['Alpha 2']);
    assert.deepEqual((await projectUsage()).usage, { 'Alpha 2': 2, Zeta: 1 });
    // Sửa mà không đổi tên thì không đụng bản ghi nào.
    assert.equal((await updateProject(aId, { color: 'red' })).renamed, 0);
  });

  await ok('xoá: dự án biến khỏi danh mục, bản ghi cũ giữ nguyên tên', async () => {
    await removeProject(aId);
    assert.deepEqual((await listProjects()).projects.map((p) => p.name), ['Zeta']);
    assert.equal((await projectUsage()).usage['Alpha 2'], 2);
    await assert.rejects(updateProject(aId, { name: 'X' }), /Không tìm thấy/);
    await assert.rejects(removeProject(''), /Thiếu id/);
  });

  for (const k of ['workprojects', 'workfocus', 'workteam']) await fs.rm(tmp(k), { force: true });
  console.log(`\n${n} kiểm tra đạt.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
