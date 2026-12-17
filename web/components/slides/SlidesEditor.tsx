'use client';

// Trình sửa .pptx kiểu PowerPoint: cột thumbnail bên trái (kéo để đổi thứ tự,
// chuột phải để thêm / nhân bản / xoá / ẩn), slide lớn ở giữa (bấm chọn ô chữ,
// bấm lần nữa hoặc nhấp đúp để gõ), ô ghi chú bên dưới, thanh trạng thái, chế
// độ Slide Sorter và trình chiếu toàn màn hình (F5 / Shift+F5).
//
// Mô hình: mỗi slide giữ bản đang hiển thị (`view`) + chữ GỐC trong file của
// từng ô (`orig`) + định dạng đã áp (`fmt`). Lưu gửi danh sách slide cuối cùng
// và chỉ phần chữ khác gốc — server vá đúng chỗ đó, phần còn lại giữ nguyên
// byte. Hoàn tác / làm lại = chụp lại danh sách slide (bất biến, rẻ).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  parasText, savePptx, type FmtPatch, type PptxOpenResult, type ShapeView, type SlidePatch, type SlideView,
} from '@/lib/pptx';
import { SlideCanvas, fitWidth, useBoxSize, type EditHooks } from './SlideCanvas';
import SlidesRibbon, { type ShapeFmt } from './SlidesRibbon';

interface EdSlide {
  /** Part name in the file, or 'new:<n>'. */
  id: string;
  from?: SlidePatch['from'];
  view: SlideView;
  /** Shape key → paragraph texts as they are IN THE FILE (base of `from` for new slides). */
  orig: Record<string, string[]>;
  fmt: Record<string, FmtPatch>;
  notesOrig: string | null;
  hiddenOrig: boolean;
}

interface Snap { slides: EdSlide[]; cur: number }

const origOf = (v: SlideView): Record<string, string[]> =>
  Object.fromEntries(v.shapes.filter((s) => s.key && s.editable).map((s) => [s.key, parasText(s.paras)]));

const fromDoc = (doc: PptxOpenResult): EdSlide[] => doc.slides.map((v) => ({
  id: v.id, view: v, orig: origOf(v), fmt: {}, notesOrig: v.notes, hiddenOrig: !!v.hidden,
}));

const sameText = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

function slideChanged(s: EdSlide): boolean {
  if (s.from) return true;
  if (Object.keys(s.fmt).length) return true;
  if ((s.view.notes ?? '') !== (s.notesOrig ?? '')) return true;
  if (!!s.view.hidden !== s.hiddenOrig) return true;
  return s.view.shapes.some((sh) => sh.key && sh.editable && !sameText(s.orig[sh.key], parasText(sh.paras)));
}

function toPatch(s: EdSlide): SlidePatch {
  const p: SlidePatch = { id: s.id };
  if (s.from) p.from = s.from;
  const text: Record<string, string[]> = {};
  for (const sh of s.view.shapes) {
    if (!sh.key || !sh.editable) continue;
    const t = parasText(sh.paras);
    if (!sameText(s.orig[sh.key], t)) text[sh.key] = t;
  }
  if (Object.keys(text).length) p.text = text;
  if (Object.keys(s.fmt).length) p.fmt = s.fmt;
  if ((s.view.notes ?? '') !== (s.notesOrig ?? '')) p.notes = s.view.notes ?? '';
  if (!!s.view.hidden !== s.hiddenOrig) p.hidden = !!s.view.hidden;
  return p;
}

/** Rebuild a shape's paragraphs from plain texts, keeping each paragraph's first-run look (like the server does). */
function withTexts(sh: ShapeView, texts: string[]): ShapeView {
  const old = sh.paras ?? [];
  const paras = texts.map((t, i) => {
    const o = old[i] ?? old[old.length - 1];
    const cur = old[i];
    if (cur && parasText([cur])[0] === t) return cur;
    const base = o?.runs.find((r) => r.t !== '\v') ?? (o ? { t: '', sz: o.endSz, ...o.end } : { t: '', sz: 18 });
    const runs = t ? t.split(/(\v)/).filter((x) => x !== '').map((x) => ({ ...base, t: x })) : [];
    return {
      align: o?.align ?? 'l', lvl: o?.lvl ?? 0, ...(o?.bullet ? { bullet: o.bullet } : {}), runs,
      endSz: o?.endSz ?? base.sz, ...(o?.end ? { end: o.end } : {}),
    };
  });
  return { ...sh, paras };
}

