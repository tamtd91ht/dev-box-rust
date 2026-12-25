// Cấu hình xuất Excel (tiêu đề + danh sách cột + luật đổi giá trị + phép nối + tách dòng), dùng chung cho mọi màn có
// hộp xuất (components/export/ExportDialog). Lưu ở localStorage của trình duyệt (cá nhân từng người).
//
// HAI LOẠI MỤC trong cùng một danh sách:
//   · Cấu hình ĐÃ LƯU (`auto` vắng/false): người dùng đặt tên và bấm Lưu. Không bao giờ tự mất.
//   · LỊCH SỬ XUẤT (`auto: true`): mỗi lần xuất thành công mà cấu hình chưa được lưu (hoặc đã sửa khác bản lưu) thì app
//     tự ghi lại, tên = tiêu đề báo cáo. Cùng nội dung xuất lại thì chỉ cập nhật thời điểm, không tạo trùng. Giữ tối đa
//     MAX_AUTO mục, bỏ mục lâu nhất không dùng. Đổi tên một mục lịch sử = ghim nó thành cấu hình đã lưu.
// Hộp xuất mở ra là danh sách thu gọn của cả hai loại (cấu hình của đúng index / collection đang xuất lên trước).

import type { JoinDraft } from './exportJoin';
import type { ReportColumn } from './mongoReport';

const KEY = 'devbox-export-configs';
/** Số mục lịch sử tự ghi tối đa (tính chung mọi nguồn). */
const MAX_AUTO = 30;

export interface MongoExportConfig {
  id: string;
  name: string;
  /** "db.collection" / index… — cấu hình hợp nguồn đang xuất lên đầu danh sách. */
  target: string;
  title: string;
  columns: ReportColumn[];
  /** Field list được tách thành nhiều dòng (chỉ màn hình bật tính năng này mới dùng). */
  explode?: string;
  /** Khoá nhóm để GỘP Ô (path, kể cả "~b.x") — rỗng / vắng = không gộp. Cột nào gộp: `columns[].merge`. */
  mergeBy?: string[];
  /** Gom các dòng cùng khoá lại liền nhau trước khi xuất (giữ thứ tự xuất hiện). */
  mergeGather?: boolean;
  /** Các phép nối cột sang bảng/index khác (cột dùng field code "~alias.field"). */
  joins?: JoinDraft[];
  /** true = mục lịch sử app tự ghi khi xuất; vắng = cấu hình người dùng lưu. */
  auto?: boolean;
  /** Lần tạo / lần dùng (mở hoặc xuất) gần nhất — ms. Mục cũ (trước khi có trường này) = 0. */
  createdAt?: number;
  usedAt?: number;
  /** Số dòng của lần xuất gần nhất bằng cấu hình này. */
  lastRows?: number;
}

/** Phần nội dung (không gồm tên / thời điểm) — để so "đã sửa chưa" và gộp lịch sử trùng. */
export type ExportConfigBody = Pick<MongoExportConfig, 'target' | 'title' | 'columns' | 'explode' | 'joins' | 'mergeBy' | 'mergeGather'>;

function isConfig(v: unknown): v is MongoExportConfig {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return typeof c.id === 'string' && typeof c.name === 'string' && typeof c.target === 'string' && Array.isArray(c.columns);
}

export function loadExportConfigs(): MongoExportConfig[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isConfig) : [];
  } catch {
    return [];
  }
}

function save(list: MongoExportConfig[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* quota / chế độ riêng tư */ }
}

