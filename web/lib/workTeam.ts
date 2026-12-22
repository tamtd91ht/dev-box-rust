// Server-only: kho TEAM của tab Công việc — thành viên + cam kết.
//
// Cùng cơ chế chọn kho với Nhiệm vụ trọng tâm (lib/workFocus):
//   · Tab Công việc ĐÃ cấu hình cụm Mongo (và tool Mongo bật) → Mongo, hai collection
//     'devbox_team_members' / 'devbox_team_commits' cùng cụm/db với task.
//   · Chưa cấu hình / tool Mongo tắt → FILE local configs/workteam.json (override:
//     WORK_TEAM_PATH).
// Mongo cấu hình rồi mà không kết nối được thì LỖI NỔI RA, không âm thầm rơi về file
// local (không thì một cú mất mạng chẻ dữ liệu làm hai nơi).
//
// CHƯA CÓ đường đưa dữ liệu local lên Mongo (Trọng tâm có 'focus-import-local'):
// `localPending` chỉ để UI báo là còn dữ liệu nằm ở file.

import { promises as fs } from 'fs';
import path from 'path';
import type { Document } from 'mongodb';
import { configPath } from './configDir';
import { MONGO_ENABLED } from './mongoClient';
import { getWorkConfigView, workColl } from './workTasks';
import { listFocus } from './workFocus';
import { dstr, periodEnd, type FocusItem } from './workFocusCore';
import {
  buildCommit, buildMember, patchCommit, patchMember, normalizeCommit, normalizeMember,
  DEFAULT_DAYS, type TeamCommit, type TeamMember,
} from './workTeamCore';

export const TEAM_MEMBERS_COLLECTION = 'devbox_team_members';
export const TEAM_COMMITS_COLLECTION = 'devbox_team_commits';

const LOCAL_FILE = process.env.WORK_TEAM_PATH
  ? path.resolve(process.cwd(), process.env.WORK_TEAM_PATH)
  : configPath('workteam.json', []);

const LIST_CAP = 5000;

type Kind = 'members' | 'commits';
interface Row { id: string }
interface Table<T extends Row> {
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  insert(row: T): Promise<void>;
  replace(row: T): Promise<void>;
  remove(id: string): Promise<void>;
}

const keep = <T>(xs: (T | null)[]): T[] => xs.filter((x): x is T => x !== null);

// ── Local (file JSON) ───────────────────────────────────────────────────────

interface LocalData { members: TeamMember[]; commits: TeamCommit[] }

// Đọc-sửa-ghi xếp hàng qua một chuỗi promise: hai lượt lưu chồng nhau là ghi đè mất một lượt.
let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function readLocal(): Promise<LocalData> {
  try {
    const raw = JSON.parse(await fs.readFile(LOCAL_FILE, 'utf8')) as { members?: unknown; commits?: unknown };
    return {
      members: Array.isArray(raw.members) ? keep((raw.members as Partial<TeamMember>[]).map(normalizeMember)) : [],
      commits: Array.isArray(raw.commits) ? keep((raw.commits as Partial<TeamCommit>[]).map(normalizeCommit)) : [],
    };
  } catch { return { members: [], commits: [] }; }
}