function withFmt(sh: ShapeView, f: FmtPatch): ShapeView {
  return {
    ...sh,
    paras: (sh.paras ?? []).map((p) => ({
      ...p,
      ...(f.align ? { align: f.align } : {}),
      ...(f.sz ? { endSz: f.sz } : {}),
      runs: p.runs.map((r) => {
        const n = { ...r };
        if (f.b !== undefined) { if (f.b) n.b = 1; else delete n.b; }
        if (f.i !== undefined) { if (f.i) n.i = 1; else delete n.i; }
        if (f.u !== undefined) { if (f.u) n.u = 1; else delete n.u; }
        if (f.sz) n.sz = f.sz;
        if (f.color) n.color = f.color;
        if (f.font) n.font = f.font;
        return n;
      }),
    })),
  };
}

function shapeFmt(sh: ShapeView | undefined): ShapeFmt | null {
  if (!sh || !sh.editable) return null;
  const p = sh.paras?.[0];
  const r = sh.paras?.flatMap((x) => x.runs).find((x) => x.t !== '\v');
  return {
    b: !!r?.b, i: !!r?.i, u: !!r?.u, sz: r?.sz ?? p?.endSz ?? 18, color: r?.color, font: r?.font, align: p?.align ?? 'l',
  };
}

const HISTORY_MAX = 100;

export interface SlidesEditorProps {
  doc: PptxOpenResult;
  allowWrite: boolean;
  recent: string[];
  /** Tab đang được xem: phím tắt (Ctrl+S, F5…) chỉ chạy ở tab này. */
  active: boolean;
  onDirty: (n: number) => void;
  onSaved: (doc: PptxOpenResult) => void;
  onOpenFile: () => void;
  onOpenPath: (p: string) => void;
  onNew: () => void;
  onClose: () => void;
  onReload: () => void;
  onOpenExternal: () => void;
  onError: (m: string) => void;
  onNotice: (m: string) => void;
}

