// Server-only engine for the PowerPoint editor (Office tab).
//
// Reading lives in lib/pptxRead.ts, the blank-file template in lib/pptxParts.ts.
// This module opens, creates and SAVES.
//
// Save is read-modify-write: the file is re-read fresh (stale-mtime check), the
// client's final slide list is applied to the XML, and only touched parts are
// re-serialised. A slide whose text did not change keeps its exact bytes, and
// so do pictures, charts, animations, transitions and everything we do not
// understand. Text edits keep the formatting of the paragraph / first run they
// replace; a paragraph whose text is unchanged is kept as-is.
//
// Safety rails: OFFICE gates, size cap, stale-mtime check, temp file + atomic
// rename, PPTX_AUDIT log line. .ppt (binary) and .pptm (macros) are refused.

import { promises as fs } from 'fs';
import JSZip from 'jszip';
import { XMLSerializer } from '@xmldom/xmldom';
import type { FmtPatch, PptxOpenResult, PptxSaveResult, SlidePatch } from './pptx';
import { OFFICE_ALLOW_WRITE } from './officeFlags';
import {
  resolveOfficeFile, resolveNewOfficeFile, writeNewFile, assertNotStale, atomicWrite, openWithDefaultApp,
} from './officeFiles';
import {
  A_NS, Context, P_NS, Pkg, REL, REL_NS, R_NS, at, hasNotesMaster, kid, layoutSlidePhs, notesBody,
  readLayouts, readSlide, relsPath, root, slideList, slideSize,
} from './pptxRead';
import { CT, newPptxParts, notesRels, notesXml, slideRels, slideXml } from './pptxParts';
import {
  type XDoc, type XEl,
  elementChildren, findChild, findChildren, local, walk,
} from './wordXml';

export { OFFICE_ENABLED as SLIDES_ENABLED, OFFICE_ALLOW_WRITE as SLIDES_ALLOW_WRITE } from './officeFlags';

/** Presentations carry pictures: allow more than the 20 MB of Word / Excel. */
export const MAX_PPTX_BYTES = 80 * 1024 * 1024;
const MAX_SLIDES = 1000;
const EXTS = ['.pptx'];
const REFUSED = {
  '.pptm': '.pptm (file có macro) chưa được hỗ trợ — lưu lại sẽ mất VBA. Hãy Save As .pptx trước.',
  '.ppt': '.ppt (PowerPoint 97–2003) chưa mở được — hãy mở bằng PowerPoint rồi Save As .pptx.',
  '.potx': 'File mẫu .potx: hãy tạo bản trình chiếu .pptx từ mẫu này trước.',
};

const writeGate = () => {
  if (!OFFICE_ALLOW_WRITE) {
    throw new Error('Ghi file đang tắt cho toàn tool. Set OFFICE_ALLOW_WRITE=true trong .env.local (local dev only).');
  }
};

const resolve = (raw: unknown) => resolveOfficeFile(raw, EXTS, REFUSED, MAX_PPTX_BYTES);

export async function statPptx(raw: unknown): Promise<{ mtimeMs: number; sizeBytes: number }> {
  const t = await resolve(raw);
  return { mtimeMs: t.mtimeMs, sizeBytes: t.sizeBytes };
}

export async function openPptxExternal(raw: unknown): Promise<{ path: string }> {
  const t = await resolve(raw);
  await openWithDefaultApp(t.abs);
  return { path: t.abs };
}

async function loadZip(buf: Buffer): Promise<JSZip> {
  try {
    return await JSZip.loadAsync(buf);
  } catch {
    throw new Error('File không phải .pptx hợp lệ (không giải nén được).');
  }
}

// ── open ────────────────────────────────────────────────────────────────────