async function writeLocal(data: LocalData): Promise<void> {
  // Ghi file tạm rồi đổi tên: crash giữa chừng không để lại file cụt.
  const tmp = `${LOCAL_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, LOCAL_FILE);
}

function localTable<T extends Row>(kind: Kind): Table<T> {
  const rows = (d: LocalData) => d[kind] as unknown as T[];
  return {
    list: () => locked(async () => rows(await readLocal())),
    get: (id) => locked(async () => rows(await readLocal()).find((r) => r.id === id) ?? null),
    insert: (row) => locked(async () => { const d = await readLocal(); rows(d).push(row); await writeLocal(d); }),
    replace: (row) => locked(async () => {
      const d = await readLocal();
      const i = rows(d).findIndex((r) => r.id === row.id);
      if (i < 0) throw new Error('Không tìm thấy mục cần sửa.');
      rows(d)[i] = row;
      await writeLocal(d);
    }),
    remove: (id) => locked(async () => {
      const d = await readLocal();
      (d as unknown as Record<Kind, Row[]>)[kind] = rows(d).filter((r) => r.id !== id);
      await writeLocal(d);
    }),
  };
}

// ── Mongo ───────────────────────────────────────────────────────────────────

const idOf = (id: string) => id as unknown as Document['_id'];

function mongoTable<T extends Row>(collection: string, normalize: (x: Partial<T>) => T | null): Table<T> {
  const coll = () => workColl(collection);
  const fromDoc = (d: Document) => normalize({ ...(d as Partial<T>), id: String(d._id) });
  return {
    async list() { return keep((await (await coll()).find({}).limit(LIST_CAP).toArray()).map(fromDoc)); },
    async get(id) { const d = await (await coll()).findOne({ _id: idOf(id) }); return d ? fromDoc(d) : null; },
    async insert(row) { await (await coll()).insertOne({ _id: idOf(row.id), ...row }); },
    async replace(row) {
      const { id, ...rest } = row;
      const r = await (await coll()).replaceOne({ _id: idOf(id) }, rest);
      if (r.matchedCount !== 1) throw new Error('Không tìm thấy mục cần sửa.');
    },
    async remove(id) { await (await coll()).deleteOne({ _id: idOf(id) }); },
  };
}

// ── Chọn kho ────────────────────────────────────────────────────────────────

export interface TeamStorage { mode: 'mongo' | 'local'; label: string }
interface Store { info: TeamStorage; members: Table<TeamMember>; commits: Table<TeamCommit> }

const localStore = {
  members: localTable<TeamMember>('members'),
  commits: localTable<TeamCommit>('commits'),
};
const mongoStore = {
  members: mongoTable<TeamMember>(TEAM_MEMBERS_COLLECTION, normalizeMember),
  commits: mongoTable<TeamCommit>(TEAM_COMMITS_COLLECTION, normalizeCommit),
};

async function pick(): Promise<Store> {
  if (MONGO_ENABLED) {
    const v = await getWorkConfigView().catch(() => null);
    if (v?.configured && v.config) {
      return { info: { mode: 'mongo', label: `${v.connectionName} / ${v.config.database}` }, ...mongoStore };
    }
  }
  return { info: { mode: 'local', label: path.relative(process.cwd(), LOCAL_FILE) || LOCAL_FILE }, ...localStore };
}

// ── API cho route ───────────────────────────────────────────────────────────

export interface TeamListResult {
  members: TeamMember[];
  commits: TeamCommit[];
  storage: TeamStorage;
  /** Số mục còn nằm trong file local trong khi kho hiện tại là Mongo. */
  localPending: number;
}

const need = (id: unknown, what: string): string => {
  const s = String(id ?? '');
  if (!s) throw new Error(`Thiếu id ${what}.`);
  return s;
};

export async function listTeam(): Promise<TeamListResult> {
  const st = await pick();
  const [members, commits] = await Promise.all([st.members.list(), st.commits.list()]);
  let localPending = 0;
  if (st.info.mode === 'mongo') {
    const d = await locked(readLocal);
    localPending = d.members.length + d.commits.length;
  }
  return { members, commits, storage: st.info, localPending };
}

export async function addMember(raw: Record<string, unknown>): Promise<TeamMember> {
  const st = await pick();
  const m = buildMember(raw);
  const all = await st.members.list();
  if (all.some((x) => x.name.toLowerCase() === m.name.toLowerCase())) throw new Error(`Đã có thành viên tên "${m.name}".`);
  await st.members.insert(m);
  return m;
}

export async function updateMember(id: unknown, raw: Record<string, unknown>): Promise<TeamMember> {
  const mid = need(id, 'thành viên');
  const st = await pick();
  const cur = await st.members.get(mid);
  if (!cur) throw new Error('Không tìm thấy thành viên.');
  const next = patchMember(cur, raw);
  if (next.name.toLowerCase() !== cur.name.toLowerCase()) {
    const all = await st.members.list();
    if (all.some((x) => x.id !== mid && x.name.toLowerCase() === next.name.toLowerCase())) throw new Error(`Đã có thành viên tên "${next.name}".`);
  }
  await st.members.replace(next);
  return next;
}

/** Xoá thành viên — từ chối khi còn cam kết (xoá nhầm là mất dấu cả loạt việc). */
export async function removeMember(id: unknown): Promise<void> {
  const mid = need(id, 'thành viên');
  const st = await pick();
  const n = (await st.commits.list()).filter((c) => c.memberId === mid).length;
  if (n > 0) throw new Error(`Thành viên này còn ${n} cam kết. Xóa hoặc chuyển các cam kết đó trước, hoặc chỉ tắt "đang hoạt động".`);
  await st.members.remove(mid);
}

async function dpwOf(st: Store, memberId: string): Promise<number> {
  const m = await st.members.get(memberId);
  if (!m) throw new Error('Người nhận không có trong danh sách thành viên.');
  return m.daysPerWeek || DEFAULT_DAYS;
}

export async function addCommit(raw: Record<string, unknown>): Promise<TeamCommit> {
  const st = await pick();
  const dpw = await dpwOf(st, need(raw.memberId, 'người nhận'));
  const c = buildCommit(raw, dpw);
  await st.commits.insert(c);
  return c;
}

export async function updateCommit(id: unknown, raw: Record<string, unknown>): Promise<TeamCommit> {
  const cid = need(id, 'cam kết');
  const st = await pick();
  const cur = await st.commits.get(cid);
  if (!cur) throw new Error('Không tìm thấy cam kết.');
  const dpw = await dpwOf(st, 'memberId' in raw ? need(raw.memberId, 'người nhận') : cur.memberId);
  const next = patchCommit(cur, raw, dpw);
  await st.commits.replace(next);
  return next;
}

export async function removeCommit(id: unknown): Promise<void> {
  const st = await pick();
  await st.commits.remove(need(id, 'cam kết'));
}

/** Đổi tên dự án trong mọi cam kết của kho hiện tại (tab ⚙ Cấu hình đổi tên dự án). Trả về số bản ghi đã sửa. */
export async function renameTeamProject(from: string, to: string): Promise<number> {
  const st = await pick();
  if (st.info.mode === 'mongo') {
    return (await (await workColl(TEAM_COMMITS_COLLECTION)).updateMany({ project: from }, { $set: { project: to } })).modifiedCount;
  }
  return locked(async () => {
    const d = await readLocal();
    const hit = d.commits.filter((c) => c.project === from);
    if (hit.length === 0) return 0;
    for (const c of hit) c.project = to;
    await writeLocal(d);
    return hit.length;
  });
}

// ── Đồng bộ Nhiệm vụ trọng tâm → cam kết ────────────────────────────────────

/** Hạn của một nhiệm vụ trọng tâm: deadline riêng, không có thì ngày cuối kỳ (tuần / tháng). */
export const focusEnd = (it: Pick<FocusItem, 'deadline' | 'period' | 'periodKey'>): string =>
  it.deadline ?? periodEnd(it.period, it.periodKey);

export interface FocusSyncResult {
  /** Nhiệm vụ còn mở chưa có cam kết → tạo cam kết "chỉ có hạn" cho người được chọn. */
  added: number;
  /** Cam kết đã liên kết có tên / dự án / hạn / ưu tiên / trạng thái khác với nhiệm vụ → sửa theo. */
  updated: number;
  unchanged: number;
  /** Nhiệm vụ không đồng bộ được (dữ liệu sai) — "tên: lý do". */
  errors: string[];
}

/**
 * Đưa Nhiệm vụ trọng tâm sang Team, MỘT CHIỀU (Trọng tâm là gốc):
 *   · Nhiệm vụ còn mở chưa liên kết → cam kết 'due' mới của `memberId`.
 *   · Nhiệm vụ đã liên kết (theo focusId, dù cam kết đang ở người nào) → cập nhật tên, dự
 *     án, hạn, ưu tiên, trạng thái. Người nhận / loại / số ngày công sửa ở Team được giữ.
 *   · Nhiệm vụ đã xong / đã bỏ mà chưa từng liên kết thì bỏ qua. Nhiệm vụ bị xoá bên
 *     Trọng tâm thì cam kết ở lại (xoá tay nếu muốn).
 */
export async function syncFocus(memberId: unknown): Promise<FocusSyncResult> {
  const mid = need(memberId, 'người nhận');
  const st = await pick();
  const dpw = await dpwOf(st, mid);
  const [items, commits, members] = await Promise.all([listFocus().then((r) => r.items), st.commits.list(), st.members.list()]);
  const linked = new Map(commits.filter((c) => c.focusId).map((c) => [c.focusId, c]));
  const out: FocusSyncResult = { added: 0, updated: 0, unchanged: 0, errors: [] };

  for (const it of items) {
    try {
      const end = focusEnd(it);
      const cur = linked.get(it.id);
      if (cur) {
        const patch: Record<string, unknown> = {};
        if (cur.title !== it.title) patch.title = it.title;
        if (cur.project !== it.project) patch.project = it.project;
        if (cur.priority !== it.priority) patch.priority = it.priority;
        if (cur.status !== it.status) patch.status = it.status;
        if (cur.end !== end) { patch.end = end; if (end < cur.start) patch.start = end; }
        if (Object.keys(patch).length === 0) { out.unchanged++; continue; }
        const w = members.find((m) => m.id === cur.memberId)?.daysPerWeek ?? DEFAULT_DAYS;
        await st.commits.replace(patchCommit(cur, patch, w));
        out.updated++;
        continue;
      }
      if (it.status !== 'todo' && it.status !== 'doing') continue;
      const created = it.createdAt ? dstr(new Date(it.createdAt)) : end;
      const c = buildCommit({
        memberId: mid, title: it.title, project: it.project, kind: 'due',
        start: created < end ? created : end, end, priority: it.priority, status: it.status,
      }, dpw);
      await st.commits.insert({ ...c, source: 'focus', focusId: it.id });
      out.added++;
    } catch (e) {
      out.errors.push(`${it.title || it.id}: ${(e as Error).message}`);
    }
  }
  return out;
}
