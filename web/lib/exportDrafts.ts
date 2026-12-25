'use client';

// BẢN NHÁP HỘP XUẤT EXCEL THEO TAB QUERY — người dùng yêu cầu: cùng một tab đang mở thì bấm Xuất lần sau phải thấy
// lại đúng các cột đã khai lần trước (tiêu đề, cột, phép nối, tách dòng), không phải khai lại từ đầu; chỉ khi ĐÓNG
// TAB thì mới mất.
//
//   · Khoá theo TAB + NGUỒN: `<ns>|<connectionId>|<tabId>` → { [target]: bản nháp }. Cùng tab mà đổi sang collection
//     / index khác thì mở trống (cột của bảng kia dùng ở đây là sai field); quay lại bảng cũ thì có lại cột cũ.
//   · Lưu localStorage (khoá `export.drafts`) — mở lại app, tab còn thì bản nháp còn (người dùng chọn).
//   · Xoá: đóng tab (lib/queryTabs `close` / `reset`, tab ES `closeTab`); nạp bộ tab thì dọn luôn bản nháp của tab
//     không còn tồn tại (`pruneExportDrafts`) — phòng tab bị bỏ bằng đường khác.
//   · Khác "cấu hình đã lưu theo tên" (lib/mongoExportConfigs): cái đó người dùng tự lưu / nạp, dùng chung mọi tab.

import { readLocal, writeLocal } from './localKeys';
import type { MongoExportConfig } from './mongoExportConfigs';
import type { JoinDraft } from './exportJoin';

const STORE = 'export.drafts';
/** Số nguồn nhớ tối đa trong một tab — đổi qua lại nhiều bảng thì bỏ bảng lâu nhất không đụng tới. */
const MAX_TARGETS_PER_TAB = 8;

export interface ExportDraft {
  title: string;
  columns: MongoExportConfig['columns'];
  explodeOn: boolean;
  explodePath: string;
  joins: JoinDraft[];
  /** Khoá nhóm gộp ô + có gom dòng cùng khoá không (vắng ở bản nháp cũ = không gộp). */
  mergeBy?: string[];
  mergeGather?: boolean;
  /** Lần sửa cuối (ms) — để bỏ nguồn cũ nhất khi vượt MAX_TARGETS_PER_TAB. */
  at: number;
}

type Store = Record<string, Record<string, ExportDraft>>;

/** Khoá bản nháp của một tab query. */
// Phân cách bằng `|` chứ không bằng `.`: id kết nối có thể chứa dấu chấm, dọn theo tiền tố sẽ xoá nhầm kết nối khác.
export const exportDraftKey = (ns: string, connectionId: string, tabId: string): string => `${ns}|${connectionId}|${tabId}`;

function load(): Store {
  try {
    const v = JSON.parse(readLocal(STORE) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Store) : {};
  } catch { return {}; }
}

function save(s: Store): void {
  try { writeLocal(STORE, JSON.stringify(s)); } catch { /* đầy hạn ngạch — bản nháp là phụ */ }
}

/** Bản nháp của tab `tabKey` cho nguồn `target`; null = chưa có (mở hộp trống như cũ). */
export function loadExportDraft(tabKey: string, target: string): ExportDraft | null {
  const d = load()[tabKey]?.[target];
  if (!d || typeof d !== 'object' || !Array.isArray(d.columns)) return null;
  return {
    title: typeof d.title === 'string' ? d.title : '',
    columns: d.columns,
    explodeOn: !!d.explodeOn,
    explodePath: typeof d.explodePath === 'string' ? d.explodePath : '',
    joins: Array.isArray(d.joins) ? d.joins : [],
    mergeBy: Array.isArray(d.mergeBy) ? d.mergeBy.filter((x): x is string => typeof x === 'string') : [],
    mergeGather: !!d.mergeGather,
    at: typeof d.at === 'number' ? d.at : 0,
  };
}

export function saveExportDraft(tabKey: string, target: string, draft: Omit<ExportDraft, 'at'>): void {
  const s = load();
  const prev = s[tabKey] ?? {};
  // `at` tăng ngặt kể cả khi hai lần ghi cùng một ms — không thì xếp hạng "cũ nhất" bị hoà và bỏ nhầm nguồn mới.
  const at = Math.max(Date.now(), ...Object.values(prev).map((d) => (typeof d.at === 'number' ? d.at + 1 : 0)));
  const tab = { ...prev, [target]: { ...draft, at } };
  const keep = Object.entries(tab).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_TARGETS_PER_TAB);
  s[tabKey] = Object.fromEntries(keep);
  save(s);
}

/**
 * Khoá bản nháp phụ của cùng một tab, vd Xuất Excel kết quả aggregate (`…|tab#agg`) tách khỏi bản nháp của Find.
 * Dọn / đóng tab xử lý chung với khoá gốc.
 */
export const exportDraftSubKey = (tabKey: string, sub: string): string => `${tabKey}#${sub}`;

/** Đóng tab → xoá mọi bản nháp của nó (cả khoá phụ `#…`). */
export function dropExportDrafts(tabKey: string): void {
  const s = load();
  let changed = false;
  for (const k of Object.keys(s)) {
    if (k === tabKey || k.startsWith(`${tabKey}#`)) { delete s[k]; changed = true; }
  }
  if (changed) save(s);
}

/** Bỏ bản nháp của các tab đã không còn trong bộ tab của `ns` + `connectionId`. */
export function pruneExportDrafts(ns: string, connectionId: string, liveTabIds: string[]): void {
  const s = load();
  const prefix = exportDraftKey(ns, connectionId, '');
  const live = new Set(liveTabIds.map((id) => exportDraftKey(ns, connectionId, id)));
  let changed = false;
  for (const k of Object.keys(s)) {
    if (!k.startsWith(prefix)) continue;
    const rest = k.slice(prefix.length);
    const base = prefix + (rest.includes('#') ? rest.slice(0, rest.indexOf('#')) : rest);
    if (!live.has(base)) { delete s[k]; changed = true; }
  }
  if (changed) save(s);
}
