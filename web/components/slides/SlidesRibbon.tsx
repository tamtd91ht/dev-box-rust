'use client';

// Khung kiểu Microsoft PowerPoint: thanh tiêu đề cam (Quick Access + tên file +
// Save), dải tab File · Home · Insert · Slide Show · View, ribbon chia nhóm và
// trang File (Info / Open). Dùng lại bộ khung ribbon của ExcelRibbon (Ribbon /
// Group / Btn / Drop, class .xl-*), đổi màu nhấn qua class .pp-shell.
//
// Component không giữ nội dung trình chiếu: nhận định dạng của shape đang chọn
// để nút nào đang bật thì sáng, rồi phát patch lên SlidesEditor.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { FmtPatch, LayoutView } from '@/lib/pptx';
import { fmtBytes } from '@/lib/sheet';
import { ColorPicker } from '../ColorPicker';
import { Btn, Group, I, Ribbon, keep, toItems, useOutside } from '../sheet/ExcelRibbon';
import { SlideCanvas } from './SlideCanvas';

const FONTS = ['Calibri', 'Calibri Light', 'Arial', 'Segoe UI', 'Times New Roman', 'Tahoma', 'Verdana', 'Cambria', 'Roboto', 'Montserrat'];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96];

const TABS = ['File', 'Home', 'Insert', 'Slide Show', 'View'] as const;
type Tab = typeof TABS[number];
const COLLAPSE_KEY = 'slides.ribbonCollapsed';
type BsPage = 'info' | 'open';

/** Định dạng hiệu dụng của shape đang chọn (đọc từ run đầu tiên). */
export interface ShapeFmt { b: boolean; i: boolean; u: boolean; sz: number; color?: string; font?: string; align: FmtPatch['align'] }

export const P = {
  newSlide: <svg viewBox="0 0 32 32"><rect x="3" y="7" width="22" height="15" fill="#fff" stroke="#8a8a8a" /><rect x="6" y="10" width="16" height="3" fill="#f4c7b8" /><path d="M6 16h11M6 19h8" stroke="#bdbdbd" /><circle cx="25" cy="23" r="6" fill="#c43e1c" /><path d="M25 20v6M22 23h6" stroke="#fff" strokeWidth="1.6" /></svg>,
  dup: <svg viewBox="0 0 16 16"><rect x="1.5" y="4.5" width="9" height="7" fill="#fff" stroke="currentColor" /><rect x="5.5" y="1.5" width="9" height="7" fill="#fbe3db" stroke="#c43e1c" /></svg>,
  del: <svg viewBox="0 0 16 16"><path d="M3 4h10M6 4V2.5h4V4M4.5 4l.7 10h5.6l.7-10" fill="none" stroke="currentColor" /><path d="M7 6.5v5M9 6.5v5" stroke="#d13438" /></svg>,
  hide: <svg viewBox="0 0 32 32"><rect x="4" y="7" width="24" height="17" fill="#fff" stroke="#8a8a8a" /><path d="M4 7l24 17" stroke="#c43e1c" strokeWidth="1.6" /></svg>,
  fromStart: <svg viewBox="0 0 32 32"><rect x="3" y="5" width="26" height="18" fill="#fff" stroke="#8a8a8a" /><path d="M13 9v10l8-5z" fill="#c43e1c" /><path d="M16 23v5M11 28h10" stroke="#8a8a8a" /></svg>,
  fromCur: <svg viewBox="0 0 32 32"><rect x="3" y="5" width="26" height="18" fill="#fff" stroke="#8a8a8a" /><path d="M15 9v10l8-5z" fill="#c43e1c" /><path d="M9 9v10" stroke="#c43e1c" strokeWidth="2" /><path d="M16 23v5M11 28h10" stroke="#8a8a8a" /></svg>,
  normal: <svg viewBox="0 0 32 32"><rect x="2" y="4" width="28" height="24" fill="#fff" stroke="#8a8a8a" /><path d="M9 4v24" stroke="#8a8a8a" /><rect x="3.5" y="7" width="4" height="3" fill="#f4c7b8" /><rect x="3.5" y="12" width="4" height="3" fill="#e0e0e0" /><rect x="12" y="8" width="15" height="11" fill="#fbe3db" stroke="#c43e1c" /></svg>,
  sorter: <svg viewBox="0 0 32 32"><g fill="#fbe3db" stroke="#c43e1c"><rect x="3" y="5" width="7" height="5" /><rect x="12.5" y="5" width="7" height="5" /><rect x="22" y="5" width="7" height="5" /></g><g fill="#fff" stroke="#8a8a8a"><rect x="3" y="14" width="7" height="5" /><rect x="12.5" y="14" width="7" height="5" /><rect x="22" y="14" width="7" height="5" /><rect x="3" y="23" width="7" height="5" /></g></svg>,
  notes: <svg viewBox="0 0 32 32"><rect x="3" y="3" width="26" height="15" fill="#fff" stroke="#8a8a8a" /><rect x="3" y="20" width="26" height="9" fill="#fbe3db" stroke="#c43e1c" /><path d="M6 23h14M6 26h10" stroke="#c43e1c" /></svg>,
  fit: <svg viewBox="0 0 32 32"><rect x="7" y="9" width="18" height="14" fill="#fbe3db" stroke="#c43e1c" /><path d="M3 8V3h5M24 3h5v5M29 24v5h-5M8 29H3v-5" fill="none" stroke="#8a8a8a" strokeWidth="1.4" /></svg>,
  layout: <svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" fill="#fff" stroke="currentColor" /><rect x="3" y="4" width="10" height="2" fill="#c43e1c" /><path d="M3 8.5h4v3.5H3zM9 8.5h4v3.5H9z" fill="#e0e0e0" /></svg>,
  para: <svg viewBox="0 0 32 32"><path d="M5 7h22M5 12h16M5 17h22M5 22h12" stroke="#8a8a8a" strokeWidth="1.6" /><path d="M24 20v8" stroke="#c43e1c" strokeWidth="1.6" /></svg>,
  slides: <svg viewBox="0 0 32 32"><rect x="5" y="4" width="22" height="15" fill="#fff" stroke="#8a8a8a" /><rect x="8" y="22" width="16" height="6" fill="#fbe3db" stroke="#c43e1c" /></svg>,
};

