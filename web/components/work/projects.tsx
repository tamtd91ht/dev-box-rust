'use client';

// DANH MỤC DỰ ÁN phía client — dùng chung cho mọi màn hình của tab Công việc.
//
// Dự án cấu hình ở tab con ⚙ Cấu hình (components/work/ProjectsPanel). Các hộp
// nhập (công việc, nhiệm vụ trọng tâm, cam kết Team) CHỌN từ danh mục này qua
// <ProjectSelect>, không còn gõ tự do. Nhãn dự án hiện bằng <ProjectChip> để
// lấy màu + mô tả đã cấu hình.
//
// Một kho nhỏ ở mức module (useSyncExternalStore): cả tab chỉ tải danh mục một
// lần, mọi ô chọn / nhãn cùng cập nhật khi tab Cấu hình lưu thay đổi. Danh mục
// LUÔN lưu trên MongoDB (cụm của tab Công việc) nên máy khác có thể vừa sửa: mỗi
// lần một ô chọn hiện ra thì tải lại nếu đã cũ. Chưa cấu hình Mongo → `configured: false`.

import { useEffect, useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { FOCUS_COLORS } from '@/lib/workFocusCore';
import type { WorkProject } from '@/lib/workProjectCore';

export type { WorkProject };

export interface ProjectStorage { mode: 'mongo'; label: string }
export interface ProjectListResult { projects: WorkProject[]; configured: boolean; storage: ProjectStorage | null; migrated: number }

/** Gọi /api/work (cùng hợp đồng với workAction của WorkWorkspace). */
export async function projectAction<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch('/api/work', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || (data as { ok?: boolean }).ok === false) {
    throw new Error((data as { error?: string }).error || `HTTP ${r.status}`);
  }
  return (data as { result: T }).result;
}

// ── Kho dùng chung ──────────────────────────────────────────────────────────

interface State {
  projects: WorkProject[];
  storage: ProjectStorage | null;
  /** false = tab Công việc chưa cấu hình Mongo nên chưa có danh mục. */
  configured: boolean;
  /** Đã tải xong ít nhất một lần (kể cả lỗi). */
  loaded: boolean;
  error: string | null;
}

let state: State = { projects: [], storage: null, configured: true, loaded: false, error: null };
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let loadedAt = 0;
const STALE_MS = 30_000;

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const snapshot = () => state;
/** Danh mục đã tải và Mongo đã cấu hình (đọc ngay, ngoài React). */
export const snapshotConfigured = () => state.loaded && state.configured;
function setState(next: State) {
  state = next;
  for (const fn of listeners) fn();
}

/** Tải lại danh mục (gộp các lời gọi trùng nhau). Lỗi thì giữ danh sách cũ và ghi `error`. */
export function refreshProjects(): Promise<void> {
  if (inflight) return inflight;
  inflight = projectAction<ProjectListResult>('project-list')
    .then((r) => setState({ projects: r.projects, storage: r.storage, configured: r.configured, loaded: true, error: null }))
    .catch((e) => setState({ ...state, loaded: true, error: (e as Error).message }))
    .finally(() => { inflight = null; loadedAt = Date.now(); });
  return inflight;
}

/** Danh mục dự án. Tự tải lần đầu và tải lại khi dữ liệu đã cũ quá 30 giây. */
export function useWorkProjects(): State {
  const s = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (Date.now() - loadedAt > STALE_MS) void refreshProjects();
  }, []);
  return s;
}

// ── Màu ─────────────────────────────────────────────────────────────────────

export const projectHex = (p: WorkProject | undefined): string | null => (p && p.color ? FOCUS_COLORS[p.color].hex : null);

const findByName = (projects: WorkProject[], name: string) => projects.find((p) => p.name === name);

/** Style gắn biến CSS `--pj-c` (màu dự án) — đi kèm class `pj-c`. */
export const projectVar = (hex: string): CSSProperties => ({ ['--pj-c' as string]: hex } as CSSProperties);

/**
 * Tra màu theo TÊN dự án — cho chỗ vẽ nhiều phần tử một lượt (chip lịch tháng, thanh
 * trục Team). Trả về null khi dự án không có trong danh mục hoặc không đặt màu.
 */
export function useProjectHex(): (name: string) => string | null {
  const { projects } = useWorkProjects();
  return useMemo(() => {
    const m = new Map<string, string>();
    for (const p of projects) { const hex = projectHex(p); if (hex) m.set(p.name, hex); }
    return (name: string) => m.get(name) ?? null;
  }, [projects]);
}

// ── Nhãn dự án ──────────────────────────────────────────────────────────────

/** Nhãn dự án trên thẻ / dòng: tô theo màu đã cấu hình, hover hiện mô tả. */
export function ProjectChip({ name, className }: { name: string; className: string }) {
  const { projects, loaded, configured } = useWorkProjects();
  if (!name) return null;
  const p = findByName(projects, name);
  const hex = projectHex(p);
  const title = p
    ? (p.desc ? `${p.name} — ${p.desc}` : p.name)
    : loaded && configured ? `"${name}" chưa có trong danh mục dự án (tab ⚙ Cấu hình)` : name;
  return (
    <span className={`${className}${hex ? ' pj-c' : ''}`} title={title}
      style={hex ? ({ ['--pj-c' as string]: hex } as CSSProperties) : undefined}>{name}</span>
  );
}

// ── Ô chọn dự án ────────────────────────────────────────────────────────────

/**
 * Ô chọn dự án (thay ô nhập tự do). Giá trị là TÊN dự án ('' = không gắn).
 * Giá trị đang có mà không nằm trong danh mục (dữ liệu cũ, dự án đã xoá) vẫn
 * được giữ thành một lựa chọn "chưa cấu hình" — mở ra sửa không làm mất nó.
 */
export function ProjectSelect({ value, onChange, emptyLabel = '(không gắn dự án)', disabled }: {
  value: string;
  onChange: (name: string) => void;
  emptyLabel?: string;
  disabled?: boolean;
}) {
  const { projects, loaded, error, configured } = useWorkProjects();
  const cur = findByName(projects, value);
  const hex = projectHex(cur);
  const orphan = !!value && !cur;
  return (
    <div className="pj-select">
      <i className={`pj-dot${hex ? '' : ' none'}`} aria-hidden
        style={hex ? ({ ['--pj-c' as string]: hex } as CSSProperties) : undefined} />
      <select className="input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}
        title={cur?.desc || (orphan && loaded && configured ? 'Tên này chưa có trong danh mục dự án — thêm ở tab ⚙ Cấu hình' : undefined)}>
        <option value="">{emptyLabel}</option>
        {orphan && <option value={value}>{value}{loaded && configured ? ' (chưa cấu hình)' : ''}</option>}
        {projects.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
        {loaded && projects.length === 0 && (
          <option value="__none__" disabled>{error ? `Không tải được danh mục: ${error}`
            : configured ? 'Chưa có dự án — thêm ở tab ⚙ Cấu hình'
              : 'Danh mục dự án lưu trên MongoDB — cấu hình Mongo ở tab ⚙ Cấu hình'}</option>
        )}
      </select>
    </div>
  );
}
