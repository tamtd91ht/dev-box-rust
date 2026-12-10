// Tab con của menu Giọng nói (components/SpeechPanel.tsx) — mỗi tab MỘT việc: 🎙 STT (một file), 🔊 TTS, hoặc
// 📥 Import file (Excel, chạy hàng loạt). Các tab chạy độc lập, cùng lúc được.
//
// Chỉ nằm trong BỘ NHỚ (module store): chuyển sang menu khác rồi quay lại vẫn còn nguyên tab + nội dung (pane được
// giữ mounted), thoát app là mất — người dùng yêu cầu "giữ lịch sử theo phiên". Đừng lưu xuống localStorage.

import { dropBatchStore } from './speechBatchRun';

export type SpeechTabKind = 'stt' | 'tts' | 'batch';

export interface SpeechTab {
  id: string;
  kind: SpeechTabKind;
  name: string;
  /** TTS: chữ điền sẵn khi mở (nút "→ Sang TTS" của tab STT). */
  seed?: string;
}

export const SPEECH_TAB_KINDS: { kind: SpeechTabKind; icon: string; label: string; prefix: string }[] = [
  { kind: 'stt', icon: '🎙', label: 'Âm thanh → Chữ (STT)', prefix: 'STT' },
  { kind: 'tts', icon: '🔊', label: 'Chữ → Âm thanh (TTS)', prefix: 'TTS' },
  { kind: 'batch', icon: '📥', label: 'Import file (Excel)', prefix: 'Import' },
];
export const tabKindInfo = (k: SpeechTabKind) => SPEECH_TAB_KINDS.find((x) => x.kind === k)!;

interface State {
  tabs: SpeechTab[];
  active: string | null;
  /** Số đã dùng cho tên tự đặt theo loại (STT 1, STT 2… — đóng tab không dùng lại số). */
  n: Record<SpeechTabKind, number>;
}

const uid = () => `sp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function initial(): State {
  // Mở lần đầu: giống bố cục cũ (STT + TTS cạnh nhau, chế độ Import file) — mỗi việc một tab.
  const tabs: SpeechTab[] = SPEECH_TAB_KINDS.map((k) => ({ id: uid(), kind: k.kind, name: `${k.prefix} 1` }));
  return { tabs, active: tabs[0].id, n: { stt: 1, tts: 1, batch: 1 } };
}

let state: State = initial();
const SERVER: State = state;
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach((fn) => fn()); };

export const speechTabs = {
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  getSnapshot(): State { return state; },
  getServerSnapshot(): State { return SERVER; },

  /** Mở tab mới loại `kind` (thành tab đang xem). Trả id. */
  open(kind: SpeechTabKind, seed?: string): string {
    const n = state.n[kind] + 1;
    const tab: SpeechTab = { id: uid(), kind, name: `${tabKindInfo(kind).prefix} ${n}`, ...(seed ? { seed } : {}) };
    // Mở ngay sau tab đang xem (cạnh nơi người dùng đang làm), không có tab đang xem thì cuối dãy.
    const at = state.tabs.findIndex((t) => t.id === state.active);
    const tabs = state.tabs.slice();
    tabs.splice(at < 0 ? tabs.length : at + 1, 0, tab);
    set({ tabs, active: tab.id, n: { ...state.n, [kind]: n } });
    return tab.id;
  },

  select(id: string): void { if (state.tabs.some((t) => t.id === id)) set({ ...state, active: id }); },

  /** Đóng tab: tab Import file dừng lượt đang chạy + bỏ kho; STT / TTS tự dừng khi gỡ khỏi màn hình. */
  close(id: string): void {
    const i = state.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    if (state.tabs[i].kind === 'batch') dropBatchStore(id);
    const tabs = state.tabs.filter((t) => t.id !== id);
    const active = state.active !== id ? state.active : (tabs[i] ?? tabs[i - 1])?.id ?? null;
    set({ ...state, tabs, active });
  },

  rename(id: string, name: string): void {
    const v = name.trim().slice(0, 40);
    if (!v) return;
    set({ ...state, tabs: state.tabs.map((t) => (t.id === id ? { ...t, name: v } : t)) });
  },
};
