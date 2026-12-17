// Server-only: .pptx → wire model (lib/pptx.ts).
//
// A .pptx is a zip. ppt/presentation.xml lists the slides (p:sldIdLst → r:id →
// ppt/_rels/presentation.xml.rels). Each slide points at a slide LAYOUT, each
// layout at a slide MASTER, the master at a THEME. A shape on a slide only
// stores what differs from its placeholder on the layout / master, so to draw
// it we resolve, in order of increasing priority:
//
//   theme (colours, fonts) → master txStyles → master placeholder → layout
//   placeholder → the slide shape → the paragraph → the run
//
// We resolve just what we draw: position, fill / outline, text size, bold /
// italic / underline, colour, font, alignment, bullets, vertical anchor,
// insets, autofit scale, background, pictures. Anything we cannot rebuild when
// saving (fields like slide numbers, equations) makes the shape read-only.

import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import type { LayoutView, ParaView, RunView, ShapeView, SlideView } from './pptx';
import {
  type XDoc, type XEl,
  elementChildren, findChild, findChildren, local, textOf, walk,
} from './wordXml';

export const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
export const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const REL = {
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  layout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  master: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  notes: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
  notesMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
};

// ── XML helpers (DrawingML attributes have no namespace) ────────────────────

interface ElAttrs { getAttribute(n: string): string | null; getAttributeNS(ns: string | null, n: string): string | null }
export const at = (el: XEl | undefined, name: string): string | null =>
  el ? (el as unknown as ElAttrs).getAttribute(name) : null;
export const rAt = (el: XEl | undefined, name: string): string | null =>
  el ? ((el as unknown as ElAttrs).getAttributeNS(R_NS, name) ?? (el as unknown as ElAttrs).getAttribute(`r:${name}`)) : null;
const num = (el: XEl | undefined, name: string): number | undefined => {
  const v = at(el, name);
  if (v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const kid = (el: XEl | undefined, ...path: string[]): XEl | undefined => {
  let cur = el;
  for (const p of path) { if (!cur) return undefined; cur = findChild(cur, p); }
  return cur;
};
const boolAt = (el: XEl | undefined, name: string): boolean | undefined => {
  const v = at(el, name);
  if (v === null) return undefined;
  return v === '1' || v === 'true';
};

export function parseXml(xml: string, what: string): XDoc {
  try {
    return new DOMParser().parseFromString(xml, 'text/xml');
  } catch (e) {
    throw new Error(`Không parse được ${what}: ${(e as Error).message}`);
  }
}

// ── Package: parts + relationships ──────────────────────────────────────────

export interface Rel { id: string; type: string; target: string; external: boolean }

/** 'ppt/slides/slide1.xml' → 'ppt/slides/_rels/slide1.xml.rels' */
export const relsPath = (part: string): string => {
  const i = part.lastIndexOf('/');
  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`;
};

/** Resolve a relationship target relative to the part that owns it. */
export function resolveTarget(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const stack = fromPart.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') stack.pop();
    else if (seg && seg !== '.') stack.push(seg);
  }
  return stack.join('/');
}

export class Pkg {
  private xmlCache = new Map<string, XDoc | null>();
  private relCache = new Map<string, Rel[]>();
  constructor(public zip: JSZip) {}

  has(part: string): boolean { return !!this.zip.file(part); }

  async xml(part: string): Promise<XDoc | undefined> {
    if (this.xmlCache.has(part)) return this.xmlCache.get(part) ?? undefined;
    const f = this.zip.file(part);
    const doc = f ? parseXml(await f.async('string'), part) : null;
    this.xmlCache.set(part, doc);
    return doc ?? undefined;
  }

  async rels(part: string): Promise<Rel[]> {
    const hit = this.relCache.get(part);
    if (hit) return hit;
    const doc = await this.xml(relsPath(part));
    const out: Rel[] = [];
    if (doc?.documentElement) {
      for (const r of findChildren(doc.documentElement as unknown as XEl, 'Relationship')) {
        const external = at(r, 'TargetMode') === 'External';
        const target = at(r, 'Target') ?? '';
        out.push({ id: at(r, 'Id') ?? '', type: at(r, 'Type') ?? '', target: external ? target : resolveTarget(part, target), external });
      }
    }
    this.relCache.set(part, out);
    return out;
  }

  async relOfType(part: string, type: string): Promise<string | undefined> {
    return (await this.rels(part)).find((r) => r.type === type && !r.external)?.target;
  }

  async relTarget(part: string, id: string): Promise<string | undefined> {
    const r = (await this.rels(part)).find((x) => x.id === id);
    return r && !r.external ? r.target : undefined;
  }

  /** Forget a part after it was rewritten (writer side). */
  invalidate(part: string): void { this.xmlCache.delete(part); this.relCache.delete(part); }

  /** Forget the parsed relationship list only (its rels DOM was edited in place). */
  invalidateRels(part: string): void { this.relCache.delete(part); }
}

export const root = (doc: XDoc): XEl => doc.documentElement as unknown as XEl;

/** Slides in presentation order: sldId id + r:id + part name. */
export async function slideList(pkg: Pkg): Promise<{ sldId: number; rid: string; part: string }[]> {
  const pres = await pkg.xml('ppt/presentation.xml');
  if (!pres) throw new Error('Không phải file PowerPoint: thiếu ppt/presentation.xml');
  const lst = kid(root(pres), 'sldIdLst');
  const out: { sldId: number; rid: string; part: string }[] = [];
  for (const s of lst ? findChildren(lst, 'sldId') : []) {
    const rid = rAt(s, 'id') ?? '';
    const part = await pkg.relTarget('ppt/presentation.xml', rid);
    if (part && pkg.has(part)) out.push({ sldId: num(s, 'id') ?? 0, rid, part });
  }
  return out;
}

// ── Theme + colour ──────────────────────────────────────────────────────────

interface Theme { colors: Record<string, string>; major: string; minor: string; bgFills: XEl[] }

async function readTheme(pkg: Pkg, part: string | undefined): Promise<Theme> {
  const t: Theme = { colors: {}, major: 'Calibri Light', minor: 'Calibri', bgFills: [] };
  const doc = part ? await pkg.xml(part) : undefined;
  if (!doc) return t;
  const els = kid(root(doc), 'themeElements');
  const cs = kid(els, 'clrScheme');
  for (const c of cs ? elementChildren(cs) : []) {
    const v = elementChildren(c)[0];
    if (!v) continue;
    const hex = local(v) === 'srgbClr' ? at(v, 'val') : local(v) === 'sysClr' ? at(v, 'lastClr') : null;
    if (hex) t.colors[local(c)] = `#${hex.toLowerCase()}`;
  }
  const fs = kid(els, 'fontScheme');
  t.major = at(kid(fs, 'majorFont', 'latin'), 'typeface') || t.major;
  t.minor = at(kid(fs, 'minorFont', 'latin'), 'typeface') || t.minor;
  const bgList = kid(els, 'fmtScheme', 'bgFillStyleLst');
  t.bgFills = bgList ? elementChildren(bgList) : [];
  return t;
}

const PRESET: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00',
  gray: '#808080', grey: '#808080', orange: '#ffa500', darkBlue: '#00008b', darkGray: '#a9a9a9', lightGray: '#d3d3d3',
};

