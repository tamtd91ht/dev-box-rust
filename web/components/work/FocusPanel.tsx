'use client';

// Tab con NHIỆM VỤ TRỌNG TÂM (trong tab Công việc): danh sách việc QUAN TRỌNG phải
// xong trong một kỳ — chia hai tab con TUẦN và THÁNG.
//
//   · Mỗi nhiệm vụ có màu, deadline (mặc định cuối kỳ), ưu tiên, dự án, tag, ghi chú
//     và nhiều VIỆC CON — mỗi việc con có trạng thái riêng + màu, đổi trạng thái / thêm
//     ngay trên thẻ (không cần mở hộp sửa). Quá deadline mà chưa xong thì tô đỏ.
//   · Hai cách xem: KANBAN (4 cột theo trạng thái, kéo thả thẻ để đổi trạng thái — kéo
//     bằng POINTER EVENTS, không dùng HTML5 drag&drop: cửa sổ Tauri bật bộ bắt kéo-thả
//     file (main.rs, WindowEvent::DragDrop) nên WebView2 không đưa dragover/drop cho
//     trang trên Windows) và
//     BẢNG (sắp xếp theo cột, đổi trạng thái ngay trên dòng). Lọc chung cho cả hai:
//     từ khoá (không dấu), tag (nhiều tag = phải có đủ), dự án.
//   · Việc chưa xong có thể "chuyển sang kỳ sau" (deadline dời theo, đếm số lần dời).
//
// Lưu: Mongo nếu tab Công việc đã cấu hình cụm Mongo, không thì file local — server
// tự chọn (lib/workFocus). Nhãn kho + nút cấu hình/đưa dữ liệu local lên Mongo ở
// thanh trên cùng.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import {
  FOCUS_STATUSES, dstr, keyOf, shiftKey, periodLabel, periodEnd, parseDate, patchItem, subProgress, inView,
  type FocusColor, type FocusItem, type FocusPeriod, type FocusPriority, type FocusStatus, type FocusSub,
} from '@/lib/workFocusCore';
import FocusModal, { STATUS_META, PRIORITY_META, blankDraft, draftOf, type FocusDraft } from './FocusModal';
import { ColorPicker, StatusPicker, SubBar, SubList, colorHex, colorVar } from './FocusBits';
import { confirmDialog } from '@/lib/dialog';

interface Storage { mode: 'mongo' | 'local'; label: string }
interface ListResult { items: FocusItem[]; storage: Storage; localPending: number }
type View = 'kanban' | 'table';
type SortCol = 'title' | 'priority' | 'status' | 'deadline';

const VIEW_KEY = 'devbox.work.focus.view';
const PERIOD_KEY = 'devbox.work.focus.period';

/** Bỏ dấu tiếng Việt + lowercase — tìm không phân biệt hoa/thường/dấu. */
function stripVN(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
}

const PRI_RANK: Record<FocusPriority, number> = { urgent: 0, high: 1, normal: 2 };
const ST_RANK: Record<FocusStatus, number> = { doing: 0, todo: 1, done: 2, dropped: 3 };
const OPEN: FocusStatus[] = ['todo', 'doing'];

const daysBetween = (a: string, b: string): number => {
  const da = parseDate(a); const db = parseDate(b);
  return da && db ? Math.round((db.getTime() - da.getTime()) / 86400000) : 0;
};

/** Chữ + màu cho deadline so với hôm nay. Việc đã xong/bỏ thì không báo gấp. */
function deadlineInfo(it: FocusItem, today: string): { text: string; cls: string } | null {
  if (!it.deadline) return null;
  const dd = `${it.deadline.slice(8, 10)}/${it.deadline.slice(5, 7)}`;
  if (!OPEN.includes(it.status)) return { text: dd, cls: '' };
  const left = daysBetween(today, it.deadline);
  if (left < 0) return { text: `${dd} · quá ${-left} ngày`, cls: 'fc-over' };
  if (left === 0) return { text: `${dd} · hôm nay`, cls: 'fc-soon' };
  if (left <= 2) return { text: `${dd} · còn ${left} ngày`, cls: 'fc-soon' };
  return { text: dd, cls: '' };
}

function sortCards(a: FocusItem, b: FocusItem): number {
  return PRI_RANK[a.priority] - PRI_RANK[b.priority]
    || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999')
    || a.createdAt - b.createdAt;
}