export default function SlidesEditor(props: SlidesEditorProps) {
  const { doc, allowWrite } = props;
  const [slides, setSlides] = useState<EdSlide[]>(() => fromDoc(doc));
  const [cur, setCur] = useState(0);
  const [past, setPast] = useState<Snap[]>([]);
  const [future, setFuture] = useState<Snap[]>([]);
  /** Danh sách slide ở lần lưu / mở gần nhất — để biết thứ tự / số slide đã đổi chưa. */
  const [savedIds, setSavedIds] = useState<string[]>(() => doc.slides.map((s) => s.id));
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<'normal' | 'sorter'>('normal');
  const [notesOpen, setNotesOpen] = useState(true);
  const [zoom, setZoom] = useState<number | null>(null);
  const [show, setShow] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; i: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);
  const newSeq = useRef(1);

  const slide = slides[Math.min(cur, slides.length - 1)];

  // ── Ghi nhận thay đổi + hoàn tác ──────────────────────────────────────────
  const commit = useCallback((next: EdSlide[], nextCur?: number) => {
    setPast((p) => [...p.slice(-HISTORY_MAX + 1), { slides, cur }]);
    setFuture([]);
    setSlides(next);
    if (nextCur !== undefined) setCur(Math.max(0, Math.min(next.length - 1, nextCur)));
  }, [slides, cur]);

  const undo = useCallback(() => {
    const last = past[past.length - 1];
    if (!last) return;
    setFuture((f) => [{ slides, cur }, ...f]);
    setPast((p) => p.slice(0, -1));
    setSlides(last.slides); setCur(Math.min(last.cur, last.slides.length - 1));
    setSel(null); setEditing(null);
  }, [past, slides, cur]);

  const redo = useCallback(() => {
    const nxt = future[0];
    if (!nxt) return;
    setPast((p) => [...p, { slides, cur }]);
    setFuture((f) => f.slice(1));
    setSlides(nxt.slides); setCur(Math.min(nxt.cur, nxt.slides.length - 1));
    setSel(null); setEditing(null);
  }, [future, slides, cur]);

  const dirty = useMemo(() => {
    // Slide mới / sửa: mỗi slide một thay đổi. Xoá: mỗi slide một. Đổi thứ tự slide cũ: thêm một.
    let n = slides.filter(slideChanged).length;
    const kept = slides.map((s) => s.id).filter((id) => savedIds.includes(id));
    n += savedIds.length - kept.length;
    const before = savedIds.filter((id) => kept.includes(id));
    if (kept.some((x, i) => x !== before[i])) n += 1;
    return n;
  }, [slides, savedIds]);
  useEffect(() => { props.onDirty(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateSlide = useCallback((i: number, fn: (s: EdSlide) => EdSlide) => {
    commit(slides.map((s, j) => (j === i ? fn(s) : s)));
  }, [slides, commit]);

  // ── Thao tác slide ────────────────────────────────────────────────────────
  const newSlide = useCallback((layoutId?: string, at = cur) => {
    const base = slides[at];
    const layout = doc.layouts.find((l) => l.id === layoutId)
      // Không chọn layout: như PowerPoint — slide sau slide tiêu đề dùng "Title and Content", còn lại giữ layout hiện tại.
      ?? (base && doc.layouts.find((l) => l.id === base.view.layout && !/^title slide$/i.test(l.name)))
      ?? doc.layouts.find((l) => /title and content|title, content|obj/i.test(l.name))
      ?? doc.layouts[0];
    if (!layout) { props.onError('File không có slide layout nào để tạo slide mới.'); return; }
    const id = `new:${newSeq.current++}`;
    const view: SlideView = { ...structuredClone(layout.preview), id, layout: layout.id, notes: null };
    const s: EdSlide = { id, from: { layout: layout.id }, view, orig: origOf(view), fmt: {}, notesOrig: null, hiddenOrig: false };
    const next = [...slides.slice(0, at + 1), s, ...slides.slice(at + 1)];
    commit(next, at + 1);
    setSel(null); setEditing(null);
  }, [slides, cur, doc.layouts, commit, props]);

  const duplicate = useCallback((at = cur) => {
    const src = slides[at];
    if (!src) return;
    const id = `new:${newSeq.current++}`;
    // Nhân bản slide chưa lưu = tạo lại từ CÙNG nguồn với nó (server chỉ biết slide có trong file).
    const s: EdSlide = {
      ...structuredClone(src), id, view: { ...structuredClone(src.view), id },
      from: src.from ?? { dup: src.id },
    };
    commit([...slides.slice(0, at + 1), s, ...slides.slice(at + 1)], at + 1);
    setSel(null); setEditing(null);
  }, [slides, cur, commit]);

  const remove = useCallback((at = cur) => {
    if (slides.length <= 1) return;
    commit(slides.filter((_, j) => j !== at), at >= slides.length - 1 ? at - 1 : at);
    setSel(null); setEditing(null);
  }, [slides, cur, commit]);

  const move = useCallback((from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= slides.length) return;
    const next = [...slides];
    const [s] = next.splice(from, 1);
    const at = to > from ? to - 1 : to;
    next.splice(at, 0, s);
    commit(next, at);
  }, [slides, commit]);

  const toggleHidden = useCallback((at = cur) => {
    updateSlide(at, (s) => ({ ...s, view: { ...s.view, hidden: s.view.hidden ? undefined : 1 } }));
  }, [cur, updateSlide]);

  // ── Chữ + định dạng ──────────────────────────────────────────────────────
  /** Slide của ô đang gõ — chữ có thể được ghi sau khi đã chuyển sang slide khác (ô bị gỡ khi đổi slide). */
  const editSlideId = useRef<string | null>(null);
  const commitText = useCallback((key: string, texts: string[]) => {
    const i = editSlideId.current ? slides.findIndex((s) => s.id === editSlideId.current) : cur;
    if (i < 0) return;
    const sh = slides[i]?.view.shapes.find((x) => x.key === key);
    if (!sh || sameText(parasText(sh.paras), texts)) return;
    updateSlide(i, (s) => ({ ...s, view: { ...s.view, shapes: s.view.shapes.map((x) => (x.key === key ? withTexts(x, texts) : x)) } }));
  }, [cur, slides, updateSlide]);

  const applyFmt = useCallback((f: FmtPatch) => {
    if (!sel) return;
    setEditing(null);
    updateSlide(cur, (s) => ({
      ...s,
      fmt: { ...s.fmt, [sel]: { ...s.fmt[sel], ...f } },
      view: { ...s.view, shapes: s.view.shapes.map((x) => (x.key === sel ? withFmt(x, f) : x)) },
    }));
  }, [sel, cur, updateSlide]);

  const setNotes = useCallback((text: string) => {
    // Gõ ghi chú không chụp lịch sử từng phím: cập nhật tại chỗ, chụp một lần khi rời ô.
    setSlides((all) => all.map((s, j) => (j === cur ? { ...s, view: { ...s.view, notes: text } } : s)));
  }, [cur]);
  const notesSnap = useRef<Snap | null>(null);

  // ── Lưu ───────────────────────────────────────────────────────────────────
  const save = useCallback(async () => {
    if (!allowWrite || saving) return;
    if (dirty === 0) { props.onNotice('Không có thay đổi nào cần lưu.'); return; }
    // Ô chữ đang gõ: blur để nó ghi lại trước khi gửi.
    (document.activeElement as HTMLElement | null)?.blur?.();
    setSaving(true);
    try {
      const fresh = await new Promise<EdSlide[]>((res) => setSlides((s) => { res(s); return s; }));
      const r = await savePptx(doc.path, doc.mtimeMs, { slides: fresh.map(toPatch) });
      const curId = r.doc.slides[Math.min(cur, r.doc.slides.length - 1)]?.id;
      setSlides(fromDoc(r.doc));
      setSavedIds(r.doc.slides.map((s) => s.id));
      setPast([]); setFuture([]);
      setCur(Math.max(0, r.doc.slides.findIndex((s) => s.id === curId)));
      setSel(null); setEditing(null);
      props.onSaved(r.doc);
      props.onNotice(`Đã lưu ${r.doc.slides.length} slide vào ${doc.path.split(/[\\/]/).pop()}`);
    } catch (e) {
      props.onError(`Lưu thất bại: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  }, [allowWrite, saving, dirty, doc.path, doc.mtimeMs, cur, props]);

  // ── Phím tắt ──────────────────────────────────────────────────────────────
  const rootRef = useRef<HTMLDivElement | null>(null);
  const keys = useRef({ save, undo, redo, newSlide, duplicate, remove, applyFmt, sel, editing, cur, slides, show });
  keys.current = { save, undo, redo, newSlide, duplicate, remove, applyFmt, sel, editing, cur, slides, show };
  useEffect(() => {
    if (!props.active) return;
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (k.show !== null || !rootRef.current?.offsetParent) return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (ctrl && key === 's') { e.preventDefault(); void k.save(); return; }
      if (e.key === 'F5') { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur?.(); setShow(e.shiftKey ? k.cur : 0); return; }
      if (ctrl && key === 'm') { e.preventDefault(); k.newSlide(); return; }
      if (typing) {
        // Đang gõ trong ô chữ: Ctrl+B/I/U áp cho cả ô (định dạng từng phần chữ chưa hỗ trợ).
        if (ctrl && ['b', 'i', 'u'].includes(key) && t?.isContentEditable && k.sel) {
          e.preventDefault();
          const f = shapeFmt(k.slides[k.cur]?.view.shapes.find((s) => s.key === k.sel));
          t.blur();
          k.applyFmt({ [key]: !f?.[key as 'b' | 'i' | 'u'] });
        }
        return;
      }
      if (ctrl && key === 'z') { e.preventDefault(); k.undo(); return; }
      if (ctrl && key === 'y') { e.preventDefault(); k.redo(); return; }
      if (ctrl && key === 'd') { e.preventDefault(); k.duplicate(); return; }
      if (ctrl && k.sel && ['b', 'i', 'u'].includes(key)) {
        e.preventDefault();
        const f = shapeFmt(k.slides[k.cur]?.view.shapes.find((s) => s.key === k.sel));
        k.applyFmt({ [key]: !f?.[key as 'b' | 'i' | 'u'] });
        return;
      }
      if (k.sel && (e.key === 'Enter' || e.key === 'F2')) {
        const sh = k.slides[k.cur]?.view.shapes.find((s) => s.key === k.sel);
        if (sh?.editable) { e.preventDefault(); setEditing(k.sel); }
        return;
      }
      if (e.key === 'Escape' && k.sel) { setSel(null); return; }
      if (!k.sel && !ctrl) {
        if (['ArrowDown', 'ArrowRight', 'PageDown'].includes(e.key)) { e.preventDefault(); setCur((c) => Math.min(k.slides.length - 1, c + 1)); }
        else if (['ArrowUp', 'ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); setCur((c) => Math.max(0, c - 1)); }
        else if (e.key === 'Home') { e.preventDefault(); setCur(0); }
        else if (e.key === 'End') { e.preventDefault(); setCur(k.slides.length - 1); }
        else if (e.key === 'Delete' && (t?.closest('.pp-thumbs') || t?.closest('.pp-sorter'))) { e.preventDefault(); k.remove(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.active]);

  // Đổi slide → bỏ chọn ô.
  useEffect(() => { setSel(null); setEditing(null); }, [cur]);

  // Cuộn thumbnail đang chọn vào tầm nhìn.
  const thumbsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    thumbsRef.current?.querySelector<HTMLElement>(`[data-i="${cur}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cur, view]);

  const hooks: EditHooks = useMemo(() => ({
    selectedKey: sel,
    editingKey: editing,
    onSelect: (k) => { setSel(k); setEditing(null); },
    onStartEdit: (k) => {
      if (!allowWrite) { props.onNotice('Chỉ xem: sửa cần OFFICE_ALLOW_WRITE=true trong .env.local.'); return; }
      editSlideId.current = slides[cur]?.id ?? null;
      setSel(k); setEditing(k);
    },
    onCommit: commitText,
    onEndEdit: () => setEditing(null),
  }), [sel, editing, commitText, allowWrite, props, slides, cur]);

  const [stageRef, stage] = useBoxSize<HTMLDivElement>();
  const natW = doc.w / 9525;
  const slideW = zoom ? natW * zoom : fitWidth(stage.w - 48, stage.h - 40, doc.w, doc.h);

  const selShape = slide?.view.shapes.find((s) => s.key === sel);
  const fmt = shapeFmt(selShape);
  const locked = selShape && !selShape.editable ? selShape.lockReason : undefined;

  const shapesTotal = slides.reduce((a, s) => a + s.view.shapes.filter((x) => !x.inherited).length, 0);
  const lockedCount = slides.reduce((a, s) => a + s.view.shapes.filter((x) => !x.inherited && x.lockReason).length, 0);
  const graphics = slides.reduce((a, s) => a + s.view.shapes.filter((x) => !x.inherited && x.kind === 'graphic').length, 0);
  const info: ReactNode = (
    <div className="xl-bs-note">
      <p>Lưu chỉ ghi lại phần bạn đã đổi (chữ, định dạng, ghi chú, thứ tự / thêm / xoá slide). Ảnh, biểu đồ, hiệu ứng, chuyển cảnh và mọi thứ khác giữ nguyên như trong file. Lưu ghi đè trực tiếp, không tạo bản .bak.</p>
      <p>{shapesTotal} đối tượng trên slide{lockedCount ? ` · ${lockedCount} ô chữ chỉ xem (có trường tự động / công thức)` : ''}{graphics ? ` · ${graphics} biểu đồ / SmartArt chỉ hiện khung` : ''}{doc.imagesSkipped ? ` · ${doc.imagesSkipped} ảnh không hiển thị được (định dạng EMF/WMF hoặc quá lớn)` : ''}.</p>
      {!allowWrite && <p><b>Chỉ xem:</b> đặt OFFICE_ALLOW_WRITE=true trong .env.local để sửa và lưu.</p>}
    </div>
  );

  const thumbW = 164;
  const canNotes = slide?.view.notes !== null || doc.canAddNotes;

  const thumbProps = (i: number) => ({
    'data-i': i,
    draggable: true,
    tabIndex: 0,
    onClick: () => setCur(i),
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); setCur(i); setMenu({ x: e.clientX, y: e.clientY, i }); },
    onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-slide', String(i)); setDrag({ from: i, over: null }); },
    onDragOver: (e: React.DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const before = view === 'sorter' ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
      const over = before ? i : i + 1;
      if (drag.over !== over) setDrag({ ...drag, over });
    },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); if (drag && drag.over !== null) move(drag.from, drag.over); setDrag(null); },
    onDragEnd: () => setDrag(null),
  });

  return (
    <div className="pp-root" ref={rootRef}>
      <SlidesRibbon
        filePath={doc.path} sizeBytes={doc.sizeBytes} slideCount={slides.length} dirty={dirty} saving={saving}
        canSave={allowWrite && dirty > 0 && !saving}
        saveTitle={!allowWrite ? 'Saving needs OFFICE_ALLOW_WRITE=true in .env.local' : dirty ? 'Save (Ctrl+S)' : 'No changes to save'}
        allowWrite={allowWrite} recent={props.recent}
        canUndo={past.length > 0} canRedo={future.length > 0} onUndo={undo} onRedo={redo} onSave={() => void save()}
        layouts={doc.layouts} w={doc.w} h={doc.h}
        onNewSlide={(l) => newSlide(l)} onDuplicate={() => duplicate()} onDelete={() => remove()} canDelete={slides.length > 1}
        hidden={!!slide?.view.hidden} onToggleHidden={() => toggleHidden()}
        fmt={allowWrite ? fmt : null}
        fmtTarget={selShape ? (selShape.ph ? `${selShape.ph} placeholder` : 'text box') : ''}
        onFmt={applyFmt}
        onShow={(fromStart) => { (document.activeElement as HTMLElement | null)?.blur?.(); setShow(fromStart ? 0 : cur); }}
        view={view} onView={setView} notesOpen={notesOpen} onToggleNotes={() => setNotesOpen((o) => !o)}
        zoom={zoom} onZoom={setZoom}
        onOpenFile={props.onOpenFile} onOpenPath={props.onOpenPath} onNew={props.onNew} onClose={props.onClose}
        onReload={props.onReload} onOpenExternal={props.onOpenExternal} info={info}
      />

      {view === 'sorter' ? (
        <div className="pp-sorter" ref={thumbsRef}>
          {slides.map((s, i) => (
            <div key={s.id} className={`pp-sort-item${i === cur ? ' on' : ''}${s.view.hidden ? ' hidden' : ''}${drag?.over === i ? ' drop-before' : ''}${drag?.over === i + 1 && i === slides.length - 1 ? ' drop-after' : ''}`}
              {...thumbProps(i)} onDoubleClick={() => { setCur(i); setView('normal'); }}>
              <SlideCanvas slide={s.view} w={doc.w} h={doc.h} width={220} />
              <span className="pp-sort-num">{i + 1}{slideChanged(s) ? ' •' : ''}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="pp-main">
          <div className="pp-thumbs" ref={thumbsRef} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag((d) => (d ? { ...d, over: null } : d)); }}>
            {slides.map((s, i) => (
              <div key={s.id} className={`pp-thumb${i === cur ? ' on' : ''}${s.view.hidden ? ' hidden' : ''}${drag?.over === i ? ' drop-before' : ''}${drag?.over === i + 1 && i === slides.length - 1 ? ' drop-after' : ''}`}
                {...thumbProps(i)}>
                <span className="pp-thumb-num">{i + 1}{slideChanged(s) && <i title="Unsaved changes">•</i>}</span>
                <SlideCanvas slide={s.view} w={doc.w} h={doc.h} width={thumbW} />
              </div>
            ))}
          </div>
          <div className="pp-center">
            <div className="pp-stage" ref={stageRef} onMouseDown={(e) => { if (e.target === e.currentTarget) { setSel(null); setEditing(null); } }}>
              {slide && stage.w > 0 && (
                <SlideCanvas slide={slide.view} w={doc.w} h={doc.h} width={slideW} hooks={hooks} showPrompts className="pp-big" />
              )}
            </div>
            {notesOpen && (
              <div className="pp-notes">
                <textarea
                  value={slide?.view.notes ?? ''}
                  placeholder={canNotes ? 'Click to add notes' : 'File này không có notes master — chưa thêm ghi chú được cho slide này'}
                  disabled={!allowWrite || !canNotes}
                  spellCheck={false}
                  onFocus={() => { notesSnap.current = { slides, cur }; }}
                  onChange={(e) => setNotes(e.target.value)}
                  onBlur={() => {
                    const snap = notesSnap.current;
                    notesSnap.current = null;
                    if (snap && (snap.slides[snap.cur]?.view.notes ?? '') !== (slides[cur]?.view.notes ?? '')) {
                      setPast((p) => [...p.slice(-HISTORY_MAX + 1), snap]);
                      setFuture([]);
                    }
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}

      <div className="pp-status">
        <span>Slide {Math.min(cur, slides.length - 1) + 1} of {slides.length}</span>
        {slide?.view.hidden && <span className="pp-status-tag">Hidden</span>}
        {locked && <span className="pp-status-warn" title={locked}>🔒 {locked}</span>}
        {!allowWrite && <span className="pp-status-warn">Read-only (OFFICE_ALLOW_WRITE off)</span>}
        {dirty > 0 && <span className="pp-status-dirty">● {dirty} unsaved</span>}
        <span style={{ flex: 1 }} />
        <button type="button" className={notesOpen ? 'on' : ''} onClick={() => setNotesOpen((o) => !o)} title="Notes">≡ Notes</button>
        <button type="button" className={view === 'normal' ? 'on' : ''} onClick={() => setView('normal')} title="Normal">▭</button>
        <button type="button" className={view === 'sorter' ? 'on' : ''} onClick={() => setView('sorter')} title="Slide Sorter">▦</button>
        <button type="button" onClick={() => setShow(cur)} title="Slide Show from current slide (Shift+F5)">▶</button>
        {view === 'normal' && <>
        <span className="pp-status-sep" />
        <button type="button" onClick={() => setZoom(Math.max(0.25, Math.round(((zoom ?? slideW / natW) - 0.1) * 10) / 10))} title="Zoom out">−</button>
        <button type="button" className="pp-zoom-val" onClick={() => setZoom(null)} title="Fit slide to window">{Math.round((zoom ?? slideW / natW) * 100)}%</button>
        <button type="button" onClick={() => setZoom(Math.min(3, Math.round(((zoom ?? slideW / natW) + 0.1) * 10) / 10))} title="Zoom in">+</button>
        <button type="button" onClick={() => setZoom(null)} title="Fit slide to current window">⤢</button>
        </>}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
          { label: 'New Slide', run: () => newSlide(undefined, menu.i) },
          { label: 'Duplicate Slide', run: () => duplicate(menu.i) },
          { label: 'Delete Slide', run: () => remove(menu.i), disabled: slides.length <= 1 },
          { sep: true },
          { label: slides[menu.i]?.view.hidden ? 'Unhide Slide' : 'Hide Slide', run: () => toggleHidden(menu.i) },
          { label: 'Move Up', run: () => move(menu.i, menu.i - 1), disabled: menu.i === 0 },
          { label: 'Move Down', run: () => move(menu.i, menu.i + 2), disabled: menu.i >= slides.length - 1 },
        ]} />
      )}

      {show !== null && (
        <SlideShow slides={slides.map((s) => s.view)} start={show} w={doc.w} h={doc.h} onExit={(at) => { setShow(null); if (at !== null) setCur(at); }} />
      )}
    </div>
  );
}

// ── Menu chuột phải ──────────────────────────────────────────────────────────

type CtxItem = { label: string; run: () => void; disabled?: boolean; sep?: undefined } | { sep: true; label?: undefined; run?: undefined; disabled?: undefined };

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: CtxItem[]; onClose: () => void }) {
  useEffect(() => {
    const away = () => onClose();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    window.addEventListener('blur', away);
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc); window.removeEventListener('blur', away); };
  }, [onClose]);
  return (
    <div className="xl-menu pp-ctx" style={{ left: x, top: y }} onMouseDown={(e) => e.stopPropagation()} role="menu">
      {items.map((it, i) => (it.sep
        ? <div key={i} className="xl-menu-sep" />
        : <button key={i} type="button" role="menuitem" disabled={it.disabled} onClick={() => { onClose(); it.run(); }}><span className="xl-menu-ico" />{it.label}</button>))}
    </div>
  );
}

