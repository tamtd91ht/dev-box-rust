// Client-side helpers + shared wire types for the PowerPoint editor (Office tab).
// All calls go to the same-origin /api/slides route — the Next server unzips the
// .pptx and edits its XML parts directly. Browser-safe module (no Node imports).
//
// Model: a presentation is an ordered list of SLIDES. A slide is a list of
// SHAPES already flattened to absolute positions (EMU) with everything inherited
// from the slide layout / master / theme resolved on the server — the renderer
// only draws boxes. Text lives in PARAGRAPHS of RUNS.
//
// Saving sends the FINAL slide list (order, which are new / duplicated, which
// shapes' text or formatting changed, notes). The server re-reads the file and
// patches only that — untouched slides, pictures, charts, animations keep their
// exact original XML.

/** English Metric Units: 914400 per inch, 12700 per point, 9525 per CSS px at 96 dpi. */
export const EMU_PER_PX = 9525;

// ── Text ────────────────────────────────────────────────────────────────────

export interface RunView {
  /** Text. '\v' = line break inside the paragraph (<a:br/>). */
  t: string;
  /** Font size in points (resolved through the inheritance chain). */
  sz: number;
  b?: 1; i?: 1; u?: 1; st?: 1;
  /** CSS #rrggbb */
  color?: string;
  font?: string;
}

export interface ParaView {
  align: 'l' | 'ctr' | 'r' | 'just';
  /** Outline level 0..8 (indent). */
  lvl: number;
  /** Bullet character, '1.' style auto-number label, or undefined. Drawn only when the paragraph has text. */
  bullet?: string;
  runs: RunView[];
  /** Size used for an empty paragraph (end-of-paragraph mark). */
  endSz: number;
  /** Look of text typed into this paragraph when it has no run yet (end-of-paragraph properties). */
  end?: { color?: string; font?: string; b?: 1; i?: 1 };
}

// ── Shapes ──────────────────────────────────────────────────────────────────

export type ShapeKind = 'text' | 'pic' | 'table' | 'graphic';

export interface ShapeView {
  /** Stable key inside the slide: the shape's cNvPr id. Empty for layout/master decorations. */
  key: string;
  kind: ShapeKind;
  /** Absolute box in EMU (group transforms already applied). */
  x: number; y: number; w: number; h: number;
  /** Rotation in degrees, clockwise. */
  rot?: number;
  flipH?: 1; flipV?: 1;
  /** Preset geometry name ('rect', 'ellipse', 'roundRect'…). */
  geom?: string;
  /** CSS colour, or undefined = no fill. */
  fill?: string;
  /** Outline colour + width (px at 100 %). */
  line?: { color: string; w: number };
  /** Picture: data: URL (or undefined when the image was too large / unsupported). */
  src?: string;
  /** Text body (text shapes and placeholders). */
  paras?: ParaView[];
  anchor?: 't' | 'ctr' | 'b';
  /** Text insets in EMU: left, top, right, bottom. */
  ins?: [number, number, number, number];
  /** Text wraps inside the box (false = single line overflow). */
  wrap?: boolean;
  vert?: 1;
  /** Placeholder type when it is one ('title', 'body', 'ctrTitle', 'subTitle'…). */
  ph?: string;
  /** Prompt text PowerPoint shows in an empty placeholder ("Click to add title"). */
  prompt?: string;
  /** Shape comes from the layout / master (logo, footer art): drawn, never edited. */
  inherited?: 1;
  /** Text can be edited and formatted. False with a reason when we cannot rebuild it faithfully. */
  editable?: 1;
  lockReason?: string;
  /** Table cells (read-only): rows of cell text. */
  table?: { rows: { h: number; cells: { text: string; fill?: string; w: number }[] }[] };
  /** Name of the graphic we cannot draw (chart, SmartArt, video…). */
  label?: string;
}

export interface SlideView {
  /** Part name of the slide ('ppt/slides/slide3.xml'), or 'new:<n>' for slides added in this session. */
  id: string;
  /** Background: CSS colour, or a data: URL picture. */
  bg?: { color?: string; img?: string };
  shapes: ShapeView[];
  /** Speaker notes (plain text, lines = paragraphs). null = slide has no notes part yet. */
  notes: string | null;
  hidden?: 1;
  /** Layout part this slide uses. */
  layout: string;
}

export interface LayoutView {
  /** Part name ('ppt/slideLayouts/slideLayout2.xml'). */
  id: string;
  name: string;
  /** What a NEW slide with this layout looks like (placeholders empty, prompts set). */
  preview: SlideView;
}

export interface PptxOpenResult {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
  /** Slide size in EMU. */
  w: number; h: number;
  slides: SlideView[];
  layouts: LayoutView[];
  /** The file has a notes master → notes can be added to slides that have none. */
  canAddNotes: boolean;
  /** Some pictures were skipped (too large) to keep the page light. */
  imagesSkipped?: number;
}

// ── Edits ───────────────────────────────────────────────────────────────────

/** Formatting applied to ALL text of a shape (PowerPoint: shape selected, not text). */
export interface FmtPatch {
  b?: boolean; i?: boolean; u?: boolean;
  /** Font size in points. */
  sz?: number;
  /** CSS #rrggbb */
  color?: string;
  font?: string;
  align?: ParaView['align'];
}

/** One slide of the final presentation, in order. */
export interface SlidePatch {
  id: string;
  /** For new slides: copy of a slide that exists IN THE FILE, or a fresh slide from a layout.
   *  (Duplicating an unsaved slide is sent as that slide's own `from` — the client resolves it.) */
  from?: { dup: string } | { layout: string };
  /** Shape key → paragraph texts ('\v' = line break). */
  text?: Record<string, string[]>;
  /** Shape key → formatting for the whole shape. */
  fmt?: Record<string, FmtPatch>;
  /** New speaker notes text. */
  notes?: string;
  /** Hide / unhide in slide show (only sent when changed). */
  hidden?: boolean;
}

export interface PptxSaveBody { slides: SlidePatch[] }

/** Save answers with the file re-opened, so new slides get their real part names. */
export interface PptxSaveResult { doc: PptxOpenResult }

export interface PptxFlags { allowWrite: boolean; maxFileBytes: number }

// ── Client API ──────────────────────────────────────────────────────────────

async function slidesAction<T>(action: string, params: Record<string, unknown>): Promise<T> {
  const r = await fetch('/api/slides', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || (data as { ok?: boolean }).ok === false) {
    const err = new Error((data as { error?: string }).error || `HTTP ${r.status}`);
    (err as Error & { status?: number }).status = r.status;
    throw err;
  }
  return (data as { result: T }).result;
}

export const fetchSlidesFlags = () => slidesAction<PptxFlags>('flags', {});
export const openPptx = (path: string) => slidesAction<PptxOpenResult>('open', { path });
export const statPptx = (path: string) => slidesAction<{ mtimeMs: number; sizeBytes: number }>('stat', { path });
export const openPptxExternal = (path: string) => slidesAction<{ path: string }>('openExternal', { path });
export const createPptx = (dir: string, name: string) => slidesAction<PptxOpenResult>('create', { dir, name });
export const savePptx = (path: string, mtimeMs: number, body: PptxSaveBody) =>
  slidesAction<PptxSaveResult>('save', { path, mtimeMs, ...body });

/** Plain text of a paragraph list (for change detection / notes). */
export const parasText = (paras: ParaView[] | undefined): string[] =>
  (paras ?? []).map((p) => p.runs.map((r) => r.t).join(''));