const newId = () => `xc_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

/** Chữ ký nội dung — hai cấu hình cùng chữ ký là xuất ra cùng một file (chỉ khác tên / thời điểm). */
export function configSignature(c: ExportConfigBody): string {
  return JSON.stringify({
    t: c.target, h: c.title.trim(), c: c.columns, e: c.explode || '', j: c.joins?.length ? c.joins : [],
    // Chỉ thêm khoá khi có gộp ô — cấu hình cũ giữ nguyên chữ ký.
    ...(c.mergeBy?.length ? { m: c.mergeBy, g: !!c.mergeGather } : {}),
  });
}

/** Lưu theo tên (cùng tên + cùng target thì ghi đè). Trả danh sách mới. Giữ để tương thích — hộp xuất dùng `upsertExportConfig`. */
export function saveExportConfig(input: Omit<MongoExportConfig, 'id'>): MongoExportConfig[] {
  const list = loadExportConfigs();
  const at = list.findIndex((c) => !c.auto && c.name === input.name && c.target === input.target);
  const now = Date.now();
  if (at >= 0) list[at] = { ...list[at], ...input, auto: false, usedAt: now };
  else list.push({ id: newId(), ...input, auto: false, createdAt: now, usedAt: now });
  save(list);
  return list;
}

/**
 * Lưu cấu hình: có `id` thì cập nhật đúng mục đó (và ghim nó nếu là lịch sử), không có thì tạo mới. Trả về danh sách
 * mới + id của mục vừa lưu.
 */
export function upsertExportConfig(input: ExportConfigBody & { id?: string; name: string }): { list: MongoExportConfig[]; id: string } {
  const list = loadExportConfigs();
  const now = Date.now();
  const at = input.id ? list.findIndex((c) => c.id === input.id) : -1;
  const body = {
    name: input.name.trim(), target: input.target, title: input.title, columns: input.columns,
    explode: input.explode || undefined, joins: input.joins?.length ? input.joins : undefined,
    mergeBy: input.mergeBy?.length ? input.mergeBy : undefined, mergeGather: input.mergeBy?.length && input.mergeGather ? true : undefined,
  };
  let id: string;
  if (at >= 0) {
    id = list[at].id;
    list[at] = { ...list[at], ...body, auto: false, usedAt: now };
  } else {
    id = newId();
    list.push({ id, ...body, auto: false, createdAt: now, usedAt: now });
  }
  save(list);
  return { list, id };
}

export function renameExportConfig(id: string, name: string): MongoExportConfig[] {
  const n = name.trim();
  const list = loadExportConfigs().map((c) => (c.id === id && n ? { ...c, name: n, auto: false } : c));
  save(list);
  return list;
}

/** Đánh dấu vừa dùng (mở ra để sửa / xuất). */
export function touchExportConfig(id: string, rows?: number): MongoExportConfig[] {
  const list = loadExportConfigs().map((c) => (c.id === id ? { ...c, usedAt: Date.now(), ...(rows !== undefined ? { lastRows: rows } : {}) } : c));
  save(list);
  return list;
}

/**
 * Ghi một lần xuất vào lịch sử. Đã có mục (lưu hay lịch sử) cùng nội dung → chỉ cập nhật thời điểm + số dòng; chưa có →
 * thêm mục lịch sử mới tên = tiêu đề. Trả về danh sách mới + id của mục tương ứng.
 */
export function recordExportHistory(
  body: ExportConfigBody,
  opts: { rows?: number; name?: string } = {},
): { list: MongoExportConfig[]; id: string } {
  const list = loadExportConfigs();
  const sig = configSignature(body);
  const now = Date.now();
  const rowsPatch = opts.rows !== undefined ? { lastRows: opts.rows } : {};
  const same = list.find((c) => configSignature(c) === sig);
  if (same) {
    const next = list.map((c) => (c.id === same.id ? { ...c, usedAt: now, ...rowsPatch } : c));
    save(next);
    return { list: next, id: same.id };
  }
  const id = newId();
  list.push({
    id, name: opts.name?.trim() || body.title.trim() || body.target, target: body.target, title: body.title, columns: body.columns,
    explode: body.explode || undefined, joins: body.joins?.length ? body.joins : undefined,
    mergeBy: body.mergeBy?.length ? body.mergeBy : undefined, mergeGather: body.mergeBy?.length && body.mergeGather ? true : undefined,
    auto: true, createdAt: now, usedAt: now, ...rowsPatch,
  });
  // Vượt trần thì bỏ mục LỊCH SỬ lâu nhất không dùng — cấu hình đã lưu không bị đụng tới.
  const autos = list.filter((c) => c.auto).sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0));
  const drop = new Set(autos.slice(MAX_AUTO).map((c) => c.id));
  const next = drop.size ? list.filter((c) => !drop.has(c.id)) : list;
  save(next);
  return { list: next, id };
}

export function removeExportConfig(id: string): MongoExportConfig[] {
  const list = loadExportConfigs().filter((c) => c.id !== id);
  save(list);
  return list;
}

/** Hoàn tác xoá: trả lại đúng mục (cùng id) nếu chưa có. */
export function restoreExportConfig(c: MongoExportConfig): MongoExportConfig[] {
  const list = loadExportConfigs();
  if (!list.some((x) => x.id === c.id)) list.push(c);
  save(list);
  return list;
}