// ── Trình chiếu ──────────────────────────────────────────────────────────────

function SlideShow({ slides, start, w, h, onExit }: {
  slides: SlideView[]; start: number; w: number; h: number; onExit: (at: number | null) => void;
}) {
  // Slide ẩn bị bỏ qua — trừ khi người dùng bắt đầu chiếu ngay từ chính slide ẩn đó (như PowerPoint).
  const order = useMemo(() => slides.map((s, i) => ({ s, i })).filter(({ s, i }) => !s.hidden || i === start), [slides, start]);
  const [pos, setPos] = useState(() => Math.max(0, order.findIndex((o) => o.i >= start)));
  const ended = pos >= order.length;
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [cursor, setCursor] = useState(true);
  const exit = useRef(onExit);
  exit.current = onExit;
  const posRef = useRef(pos);
  posRef.current = pos;

  useEffect(() => {
    const el = ref.current;
    el?.requestFullscreen?.().catch(() => { /* WebView không cho fullscreen: vẫn chiếu phủ kín cửa sổ */ });
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    const onFs = () => { if (!document.fullscreenElement) leave(); };
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFs);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const leave = () => {
    const p = posRef.current;
    exit.current(order[Math.min(p, order.length - 1)]?.i ?? null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape' || e.key === '-') { leave(); return; }
      if ([' ', 'Enter', 'ArrowRight', 'ArrowDown', 'PageDown', 'n', 'N'].includes(e.key)) setPos((p) => Math.min(order.length, p + 1));
      else if (['Backspace', 'ArrowLeft', 'ArrowUp', 'PageUp', 'p', 'P'].includes(e.key)) setPos((p) => Math.max(0, p - 1));
      else if (e.key === 'Home') setPos(0);
      else if (e.key === 'End') setPos(order.length - 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [order.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ẩn con trỏ chuột khi đứng yên 2 giây.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = setTimeout(() => setCursor(false), 2000);
    const onMove = () => { setCursor(true); if (t) clearTimeout(t); t = setTimeout(() => setCursor(false), 2000); };
    window.addEventListener('mousemove', onMove);
    return () => { window.removeEventListener('mousemove', onMove); if (t) clearTimeout(t); };
  }, []);

  const width = fitWidth(size.w, size.h, w, h);
  return (
    <div ref={ref} className={`pp-show${cursor ? '' : ' no-cursor'}`}
      onClick={() => (ended ? leave() : setPos((p) => p + 1))}
      onContextMenu={(e) => { e.preventDefault(); setPos((p) => Math.max(0, p - 1)); }}>
      {ended
        ? <div className="pp-show-end">End of slide show, click to exit.</div>
        : <SlideCanvas slide={order[pos].s} w={w} h={h} width={width} />}
      {!ended && cursor && <div className="pp-show-bar">{order[pos].i + 1} / {slides.length} · Esc to exit</div>}
    </div>
  );
}