export async function openPptx(raw: unknown): Promise<PptxOpenResult> {
  const t = await resolve(raw);
  const pkg = new Pkg(await loadZip(await fs.readFile(t.abs)));
  const c = new Context(pkg);
  const list = await slideList(pkg);
  if (list.length > MAX_SLIDES) throw new Error(`File có ${list.length} slide — quá ${MAX_SLIDES} slide, chưa mở được.`);
  const slides = [];
  for (const s of list) slides.push(await readSlide(c, s.part));
  const { w, h } = await slideSize(pkg);
  return {
    path: t.abs, sizeBytes: t.sizeBytes, mtimeMs: t.mtimeMs, w, h,
    slides,
    layouts: await readLayouts(c),
    canAddNotes: await hasNotesMaster(pkg),
    ...(c.imagesSkipped ? { imagesSkipped: c.imagesSkipped } : {}),
  };
}

// ── create ──────────────────────────────────────────────────────────────────

export async function createPptx(input: { dir: unknown; name: unknown }): Promise<PptxOpenResult> {
  writeGate();
  const { abs } = await resolveNewOfficeFile(input.dir, input.name, EXTS);
  const zip = new JSZip();
  for (const [name, xml] of Object.entries(newPptxParts())) zip.file(name, xml);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  await writeNewFile(abs, Buffer.from(buf));
  // eslint-disable-next-line no-console
  console.log(`PPTX_AUDIT operation=CREATE path=${abs} ts=${new Date().toISOString()}`);
  return openPptx(abs);
}

// ── save ────────────────────────────────────────────────────────────────────

interface DomEl {
  setAttribute(n: string, v: string): void; removeAttribute(n: string): void;
  setAttributeNS(ns: string, n: string, v: string): void;
  appendChild(n: unknown): unknown; insertBefore(n: unknown, ref: unknown): unknown;
  removeChild(n: unknown): unknown; cloneNode(d: boolean): unknown; parentNode: unknown;
  ownerDocument: { createElementNS(ns: string, n: string): unknown; createTextNode(t: string): unknown };
}
const dom = (e: XEl) => e as unknown as DomEl;
const setA = (e: XEl, n: string, v: string) => dom(e).setAttribute(n, v);
const clone = (e: XEl) => dom(e).cloneNode(true) as XEl;
const make = (near: XEl, ns: string, qname: string) => dom(near).ownerDocument.createElementNS(ns, qname) as XEl;
const remove = (e: XEl) => { const p = dom(e).parentNode as DomEl | null; if (p) p.removeChild(e); };
function insertBeforeEl(parent: XEl, child: XEl, ref: XEl | undefined) {
  if (ref) dom(parent).insertBefore(child, ref); else dom(parent).appendChild(child);
}

