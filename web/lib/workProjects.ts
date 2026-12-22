// Server-only: DANH MỤC DỰ ÁN của tab Công việc (tab con ⚙ Cấu hình).
//
// LUÔN lưu trên MongoDB — collection 'devbox_work_projects', cùng cụm/db với task
// (xem workTasks.workColl). KHÔNG có đường lui về file local như Trọng tâm / Team:
// danh mục là dữ liệu dùng chung, để hai nơi là hai máy thấy hai danh mục khác nhau.
// Chưa cấu hình Mongo (hoặc tool Mongo tắt) thì list trả `configured: false` để UI
// mời cấu hình; các lệnh ghi báo lỗi rõ ràng.
//
// File configs/workprojects.json (override: WORK_PROJECTS_PATH) là kho của bản đầu
// tiên. Còn file đó thì lần list đầu tiên tự đưa các dự án trong đó lên Mongo (bỏ qua
// tên đã có) rồi xoá file — xem migrateLocal.
//
// Task / nhiệm vụ / cam kết lưu dự án bằng TÊN. Vì vậy:
//   · ĐỔI TÊN dự án → sửa tên trong mọi bản ghi đang dùng tên cũ.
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

/** Chỉ còn để chuyển dữ liệu của bản đầu tiên lên Mongo. */
const LEGACY_FILE = process.env.WORK_PROJECTS_PATH
  ? path.resolve(process.cwd(), process.env.WORK_PROJECTS_PATH)
  : configPath('workprojects.json', []);

const LIST_CAP = 2000;

const keep = (xs: (WorkProject | null)[]): WorkProject[] => xs.filter((x): x is WorkProject => x !== null);

// ── Mongo ───────────────────────────────────────────────────────────────────

const coll = () => workColl(PROJECTS_COLLECTION);
const idOf = (id: string) => id as unknown as Document['_id'];

const be = {
  async list(): Promise<WorkProject[]> {
    const docs = await (await coll()).find({}).limit(LIST_CAP).toArray();
    return keep(docs.map((d) => normalizeProject({ ...(d as Partial<WorkProject>), id: String(d._id) })));
  },
  async insert(p: WorkProject): Promise<void> { await (await coll()).insertOne({ _id: idOf(p.id), ...p }); },
  async replace(p: WorkProject): Promise<void> {
    const { id, ...rest } = p;
    const r = await (await coll()).replaceOne({ _id: idOf(id) }, rest);
    if (r.matchedCount !== 1) throw new Error('Không tìm thấy dự án.');
  },
  async remove(id: string): Promise<void> { await (await coll()).deleteOne({ _id: idOf(id) }); },
};

export interface ProjectStorage { mode: 'mongo'; label: string }

/** Kho Mongo đang cấu hình cho tab Công việc; null = chưa cấu hình / tool Mongo tắt. */
async function storage(): Promise<ProjectStorage | null> {
  if (!MONGO_ENABLED) return null;
  const v = await getWorkConfigView().catch(() => null);
  return v?.configured && v.config ? { mode: 'mongo', label: `${v.connectionName} / ${v.config.database}` } : null;
}

async function need(): Promise<ProjectStorage> {
  const st = await storage();
  if (!st) throw new Error('Danh mục dự án lưu trên MongoDB — cấu hình kho lưu trữ (cụm Mongo) ở tab Công việc trước.');
  return st;
}

// ── Chuyển file local của bản đầu tiên lên Mongo ────────────────────────────

let migrating: Promise<number> | null = null;

/** Đưa dự án trong file local lên Mongo (bỏ qua tên đã có) rồi xoá file. Trả về số dự án đã đưa lên. */
function migrateLocal(): Promise<number> {
  migrating ??= (async () => {
    let raw: string;
    try { raw = await fs.readFile(LEGACY_FILE, 'utf8'); } catch { return 0; } // không có file = không có gì để chuyển
    let local: WorkProject[] = [];
    try {
      const j = JSON.parse(raw) as { projects?: unknown };
      if (Array.isArray(j.projects)) local = keep((j.projects as Partial<WorkProject>[]).map(normalizeProject));
    } catch { /* file hỏng: không đọc được gì, vẫn để nguyên file cho người dùng xem */ return 0; }
    const have = await be.list();
    let moved = 0;
    for (const p of local) {
      if (have.some((x) => x.id === p.id || sameName(x.name, p.name))) continue;
      await be.insert(p);
      have.push(p);
      moved++;
    }
    // Chỉ xoá file SAU KHI đã ghi hết lên Mongo — lỗi giữa chừng thì còn nguyên để lần sau thử lại.
    await fs.rm(LEGACY_FILE, { force: true });
    return moved;
  })().finally(() => { migrating = null; });
  return migrating;
}

// ── API cho route ───────────────────────────────────────────────────────────

export interface ProjectListResult {
  projects: WorkProject[];
  /** false = chưa cấu hình Mongo cho tab Công việc (hoặc tool Mongo tắt) → chưa có danh mục. */
  configured: boolean;
  storage: ProjectStorage | null;
  /** Số dự án vừa được chuyển từ file local của bản cũ lên Mongo trong lần gọi này. */
  migrated: number;
}

export async function listProjects(): Promise<ProjectListResult> {
  const st = await storage();
  if (!st) return { projects: [], configured: false, storage: null, migrated: 0 };
  const migrated = await migrateLocal();
  return { projects: sortProjects(await be.list()), configured: true, storage: st, migrated };
}

export async function addProject(raw: Record<string, unknown>): Promise<WorkProject> {
  await need();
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
  await need();
  const all = await be.list();
  const cur = all.find((x) => x.id === pid);
  if (!cur) throw new Error('Không tìm thấy dự án.');
  const next = patchProject(cur, raw);
  if (all.some((x) => x.id !== pid && sameName(x.name, next.name))) throw new Error(`Đã có dự án tên "${next.name}".`);
  await be.replace(next);

  let renamed = 0;
  if (next.name !== cur.name) {
    renamed += (await (await workColl(WORK_COLLECTION)).updateMany({ project: cur.name }, { $set: { project: next.name } })).modifiedCount;
    renamed += await renameFocusProject(cur.name, next.name);
    renamed += await renameTeamProject(cur.name, next.name);
  }
  return { project: next, renamed };
}

export async function removeProject(id: unknown): Promise<void> {
  const pid = String(id ?? '');
  if (!pid) throw new Error('Thiếu id dự án.');
  await need();
  await be.remove(pid);
}

/**
 * Tên dự án đang được dùng ở task / nhiệm vụ trọng tâm / cam kết Team → số bản ghi.
 * Tab ⚙ Cấu hình dùng để hiện cột "đang dùng" và gợi ý các tên cũ (nhập tự do) chưa cấu hình.
 */
export async function projectUsage(): Promise<{ usage: Record<string, number> }> {
  await need();
  const usage: Record<string, number> = {};
  const add = (name: string) => { if (name) usage[name] = (usage[name] ?? 0) + 1; };
  for (const t of await listTasks()) add(t.project);
  for (const i of (await listFocus()).items) add(i.project);
  for (const c of (await listTeam()).commits) add(c.project);
  return { usage };
}
