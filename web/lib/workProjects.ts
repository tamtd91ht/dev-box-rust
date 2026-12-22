// Server-only: DANH MỤC DỰ ÁN của tab Công việc (tab con ⚙ Cấu hình).
//
// Cùng cơ chế chọn kho với Trọng tâm / Team (lib/workFocus, lib/workTeam):
//   · Tab Công việc ĐÃ cấu hình cụm Mongo (và tool Mongo bật) → Mongo, collection
//     'devbox_work_projects' cùng cụm/db với task.
//   · Chưa cấu hình / tool Mongo tắt → FILE local configs/workprojects.json
//     (override: WORK_PROJECTS_PATH).
// Mongo cấu hình rồi mà không kết nối được thì LỖI NỔI RA, không rơi về file local.
//
// Task / nhiệm vụ / cam kết lưu dự án bằng TÊN. Vì vậy:
//   · ĐỔI TÊN dự án → sửa tên trong mọi bản ghi đang dùng tên cũ (cùng kho hiện tại).
//   · XOÁ dự án → bản ghi cũ GIỮ NGUYÊN tên; UI hiện tên đó là "chưa cấu hình".

import { promises as fs } from 'fs';
import path from 'path';
import type { Document } from 'mongodb';
import { configPath } from './configDir';
import { MONGO_ENABLED } from './mongoClient';
import { getWorkConfigView, workColl, listTasks, WORK_COLLECTION } from './workTasks';
import { listFocus, renameFocusProject } from './workFocus';
import { listTeam, renameTeamProject } from './workTeam';
import { buildProject, patchProject, normalizeProject, sameName, sortProjects, type WorkProject } from './workProjectCore';

export const PROJECTS_COLLECTION = 'devbox_work_projects';

const LOCAL_FILE = process.env.WORK_PROJECTS_PATH
  ? path.resolve(process.cwd(), process.env.WORK_PROJECTS_PATH)
  : configPath('workprojects.json', []);

const LIST_CAP = 2000;

interface Backend {
  list(): Promise<WorkProject[]>;
  insert(p: WorkProject): Promise<void>;
  replace(p: WorkProject): Promise<void>;
  remove(id: string): Promise<void>;
}

const keep = (xs: (WorkProject | null)[]): WorkProject[] => xs.filter((x): x is WorkProject => x !== null);

// ── Local (file JSON) ───────────────────────────────────────────────────────

// Đọc-sửa-ghi xếp hàng qua một chuỗi promise: hai lượt lưu chồng nhau là ghi đè mất một lượt.
let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function readLocal(): Promise<WorkProject[]> {
  try {
    const raw = JSON.parse(await fs.readFile(LOCAL_FILE, 'utf8')) as { projects?: unknown };
    return Array.isArray(raw.projects) ? keep((raw.projects as Partial<WorkProject>[]).map(normalizeProject)) : [];
  } catch { return []; }
}