export default function FocusPanel({ action, onConfigureMongo }: {
  action: <T>(name: string, params?: Record<string, unknown>) => Promise<T>;
  /** Mở màn cấu hình cụm Mongo của tab Công việc. */
  onConfigureMongo: () => void;
}) {
  const [items, setItems] = useState<FocusItem[]>([]);
  const [storage, setStorage] = useState<Storage | null>(null);
  const [localPending, setLocalPending] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const today = dstr(new Date());
  const [period, setPeriod] = useState<FocusPeriod>('week');
  const [keys, setKeys] = useState<Record<FocusPeriod, string>>(() => ({
    week: keyOf('week', dstr(new Date())), month: keyOf('month', dstr(new Date())),
  }));
  const [view, setView] = useState<View>('kanban');
  const key = keys[period];

  const [kw, setKw] = useState('');
  const [tagSel, setTagSel] = useState<string[]>([]);
  const [projSel, setProjSel] = useState('');
  const [showDropped, setShowDropped] = useState(false);
  const [statusSel, setStatusSel] = useState<FocusStatus[]>([]);
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 }>({ col: 'deadline', dir: 1 });

  const [quick, setQuick] = useState('');
  const [modal, setModal] = useState<{ item: FocusItem | null } | null>(null);
  const [modalErr, setModalErr] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<FocusStatus | null>(null);
  /** Phiên kéo đang diễn ra (không để trong state: cập nhật mỗi lần chuột nhích). */
  const dragRef = useRef<{
    id: string; sx: number; sy: number; offX: number; offY: number;
    el: HTMLElement; ghost: HTMLElement | null; over: FocusStatus | null;
  } | null>(null);
  /** Vừa thả xong → bỏ qua cú click đi kèm (không mở hộp sửa). */
  const suppressClick = useRef(false);
  /** Dòng bảng đang mở danh sách việc con. */
  const [openRows, setOpenRows] = useState<Set<string>>(() => new Set());

  // Nhớ cách xem + kỳ đang xem — đọc SAU mount (đọc lúc render là hydration mismatch).
  useEffect(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      if (v === 'kanban' || v === 'table') setView(v);
      const p = localStorage.getItem(PERIOD_KEY);
      if (p === 'week' || p === 'month') setPeriod(p);
    } catch { /* bỏ qua */ }
  }, []);
  const pickView = (v: View) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* bỏ qua */ } };
  const pickPeriod = (p: FocusPeriod) => { setPeriod(p); try { localStorage.setItem(PERIOD_KEY, p); } catch { /* bỏ qua */ } };

  const load = useCallback(async () => {
    try {
      const r = await action<ListResult>('focus-list');
      setItems(r.items);
      setStorage(r.storage);
      setLocalPending(r.localPending);
      setErr(null);
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, [action]);
  useEffect(() => { void load(); }, [load]);

  const replace = (it: FocusItem) => setItems((xs) => xs.map((x) => (x.id === it.id ? it : x)));

  /** Gửi patch; thành công thì thay bản mới vào danh sách. Lỗi thì ném cho nơi gọi xử lý. */
  const patch = async (id: string, body: Record<string, unknown>): Promise<FocusItem> => {
    const r = await action<{ item: FocusItem }>('focus-update', { id, ...body });
    replace(r.item);
    return r.item;
  };

  // ── Dữ liệu của kỳ đang xem ────────────────────────────────────────────────
  // Xem tháng: gồm cả nhiệm vụ của các tuần trong tháng (inView).
  const inPeriod = useMemo(() => items.filter((i) => inView(i, period, key)), [items, period, key]);

  const tagCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of inPeriod) for (const t of i.tags) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [inPeriod]);
  /** Mọi tag/dự án trong kho — gợi ý khi gõ trong hộp sửa. */
  const allTags = useMemo(() => [...new Set(items.flatMap((i) => i.tags))].sort(), [items]);
  const projects = useMemo(() => [...new Set(items.map((i) => i.project).filter(Boolean))].sort(), [items]);
  const periodProjects = useMemo(() => [...new Set(inPeriod.map((i) => i.project).filter(Boolean))].sort(), [inPeriod]);

  const filtered = useMemo(() => {
    const q = stripVN(kw.trim());
    return inPeriod.filter((i) => {
      if (tagSel.length && !tagSel.every((t) => i.tags.includes(t))) return false;
      if (projSel && i.project !== projSel) return false;
      if (!q) return true;
      return stripVN(`${i.title} ${i.note} ${i.project} ${i.tags.join(' ')} ${i.subtasks.map((s) => `${s.text} ${s.note}`).join(' ')}`).includes(q);
    });
  }, [inPeriod, kw, tagSel, projSel]);

  const stats = useMemo(() => {
    const live = inPeriod.filter((i) => i.status !== 'dropped');
    const done = live.filter((i) => i.status === 'done').length;
    const over = live.filter((i) => OPEN.includes(i.status) && i.deadline && i.deadline < today).length;
    return { total: live.length, done, over, pct: live.length ? Math.round((done / live.length) * 100) : 0 };
  }, [inPeriod, today]);

  /**
   * Nhiệm vụ CHƯA XONG của các kỳ trước (cùng loại kỳ). Sang tuần/tháng mới thì kỳ hiện tại trống trơn trong khi việc
   * dở dang vẫn nằm ở kỳ cũ — nhắc ở đầu kỳ hiện tại để chuyển sang, không tự dời (dữ liệu chỉ đổi khi người dùng bấm).
   */
  const leftovers = useMemo(() => items
    .filter((i) => i.period === period && i.periodKey < key && OPEN.includes(i.status))
    .sort((a, b) => b.periodKey.localeCompare(a.periodKey) || a.title.localeCompare(b.title)), [items, period, key]);

  const cols = FOCUS_STATUSES.filter((s) => s !== 'dropped' || showDropped);
  const nextLabel = period === 'week' ? 'tuần sau' : 'tháng sau';
  /** ↪ dời theo kỳ CỦA NHIỆM VỤ (nhiệm vụ tuần hiện trong chế độ xem tháng vẫn dời sang tuần sau). */
  const nextOf = (it: FocusItem) => (it.period === 'week' ? 'tuần sau' : 'tháng sau');
  /** Nhãn nhỏ cho nhiệm vụ tuần khi đang xem tháng. */
  const weekBadge = (it: FocusItem) => (period === 'month' && it.period === 'week'
    ? <span className="fc-wk" title={periodLabel('week', it.periodKey)}>Tuần {it.periodKey.slice(8, 10)}/{it.periodKey.slice(5, 7)}</span>
    : null);
  const isCurrent = key === keyOf(period, today);

  // ── Thao tác ──────────────────────────────────────────────────────────────
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr((e as Error).message); await load(); } finally { setBusy(false); }
  };

  const quickAdd = () => {
    const title = quick.trim();
    if (!title) return;
    void run(async () => {
      const r = await action<{ item: FocusItem }>('focus-add', {
        period, periodKey: key, title,
        // Đang lọc theo tag/dự án thì việc thêm nhanh mang theo — khỏi thêm xong lại biến mất khỏi danh sách.
        tags: tagSel, project: projSel,
      });
      setItems((xs) => [...xs, r.item]);
      setQuick('');
    });
  };

  const setStatus = (it: FocusItem, status: FocusStatus) => {
    if (it.status === status) return;
    replace({ ...it, status }); // lạc quan: kéo thả phải mượt, lỗi thì load lại ở run()
    void run(async () => { await patch(it.id, { status }); });
  };

  /** Sửa danh sách việc con ngay trên thẻ / dòng: áp lạc quan bằng đúng luật của server. */
  const changeSubs = (it: FocusItem, subtasks: FocusSub[]) => {
    replace(patchItem(it, { subtasks }));
    void run(async () => { await patch(it.id, { subtasks }); });
  };
  const changeSub = (it: FocusItem, id: string, p: Partial<FocusSub>) =>
    changeSubs(it, it.subtasks.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const addSub = (it: FocusItem, text: string) =>
    changeSubs(it, [...it.subtasks, { id: globalThis.crypto.randomUUID(), text, status: 'todo', done: false, color: '', note: '' }]);

  const setColor = (it: FocusItem, color: FocusColor) => {
    if (it.color === color) return;
    replace({ ...it, color });
    void run(async () => { await patch(it.id, { color }); });
  };
  const openEdit = (it: FocusItem) => { setModalErr(null); setModal({ item: it }); };

  // ── Kéo thả thẻ Kanban (pointer events) ────────────────────────────────────
  // Listener gắn MỘT lần ở window; đọc danh sách / hàm đổi trạng thái mới nhất qua ref.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const setStatusRef = useRef(setStatus);
  setStatusRef.current = setStatus;

  useEffect(() => {
    const colAt = (x: number, y: number): FocusStatus | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const c = el?.closest<HTMLElement>('[data-fc-col]');
      return (c?.dataset.fcCol as FocusStatus | undefined) ?? null;
    };
    const end = (commit: boolean) => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d?.ghost) return; // chưa nhích đủ xa → là cú click thường
      d.ghost.remove();
      d.el.classList.remove('dragging');
      document.body.classList.remove('fc-dragging');
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      setDragId(null);
      setDragOver(null);
      if (commit && d.over) {
        const it = itemsRef.current.find((x) => x.id === d.id);
        if (it) setStatusRef.current(it, d.over);
      }
    };
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.ghost) {
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 6) return;
        // Bắt đầu kéo: "bóng" là bản sao của thẻ bay theo chuột, thẻ gốc mờ đi giữ chỗ.
        const r = d.el.getBoundingClientRect();
        const g = d.el.cloneNode(true) as HTMLElement;
        g.classList.add('fc-ghost');
        g.classList.remove('dragging');
        g.style.width = `${r.width}px`;
        document.body.appendChild(g);
        d.ghost = g;
        d.el.classList.add('dragging');
        document.body.classList.add('fc-dragging');
        window.getSelection()?.removeAllRanges();
        setDragId(d.id);
      }
      d.ghost.style.transform = `translate(${e.clientX - d.offX}px, ${e.clientY - d.offY}px) rotate(2deg)`;
      const over = colAt(e.clientX, e.clientY);
      if (over !== d.over) { d.over = over; setDragOver(over); }
      // Gần mép trên/dưới cột đang trỏ → cuộn cột để thả được vào chỗ khuất.
      const body = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('.fc-col-body');
      if (body) {
        const br = body.getBoundingClientRect();
        if (e.clientY < br.top + 40) body.scrollTop -= 14;
        else if (e.clientY > br.bottom - 40) body.scrollTop += 14;
      }
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragRef.current?.ghost) { e.preventDefault(); e.stopPropagation(); end(false); }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      end(false);
    };
  }, []);

  const onCardPointerDown = (e: RPointerEvent<HTMLDivElement>, it: FocusItem) => {
    if (e.button !== 0 || !e.isPrimary) return;
    // Bấm vào nút / ô nhập trên thẻ (đổi trạng thái, màu, thêm việc con…) thì không kéo.
    if ((e.target as HTMLElement).closest('button, input, textarea, select, a, label')) return;
    const r = e.currentTarget.getBoundingClientRect();
    dragRef.current = { id: it.id, sx: e.clientX, sy: e.clientY, offX: e.clientX - r.left, offY: e.clientY - r.top, el: e.currentTarget, ghost: null, over: null };
  };

  const carry = (it: FocusItem) => {
    void run(async () => {
      await patch(it.id, { periodKey: shiftKey(it.period, it.periodKey, 1) });
      setModal(null);
      setNote(`Đã chuyển “${it.title}” sang ${it.period === 'week' ? 'tuần' : 'tháng'} sau.`);
    });
  };

  /** Chuyển mọi việc dở dang của các kỳ trước sang kỳ đang xem (mỗi việc tính thêm 1 lần dời). */
  const carryLeftovers = () => {
    const list = leftovers;
    if (!list.length) return;
    void run(async () => {
      for (const it of list) await patch(it.id, { periodKey: key });
      setNote(`Đã chuyển ${list.length} nhiệm vụ chưa xong sang ${period === 'week' ? 'tuần' : 'tháng'} này.`);
    });
  };

  const remove = async (it: FocusItem) => {
    if (!(await confirmDialog(`Xóa nhiệm vụ "${it.title}"?`, { danger: true }))) return;
    void run(async () => {
      await action('focus-remove', { id: it.id });
      setItems((xs) => xs.filter((x) => x.id !== it.id));
      setModal(null);
    });
  };

  const saveModal = async (d: FocusDraft) => {
    setBusy(true); setModalErr(null);
    try {
      if (modal?.item) await patch(modal.item.id, { ...d });
      else {
        const r = await action<{ item: FocusItem }>('focus-add', { period, periodKey: key, ...d });
        setItems((xs) => [...xs, r.item]);
      }
      setModal(null);
    } catch (e) { setModalErr((e as Error).message); } finally { setBusy(false); }
  };

  const importLocal = async () => {
    if (!(await confirmDialog(`Đưa ${localPending} nhiệm vụ đang lưu trên máy này lên Mongo?\nSau khi đưa xong, bản trong file local sẽ được xóa.`))) return;
    void run(async () => {
      const r = await action<{ imported: number }>('focus-import-local');
      setNote(`Đã đưa ${r.imported} nhiệm vụ lên Mongo.`);
      await load();
    });
  };

  const toggleTag = (t: string) => setTagSel((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]));
  const filtering = !!kw.trim() || tagSel.length > 0 || !!projSel;

  // ── Hiển thị ──────────────────────────────────────────────────────────────
  const renderMeta = (it: FocusItem) => {
    const dl = deadlineInfo(it, today);
    const sp = subProgress(it.subtasks);
    return (
      <>
        {weekBadge(it)}
        {dl && <span className={`fc-dl ${dl.cls}`} title={`Deadline ${it.deadline}`}>⏰ {dl.text}</span>}
        {it.project && <span className="fc-proj">{it.project}</span>}
        {sp.total > 0 && <span className="fc-subcount" title="Việc con đã xong / tổng (không tính việc đã bỏ)">☑ {sp.done}/{sp.total}</span>}
        {it.carried > 0 && <span className="fc-carried" title={`Đã dời sang kỳ sau ${it.carried} lần`}>↪ {it.carried}</span>}
        {it.tags.map((t) => (
          <button key={t} className={`fc-tag sm${tagSel.includes(t) ? ' on' : ''}`} title="Bấm để lọc theo tag này"
            onClick={(e) => { e.stopPropagation(); toggleTag(t); }}>#{t}</button>
        ))}
      </>
    );
  };

  const card = (it: FocusItem) => {
    const hex = colorHex(it.color);
    const sp = subProgress(it.subtasks);
    const open = OPEN.includes(it.status);
    return (
      <div
        key={it.id}
        className={`fc-card st-${it.status}${it.color ? ' tinted' : ''}${dragId === it.id ? ' dragging' : ''}`}
        style={colorVar(hex)}
        onPointerDown={(e) => onCardPointerDown(e, it)}
        onClick={() => { if (!suppressClick.current) openEdit(it); }}
        title="Bấm để sửa · giữ chuột kéo sang cột khác để đổi trạng thái"
      >
        <div className="fc-card-top">
          <StatusPicker compact value={it.status} onChange={(st) => setStatus(it, st)} />
          <b className="fc-card-title">{it.title}</b>
          {it.priority !== 'normal' && <span className={`fc-pri ${PRIORITY_META[it.priority].cls}`}>{PRIORITY_META[it.priority].label}</span>}
          <ColorPicker size="sm" value={it.color} onChange={(c) => setColor(it, c)} inheritHex={hex} inheritLabel="Màu mặc định" heading="Màu nhiệm vụ" />
        </div>
        <div className="fc-card-meta">{renderMeta(it)}</div>
        {sp.total > 0 && <SubBar subs={it.subtasks} />}
        {(it.subtasks.length > 0 || open) && (
          <SubList subs={it.subtasks} parentHex={hex}
            onChange={(id, p) => changeSub(it, id, p)}
            onAdd={open ? (t) => addSub(it, t) : undefined}
            onOpen={() => openEdit(it)} />
        )}
        {open && sp.total > 0 && sp.done === sp.total && (
          <button type="button" className="fc-close-hint" onClick={(e) => { e.stopPropagation(); setStatus(it, 'done'); }}>
            ✓ Đã xong hết việc con — đóng nhiệm vụ
          </button>
        )}
      </div>
    );
  };

  const kanban = (
    <div className="fc-board" style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(220px, 1fr))` }}>
      {cols.map((st) => {
        const list = filtered.filter((i) => i.status === st).sort(sortCards);
        return (
          <section
            key={st}
            data-fc-col={st}
            className={`fc-col st-${st}${dragOver === st ? ' over' : ''}${dragId ? ' droppable' : ''}`}
          >
            <header className="fc-col-head">
              <span>{STATUS_META[st].icon} {STATUS_META[st].label}</span>
              <span className="badge">{list.length}</span>
            </header>
            <div className="fc-col-body">
              {list.map(card)}
              {list.length === 0 && <p className="fc-empty">{dragId ? 'Thả vào đây' : 'Trống'}</p>}
              {dragId && list.length > 0 && dragOver === st && !list.some((x) => x.id === dragId) && (
                <p className="fc-drop-hint">Thả để chuyển sang “{STATUS_META[st].label}”</p>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );

  const tableRows = useMemo(() => {
    const base = filtered.filter((i) => (statusSel.length ? statusSel.includes(i.status) : true));
    const cmp: Record<SortCol, (a: FocusItem, b: FocusItem) => number> = {
      title: (a, b) => a.title.localeCompare(b.title, 'vi'),
      priority: (a, b) => PRI_RANK[a.priority] - PRI_RANK[b.priority],
      status: (a, b) => ST_RANK[a.status] - ST_RANK[b.status],
      deadline: (a, b) => (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999'),
    };
    return [...base].sort((a, b) => cmp[sort.col](a, b) * sort.dir || sortCards(a, b));
  }, [filtered, statusSel, sort]);

  const th = (col: SortCol, label: string) => (
    <th>
      <button className="fc-th" onClick={() => setSort((s) => (s.col === col ? { col, dir: (s.dir * -1) as 1 | -1 } : { col, dir: 1 }))}>
        {label}{sort.col === col ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );

  const table = (
    <div className="fc-table-wrap">
      <div className="fc-chips" style={{ marginBottom: 6 }}>
        {FOCUS_STATUSES.map((s) => (
          <button key={s} className={`chip-btn${statusSel.includes(s) ? ' on' : ''}`}
            onClick={() => setStatusSel((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]))}>
            {STATUS_META[s].icon} {STATUS_META[s].label} ({filtered.filter((i) => i.status === s).length})
          </button>
        ))}
      </div>
      <table className="fc-table">
        <thead>
          <tr>
            <th style={{ width: 28 }} />
            {th('title', 'Nhiệm vụ')}
            {th('priority', 'Ưu tiên')}
            {th('status', 'Trạng thái')}
            {th('deadline', 'Deadline')}
            <th>Dự án · Tags</th>
            <th style={{ width: 96 }} />
          </tr>
        </thead>
        <tbody>
          {tableRows.map((it) => {
            const dl = deadlineInfo(it, today);
            const sp = subProgress(it.subtasks);
            const hex = colorHex(it.color);
            const expanded = openRows.has(it.id);
            const toggleRow = () => setOpenRows((x) => { const n = new Set(x); if (n.has(it.id)) n.delete(it.id); else n.add(it.id); return n; });
            return (
              <Fragment key={it.id}>
              <tr className={`st-${it.status} fc-row-main`} style={colorVar(hex)}>
                <td><input type="checkbox" checked={it.status === 'done'} onChange={() => setStatus(it, it.status === 'done' ? 'todo' : 'done')} /></td>
                <td>
                  <div className="fc-tcell">
                    <button className={`fc-caret${expanded ? ' on' : ''}`} onClick={toggleRow}
                      title={expanded ? 'Ẩn việc con' : 'Hiện việc con'} aria-expanded={expanded}>▸</button>
                    <ColorPicker size="sm" value={it.color} onChange={(c) => setColor(it, c)} inheritHex={hex} inheritLabel="Màu mặc định" heading="Màu nhiệm vụ" />
                    <button className="fc-link" onClick={() => openEdit(it)}>{it.title}</button>
                    {weekBadge(it)}
                    {sp.total > 0 && <span className="fc-subcount">☑ {sp.done}/{sp.total}</span>}
                    {sp.total > 0 && <SubBar subs={it.subtasks} className="inline" />}
                    {it.carried > 0 && <span className="fc-carried" title={`Đã dời ${it.carried} lần`}>↪ {it.carried}</span>}
                  </div>
                </td>
                <td><span className={`fc-pri ${PRIORITY_META[it.priority].cls}`}>{PRIORITY_META[it.priority].label}</span></td>
                <td>
                  <select className="input sm" value={it.status} onChange={(e) => setStatus(it, e.target.value as FocusStatus)}>
                    {FOCUS_STATUSES.map((s) => <option key={s} value={s}>{STATUS_META[s].icon} {STATUS_META[s].label}</option>)}
                  </select>
                </td>
                <td>{dl ? <span className={`fc-dl ${dl.cls}`}>{dl.text}</span> : <span style={{ color: 'var(--faint)' }}>—</span>}</td>
                <td>
                  {it.project && <span className="fc-proj">{it.project}</span>}
                  {it.tags.map((t) => (
                    <button key={t} className={`fc-tag sm${tagSel.includes(t) ? ' on' : ''}`} onClick={() => toggleTag(t)}>#{t}</button>
                  ))}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="ghost sm" title="Sửa" onClick={() => openEdit(it)}>✎</button>
                  {OPEN.includes(it.status) && <button className="ghost sm" title={`Chuyển sang ${nextOf(it)}`} onClick={() => carry(it)}>↪</button>}
                  <button className="ghost sm" title="Xóa" onClick={() => remove(it)}>🗑</button>
                </td>
              </tr>
              {expanded && (
                <tr className="fc-subrow" style={colorVar(hex)}>
                  <td />
                  <td colSpan={6}>
                    <SubList subs={it.subtasks} parentHex={hex} limit={false}
                      onChange={(id, p) => changeSub(it, id, p)}
                      onAdd={OPEN.includes(it.status) ? (t) => addSub(it, t) : undefined} />
                  </td>
                </tr>
              )}
              </Fragment>
            );
          })}
          {tableRows.length === 0 && <tr><td colSpan={7} className="fc-empty">Không có nhiệm vụ nào.</td></tr>}
        </tbody>
      </table>
    </div>
  );

  if (loading) return <div className="panel" style={{ margin: 'auto' }}><span className="spinner" /> Đang tải…</div>;

  return (
    <div className="fc">
      {/* ── Hàng 1: kỳ + điều hướng + kho lưu ── */}
      <div className="fc-bar-top">
        <div className="wk-subtabs" role="tablist" aria-label="Kỳ">
          <button role="tab" aria-selected={period === 'week'} className={`wk-subtab${period === 'week' ? ' on' : ''}`} onClick={() => pickPeriod('week')}>Tuần</button>
          <button role="tab" aria-selected={period === 'month'} className={`wk-subtab${period === 'month' ? ' on' : ''}`} onClick={() => pickPeriod('month')}>Tháng</button>
        </div>
        <button className="ghost sm" onClick={() => setKeys((k) => ({ ...k, [period]: shiftKey(period, k[period], -1) }))} title="Kỳ trước">‹</button>
        <b className="fc-label">{periodLabel(period, key)}</b>
        <button className="ghost sm" onClick={() => setKeys((k) => ({ ...k, [period]: shiftKey(period, k[period], 1) }))} title="Kỳ sau">›</button>
        <button className="ghost sm" disabled={isCurrent} onClick={() => setKeys((k) => ({ ...k, [period]: keyOf(period, today) }))}>
          {period === 'week' ? 'Tuần này' : 'Tháng này'}
        </button>
        <span style={{ flex: 1 }} />
        <div className="wk-subtabs" role="tablist" aria-label="Cách xem">
          <button role="tab" aria-selected={view === 'kanban'} className={`wk-subtab${view === 'kanban' ? ' on' : ''}`} onClick={() => pickView('kanban')} title="Kanban — kéo thả thẻ giữa các cột">▥ Kanban</button>
          <button role="tab" aria-selected={view === 'table'} className={`wk-subtab${view === 'table' ? ' on' : ''}`} onClick={() => pickView('table')} title="Bảng — sắp xếp theo cột">▤ Bảng</button>
        </div>
        {storage && (
          <span className="badge" title={storage.mode === 'mongo' ? 'Đang lưu trên MongoDB (cụm cấu hình ở tab Công việc)' : 'Chưa cấu hình Mongo nên đang lưu trong file trên máy này'}>
            {storage.mode === 'mongo' ? '🍃' : '💾'} {storage.label}
          </span>
        )}
        {storage?.mode === 'local' && (
          <button className="ghost sm" onClick={onConfigureMongo} title="Cấu hình cụm Mongo để lưu lên Mongo">⚙ Dùng Mongo</button>
        )}
        <button className="ghost sm" onClick={() => void load()} title="Tải lại">↻</button>
        <button className="sm" onClick={() => { setModalErr(null); setModal({ item: null }); }}>＋ Thêm</button>
      </div>

      {storage?.mode === 'mongo' && localPending > 0 && (
        <div className="fc-banner">
          Có <b>{localPending}</b> nhiệm vụ trong file local (lưu từ trước khi dùng Mongo).
          <button className="sm" onClick={importLocal} disabled={busy}>⬆ Đưa lên Mongo</button>
        </div>
      )}
      {isCurrent && leftovers.length > 0 && (
        <div className="fc-banner">
          <span>
            ⏳ Còn <b>{leftovers.length}</b> nhiệm vụ chưa xong từ {period === 'week' ? 'các tuần' : 'các tháng'} trước:{' '}
            {leftovers.slice(0, 3).map((i) => `“${i.title}”`).join(', ')}{leftovers.length > 3 ? ` và ${leftovers.length - 3} việc khác` : ''}.
          </span>
          <button className="sm" onClick={carryLeftovers} disabled={busy} title="Đổi kỳ của các nhiệm vụ này sang kỳ đang xem">
            ↪ Chuyển cả {leftovers.length} sang {period === 'week' ? 'tuần' : 'tháng'} này
          </button>
          <button className="ghost sm" onClick={() => setKeys((k) => ({ ...k, [period]: leftovers[0].periodKey }))}>
            Xem {periodLabel(period, leftovers[0].periodKey)}
          </button>
        </div>
      )}
      {err && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', margin: 0 }}>{err}</pre>}
      {note && <div className="badge" style={{ color: 'var(--ok)', alignSelf: 'flex-start' }}>{note}</div>}

      {/* ── Hàng 2: tiến độ kỳ ── */}
      <div className="fc-progress">
        <div className="fc-bar" aria-label={`Hoàn thành ${stats.pct}%`}><i style={{ width: `${stats.pct}%` }} /></div>
        <span className="small"><b>{stats.done}/{stats.total}</b> hoàn thành ({stats.pct}%)</span>
        {stats.over > 0 && <span className="fc-over small">⚠ {stats.over} quá hạn</span>}
      </div>

      {/* ── Hàng 3: lọc ── */}
      <div className="fc-filter">
        <input className="input" placeholder="🔎 Lọc theo tên, ghi chú, tag, dự án (không dấu cũng được)…" value={kw}
          onChange={(e) => setKw(e.target.value)} style={{ flex: 1, minWidth: 180 }} />
        {periodProjects.length > 0 && (
          <select className="input" value={projSel} onChange={(e) => setProjSel(e.target.value)} style={{ width: 160 }}>
            <option value="">Mọi dự án</option>
            {periodProjects.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
        {view === 'kanban' && inPeriod.some((i) => i.status === 'dropped') && (
          <button className={`chip-btn${showDropped ? ' on' : ''}`} onClick={() => setShowDropped((v) => !v)}>
            {showDropped ? 'Ẩn' : 'Hiện'} cột đã bỏ
          </button>
        )}
        {filtering && <button className="ghost sm" onClick={() => { setKw(''); setTagSel([]); setProjSel(''); }}>✕ Bỏ lọc</button>}
      </div>
      {tagCounts.length > 0 && (
        <div className="fc-chips" aria-label="Lọc theo tag">
          <span className="small" style={{ color: 'var(--muted)' }}>Tags:</span>
          {tagCounts.map(([t, n]) => (
            <button key={t} className={`chip-btn${tagSel.includes(t) ? ' on' : ''}`} onClick={() => toggleTag(t)}
              title={tagSel.includes(t) ? 'Bỏ lọc tag này' : 'Chỉ hiện nhiệm vụ có tag này (chọn nhiều tag = phải có đủ)'}>
              #{t} <span className="small" style={{ opacity: .7 }}>{n}</span>
            </button>
          ))}
        </div>
      )}

      {/* ── Thêm nhanh ── */}
      <div className="fc-quick">
        <input className="input" placeholder={`＋ Thêm nhiệm vụ trọng tâm cho ${period === 'week' ? 'tuần' : 'tháng'} này (Enter) — deadline mặc định ${periodEnd(period, key).slice(8, 10)}/${periodEnd(period, key).slice(5, 7)}`}
          value={quick} onChange={(e) => setQuick(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && quickAdd()} disabled={busy} />
        <button className="sm" onClick={quickAdd} disabled={busy || !quick.trim()}>Thêm</button>
      </div>

      {inPeriod.length === 0 ? (
        <div className="fc-emptyhero">
          <div style={{ fontSize: 34 }} aria-hidden>🎯</div>
          <b>Chưa có nhiệm vụ trọng tâm nào cho {periodLabel(period, key).toLowerCase()}</b>
          <span className="small" style={{ color: 'var(--muted)' }}>Gõ tên vào ô ở trên rồi Enter để thêm. Chỉ nên giữ vài việc thật sự quan trọng.</span>
        </div>
      ) : view === 'kanban' ? kanban : table}

      {modal && (
        <FocusModal
          key={modal.item?.id ?? 'new'}
          initial={modal.item ? draftOf(modal.item) : { ...blankDraft(period, key), tags: tagSel, project: projSel }}
          isNew={!modal.item}
          period={modal.item?.period ?? period}
          periodKey={modal.item?.periodKey ?? key}
          projects={projects}
          tagSuggestions={allTags}
          nextLabel={modal.item ? nextOf(modal.item) : nextLabel}
          busy={busy}
          err={modalErr}
          onSave={(d) => void saveModal(d)}
          onCarry={() => modal.item && carry(modal.item)}
          onRemove={() => modal.item && remove(modal.item)}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}