export interface SlidesRibbonProps {
  filePath: string;
  sizeBytes: number;
  slideCount: number;
  dirty: number;
  saving: boolean;
  canSave: boolean;
  saveTitle: string;
  allowWrite: boolean;
  recent: string[];
  canUndo: boolean; canRedo: boolean;
  onUndo: () => void; onRedo: () => void; onSave: () => void;
  layouts: LayoutView[];
  w: number; h: number;
  onNewSlide: (layoutId?: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  canDelete: boolean;
  hidden: boolean;
  onToggleHidden: () => void;
  /** Định dạng shape đang chọn; null = chưa chọn shape sửa được (nhóm Font / Paragraph tắt). */
  fmt: ShapeFmt | null;
  fmtTarget: string;
  onFmt: (p: FmtPatch) => void;
  onShow: (fromStart: boolean) => void;
  view: 'normal' | 'sorter';
  onView: (v: 'normal' | 'sorter') => void;
  notesOpen: boolean;
  onToggleNotes: () => void;
  zoom: number | null;
  onZoom: (z: number | null) => void;
  onOpenFile: () => void;
  onOpenPath: (p: string) => void;
  onNew: () => void;
  onClose: () => void;
  onReload: () => void;
  onOpenExternal: () => void;
  /** Ghi chú trên trang Info (tóm tắt file, cảnh báo phần không sửa được). */
  info: ReactNode;
}

/** Nút "New Slide" kiểu PowerPoint: nửa trên thêm slide cùng layout, nửa dưới mở gallery layout. */
function NewSlideBtn({ layouts, w, h, onNewSlide, big = true }: Pick<SlidesRibbonProps, 'layouts' | 'w' | 'h' | 'onNewSlide'> & { big?: boolean }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useOutside(open, close);
  return (
    <div className="xl-drop pp-newslide" ref={ref}>
      <button type="button" className={`xl-btn${big ? ' big' : ''}`} onMouseDown={keep} onClick={() => onNewSlide()} title="New Slide (Ctrl+M)">
        <span className="xl-ico">{P.newSlide}</span>
        {big && <span className="xl-lbl">New</span>}
      </button>
      <button type="button" className={`xl-btn pp-newslide-dd${open ? ' on' : ''}`} onMouseDown={keep} onClick={() => setOpen((o) => !o)}
        title="Choose a layout for the new slide">{big ? 'Slide ⌄' : 'New Slide ⌄'}</button>
      {open && (
        <div className="xl-menu pp-layout-menu" role="menu">
          <div className="pp-layout-head">Layouts</div>
          <div className="pp-layout-grid">
            {layouts.map((l) => (
              <button key={l.id} type="button" role="menuitem" onMouseDown={keep} title={l.name}
                onClick={() => { setOpen(false); onNewSlide(l.id); }}>
                <SlideCanvas slide={l.preview} w={w} h={h} width={112} showPrompts />
                <span>{l.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function SlidesRibbon(p: SlidesRibbonProps) {
  const fileName = p.filePath.split(/[\\/]/).pop() ?? p.filePath;
  const [tab, setTab] = useState<Tab>('Home');
  const [bs, setBs] = useState<BsPage>('info');
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try { setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === '1'); } catch { /* nicety */ }
  }, []);
  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      try { window.localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1'); } catch { /* nicety */ }
      return !c;
    });
  }, []);
  // Esc đóng trang File như PowerPoint.
  useEffect(() => {
    if (tab !== 'File') return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setTab('Home'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab]);

  const f = p.fmt;
  const off = !f;
  const growShrink = (dir: 1 | -1) => {
    if (!f) return;
    const next = dir > 0 ? SIZES.find((s) => s > f.sz) : [...SIZES].reverse().find((s) => s < f.sz);
    if (next) p.onFmt({ sz: next });
  };
  const setAlign = (a: FmtPatch['align']) => p.onFmt({ align: a });

  const slidesGroup = (
    <Group label="Slides" icon={P.slides}>
      <NewSlideBtn layouts={p.layouts} w={p.w} h={p.h} onNewSlide={p.onNewSlide} />
      <div className="xl-col">
        <Btn icon={P.dup} label="Duplicate" title="Duplicate Slide (Ctrl+D)" run={p.onDuplicate} />
        <Btn icon={P.del} label="Delete" title={p.canDelete ? 'Delete Slide (Del in the slide list)' : 'A presentation needs at least one slide'}
          disabled={!p.canDelete} run={p.onDelete} />
      </div>
    </Group>
  );

  const body: Record<Exclude<Tab, 'File'>, ReactNode> = {
    Home: (
      <>
        <Group label="Clipboard" icon={I.paste}>
          <Btn big icon={I.paste} label="Paste" title="Paste text into the text box you are typing in (Ctrl+V)"
            run={() => { void navigator.clipboard?.readText().then((t) => { if (t) document.execCommand('insertText', false, t); }).catch(() => {}); }} />
          <div className="xl-col">
            <Btn icon={I.cut} label="Cut" title="Cut (Ctrl+X)" run={() => document.execCommand('cut')} />
            <Btn icon={I.copy} label="Copy" title="Copy (Ctrl+C)" run={() => document.execCommand('copy')} />
          </div>
        </Group>
        {slidesGroup}
        <Group label="Font" icon={I.font}>
          <div className="xl-rows">
            <div className="xl-row">
              <select className="xl-select font" disabled={off} value={f?.font ?? ''} title={`Font — ${p.fmtTarget}`}
                onChange={(e) => e.target.value && p.onFmt({ font: e.target.value })}>
                <option value="" disabled>{off ? '' : '(Theme font)'}</option>
                {FONTS.map((x) => <option key={x} value={x} style={{ fontFamily: x }}>{x}</option>)}
                {f?.font && !FONTS.includes(f.font) && <option value={f.font}>{f.font}</option>}
              </select>
              <select className="xl-select size" disabled={off} value={f?.sz ?? ''} title={`Font Size — ${p.fmtTarget}`}
                onChange={(e) => p.onFmt({ sz: Number(e.target.value) })}>
                {off && <option value="">–</option>}
                {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                {f && !SIZES.includes(f.sz) && <option value={f.sz}>{f.sz}</option>}
              </select>
              <Btn icon={I.grow} title="Increase Font Size (Ctrl+Shift+>)" disabled={off} run={() => growShrink(1)} />
              <Btn icon={I.shrink} title="Decrease Font Size (Ctrl+Shift+<)" disabled={off} run={() => growShrink(-1)} />
            </div>
            <div className="xl-row">
              <Btn label="B" title="Bold (Ctrl+B)" on={!!f?.b} disabled={off} run={() => p.onFmt({ b: !f?.b })} />
              <Btn label="I" title="Italic (Ctrl+I)" on={!!f?.i} disabled={off} run={() => p.onFmt({ i: !f?.i })} />
              <Btn label="U" title="Underline (Ctrl+U)" on={!!f?.u} disabled={off} run={() => p.onFmt({ u: !f?.u })} />
              <span className="xl-vsep" />
              <ColorPicker kind="fc" current={f?.color} disabled={off} rangeLabel={p.fmtTarget}
                onPick={(c, live) => { if (!live) p.onFmt({ color: c }); }} onClear={() => p.onFmt({ color: '#000000' })} />
            </div>
          </div>
        </Group>
        <Group label="Paragraph" icon={P.para}>
          <div className="xl-rows">
            <div className="xl-row">
              <Btn icon={I.aLeft} title="Align Left (Ctrl+L)" on={f?.align === 'l'} disabled={off} run={() => setAlign('l')} />
              <Btn icon={I.aCenter} title="Center (Ctrl+E)" on={f?.align === 'ctr'} disabled={off} run={() => setAlign('ctr')} />
              <Btn icon={I.aRight} title="Align Right (Ctrl+R)" on={f?.align === 'r'} disabled={off} run={() => setAlign('r')} />
              <Btn icon={<svg viewBox="0 0 16 16"><path d="M2 3h12M2 6.3h12M2 9.6h12M2 13h12" stroke="currentColor" /></svg>}
                title="Justify (Ctrl+J)" on={f?.align === 'just'} disabled={off} run={() => setAlign('just')} />
            </div>
            <div className="xl-row pp-hint">{off ? 'Select a text box' : p.fmtTarget}</div>
          </div>
        </Group>
      </>
    ),
    Insert: (
      <>
        {slidesGroup}
      </>
    ),
    'Slide Show': (
      <>
        <Group label="Start Slide Show" icon={P.fromStart}>
          <Btn big icon={P.fromStart} label="From Beginning" title="From Beginning (F5)" run={() => p.onShow(true)} />
          <Btn big icon={P.fromCur} label="From Current Slide" title="From Current Slide (Shift+F5)" run={() => p.onShow(false)} />
        </Group>
        <Group label="Set Up" icon={P.hide}>
          <Btn big icon={P.hide} label="Hide Slide" on={p.hidden} title="Skip this slide in the slide show" run={p.onToggleHidden} />
        </Group>
      </>
    ),
    View: (
      <>
        <Group label="Presentation Views" icon={P.normal}>
          <Btn big icon={P.normal} label="Normal" on={p.view === 'normal'} run={() => p.onView('normal')} />
          <Btn big icon={P.sorter} label="Slide Sorter" on={p.view === 'sorter'} run={() => p.onView('sorter')} />
        </Group>
        <Group label="Show" icon={P.notes}>
          <Btn big icon={P.notes} label="Notes" on={p.notesOpen} title="Show or hide the speaker notes pane" run={p.onToggleNotes} />
        </Group>
        <Group label="Zoom" icon={I.zoom}>
          <Btn big icon={I.zoom} label="Zoom 100%" on={p.zoom === 1} run={() => p.onZoom(1)} />
          <Btn big icon={P.fit} label="Fit to Window" on={p.zoom === null} run={() => p.onZoom(null)} />
        </Group>
      </>
    ),
  };

  return (
    <div className="xl-shell pp-shell">
      <div className="xl-title xl-title-green">
        <span className="xl-app-ico" aria-hidden>P</span>
        <div className="xl-qat">
          <button type="button" className="xl-qbtn" onMouseDown={keep} onClick={p.onSave} disabled={!p.canSave}
            title={p.saveTitle}>{p.saving ? <span className="spinner" aria-hidden /> : I.save}</button>
          <button type="button" className="xl-qbtn" onMouseDown={keep} disabled={!p.canUndo} onClick={p.onUndo} title="Undo (Ctrl+Z)">{I.undo}</button>
          <button type="button" className="xl-qbtn" onMouseDown={keep} disabled={!p.canRedo} onClick={p.onRedo} title="Redo (Ctrl+Y)">{I.redo}</button>
          <button type="button" className="xl-qbtn" onMouseDown={keep} onClick={() => p.onShow(true)} title="Start From Beginning (F5)">
            <svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="9" fill="none" stroke="currentColor" /><path d="M6.5 4.5v5l4-2.5z" fill="currentColor" /></svg>
          </button>
        </div>
        <div className="xl-title-name" title={p.filePath}>{fileName} - PowerPoint</div>
        <div className="xl-title-right">
          {p.dirty > 0 && <span className="xl-dirty" title="Changes not yet written to the file">{p.dirty} unsaved change{p.dirty > 1 ? 's' : ''}</span>}
          {p.dirty === 0 && !p.saving && p.allowWrite && <span className="xl-saved" title="Everything is written to the file">Saved</span>}
          <button type="button" className="xl-title-save" onClick={p.onSave} disabled={!p.canSave} title={p.saveTitle}>
            {p.saving ? <span className="spinner" aria-hidden /> : I.save} Save
          </button>
        </div>
      </div>

      <div className="xl-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={t === tab}
            className={`xl-tab${t === tab ? ' on' : ''}${t === 'File' ? ' file' : ''}`}
            onClick={() => { setTab(t); if (t === 'File') setBs('info'); if (collapsed && t !== 'File') toggleCollapsed(); }}>{t}</button>
        ))}
      </div>

      {tab === 'File' ? (
        <div className="xl-backstage">
          <div className="xl-bs-menu">
            <button type="button" className="xl-bs-back" onClick={() => setTab('Home')} title="Back (Esc)">← Back</button>
            <button type="button" className={bs === 'info' ? 'on' : ''} onClick={() => setBs('info')}>Info</button>
            <button type="button" onClick={() => { setTab('Home'); p.onNew(); }} disabled={!p.allowWrite}
              title={p.allowWrite ? 'Create a blank 16:9 presentation' : 'Creating files needs OFFICE_ALLOW_WRITE=true in .env.local'}>New</button>
            <button type="button" className={bs === 'open' ? 'on' : ''} onClick={() => setBs('open')}>Open</button>
            <span className="xl-bs-sep" />
            <button type="button" onClick={() => { p.onSave(); setTab('Home'); }} disabled={!p.canSave} title={p.saveTitle}>Save</button>
            <button type="button" onClick={() => { setTab('Home'); p.onReload(); }} title="Discard unsaved changes and read the file again">Reload from disk</button>
            <button type="button" onClick={p.onOpenExternal} title="Open this file in PowerPoint / WPS / LibreOffice installed on this computer">Open in desktop PowerPoint</button>
            <span className="xl-bs-sep" />
            <button type="button" onClick={p.onClose}>Close</button>
          </div>
          {bs === 'info' ? (
            <div className="xl-bs-info">
              <h3>Info</h3>
              <div className="xl-bs-file">{fileName} <span className="xl-bs-kind">PPTX</span></div>
              <div className="xl-bs-path">
                <code title={p.filePath}>{p.filePath}</code>
                <button type="button" onClick={() => {
                  void navigator.clipboard?.writeText(p.filePath).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
                }}>{copied ? 'Copied' : 'Copy path'}</button>
              </div>
              <dl className="xl-bs-props">
                <dt>Size</dt><dd>{fmtBytes(p.sizeBytes)}</dd>
                <dt>Slides</dt><dd>{p.slideCount}</dd>
                <dt>Slide size</dt><dd>{Math.abs(p.w / p.h - 16 / 9) < 0.02 ? 'Widescreen (16:9)' : Math.abs(p.w / p.h - 4 / 3) < 0.02 ? 'Standard (4:3)' : `${(p.w / 360000).toFixed(1)} × ${(p.h / 360000).toFixed(1)} cm`}</dd>
              </dl>
              {p.info}
            </div>
          ) : (
            <div className="xl-bs-info">
              <h3>Open</h3>
              <button type="button" className="xl-bs-browse" onClick={p.onOpenFile}>
                <span className="xl-bs-browse-ico" aria-hidden>📂</span>
                <span><b>Browse</b><small>Pick a .pptx file on this computer</small></span>
              </button>
              <h4>Recent</h4>
              {p.recent.length === 0 && <p className="xl-bs-muted">Presentations you open show up here.</p>}
              <div className="xl-bs-recent">
                {p.recent.map((r) => {
                  const base = r.split(/[\\/]/).pop() ?? r;
                  const dir = r.slice(0, r.length - base.length).replace(/[\\/]$/, '');
                  const cur = r === p.filePath;
                  return (
                    <button key={r} type="button" className={cur ? 'cur' : ''} disabled={cur} title={r}
                      onClick={() => { setTab('Home'); p.onOpenPath(r); }}>
                      <span className="xl-bs-fico pp" aria-hidden>P</span>
                      <span className="xl-bs-rname"><b>{base}</b><small>{dir}</small></span>
                      {cur && <span className="xl-bs-tag">Open now</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : !collapsed && (
        <Ribbon label={tab} items={toItems(body[tab])} onCollapse={toggleCollapsed} />
      )}
      {collapsed && tab !== 'File' && (
        <button type="button" className="xl-expand" onClick={toggleCollapsed} title="Show the Ribbon">⌄ Show ribbon</button>
      )}
    </div>
  );
}