async function writeLocal(projects: WorkProject[]): Promise<void> {
  // Ghi file tạm rồi đổi tên: crash giữa chừng không để lại file cụt.
  const tmp = `${LOCAL_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ projects }, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, LOCAL_FILE);
}

const localBackend: Backend = {
  list: () => locked(readLocal),
  insert: (p) => locked(async () => { const all = await readLocal(); all.push(p); await writeLocal(all); }),
  replace: (p) => locked(async () => {
    const all = await readLocal();
    const i = all.findIndex((x) => x.id === p.id);
    if (i < 0) throw new Error('Không tìm thấy dự án.');
    all[i] = p;
    await writeLocal(all);
  }),
  remove: (id) => locked(async () => { await writeLocal((await readLocal()).filter((x) => x.id !== id)); }),
};

// ── Mongo ───────────────────────────────────────────────────────────────────

const coll = () => workColl(PROJECTS_COLLECTION);
const idOf = (id: string) => id as unknown as Document['_id'];

const mongoBackend: Backend = {
  async list() {
    const docs = await (await coll()).find({}).limit(LIST_CAP).toArray();
    return keep(docs.map((d) => normalizeProject({ ...(d as Partial<WorkProject>), id: String(d._id) })));
  },
  async insert(p) { await (await coll()).insertOne({ _id: idOf(p.id), ...p }); },
  async replace(p) {
    const { id, ...rest } = p;
    const r = await (await coll()).replaceOne({ _id: idOf(id) }, rest);
    if (r.matchedCount !== 1) throw new Error('Không tìm thấy dự án.');
  },
  async remove(id) { await (await coll()).deleteOne({ _id: idOf(id) }); },
};

// ── Chọn kho ────────────────────────────────────────────────────────────────

export interface ProjectStorage { mode: 'mongo' | 'local'; label: string }

async function pick(): Promise<{ info: ProjectStorage; be: Backend }> {
  if (MONGO_ENABLED) {
    const v = await getWorkConfigView().catch(() => null);
    if (v?.configured && v.config) {
      return { info: { mode: 'mongo', label: `${v.connectionName} / ${v.config.database}` }, be: mongoBackend };
    }
  }
  return { info: { mode: 'local', label: path.relative(process.cwd(), LOCAL_FILE) || LOCAL_FILE }, be: localBackend };
}

// ── API cho route ───────────────────────────────────────────────────────────

export interface ProjectListResult {
  projects: WorkProject[];
  storage: ProjectStorage;
  /** Số dự án còn nằm trong file local trong khi kho hiện tại là Mongo. */
  localPending: number;
}

export async function listProjects(): Promise<ProjectListResult> {
  const { info, be } = await pick();
  const projects = sortProjects(await be.list());
  const localPending = info.mode === 'mongo' ? (await localBackend.list()).length : 0;
  return { projects, storage: info, localPending };
}

export async function addProject(raw: Record<string, unknown>): Promise<WorkProject> {
  const { be } = await pick();
  const p = buildProject(raw);
  if ((await be.list()).some((x) => sameName(x.name, p.name))) throw new Error(`Đã có dự án tên "${p.name}".`);
  await be.insert(p);
  return p;
}

export interface ProjectUpdateResult {
  project: WorkProject;
  /** Số bản ghi (task + nhiệm vụ + cam kết) đã được sửa theo tên mới; 0 nếu không đổi tên. */
  renamed: number;
}

export async function updateProject(id: unknown, raw: Record<string, unknown>): Promise<ProjectUpdateResult> {
  const pid = String(id ?? '');
  if (!pid) throw new Error('Thiếu id dự án.');
  const { info, be } = await pick();
  const all = await be.list();
  const cur = all.find((x) => x.id === pid);
  if (!cur) throw new Error('Không tìm thấy dự án.');
  const next = patchProject(cur, raw);
  if (all.some((x) => x.id !== pid && sameName(x.name, next.name))) throw new Error(`Đã có dự án tên "${next.name}".`);
  await be.replace(next);

  let renamed = 0;
  if (next.name !== cur.name) {
    // Task chỉ có ở Mongo; Trọng tâm / Team tự chọn kho của chúng.
    if (info.mode === 'mongo') {
      renamed += (await (await workColl(WORK_COLLECTION)).updateMany({ project: cur.name }, { $set: { project: next.name } })).modifiedCount;
    }
    renamed += await renameFocusProject(cur.name, next.name);
    renamed += await renameTeamProject(cur.name, next.name);
  }
  return { project: next, renamed };
}

export async function removeProject(id: unknown): Promise<void> {
  const pid = String(id ?? '');
  if (!pid) throw new Error('Thiếu id dự án.');
  const { be } = await pick();
  await be.remove(pid);
}

/**
 * Tên dự án đang được dùng ở task / nhiệm vụ trọng tâm / cam kết Team → số bản ghi.
 * Tab ⚙ Cấu hình dùng để hiện cột "đang dùng" và gợi ý các tên cũ (nhập tự do) chưa cấu hình.
 */
export async function projectUsage(): Promise<{ usage: Record<string, number> }> {
  const { info } = await pick();
  const usage: Record<string, number> = {};
  const add = (name: string) => { if (name) usage[name] = (usage[name] ?? 0) + 1; };
  if (info.mode === 'mongo') for (const t of await listTasks()) add(t.project);
  for (const i of (await listFocus()).items) add(i.project);
  for (const c of (await listTeam()).commits) add(c.project);
  return { usage };
}
