// Phần THUẦN (không đụng fs/Mongo) của DANH MỤC DỰ ÁN tab Công việc — dùng chung
// cho server (lib/workProjects) và client (components/work/projects).
//
// Dự án được cấu hình một chỗ (tab con ⚙ Cấu hình) rồi CHỌN ở các màn hình Công
// việc / Nhiệm vụ trọng tâm / Team, thay cho ô nhập tự do trước đây.
//
// Bản ghi task / nhiệm vụ / cam kết vẫn lưu dự án bằng TÊN (chuỗi) như cũ — dữ liệu
// cũ không phải chuyển đổi; đổi tên dự án thì server sửa tên trong các bản ghi đó.

import { cleanColor, type FocusColor } from './workFocusCore';

export interface WorkProject {
  id: string;
  /** Bắt buộc, không trùng nhau (không phân biệt hoa/thường). */
  name: string;
  desc: string;
  /** Khoá trong bảng màu FOCUS_COLORS; '' = không màu. */
  color: FocusColor;
  createdAt: number;
  updatedAt: number;
}

/** name = 80 để khớp giới hạn trường `project` của Trọng tâm / Team. */
export const PROJECT_LIMITS = { name: 80, desc: 500 };

function cleanName(v: unknown): string {
  const name = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Tên dự án là bắt buộc.');
  if (name.length > PROJECT_LIMITS.name) throw new Error(`Tên dự án quá dài (tối đa ${PROJECT_LIMITS.name} ký tự).`);
  return name;
}

function cleanDesc(v: unknown): string {
  const desc = String(v ?? '').trim();
  if (desc.length > PROJECT_LIMITS.desc) throw new Error(`Mô tả quá dài (tối đa ${PROJECT_LIMITS.desc} ký tự).`);
  return desc;
}

export function buildProject(raw: Record<string, unknown>, now = Date.now()): WorkProject {
  return {
    id: globalThis.crypto.randomUUID(),
    name: cleanName(raw.name),
    desc: cleanDesc(raw.desc),
    color: cleanColor(raw.color),
    createdAt: now,
    updatedAt: now,
  };
}

/** Chỉ sửa trường có gửi lên. */
export function patchProject(cur: WorkProject, raw: Record<string, unknown>, now = Date.now()): WorkProject {
  const next = { ...cur, updatedAt: now };
  if ('name' in raw) next.name = cleanName(raw.name);
  if ('desc' in raw) next.desc = cleanDesc(raw.desc);
  if ('color' in raw) next.color = cleanColor(raw.color);
  return next;
}

/** Chuẩn hoá khi đọc kho — bản ghi không có id/tên thì bỏ (null). */
export function normalizeProject(x: Partial<WorkProject>): WorkProject | null {
  const id = String(x.id ?? '');
  const name = String(x.name ?? '').trim();
  if (!id || !name) return null;
  return {
    id,
    name,
    desc: String(x.desc ?? ''),
    color: cleanColor(x.color),
    createdAt: typeof x.createdAt === 'number' ? x.createdAt : 0,
    updatedAt: typeof x.updatedAt === 'number' ? x.updatedAt : 0,
  };
}

export const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export const sortProjects = (xs: WorkProject[]): WorkProject[] =>
  [...xs].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