const clamp = (n: number) => Math.min(255, Math.max(0, Math.round(n)));
const hexToRgb = (h: string): [number, number, number] => {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const rgbToHex = (r: number, g: number, b: number) => `#${[r, g, b].map((c) => clamp(c).toString(16).padStart(2, '0')).join('')}`;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

/** Apply DrawingML colour modifiers (lumMod / lumOff / tint / shade) — enough for theme tints. */
function applyMods(hex: string, colorEl: XEl): string {
  let [r, g, b] = hexToRgb(hex);
  for (const m of elementChildren(colorEl)) {
    const v = (num(m, 'val') ?? 100000) / 100000;
    switch (local(m)) {
      case 'lumMod': case 'lumOff': {
        const [h, s, l] = rgbToHsl(r, g, b);
        const nl = local(m) === 'lumMod' ? l * v : l + v;
        [r, g, b] = hslToRgb(h, s, Math.min(1, Math.max(0, nl)));
        break;
      }
      case 'tint': r = r + (255 - r) * (1 - v); g = g + (255 - g) * (1 - v); b = b + (255 - b) * (1 - v); break;
      case 'shade': r *= v; g *= v; b *= v; break;
      default: break;
    }
  }
  return rgbToHex(r, g, b);
}

/** Colour context: theme + master colour map (bg1 → lt1…) + placeholder colour of a style reference. */
export interface ColorCtx { theme: Theme; map: Record<string, string>; ph?: string }

/** Resolve the first colour child (srgbClr, schemeClr…) of `container`. */
export function colorOf(container: XEl | undefined, ctx: ColorCtx): string | undefined {
  if (!container) return undefined;
  const c = elementChildren(container).find((e) => /Clr$/.test(local(e)));
  if (!c) return undefined;
  let hex: string | undefined;
  switch (local(c)) {
    case 'srgbClr': hex = at(c, 'val') ? `#${at(c, 'val')!.toLowerCase()}` : undefined; break;
    case 'sysClr': hex = at(c, 'lastClr') ? `#${at(c, 'lastClr')!.toLowerCase()}` : (at(c, 'val') === 'window' ? '#ffffff' : '#000000'); break;
    case 'prstClr': hex = PRESET[at(c, 'val') ?? ''] ?? '#000000'; break;
    case 'scrgbClr': hex = rgbToHex(((num(c, 'r') ?? 0) / 100000) * 255, ((num(c, 'g') ?? 0) / 100000) * 255, ((num(c, 'b') ?? 0) / 100000) * 255); break;
    case 'schemeClr': {
      const v = at(c, 'val') ?? '';
      if (v === 'phClr') hex = ctx.ph;
      else hex = ctx.theme.colors[ctx.map[v] ?? v] ?? ctx.theme.colors[v];
      break;
    }
    default: break;
  }
  return hex ? applyMods(hex, c) : undefined;
}

/** Fill of a property bag (spPr / bgPr / tcPr): CSS colour, 'none', or undefined (= not set here). */
function fillOf(bag: XEl | undefined, ctx: ColorCtx): string | 'none' | undefined {
  if (!bag) return undefined;
  for (const f of elementChildren(bag)) {
    switch (local(f)) {
      case 'noFill': return 'none';
      case 'solidFill': return colorOf(f, ctx);
      case 'gradFill': {
        const gs = kid(f, 'gsLst');
        return gs ? colorOf(findChildren(gs, 'gs')[0], ctx) : undefined;
      }
      case 'pattFill': return colorOf(kid(f, 'fgClr'), ctx);
      default: break;
    }
  }
  return undefined;
}

// ── Master / layout context ─────────────────────────────────────────────────

/** Text style levels resolved to plain values. Undefined field = not set at this level. */
interface LvlStyle {
  algn?: string; sz?: number; b?: boolean; i?: boolean; u?: boolean; color?: string; font?: string;
  bullet?: string | null; marL?: number; indent?: number;
}
type LstStyle = (LvlStyle | undefined)[]; // index = level 0..8

function readLvl(pPr: XEl | undefined, ctx: ColorCtx, theme: Theme): LvlStyle | undefined {
  if (!pPr) return undefined;
  const s: LvlStyle = {};
  const algn = at(pPr, 'algn'); if (algn) s.algn = algn;
  const marL = num(pPr, 'marL'); if (marL !== undefined) s.marL = marL;
  const ind = num(pPr, 'indent'); if (ind !== undefined) s.indent = ind;
  if (kid(pPr, 'buNone')) s.bullet = null;
  else if (kid(pPr, 'buChar')) s.bullet = at(kid(pPr, 'buChar'), 'char') ?? '•';
  else if (kid(pPr, 'buAutoNum')) s.bullet = '1.';
  Object.assign(s, readRunProps(kid(pPr, 'defRPr'), ctx, theme));
  return s;
}

function readRunProps(rPr: XEl | undefined, ctx: ColorCtx, theme: Theme): LvlStyle {
  const s: LvlStyle = {};
  if (!rPr) return s;
  const sz = num(rPr, 'sz'); if (sz) s.sz = sz / 100;
  const b = boolAt(rPr, 'b'); if (b !== undefined) s.b = b;
  const i = boolAt(rPr, 'i'); if (i !== undefined) s.i = i;
  const u = at(rPr, 'u'); if (u) s.u = u !== 'none';
  const fill = kid(rPr, 'solidFill');
  const c = fill ? colorOf(fill, ctx) : undefined; if (c) s.color = c;
  const tf = at(kid(rPr, 'latin'), 'typeface');
  if (tf) s.font = tf === '+mj-lt' ? theme.major : tf === '+mn-lt' ? theme.minor : tf;
  return s;
}

function readLstStyle(lst: XEl | undefined, ctx: ColorCtx, theme: Theme): LstStyle {
  const out: LstStyle = [];
  if (!lst) return out;
  for (let l = 0; l < 9; l++) out[l] = readLvl(kid(lst, `lvl${l + 1}pPr`), ctx, theme);
  return out;
}

interface PhInfo { type: string; idx?: string; el: XEl }

interface Master {
  part: string; doc: XDoc; theme: Theme; ctx: ColorCtx;
  title: LstStyle; body: LstStyle; other: LstStyle;
  phs: PhInfo[];
}
interface Layout { part: string; doc: XDoc; name: string; master: Master; phs: PhInfo[]; showMasterSp: boolean }

function phOf(sp: XEl): { type: string; idx?: string } | undefined {
  const nv = elementChildren(sp).find((c) => /^nv/.test(local(c)));
  const ph = kid(nv, 'nvPr', 'ph');
  if (!ph) return undefined;
  return { type: at(ph, 'type') ?? 'body', idx: at(ph, 'idx') ?? undefined };
}

function collectPhs(doc: XDoc): PhInfo[] {
  const tree = kid(root(doc), 'cSld', 'spTree');
  const out: PhInfo[] = [];
  for (const c of tree ? elementChildren(tree) : []) {
    const ph = phOf(c);
    if (ph) out.push({ ...ph, el: c });
  }
  return out;
}

const masterType = (t: string) => (t === 'ctrTitle' ? 'title' : t === 'subTitle' || t === 'obj' ? 'body' : t);

/** Find the placeholder a slide / layout shape inherits from. */
function matchPh(list: PhInfo[], ph: { type: string; idx?: string }, master = false): PhInfo | undefined {
  const type = master ? masterType(ph.type) : ph.type;
  if (!master && ph.idx !== undefined) {
    const byIdx = list.find((p) => p.idx === ph.idx);
    if (byIdx) return byIdx;
  }
  return list.find((p) => p.type === type)
    ?? (type === 'obj' || type === 'body' ? list.find((p) => p.type === 'body' || p.type === 'obj') : undefined);
}

export class Context {
  private masters = new Map<string, Master>();
  private layouts = new Map<string, Layout>();
  imagesSkipped = 0;
  private imageBytes = 0;
  private imgCache = new Map<string, string | undefined>();
  constructor(public pkg: Pkg) {}

  async master(part: string): Promise<Master> {
    const hit = this.masters.get(part);
    if (hit) return hit;
    const doc = await this.pkg.xml(part);
    if (!doc) throw new Error(`Thiếu slide master ${part}`);
    const theme = await readTheme(this.pkg, await this.pkg.relOfType(part, REL.theme));
    const map: Record<string, string> = {};
    const cm = kid(root(doc), 'clrMap');
    for (const k of ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']) {
      map[k] = at(cm, k) ?? k;
    }
    const ctx: ColorCtx = { theme, map };
    const tx = kid(root(doc), 'txStyles');
    const m: Master = {
      part, doc, theme, ctx,
      title: readLstStyle(kid(tx, 'titleStyle'), ctx, theme),
      body: readLstStyle(kid(tx, 'bodyStyle'), ctx, theme),
      other: readLstStyle(kid(tx, 'otherStyle'), ctx, theme),
      phs: collectPhs(doc),
    };
    this.masters.set(part, m);
    return m;
  }

  async layout(part: string): Promise<Layout> {
    const hit = this.layouts.get(part);
    if (hit) return hit;
    const doc = await this.pkg.xml(part);
    if (!doc) throw new Error(`Thiếu slide layout ${part}`);
    const mPart = await this.pkg.relOfType(part, REL.master);
    if (!mPart) throw new Error(`Layout ${part} không trỏ tới slide master`);
    const l: Layout = {
      part, doc, master: await this.master(mPart), phs: collectPhs(doc),
      name: at(kid(root(doc), 'cSld'), 'name') ?? part.split('/').pop()!.replace(/\.xml$/, ''),
      showMasterSp: at(root(doc), 'showMasterSp') !== '0',
    };
    this.layouts.set(part, l);
    return l;
  }

  /** Picture part → data: URL. Caps per image and per file so the page stays light. */
  async image(part: string | undefined): Promise<string | undefined> {
    if (!part) return undefined;
    if (this.imgCache.has(part)) return this.imgCache.get(part);
    const f = this.pkg.zip.file(part);
    const ext = part.split('.').pop()!.toLowerCase();
    const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp' } as Record<string, string>)[ext];
    let url: string | undefined;
    if (f && mime) {
      const buf = await f.async('nodebuffer');
      if (buf.length <= MAX_IMAGE_BYTES && this.imageBytes + buf.length <= MAX_TOTAL_IMAGE_BYTES) {
        this.imageBytes += buf.length;
        url = `data:${mime};base64,${buf.toString('base64')}`;
      } else this.imagesSkipped++;
    } else if (f) this.imagesSkipped++; // EMF/WMF/TIFF: trình duyệt không vẽ được
    this.imgCache.set(part, url);
    return url;
  }
}

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 40 * 1024 * 1024;

// ── Shapes ──────────────────────────────────────────────────────────────────

/** Affine map from a group's child coordinate space to slide EMU. */
interface Xf { sx: number; sy: number; dx: number; dy: number }
const ID: Xf = { sx: 1, sy: 1, dx: 0, dy: 0 };

interface Box { x: number; y: number; w: number; h: number; rot?: number; flipH?: boolean; flipV?: boolean }

function readXfrm(x: XEl | undefined): Box | undefined {
  if (!x) return undefined;
  const off = kid(x, 'off'), ext = kid(x, 'ext');
  if (!off || !ext) return undefined;
  return {
    x: num(off, 'x') ?? 0, y: num(off, 'y') ?? 0, w: num(ext, 'cx') ?? 0, h: num(ext, 'cy') ?? 0,
    rot: (num(x, 'rot') ?? 0) / 60000 || undefined, flipH: boolAt(x, 'flipH'), flipV: boolAt(x, 'flipV'),
  };
}
const mapBox = (b: Box, t: Xf): Box => ({ ...b, x: b.x * t.sx + t.dx, y: b.y * t.sy + t.dy, w: b.w * t.sx, h: b.h * t.sy });

/** Where a shape gets things it does not set itself: its layout / master placeholders. */
interface Inherit { layoutPh?: XEl; masterPh?: XEl; kind: 'title' | 'body' | 'other' }

const PROMPTS: Record<string, string> = {
  title: 'Click to add title', ctrTitle: 'Click to add title', subTitle: 'Click to add subtitle',
  body: 'Click to add text', obj: 'Click to add text', pic: 'Click icon to add picture',
  tbl: 'Click to add table', chart: 'Click to add chart', media: 'Click to add media',
};

interface ShapeCtx { ctx: ColorCtx; master: Master; layout?: Layout; inherited: boolean }

/** Shapes of one spTree (slide, layout or master), groups flattened. */
async function readTree(
  tree: XEl, part: string, sc: ShapeCtx, c: Context, xf: Xf, out: ShapeView[], skipPh: boolean,
): Promise<void> {
  for (const el of elementChildren(tree)) {
    const name = local(el);
    if (name === 'sp' || name === 'cxnSp') {
      const ph = name === 'sp' ? phOf(el) : undefined;
      if (ph && skipPh) continue;
      const s = await readSp(el, part, sc, c, xf, ph);
      if (s) out.push(s);
    } else if (name === 'pic') {
      const ph = phOf(el);
      if (ph && skipPh) continue;
      const s = await readPic(el, part, sc, c, xf);
      if (s) out.push(s);
    } else if (name === 'grpSp') {
      const gx = kid(el, 'grpSpPr', 'xfrm');
      const b = readXfrm(gx);
      const chOff = kid(gx, 'chOff'), chExt = kid(gx, 'chExt');
      let inner = xf;
      if (b && chOff && chExt) {
        const cw = num(chExt, 'cx') || b.w || 1, ch = num(chExt, 'cy') || b.h || 1;
        const sx = b.w / cw, sy = b.h / ch;
        const gdx = b.x - (num(chOff, 'x') ?? 0) * sx, gdy = b.y - (num(chOff, 'y') ?? 0) * sy;
        inner = { sx: xf.sx * sx, sy: xf.sy * sy, dx: xf.dx + gdx * xf.sx, dy: xf.dy + gdy * xf.sy };
      }
      await readTree(el, part, sc, c, inner, out, skipPh);
    } else if (name === 'graphicFrame') {
      const s = readFrame(el, sc, xf);
      if (s) out.push(s);
    } else if (name === 'AlternateContent') {
      // mc:AlternateContent: draw the Fallback (plain DrawingML), like older PowerPoint does.
      const fb = findChild(el, 'Fallback');
      if (fb) await readTree(fb, part, sc, c, xf, out, skipPh);
    }
  }
}

function inheritFor(ph: { type: string; idx?: string } | undefined, sc: ShapeCtx): Inherit {
  if (!ph) return { kind: 'other' };
  const kind = ph.type === 'title' || ph.type === 'ctrTitle' ? 'title' : ['body', 'obj', 'subTitle'].includes(ph.type) ? 'body' : 'other';
  const layoutPh = sc.layout ? matchPh(sc.layout.phs, ph)?.el : undefined;
  const lph = layoutPh ? phOf(layoutPh) : undefined;
  const masterPh = matchPh(sc.master.phs, lph ?? ph, true)?.el;
  return { layoutPh, masterPh, kind };
}

/** Shape style (p:style) colours: fillRef / lnRef / fontRef with idx > 0. */
function styleRefs(el: XEl, ctx: ColorCtx): { fill?: string; line?: string; font?: string } {
  const st = findChild(el, 'style');
  if (!st) return {};
  const ref = (n: string) => {
    const r = kid(st, n);
    if (!r || (n !== 'fontRef' && (num(r, 'idx') ?? 0) === 0)) return undefined;
    return colorOf(r, ctx);
  };
  return { fill: ref('fillRef'), line: ref('lnRef'), font: ref('fontRef') };
}

async function readSp(
  el: XEl, part: string, sc: ShapeCtx, c: Context, xf: Xf, ph: { type: string; idx?: string } | undefined,
): Promise<ShapeView | undefined> {
  const inh = inheritFor(ph, sc);
  const spPr = kid(el, 'spPr');
  const box = readXfrm(kid(spPr, 'xfrm'))
    ?? readXfrm(kid(inh.layoutPh, 'spPr', 'xfrm'))
    ?? readXfrm(kid(inh.masterPh, 'spPr', 'xfrm'));
  if (!box) return undefined;
  const b = mapBox(box, xf);
  const refs = styleRefs(el, sc.ctx);
  const geom = at(kid(spPr, 'prstGeom'), 'prst') ?? (kid(spPr, 'custGeom') ? 'cust' : local(el) === 'cxnSp' ? 'line' : 'rect');
  const fill = fillOf(spPr, sc.ctx) ?? fillOf(kid(inh.layoutPh, 'spPr'), sc.ctx) ?? fillOf(kid(inh.masterPh, 'spPr'), sc.ctx) ?? refs.fill;
  const ln = kid(spPr, 'ln');
  const lnFill = ln ? fillOf(ln, sc.ctx) : undefined;
  const lineColor = lnFill === 'none' ? undefined : lnFill ?? refs.line;
  const lineW = Math.max(1, Math.round(((num(ln, 'w') ?? 12700) / 9525) * 10) / 10);
  const id = at(kid(el, 'nvSpPr', 'cNvPr') ?? kid(el, 'nvCxnSpPr', 'cNvPr'), 'id') ?? '';
  const hidden = at(kid(el, 'nvSpPr', 'cNvPr'), 'hidden') === '1';
  if (hidden) return undefined;

  const s: ShapeView = {
    key: sc.inherited ? '' : id, kind: 'text', x: b.x, y: b.y, w: b.w, h: b.h,
    ...(b.rot ? { rot: b.rot } : {}), ...(b.flipH ? { flipH: 1 as const } : {}), ...(b.flipV ? { flipV: 1 as const } : {}),
    geom, ...(fill && fill !== 'none' ? { fill } : {}),
    ...(lineColor ? { line: { color: lineColor, w: lineW } } : {}),
    ...(ph ? { ph: ph.type } : {}),
    ...(sc.inherited ? { inherited: 1 as const } : {}),
  };

  const tx = kid(el, 'txBody');
  if (tx || ph) {
    Object.assign(s, readBodyPr(tx, inh));
    const { paras, lock } = readParas(tx, inh, sc, refs.font);
    s.paras = paras;
    if (ph && PROMPTS[ph.type]) s.prompt = PROMPTS[ph.type];
    if (!sc.inherited) {
      if (lock) s.lockReason = lock; else s.editable = 1;
    }
  }
  void part; void c;
  return s;
}

function readBodyPr(tx: XEl | undefined, inh: Inherit): Partial<ShapeView> {
  const chain = [kid(tx, 'bodyPr'), kid(inh.layoutPh, 'txBody', 'bodyPr'), kid(inh.masterPh, 'txBody', 'bodyPr')];
  const pick = (n: string) => { for (const bp of chain) { const v = at(bp, n); if (v !== null) return v; } return null; };
  const ins = (n: string, d: number) => { const v = pick(n); return v === null ? d : Number(v) || 0; };
  const anchor = pick('anchor');
  const vert = pick('vert');
  return {
    anchor: anchor === 'ctr' ? 'ctr' : anchor === 'b' ? 'b' : 't',
    ins: [ins('lIns', 91440), ins('tIns', 45720), ins('rIns', 91440), ins('bIns', 45720)],
    wrap: pick('wrap') !== 'none',
    ...(vert && vert !== 'horz' ? { vert: 1 as const } : {}),
  };
}

/** Autofit shrink stored by PowerPoint (normAutofit fontScale="62500" = 62.5 %). */
function fontScale(tx: XEl | undefined, inh: Inherit): number {
  for (const bp of [kid(tx, 'bodyPr'), kid(inh.layoutPh, 'txBody', 'bodyPr')]) {
    const na = kid(bp, 'normAutofit');
    if (na) return (num(na, 'fontScale') ?? 100000) / 100000;
  }
  return 1;
}

function readParas(
  tx: XEl | undefined, inh: Inherit, sc: ShapeCtx, fontRefColor: string | undefined,
): { paras: ParaView[]; lock?: string } {
  const m = sc.master;
  const base = inh.kind === 'title' ? m.title : inh.kind === 'body' ? m.body : m.other;
  const levels: LstStyle[] = [
    base,
    readLstStyle(kid(inh.masterPh, 'txBody', 'lstStyle'), sc.ctx, m.theme),
    readLstStyle(kid(inh.layoutPh, 'txBody', 'lstStyle'), sc.ctx, m.theme),
    readLstStyle(kid(tx, 'lstStyle'), sc.ctx, m.theme),
  ];
  const scale = fontScale(tx, inh);
  const defColor = fontRefColor ?? colorOf(parseColor('tx1'), sc.ctx) ?? '#000000';
  const paras: ParaView[] = [];
  let lock: string | undefined;
  const pEls = tx ? findChildren(tx, 'p') : [];
  for (const p of pEls.length ? pEls : []) {
    const pPr = kid(p, 'pPr');
    const lvl = Math.min(8, Math.max(0, num(pPr, 'lvl') ?? 0));
    const eff: LvlStyle = {};
    for (const ls of levels) Object.assign(eff, ls[lvl] ?? {});
    Object.assign(eff, readLvl(pPr, sc.ctx, m.theme) ?? {});
    const runs: RunView[] = [];
    for (const r of elementChildren(p)) {
      const n = local(r);
      if (n === 'r' || n === 'fld') {
        if (n === 'fld') lock ??= 'Có trường tự động (số trang, ngày…) — giữ nguyên, không sửa chữ được';
        const rs = { ...eff, ...readRunProps(kid(r, 'rPr'), sc.ctx, m.theme) };
        // Xuống dòng thô trong <a:t>: PowerPoint vẽ như dấu cách.
        runs.push(runView(textOf(kid(r, 't') ?? r).replace(/\r?\n/g, ' '), rs, scale, defColor, m.theme));
      } else if (n === 'br') {
        const rs = { ...eff, ...readRunProps(kid(r, 'rPr'), sc.ctx, m.theme) };
        runs.push(runView('\v', rs, scale, defColor, m.theme));
      } else if (n !== 'pPr' && n !== 'endParaRPr') {
        lock ??= 'Có nội dung đặc biệt (công thức…) — không sửa chữ được';
      }
    }
    const endRs = { ...eff, ...readRunProps(kid(p, 'endParaRPr'), sc.ctx, m.theme) };
    const algn = eff.algn;
    paras.push({
      align: algn === 'ctr' ? 'ctr' : algn === 'r' ? 'r' : algn === 'just' || algn === 'dist' ? 'just' : 'l',
      lvl,
      ...(eff.bullet ? { bullet: eff.bullet } : {}),
      runs,
      endSz: Math.round((endRs.sz ?? 18) * scale * 10) / 10,
      end: endLook(endRs, defColor, m.theme),
    });
  }
  // Placeholder without a text body yet: one empty paragraph sized like the level-1 style.
  if (!paras.length) {
    const eff: LvlStyle = {};
    for (const ls of levels) Object.assign(eff, ls[0] ?? {});
    paras.push({
      align: eff.algn === 'ctr' ? 'ctr' : eff.algn === 'r' ? 'r' : 'l', lvl: 0, runs: [],
      ...(eff.bullet ? { bullet: eff.bullet } : {}),
      endSz: Math.round((eff.sz ?? 18) * scale * 10) / 10,
      end: endLook(eff, defColor, m.theme),
    });
  }
  return { paras, lock };
}

/** `<a:schemeClr val="tx1"/>` wrapped in a container, for colorOf(). */
function parseColor(scheme: string): XEl {
  const doc = new DOMParser().parseFromString(`<c xmlns:a="${A_NS}"><a:schemeClr val="${scheme}"/></c>`, 'text/xml');
  return root(doc);
}

function endLook(s: LvlStyle, defColor: string, theme: Theme): ParaView['end'] {
  return { color: s.color ?? defColor, font: s.font ?? theme.minor, ...(s.b ? { b: 1 as const } : {}), ...(s.i ? { i: 1 as const } : {}) };
}

function runView(t: string, s: LvlStyle, scale: number, defColor: string, theme: Theme): RunView {
  return {
    t, sz: Math.round((s.sz ?? 18) * scale * 10) / 10,
    ...(s.b ? { b: 1 as const } : {}), ...(s.i ? { i: 1 as const } : {}), ...(s.u ? { u: 1 as const } : {}),
    color: s.color ?? defColor,
    font: s.font ?? theme.minor,
  };
}

async function readPic(el: XEl, part: string, sc: ShapeCtx, c: Context, xf: Xf): Promise<ShapeView | undefined> {
  const ph = phOf(el);
  const inh = inheritFor(ph, sc);
  const box = readXfrm(kid(el, 'spPr', 'xfrm')) ?? readXfrm(kid(inh.layoutPh, 'spPr', 'xfrm'));
  if (!box) return undefined;
  const b = mapBox(box, xf);
  const blip = kid(el, 'blipFill', 'blip');
  const rid = rAt(blip, 'embed');
  const src = rid ? await c.image(await c.pkg.relTarget(part, rid)) : undefined;
  const hasVideo = !!findDeepName(kid(el, 'nvPicPr'), 'videoFile');
  return {
    key: sc.inherited ? '' : at(kid(el, 'nvPicPr', 'cNvPr'), 'id') ?? '',
    kind: 'pic', x: b.x, y: b.y, w: b.w, h: b.h,
    ...(b.rot ? { rot: b.rot } : {}), ...(b.flipH ? { flipH: 1 as const } : {}), ...(b.flipV ? { flipV: 1 as const } : {}),
    ...(src ? { src } : { label: hasVideo ? 'Video' : 'Picture' }),
    ...(sc.inherited ? { inherited: 1 as const } : {}),
  };
}

function findDeepName(el: XEl | undefined, name: string): XEl | undefined {
  if (!el) return undefined;
  let hit: XEl | undefined;
  walk(el, (e) => { if (hit) return false; if (local(e) === name) { hit = e; return false; } return undefined; });
  return hit;
}

function readFrame(el: XEl, sc: ShapeCtx, xf: Xf): ShapeView | undefined {
  const box = readXfrm(kid(el, 'xfrm'));
  if (!box) return undefined;
  const b = mapBox(box, xf);
  const gd = kid(el, 'graphic', 'graphicData');
  const uri = at(gd, 'uri') ?? '';
  const key = sc.inherited ? '' : at(kid(el, 'nvGraphicFramePr', 'cNvPr'), 'id') ?? '';
  const baseShape = { key, x: b.x, y: b.y, w: b.w, h: b.h, ...(sc.inherited ? { inherited: 1 as const } : {}) };
  const tbl = kid(gd, 'tbl');
  if (tbl) {
    const cols = findChildren(kid(tbl, 'tblGrid') ?? tbl, 'gridCol').map((g) => num(g, 'w') ?? 0);
    const rows = findChildren(tbl, 'tr').map((tr) => ({
      h: num(tr, 'h') ?? 0,
      cells: findChildren(tr, 'tc').map((tc, i) => {
        const f = fillOf(kid(tc, 'tcPr'), sc.ctx);
        return {
          text: findChildren(kid(tc, 'txBody') ?? tc, 'p').map((p) => textOf(p)).join('\n'),
          w: cols[i] ?? 0,
          ...(f && f !== 'none' ? { fill: f } : {}),
        };
      }),
    }));
    return { ...baseShape, kind: 'table', table: { rows } };
  }
  const label = /chart/.test(uri) ? 'Chart' : /diagram/.test(uri) ? 'SmartArt' : /ole/.test(uri) ? 'Embedded object' : 'Graphic';
  return { ...baseShape, kind: 'graphic', label };
}

// ── Backgrounds ─────────────────────────────────────────────────────────────

async function readBg(doc: XDoc, part: string, ctx: ColorCtx, c: Context): Promise<SlideView['bg'] | undefined> {
  const bg = kid(root(doc), 'cSld', 'bg');
  if (!bg) return undefined;
  const bgPr = kid(bg, 'bgPr');
  if (bgPr) {
    const blip = kid(bgPr, 'blipFill', 'blip');
    if (blip) {
      const img = await c.image(await c.pkg.relTarget(part, rAt(blip, 'embed') ?? ''));
      if (img) return { img };
    }
    const f = fillOf(bgPr, ctx);
    return f && f !== 'none' ? { color: f } : undefined;
  }
  const ref = kid(bg, 'bgRef');
  if (ref) {
    const color = colorOf(ref, ctx);
    const idx = num(ref, 'idx') ?? 0;
    const style = idx >= 1001 ? ctx.theme.bgFills[idx - 1001] : undefined;
    const sf = style ? fillOf(wrap(style), { ...ctx, ph: color }) : undefined;
    const col = sf && sf !== 'none' ? sf : color;
    return col ? { color: col } : undefined;
  }
  return undefined;
}

/** Put a single fill element in a throwaway parent so fillOf() can read it. */
function wrap(fillEl: XEl): XEl {
  const doc = new DOMParser().parseFromString(`<c xmlns:a="${A_NS}"/>`, 'text/xml');
  const r = root(doc);
  (r as unknown as { appendChild(n: unknown): void }).appendChild((fillEl as unknown as { cloneNode(d: boolean): unknown }).cloneNode(true));
  return r;
}

// ── Notes ───────────────────────────────────────────────────────────────────

export function notesBody(doc: XDoc): XEl | undefined {
  const tree = kid(root(doc), 'cSld', 'spTree');
  return tree ? elementChildren(tree).find((sp) => local(sp) === 'sp' && phOf(sp)?.type === 'body') : undefined;
}

async function readNotes(pkg: Pkg, slidePart: string): Promise<string | null> {
  const np = await pkg.relOfType(slidePart, REL.notes);
  const doc = np ? await pkg.xml(np) : undefined;
  if (!doc) return null;
  const body = notesBody(doc);
  if (!body) return '';
  return findChildren(kid(body, 'txBody') ?? body, 'p')
    .map((p) => elementChildren(p).map((r) => (local(r) === 'br' ? '\n' : local(r) === 'r' || local(r) === 'fld' ? textOf(kid(r, 't') ?? r) : '')).join(''))
    .join('\n');
}

// ── Slides + layouts ────────────────────────────────────────────────────────

/** Layout + master shapes drawn under a slide (logos, bars), honouring showMasterSp. */
async function underlay(layout: Layout, c: Context, slideShowsMaster: boolean): Promise<ShapeView[]> {
  const out: ShapeView[] = [];
  if (!slideShowsMaster) return out;
  if (layout.showMasterSp) {
    const mt = kid(root(layout.master.doc), 'cSld', 'spTree');
    if (mt) await readTree(mt, layout.master.part, { ctx: layout.master.ctx, master: layout.master, inherited: true }, c, ID, out, true);
  }
  const lt = kid(root(layout.doc), 'cSld', 'spTree');
  if (lt) await readTree(lt, layout.part, { ctx: layout.master.ctx, master: layout.master, layout, inherited: true }, c, ID, out, true);
  return out;
}

export async function readSlide(c: Context, part: string): Promise<SlideView> {
  const doc = await c.pkg.xml(part);
  if (!doc) throw new Error(`Thiếu slide ${part}`);
  const lPart = await c.pkg.relOfType(part, REL.layout);
  if (!lPart) throw new Error(`Slide ${part} không có layout`);
  const layout = await c.layout(lPart);
  const ctx = layout.master.ctx;
  const showMaster = at(root(doc), 'showMasterSp') !== '0';
  const shapes = await underlay(layout, c, showMaster);
  const tree = kid(root(doc), 'cSld', 'spTree');
  if (tree) await readTree(tree, part, { ctx, master: layout.master, layout, inherited: false }, c, ID, shapes, false);
  const bg = (await readBg(doc, part, ctx, c)) ?? (await readBg(layout.doc, layout.part, ctx, c)) ?? (await readBg(layout.master.doc, layout.master.part, ctx, c));
  return {
    id: part,
    ...(bg ? { bg } : {}),
    shapes,
    notes: await readNotes(c.pkg, part),
    ...(at(root(doc), 'show') === '0' ? { hidden: 1 as const } : {}),
    layout: lPart,
  };
}

/** Placeholders a NEW slide with this layout gets (PowerPoint leaves out date / footer / slide number). */
export function layoutSlidePhs(layoutDoc: XDoc): PhInfo[] {
  return collectPhs(layoutDoc).filter((p) => !['dt', 'ftr', 'sldNum', 'hdr'].includes(p.type));
}

/** Key (cNvPr id) of the n-th placeholder on a new slide: 2, 3, 4… (1 is the spTree group). */
export const newPhKey = (n: number): string => String(n + 2);

export async function readLayouts(c: Context): Promise<LayoutView[]> {
  const out: LayoutView[] = [];
  const masters = (await c.pkg.rels('ppt/presentation.xml')).filter((r) => r.type === REL.master).map((r) => r.target);
  for (const mPart of masters) {
    for (const r of (await c.pkg.rels(mPart)).filter((x) => x.type === REL.layout)) {
      const layout = await c.layout(r.target);
      const ctx = layout.master.ctx;
      const shapes = await underlay(layout, c, true);
      const sc: ShapeCtx = { ctx, master: layout.master, layout, inherited: false };
      layoutSlidePhs(layout.doc).forEach((p, i) => {
        const inh = inheritFor({ type: p.type, idx: p.idx }, sc);
        const box = readXfrm(kid(p.el, 'spPr', 'xfrm')) ?? readXfrm(kid(inh.masterPh, 'spPr', 'xfrm'));
        if (!box) return;
        const { paras } = readParas(undefined, inh, sc, undefined);
        shapes.push({
          key: newPhKey(i), kind: 'text', x: box.x, y: box.y, w: box.w, h: box.h, geom: 'rect',
          ...readBodyPr(undefined, inh), paras, ph: p.type, prompt: PROMPTS[p.type] ?? 'Click to add text',
          ...(p.type === 'pic' || p.type === 'chart' || p.type === 'tbl' || p.type === 'media' ? { lockReason: 'Chưa chèn được nội dung loại này' } : { editable: 1 as const }),
        });
      });
      const bg = (await readBg(layout.doc, layout.part, ctx, c)) ?? (await readBg(layout.master.doc, layout.master.part, ctx, c));
      out.push({ id: layout.part, name: layout.name, preview: { id: '', ...(bg ? { bg } : {}), shapes, notes: null, layout: layout.part } });
    }
  }
  return out;
}

export async function slideSize(pkg: Pkg): Promise<{ w: number; h: number }> {
  const pres = await pkg.xml('ppt/presentation.xml');
  const sz = pres ? kid(root(pres), 'sldSz') : undefined;
  return { w: num(sz, 'cx') ?? 12192000, h: num(sz, 'cy') ?? 6858000 };
}

export async function hasNotesMaster(pkg: Pkg): Promise<boolean> {
  return !!(await pkg.relOfType('ppt/presentation.xml', REL.notesMaster));
}

export { kid, num, phOf };