/** Relative target from one part to another ('ppt/slides/slide2.xml' → '../media/image1.png'). */
function relTo(from: string, to: string): string {
  const a = from.split('/').slice(0, -1), b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';

class Writer {
  dirty = new Set<string>();
  removed = new Set<string>();
  newFiles = new Map<string, string>();
  constructor(public pkg: Pkg) {}

  async doc(part: string): Promise<XDoc> {
    const d = await this.pkg.xml(part);
    if (!d) throw new Error(`Thiếu phần ${part} trong file`);
    return d;
  }

  touch(part: string) { this.dirty.add(part); }

  /** Rels document of a part, created empty when missing. */
  async relsDoc(part: string): Promise<XDoc> {
    const rp = relsPath(part);
    let d = await this.pkg.xml(rp);
    if (!d) {
      this.pkg.zip.file(rp, `${DECL}<Relationships xmlns="${REL_NS}"/>`);
      this.pkg.invalidate(rp);
      d = (await this.pkg.xml(rp))!;
    }
    return d;
  }

  async addRel(part: string, type: string, target: string): Promise<string> {
    const d = await this.relsDoc(part);
    const r = root(d);
    const ids = new Set(findChildren(r, 'Relationship').map((x) => at(x, 'Id')));
    let n = 1;
    while (ids.has(`rId${n}`)) n++;
    const el = make(r, REL_NS, 'Relationship');
    setA(el, 'Id', `rId${n}`); setA(el, 'Type', type); setA(el, 'Target', relTo(part, target));
    dom(r).appendChild(el);
    this.touch(relsPath(part));
    this.pkg.invalidateRels(part);
    return `rId${n}`;
  }

  async removeRel(part: string, id: string) {
    const d = await this.relsDoc(part);
    for (const x of findChildren(root(d), 'Relationship')) if (at(x, 'Id') === id) remove(x);
    this.touch(relsPath(part));
    this.pkg.invalidateRels(part);
  }

  /** Free part name: base 'ppt/slides/slide', ext '.xml' → 'ppt/slides/slide7.xml'. */
  freeName(base: string, ext: string): string {
    const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)${ext.replace('.', '\\.')}$`);
    let max = 0;
    this.pkg.zip.forEach((p) => { const m = re.exec(p); if (m) max = Math.max(max, Number(m[1])); });
    for (const p of this.newFiles.keys()) { const m = re.exec(p); if (m) max = Math.max(max, Number(m[1])); }
    return `${base}${max + 1}${ext}`;
  }

  /** Write a brand-new part (string XML) and make it readable through pkg. */
  addPart(part: string, xml: string) {
    this.newFiles.set(part, xml);
    this.pkg.zip.file(part, xml);
    this.pkg.invalidate(part);
  }

  removePart(part: string) {
    this.removed.add(part);
    this.pkg.zip.remove(part);
    this.pkg.zip.remove(relsPath(part));
    this.dirty.delete(part); this.dirty.delete(relsPath(part));
  }

  async contentType(part: string, type: string | null) {
    const d = await this.doc('[Content_Types].xml');
    const r = root(d);
    for (const o of findChildren(r, 'Override')) if (at(o, 'PartName') === `/${part}`) remove(o);
    if (type) {
      const o = make(r, 'http://schemas.openxmlformats.org/package/2006/content-types', 'Override');
      setA(o, 'PartName', `/${part}`); setA(o, 'ContentType', type);
      dom(r).appendChild(o);
    }
    this.touch('[Content_Types].xml');
  }

  async contentTypeOf(part: string): Promise<string | undefined> {
    const r = root(await this.doc('[Content_Types].xml'));
    const o = findChildren(r, 'Override').find((x) => at(x, 'PartName') === `/${part}`);
    if (o) return at(o, 'ContentType') ?? undefined;
    const ext = part.split('.').pop();
    return at(findChildren(r, 'Default').find((x) => at(x, 'Extension')?.toLowerCase() === ext), 'ContentType') ?? undefined;
  }

  async finish(): Promise<Buffer> {
    const ser = new XMLSerializer();
    for (const part of this.dirty) {
      if (this.removed.has(part)) continue;
      const d = await this.pkg.xml(part);
      if (!d) continue;
      let xml = ser.serializeToString(d as unknown as Parameters<XMLSerializer["serializeToString"]>[0]);
      if (!xml.startsWith('<?xml')) xml = DECL + xml;
      this.pkg.zip.file(part, xml);
    }
    const buf = await this.pkg.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    return Buffer.from(buf);
  }
}

// ── text editing inside a shape ─────────────────────────────────────────────

/** Shape (sp) with this cNvPr id anywhere in the slide tree (groups included). */
function findShape(doc: XDoc, key: string): XEl | undefined {
  const tree = kid(root(doc), 'cSld', 'spTree');
  let hit: XEl | undefined;
  if (tree) walk(tree, (e) => {
    if (hit) return false;
    if (local(e) === 'cNvPr' && at(e, 'id') === key) {
      const nv = (e as unknown as { parentNode: XEl }).parentNode;
      hit = (nv as unknown as { parentNode: XEl }).parentNode;
      return false;
    }
    return undefined;
  });
  return hit;
}

const pText = (p: XEl) => elementChildren(p).map((r) => {
  const n = local(r);
  if (n === 'br') return '\v';
  if (n === 'r' || n === 'fld') { const t = kid(r, 't'); return t ? ((t as unknown as { textContent: string }).textContent ?? '').replace(/\r?\n/g, ' ') : ''; }
  return '';
}).join('');

/** Text body of a shape, created after spPr / style when missing. */
function ensureTxBody(sp: XEl): XEl {
  let tx = findChild(sp, 'txBody');
  if (tx) return tx;
  tx = make(sp, P_NS, 'p:txBody');
  dom(tx).appendChild(make(sp, A_NS, 'a:bodyPr'));
  dom(tx).appendChild(make(sp, A_NS, 'a:lstStyle'));
  insertBeforeEl(sp, tx, findChild(sp, 'extLst'));
  return tx;
}

function buildPara(near: XEl, text: string, tmpl: XEl | undefined): XEl {
  const p = make(near, A_NS, 'a:p');
  const pPr = tmpl ? kid(tmpl, 'pPr') : undefined;
  if (pPr) dom(p).appendChild(clone(pPr));
  const firstRun = tmpl ? elementChildren(tmpl).find((e) => local(e) === 'r') : undefined;
  const rPrSrc = kid(firstRun, 'rPr') ?? (tmpl ? kid(tmpl, 'endParaRPr') : undefined);
  const rPr = () => {
    if (!rPrSrc) { const e = make(near, A_NS, 'a:rPr'); setA(e, 'lang', 'en-US'); return e; }
    const e = make(near, A_NS, 'a:rPr');
    const src = clone(rPrSrc);
    // endParaRPr → rPr: same attributes + children.
    const attrs = (src as unknown as { attributes: { length: number; item(i: number): { name: string; value: string } } }).attributes;
    for (let i = 0; i < attrs.length; i++) { const a = attrs.item(i); if (!a.name.startsWith('xmlns')) setA(e, a.name, a.value); }
    for (const c of elementChildren(src)) dom(e).appendChild(c);
    return e;
  };
  const pieces = text.split('\v');
  pieces.forEach((piece, i) => {
    if (i > 0) { const br = make(near, A_NS, 'a:br'); dom(br).appendChild(rPr()); dom(p).appendChild(br); }
    if (piece) {
      const r = make(near, A_NS, 'a:r');
      dom(r).appendChild(rPr());
      const t = make(near, A_NS, 'a:t');
      dom(t).appendChild(dom(near).ownerDocument.createTextNode(piece));
      dom(r).appendChild(t);
      dom(p).appendChild(r);
    }
  });
  const end = tmpl ? kid(tmpl, 'endParaRPr') : undefined;
  const endEl = make(near, A_NS, 'a:endParaRPr');
  const endSrc = end ?? rPrSrc;
  if (endSrc) {
    const attrs = (endSrc as unknown as { attributes: { length: number; item(i: number): { name: string; value: string } } }).attributes;
    for (let i = 0; i < attrs.length; i++) { const a = attrs.item(i); if (!a.name.startsWith('xmlns')) setA(endEl, a.name, a.value); }
    for (const c of elementChildren(endSrc)) dom(endEl).appendChild(clone(c));
  } else setA(endEl, 'lang', 'en-US');
  dom(p).appendChild(endEl);
  return p;
}

/** Replace the paragraphs of a text body; unchanged paragraphs keep their exact XML. */
function setParas(tx: XEl, texts: string[]) {
  const old = findChildren(tx, 'p');
  const lines = texts.length ? texts : [''];
  const built = lines.map((t, i) => {
    const o = old[i];
    if (o && pText(o) === t) return o;
    return buildPara(tx, t, o ?? old[old.length - 1]);
  });
  for (const o of old) if (!built.includes(o)) remove(o);
  const anchor = findChild(tx, 'extLst');
  for (const p of built) { remove(p); insertBeforeEl(tx, p, anchor); }
}

const RPR_ORDER = ['ln', 'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'effectLst', 'effectDag',
  'highlight', 'uLnTx', 'uLn', 'uFillTx', 'uFill', 'latin', 'ea', 'cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst'];
function insertRPrChild(rPr: XEl, child: XEl) {
  const rank = RPR_ORDER.indexOf(local(child));
  const after = elementChildren(rPr).find((c) => RPR_ORDER.indexOf(local(c)) > rank);
  insertBeforeEl(rPr, child, after);
}

function applyFmt(sp: XEl, f: FmtPatch) {
  const tx = findChild(sp, 'txBody');
  if (!tx) return;
  for (const p of findChildren(tx, 'p')) {
    if (f.align) {
      let pPr = kid(p, 'pPr');
      if (!pPr) { pPr = make(p, A_NS, 'a:pPr'); insertBeforeEl(p, pPr, elementChildren(p)[0]); }
      setA(pPr, 'algn', f.align);
    }
    const bags: XEl[] = [];
    for (const r of elementChildren(p)) {
      const n = local(r);
      if (n === 'r' || n === 'br' || n === 'fld') {
        let rPr = kid(r, 'rPr');
        if (!rPr) { rPr = make(p, A_NS, 'a:rPr'); setA(rPr, 'lang', 'en-US'); insertBeforeEl(r, rPr, elementChildren(r)[0]); }
        bags.push(rPr);
      } else if (n === 'endParaRPr') bags.push(r);
    }
    if (!kid(p, 'endParaRPr') && (f.sz || f.font)) {
      const e = make(p, A_NS, 'a:endParaRPr'); setA(e, 'lang', 'en-US');
      dom(p).appendChild(e); bags.push(e);
    }
    for (const rPr of bags) {
      if (f.b !== undefined) setA(rPr, 'b', f.b ? '1' : '0');
      if (f.i !== undefined) setA(rPr, 'i', f.i ? '1' : '0');
      if (f.u !== undefined) setA(rPr, 'u', f.u ? 'sng' : 'none');
      if (f.sz) setA(rPr, 'sz', String(Math.round(f.sz * 100)));
      if (f.color) {
        for (const c of elementChildren(rPr)) if (['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'].includes(local(c))) remove(c);
        const sf = make(rPr, A_NS, 'a:solidFill');
        const clr = make(rPr, A_NS, 'a:srgbClr');
        setA(clr, 'val', f.color.replace('#', '').toUpperCase());
        dom(sf).appendChild(clr);
        insertRPrChild(rPr, sf);
      }
      if (f.font) {
        let latin = kid(rPr, 'latin');
        if (!latin) { latin = make(rPr, A_NS, 'a:latin'); insertRPrChild(rPr, latin); }
        setA(latin, 'typeface', f.font);
      }
    }
  }
  // Explicit sizes would be shrunk again by a stored autofit scale: drop it, PowerPoint recomputes.
  if (f.sz) {
    const na = kid(tx, 'bodyPr', 'normAutofit');
    if (na) (na as unknown as DomEl).removeAttribute('fontScale');
  }
}

// ── sanitising client input ─────────────────────────────────────────────────

const HEX = /^#[0-9a-f]{6}$/i;
const cleanText = (s: unknown) => String(s ?? '').replace(/[\u0000-\u0008\u000c\u000e-\u001f]/g, '').slice(0, 20000);

function sanitize(raw: unknown): SlidePatch[] {
  if (!Array.isArray(raw)) throw new Error('Thiếu danh sách slide.');
  if (raw.length === 0) throw new Error('Bản trình chiếu phải còn ít nhất 1 slide.');
  if (raw.length > MAX_SLIDES) throw new Error(`Tối đa ${MAX_SLIDES} slide.`);
  const seen = new Set<string>();
  return raw.map((s0) => {
    const s = (s0 ?? {}) as Record<string, unknown>;
    const id = String(s.id ?? '');
    if (!id || seen.has(id)) throw new Error('Danh sách slide không hợp lệ (id trùng hoặc rỗng).');
    seen.add(id);
    const out: SlidePatch = { id };
    const from = s.from as Record<string, unknown> | undefined;
    if (from && typeof from.dup === 'string') out.from = { dup: from.dup };
    else if (from && typeof from.layout === 'string') out.from = { layout: from.layout };
    if (s.text && typeof s.text === 'object') {
      out.text = {};
      for (const [k, v] of Object.entries(s.text as Record<string, unknown>)) {
        if (/^\d+$/.test(k) && Array.isArray(v)) out.text[k] = v.slice(0, 2000).map(cleanText);
      }
    }
    if (s.fmt && typeof s.fmt === 'object') {
      out.fmt = {};
      for (const [k, v0] of Object.entries(s.fmt as Record<string, unknown>)) {
        if (!/^\d+$/.test(k) || !v0 || typeof v0 !== 'object') continue;
        const v = v0 as Record<string, unknown>;
        const f: FmtPatch = {};
        for (const b of ['b', 'i', 'u'] as const) if (typeof v[b] === 'boolean') f[b] = v[b] as boolean;
        if (typeof v.sz === 'number' && v.sz >= 1 && v.sz <= 400) f.sz = v.sz;
        if (typeof v.color === 'string' && HEX.test(v.color)) f.color = v.color;
        if (typeof v.font === 'string' && /^[\w \-.]{1,64}$/u.test(v.font)) f.font = v.font;
        if (typeof v.align === 'string' && ['l', 'ctr', 'r', 'just'].includes(v.align)) f.align = v.align as FmtPatch['align'];
        out.fmt[k] = f;
      }
    }
    if (typeof s.notes === 'string') out.notes = cleanText(s.notes);
    if (typeof s.hidden === 'boolean') out.hidden = s.hidden;
    return out;
  });
}

// ── save ────────────────────────────────────────────────────────────────────

/** Part types a duplicated slide must own a copy of (sharing them makes PowerPoint repair the file). */
const OWNED_REL = /\/(chart|diagramData|diagramLayout|diagramQuickStyle|diagramColors|diagramDrawing|oleObject|package|tags|comments)$/;

export async function savePptx(input: { path: unknown; mtimeMs: unknown; slides: unknown }): Promise<PptxSaveResult> {
  writeGate();
  const t = await resolve(input.path);
  assertNotStale(t, input.mtimeMs);
  const patches = sanitize(input.slides);

  const pkg = new Pkg(await loadZip(await fs.readFile(t.abs)));
  const w = new Writer(pkg);
  const current = await slideList(pkg);
  const byPart = new Map(current.map((s) => [s.part, s]));
  const tally = { edited: 0, added: 0, deleted: 0, notes: 0 };

  // 1. Create parts for new slides.
  const partOf = new Map<string, string>(); // patch id → slide part
  for (const p of patches) {
    if (byPart.has(p.id)) { partOf.set(p.id, p.id); continue; }
    if (!p.from) throw new Error(`Slide không tồn tại trong file: ${p.id} — bấm "Tải lại".`);
    const part = w.freeName('ppt/slides/slide', '.xml');
    if ('dup' in p.from) {
      const src = p.from.dup;
      if (!byPart.has(src)) throw new Error('Slide gốc để nhân bản không còn trong file — bấm "Tải lại".');
      await duplicateSlide(w, src, part);
      if (p.notes === undefined) {
        const srcNotes = await pkg.relOfType(src, REL.notes);
        if (srcNotes) p.notes = await notesPlain(pkg, srcNotes);
      }
    } else {
      const layoutPart = p.from.layout;
      const ldoc = pkg.has(layoutPart) ? await pkg.xml(layoutPart) : undefined;
      if (!ldoc || !/^ppt\/slideLayouts\//.test(layoutPart)) throw new Error('Layout không có trong file.');
      const phs = layoutSlidePhs(ldoc).map((ph) => {
        const phEl = kid(elementChildren(ph.el).find((c) => /^nv/.test(local(c))), 'nvPr', 'ph');
        return { type: at(phEl, 'type'), idx: at(phEl, 'idx'), name: at(kid(elementChildren(ph.el)[0], 'cNvPr'), 'name')?.replace(/\s*\d+$/, '') || 'Placeholder' };
      });
      w.addPart(part, slideXml(phs));
      w.addPart(relsPath(part), slideRels(relTo(part, layoutPart)));
    }
    await w.contentType(part, CT.slide);
    partOf.set(p.id, part);
    tally.added++;
  }

  // 2. Delete slides that are gone.
  const keep = new Set(partOf.values());
  for (const s of current) {
    if (keep.has(s.part)) continue;
    const notes = await pkg.relOfType(s.part, REL.notes);
    if (notes) { w.removePart(notes); await w.contentType(notes, null); }
    w.removePart(s.part);
    await w.contentType(s.part, null);
    await w.removeRel('ppt/presentation.xml', s.rid);
    tally.deleted++;
  }

  // 3. Rebuild p:sldIdLst in the new order.
  const pres = await w.doc('ppt/presentation.xml');
  const lst = kid(root(pres), 'sldIdLst')!;
  const oldEls = new Map<string, XEl>();
  for (const e of findChildren(lst, 'sldId')) {
    const rid = (e as unknown as { getAttributeNS(ns: string, n: string): string | null }).getAttributeNS(R_NS, 'id') ?? at(e, 'r:id') ?? '';
    const s = current.find((x) => x.rid === rid);
    if (s) oldEls.set(s.part, e);
    remove(e);
  }
  let nextId = Math.max(255, ...current.map((s) => s.sldId)) + 1;
  for (const p of patches) {
    const part = partOf.get(p.id)!;
    let el = oldEls.get(part);
    if (!el) {
      const rid = await w.addRel('ppt/presentation.xml', REL.slide, part);
      el = make(lst, P_NS, 'p:sldId');
      setA(el, 'id', String(nextId++));
      dom(el).setAttributeNS(R_NS, 'r:id', rid);
    }
    dom(lst).appendChild(el);
  }
  w.touch('ppt/presentation.xml');

  // 4. Text, formatting, notes.
  for (const p of patches) {
    const part = partOf.get(p.id)!;
    if ((p.text && Object.keys(p.text).length) || (p.fmt && Object.keys(p.fmt).length)) {
      const doc = await w.doc(part);
      for (const [key, texts] of Object.entries(p.text ?? {})) {
        const sp = findShape(doc, key);
        if (!sp || local(sp) !== 'sp') continue;
        if (findChild(sp, 'txBody') && findDeepFld(sp)) continue; // locked: fields
        setParas(ensureTxBody(sp), texts);
      }
      for (const [key, f] of Object.entries(p.fmt ?? {})) {
        const sp = findShape(doc, key);
        if (sp && local(sp) === 'sp') applyFmt(sp, f);
      }
      w.touch(part);
      tally.edited++;
    }
    if (p.notes !== undefined) {
      if (await writeNotes(w, part, p.notes)) tally.notes++;
    }
    if (p.hidden !== undefined) {
      const r = root(await w.doc(part));
      if (p.hidden) setA(r, 'show', '0'); else dom(r).removeAttribute('show');
      w.touch(part);
    }
  }

  await atomicWrite(t.abs, await w.finish());
  // eslint-disable-next-line no-console
  console.log(`PPTX_AUDIT operation=SAVE path=${t.abs} slides=${patches.length} edited=${tally.edited} added=${tally.added} deleted=${tally.deleted} notes=${tally.notes} ts=${new Date().toISOString()}`);
  return { doc: await openPptx(t.abs) };
}

function findDeepFld(sp: XEl): boolean {
  let hit = false;
  walk(sp, (e) => { if (hit) return false; if (local(e) === 'fld') { hit = true; return false; } return undefined; });
  return hit;
}

async function notesPlain(pkg: Pkg, notesPart: string): Promise<string> {
  const d = await pkg.xml(notesPart);
  const body = d ? notesBody(d) : undefined;
  return body ? findChildren(kid(body, 'txBody') ?? body, 'p').map((p) => pText(p).replace(/\v/g, '\n')).join('\n') : '';
}

/** Copy a slide part + its relationships. Notes are NOT shared (written separately). */
async function duplicateSlide(w: Writer, src: string, dst: string) {
  const pkg = w.pkg;
  const xml = await pkg.zip.file(src)!.async('string');
  w.addPart(dst, xml);
  const relsXml = pkg.zip.file(relsPath(src)) ? await pkg.zip.file(relsPath(src))!.async('string') : `${DECL}<Relationships xmlns="${REL_NS}"/>`;
  w.addPart(relsPath(dst), relsXml);
  const rdoc = await w.relsDoc(dst);
  for (const r of findChildren(root(rdoc), 'Relationship')) {
    const type = at(r, 'Type') ?? '';
    const external = at(r, 'TargetMode') === 'External';
    if (external) continue;
    if (type === REL.notes) { remove(r); continue; }
    const target = resolveFrom(src, at(r, 'Target') ?? '');
    if (OWNED_REL.test(type) && pkg.has(target)) {
      const m = /^(.*?)(\d*)(\.[^./]+)$/.exec(target)!;
      const copy = w.freeName(m[1], m[3]);
      w.addPart(copy, await pkg.zip.file(target)!.async('string'));
      const tRels = relsPath(target);
      if (pkg.zip.file(tRels)) w.addPart(relsPath(copy), await pkg.zip.file(tRels)!.async('string'));
      const ct = await w.contentTypeOf(target);
      if (ct) await w.contentType(copy, ct);
      setA(r, 'Target', relTo(dst, copy));
    }
  }
  w.touch(relsPath(dst));
  pkg.invalidateRels(dst);
}

function resolveFrom(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const stack = fromPart.split('/').slice(0, -1);
  for (const seg of target.split('/')) { if (seg === '..') stack.pop(); else if (seg && seg !== '.') stack.push(seg); }
  return stack.join('/');
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Set speaker notes; creates the notes page when the slide has none. */
async function writeNotes(w: Writer, slidePart: string, text: string): Promise<boolean> {
  const pkg = w.pkg;
  const lines = text.split('\n');
  const existing = await pkg.relOfType(slidePart, REL.notes);
  if (existing && pkg.has(existing)) {
    const d = await w.doc(existing);
    const body = notesBody(d);
    if (!body) return false;
    setParas(ensureTxBody(body), lines);
    w.touch(existing);
    return true;
  }
  if (!text.trim()) return false;
  const master = await pkg.relOfType('ppt/presentation.xml', REL.notesMaster);
  if (!master) throw new Error('File này không có notes master — chưa thêm được ghi chú cho slide chưa có ghi chú.');
  const part = w.freeName('ppt/notesSlides/notesSlide', '.xml');
  w.addPart(part, notesXml(lines.map((l) => (l ? `<a:p><a:r><a:rPr lang="en-US"/><a:t>${xmlEsc(l)}</a:t></a:r></a:p>` : '<a:p><a:endParaRPr lang="en-US"/></a:p>')).join('')));
  w.addPart(relsPath(part), notesRels(relTo(part, slidePart), relTo(part, master)));
  await w.contentType(part, CT.notes);
  await w.addRel(slidePart, REL.notes, part);
  return true;
}
