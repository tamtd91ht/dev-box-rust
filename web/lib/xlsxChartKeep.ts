// Giữ BIỂU ĐỒ khi lưu .xlsx từ app. ExcelJS ghi lại file từ mô hình của nó, mà mô hình đó không có biểu đồ → file
// mới mất hết biểu đồ. Ở đây, sau khi ExcelJS ghi xong, chép nguyên phần biểu đồ từ FILE GỐC sang file mới:
//
//   sheet có biểu đồ → drawing của nó (gồm cả ảnh nằm chung drawing) → chart → style/màu/hình vẽ thêm/dữ liệu
//   nhúng… (đi theo rels, chép đệ quy, đặt tên mới không trùng, viết lại Target tương đối) → nối vào sheet tương ứng
//   của file mới (<drawing r:id> + rels + [Content_Types].xml).
//
// Drawing ExcelJS tự ghi cho sheet đó (ảnh nó đọc được từ chính drawing gốc) bị thay bằng bản gốc, nên ảnh không bị
// nhân đôi. Trong chart: công thức tham chiếu ô được dời theo các lần chèn/xoá dòng-cột (`edits`, do trình xem gửi
// lên) và bộ nhớ đệm số liệu (numCache/strCache) được viết lại theo giá trị ô SAU khi lưu — để Excel và trình xem
// khác thấy ngay số mới.
//
// Chỉ chạy khi file gốc có xl/charts/*; mọi lỗi → trả nguyên bản ExcelJS ghi (người gọi quyết định có báo không).

import JSZip from 'jszip';
import { resolveTarget } from './xlsxRepair';
import { drawingChartParts, readRef, readRels, sheetParts, type CellReader } from './xlsxCharts';
import type { ChartChange, ChartPos, ChartSpec } from './chartSpec';
import { anchorXml, chartXml, CT_CHART, CT_DRAWING, drawingXml, REL_CHART, replaceTitle } from './xlsxChartWrite';

/** Công thức cũ → mới cho từng chart (id = part trong file gốc). null = vùng đã bị xoá hết (#REF!). */
export type ChartRefEdits = Record<string, Record<string, string | null>>;

const REL_DRAWING = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
const relsOf = (p: string) => `${dirOf(p)}/_rels/${p.slice(p.lastIndexOf('/') + 1)}.rels`;

/** Đường dẫn tương đối từ thư mục `fromDir` tới entry `to` (cho Target trong rels). */
export function relPath(fromDir: string, to: string): string {
  const a = fromDir.split('/').filter(Boolean);
  const b = to.split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}

/** Tên chưa dùng cùng thư mục, giữ "gốc" tên: xl/charts/chart1.xml → xl/charts/chart4.xml. */
function freshName(used: Set<string>, orig: string): string {
  const dir = dirOf(orig);
  const file = orig.slice(dir.length + 1);
  const m = /^(.*?)(\d*)(\.[^.]+)?$/.exec(file)!;
  const stem = m[1] || 'part';
  const ext = m[3] ?? '';
  for (let n = 1; ; n++) {
    const cand = `${dir}/${stem}${n}${ext}`;
    if (!used.has(cand)) { used.add(cand); return cand; }
  }
}

interface ContentTypes { overrides: Map<string, string>; defaults: Map<string, string> }

function parseTypes(xml: string): ContentTypes {
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  for (const m of xml.matchAll(/<Override\b[^>]*>/g)) {
    const pn = /PartName="([^"]*)"/.exec(m[0])?.[1];
    const ct = /ContentType="([^"]*)"/.exec(m[0])?.[1];
    if (pn && ct) overrides.set(pn.replace(/^\//, ''), ct);
  }
  for (const m of xml.matchAll(/<Default\b[^>]*>/g)) {
    const ext = /Extension="([^"]*)"/.exec(m[0])?.[1];
    const ct = /ContentType="([^"]*)"/.exec(m[0])?.[1];
    if (ext && ct) defaults.set(ext.toLowerCase(), ct);
  }
  return { overrides, defaults };
}

/** Viết lại cache + công thức của các <c:numRef>/<c:strRef> trong một chart. */
export function refreshChartXml(xml: string, sheet: string, read: CellReader, edits: Record<string, string | null> | undefined): string {
  return xml.replace(/<((?:[\w.-]+:)?)(numRef|strRef)>([\s\S]*?)<\/\1\2>/g, (whole, p: string, kind: string, inner: string) => {
    const fm = /<(?:[\w.-]+:)?f>([\s\S]*?)<\/(?:[\w.-]+:)?f>/.exec(inner);
    if (!fm) return whole;
    let f = unesc(fm[1]).trim();
    if (edits && f in edits) {
      const next = edits[f];
      f = next ?? `${sheetPrefix(f)}#REF!`;
    }
    const cacheRe = new RegExp(`<(?:[\\w.-]+:)?(?:numCache|strCache)>[\\s\\S]*?<\\/(?:[\\w.-]+:)?(?:numCache|strCache)>|<(?:[\\w.-]+:)?(?:numCache|strCache)\\s*\\/>`);
    const oldCache = cacheRe.exec(inner)?.[0] ?? '';
    const rest = inner.replace(fm[0], '').replace(oldCache, '');
    const values = readRef(f, read, sheet);
    // openpyxl ghi nhãn chữ dưới <numRef> → cache số rỗng. Vùng toàn chữ thì ghi lại thành <strRef> cho đúng.
    if (kind === 'numRef' && values && values.some((v) => v != null && v !== '') &&
        values.every((v) => v == null || v === '' || !Number.isFinite(typeof v === 'number' ? v : Number(v)))) kind = 'strRef';
    const cacheTag = kind === 'numRef' ? 'numCache' : 'strCache';
    let cache = oldCache;
    if (values) {
      const fmt = /<(?:[\w.-]+:)?formatCode>([\s\S]*?)<\/(?:[\w.-]+:)?formatCode>/.exec(oldCache)?.[1] ?? 'General';
      const pts = values.map((v, i) => {
        if (v == null || v === '') return '';
        if (kind === 'numRef') {
          const n = typeof v === 'number' ? v : Number(v);
          return Number.isFinite(n) ? `<${p}pt idx="${i}"><${p}v>${n}</${p}v></${p}pt>` : '';
        }
        return `<${p}pt idx="${i}"><${p}v>${esc(String(v))}</${p}v></${p}pt>`;
      }).join('');
      cache = `<${p}${cacheTag}>${kind === 'numRef' ? `<${p}formatCode>${fmt}</${p}formatCode>` : ''}<${p}ptCount val="${values.length}"/>${pts}</${p}${cacheTag}>`;
    } else if (edits && fm[1] !== esc(f)) {
      cache = ''; // vùng đã đổi mà không đọc được → bỏ cache cũ (sai) để Excel tự tính
    }
    return `<${p}${kind}><${p}f>${esc(f)}</${p}f>${cache}${rest}</${p}${kind}>`;
  });
}

const sheetPrefix = (f: string) => /^(.*!)/.exec(f)?.[1] ?? '';

/** Thứ tự phần tử theo schema CT_Worksheet: <drawing> phải đứng trước các thẻ này. */
const AFTER_DRAWING = ['legacyDrawing', 'legacyDrawingHF', 'drawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];

function insertDrawing(sheetXml: string, rId: string): string {
  const tag = `<drawing r:id="${rId}"/>`;
  let at = -1;
  for (const name of AFTER_DRAWING) {
    const m = new RegExp(`<(?:\\w+:)?${name}\\b`).exec(sheetXml);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  if (at < 0) at = sheetXml.lastIndexOf('</');
  let out = sheetXml.slice(0, at) + tag + sheetXml.slice(at);
  const root = /<(?:\w+:)?worksheet\b[^>]*>/.exec(out)?.[0] ?? '';
  if (!/\bxmlns:r="/.test(root)) {
    out = out.replace(/<((?:\w+:)?worksheet)\b/, '<$1 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"');
  }
  return out;
}

/**
 * Ảnh trong xl/media/ mà KHÔNG rels nào của gói trỏ tới — sót lại khi thay drawing ExcelJS ghi bằng drawing gốc
 * (bản gốc mang ảnh riêng của nó). Không ai dùng được nữa, chỉ làm file nặng. Chỉ quét xl/media/: part khác có thể được
 * tham chiếu theo cách không qua rels.
 */
export async function orphanMedia(z: JSZip): Promise<string[]> {
  const referenced = new Set<string>();
  for (const name of Object.keys(z.files)) {
    const m = /^(.*\/)?_rels\/([^/]+)\.rels$/.exec(name);
    if (!m || z.files[name].dir) continue;
    const baseDir = (m[1] ?? '').replace(/\/$/, '');
    const xml = await z.file(name)!.async('string');
    for (const tag of xml.match(/<Relationship\b[^>]*>/g) ?? []) {
      if (/TargetMode="External"/.test(tag)) continue;
      const t = /\bTarget="([^"]*)"/.exec(tag)?.[1];
      if (t) referenced.add(resolveTarget(baseDir, unesc(t)));
    }
  }
  return Object.keys(z.files).filter((n) => /^xl\/media\/[^/]+$/.test(n) && !z.files[n].dir && !referenced.has(n));
}

const ANCHOR_RE = /<((?:[\w.-]+:)?)(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/\1\2>/g;

/** Trong drawing gốc: gỡ anchor của biểu đồ bị xoá, dời anchor của biểu đồ đổi vị trí (giữ nguyên cỡ). */
export function editDrawingXml(xml: string, rels: Map<string, string>, deleted: Set<string>, moved: Map<string, ChartPos>): string {
  return xml.replace(ANCHOR_RE, (anchor, p: string) => {
    const rid = /<(?:[\w.-]+:)?chart\b[^>]*?\b[\w.-]+:id="([^"]+)"/.exec(anchor)?.[1];
    const part = rid ? rels.get(rid) : undefined;
    if (!part) return anchor;
    if (deleted.has(part)) return '';
    const pos = moved.get(part);
    if (!pos) return anchor;
    const num = (block: string, tag: string) => Number(new RegExp(`<${p}${tag}>(\\d+)<\/${p}${tag}>`).exec(block)?.[1] ?? NaN);
    const from = new RegExp(`<${p}from>[\\s\\S]*?<\/${p}from>`).exec(anchor)?.[0];
    if (!from) return anchor;
    const dc = pos.col - num(from, 'col'), dr = pos.row - num(from, 'row');
    if (!Number.isFinite(dc) || !Number.isFinite(dr)) return anchor;
    const shift = (block: string) => block
      .replace(new RegExp(`<${p}col>(\\d+)<\/${p}col>`), (_m, v: string) => `<${p}col>${Math.max(0, Number(v) + dc)}</${p}col>`)
      .replace(new RegExp(`<${p}row>(\\d+)<\/${p}row>`), (_m, v: string) => `<${p}row>${Math.max(0, Number(v) + dr)}</${p}row>`);
    let outA = anchor.replace(from, shift(from));
    const to = new RegExp(`<${p}to>[\\s\\S]*?<\/${p}to>`).exec(outA)?.[0];
    if (to) outA = outA.replace(to, shift(to));
    return outA;
  });
}

/**
 * Chép biểu đồ của file gốc sang bản ExcelJS vừa ghi, áp các thay đổi người dùng làm trong app (`changes`: sửa /
 * xoá / dời / thêm biểu đồ). `read` đọc ô của workbook SAU khi lưu (để làm cache).
 * Trả bytes mới, hoặc nguyên `out` nếu không có biểu đồ nào để giữ / thêm.
 */
export async function keepCharts(
  orig: Uint8Array, out: Uint8Array, read: CellReader, edits: ChartRefEdits = {}, changes: ChartChange[] = [],
): Promise<Uint8Array> {
  const oz = await JSZip.loadAsync(orig);
  const added = changes.filter((c) => !c.id && !c.delete && c.spec);
  if (!added.length && !Object.keys(oz.files).some((n) => /^xl\/charts\/[^/]+\.xml$/.test(n))) return out;
  const deleted = new Set(changes.filter((c) => c.id && c.delete).map((c) => c.id!));
  const replaced = new Map(changes.filter((c) => c.id && !c.delete && c.spec).map((c) => [c.id!, c] as const));
  const moved = new Map(changes.filter((c) => c.id && !c.delete && c.pos).map((c) => [c.id!, c.pos!] as const));
  const nz = await JSZip.loadAsync(out);
  const used = new Set(Object.keys(nz.files));
  const oTypes = parseTypes(await oz.file('[Content_Types].xml')?.async('string') ?? '');
  let typesXml = await nz.file('[Content_Types].xml')!.async('string');
  const nTypes = parseTypes(typesXml);
  const addOverride = (part: string, ct: string) => {
    typesXml = typesXml.replace('</Types>', `<Override PartName="/${esc(part)}" ContentType="${esc(ct)}"/></Types>`);
  };
  const dropOverride = (part: string) => {
    typesXml = typesXml.replace(new RegExp(`<Override\\b[^>]*PartName="/${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`), '');
  };

  const copied = new Map<string, string>(); // part gốc → part mới
  /** Chép một part (và mọi thứ nó trỏ tới) sang file mới; trả tên mới. */
  const copyPart = async (src: string, chartSheet: string | null): Promise<string | null> => {
    if (copied.has(src)) return copied.get(src)!;
    const f = oz.file(src);
    if (!f) return null;
    const dst = freshName(used, src);
    copied.set(src, dst);
    let data: string | Uint8Array = await f.async('uint8array');
    if (chartSheet != null && /^xl\/charts\/[^/]+\.xml$/.test(src)) {
      const ch = replaced.get(src);
      data = ch?.spec && !ch.titleOnly
        // Sửa loại / chuỗi / màu…: dựng lại cả biểu đồ từ spec (tham chiếu đã là toạ độ hiện tại → không dời nữa).
        ? refreshChartXml(chartXml(ch.spec), chartSheet, read, undefined)
        : refreshChartXml(ch?.spec ? replaceTitle(await f.async('string'), ch.spec.title) : await f.async('string'), chartSheet, read, edits[src]);
    } else if (chartSheet != null && /^xl\/drawings\/[^/]+\.xml$/.test(src) && (deleted.size || moved.size)) {
      data = editDrawingXml(await f.async('string'), await readRels(oz, src), deleted, moved);
    }
    nz.file(dst, data);
    // Content type: Override của part gốc, hoặc Default theo đuôi (thêm vào nếu file mới chưa có).
    const ct = oTypes.overrides.get(src);
    if (ct) addOverride(dst, ct);
    else {
      const ext = src.slice(src.lastIndexOf('.') + 1).toLowerCase();
      const dct = oTypes.defaults.get(ext);
      if (dct && !nTypes.defaults.has(ext)) {
        nTypes.defaults.set(ext, dct);
        typesXml = typesXml.replace(/(<Types\b[^>]*>)/, `$1<Default Extension="${esc(ext)}" ContentType="${esc(dct)}"/>`);
      }
    }
    // rels của part: chép đệ quy từng đích nội bộ, viết lại Target.
    const relsFile = oz.file(relsOf(src));
    if (relsFile) {
      let rels = await relsFile.async('string');
      const tags = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]);
      for (const tag of tags) {
        if (/TargetMode="External"/.test(tag)) continue;
        const target = /\bTarget="([^"]*)"/.exec(tag)?.[1];
        if (!target) continue;
        const childSrc = resolveTarget(dirOf(src), unesc(target));
        if (deleted.has(childSrc)) { rels = rels.replace(tag, ''); continue; }
        const childDst = await copyPart(childSrc, chartSheet);
        if (!childDst) { rels = rels.replace(tag, ''); continue; }
        rels = rels.replace(tag, tag.replace(/\bTarget="[^"]*"/, `Target="${esc(relPath(dirOf(dst), childDst))}"`));
      }
      nz.file(relsOf(dst), rels);
      used.add(relsOf(dst));
    }
    return dst;
  };

  const oSheets = await sheetParts(oz);
  const nSheets = await sheetParts(nz);
  let changed = false;
  for (let i = 0; i < oSheets.length; i++) {
    const os = oSheets[i];
    const ns = nSheets[i]?.name === os.name ? nSheets[i] : nSheets.find((s) => s.name === os.name);
    if (!ns) continue;
    const oRels = await readRels(oz, os.part);
    const oSheetXml = await oz.file(os.part)!.async('string');
    const did = /<(?:\w+:)?drawing\b[^>]*?\b(?:r|\w+):id="([^"]+)"/.exec(oSheetXml)?.[1];
    const oDrawing = did ? oRels.get(did) : undefined;
    if (!oDrawing || !(await drawingChartParts(oz, oDrawing)).length) continue;

    // Bỏ drawing ExcelJS tự ghi cho sheet này (bản gốc thay thế nó, gồm cả ảnh).
    let nSheetXml = await nz.file(ns.part)!.async('string');
    const nRelsName = relsOf(ns.part);
    let nRels = (await nz.file(nRelsName)?.async('string')) ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const nDid = /<(?:\w+:)?drawing\b[^>]*?\b(?:r|\w+):id="([^"]+)"/.exec(nSheetXml)?.[1];
    if (nDid) {
      const relTag = new RegExp(`<Relationship\\b[^>]*\\bId="${nDid}"[^>]*/>`).exec(nRels)?.[0];
      const t = relTag && /\bTarget="([^"]*)"/.exec(relTag)?.[1];
      if (t) {
        const part = resolveTarget(dirOf(ns.part), unesc(t));
        nz.remove(part); nz.remove(relsOf(part)); dropOverride(part);
      }
      if (relTag) nRels = nRels.replace(relTag, '');
      nSheetXml = nSheetXml.replace(/<(?:\w+:)?drawing\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?drawing>)/, '');
    }

    const nDrawing = await copyPart(oDrawing, os.name);
    if (!nDrawing) continue;
    let n = 1;
    while (new RegExp(`\\bId="rIdChart${n}"`).test(nRels)) n++;
    const rId = `rIdChart${n}`;
    nRels = nRels.replace('</Relationships>', `<Relationship Id="${rId}" Type="${REL_DRAWING}" Target="${esc(relPath(dirOf(ns.part), nDrawing))}"/></Relationships>`);
    nz.file(nRelsName, nRels);
    nz.file(ns.part, insertDrawing(nSheetXml, rId));
    changed = true;
  }
  // Biểu đồ MỚI: nối vào drawing hiện có của sheet (bản gốc vừa chép, hoặc drawing ảnh ExcelJS ghi), không có thì
  // tạo drawing mới.
  const bySheet = new Map<string, ChartChange[]>();
  for (const c of added) bySheet.set(c.sheet, [...(bySheet.get(c.sheet) ?? []), c]);
  for (const [sheet, list] of bySheet) {
    const ns = nSheets.find((s) => s.name === sheet);
    if (!ns) continue;
    let nSheetXml = await nz.file(ns.part)!.async('string');
    const nRelsName = relsOf(ns.part);
    let nRels = (await nz.file(nRelsName)?.async('string')) ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const nDid = /<(?:\w+:)?drawing\b[^>]*?\b(?:r|\w+):id="([^"]+)"/.exec(nSheetXml)?.[1];
    const relTag = nDid ? new RegExp(`<Relationship\\b[^>]*\\bId="${nDid}"[^>]*/>`).exec(nRels)?.[0] : undefined;
    const t = relTag && /\bTarget="([^"]*)"/.exec(relTag)?.[1];
    let drawing = t ? resolveTarget(dirOf(ns.part), unesc(t)) : '';
    let dXml: string;
    if (drawing && nz.file(drawing)) {
      dXml = await nz.file(drawing)!.async('string');
    } else {
      drawing = freshName(used, 'xl/drawings/drawing1.xml');
      dXml = drawingXml('');
      addOverride(drawing, CT_DRAWING);
      let n = 1;
      while (new RegExp(`\\bId="rIdChart${n}"`).test(nRels)) n++;
      nRels = nRels.replace('</Relationships>', `<Relationship Id="rIdChart${n}" Type="${REL_DRAWING}" Target="${esc(relPath(dirOf(ns.part), drawing))}"/></Relationships>`);
      nSheetXml = insertDrawing(nSheetXml.replace(/<(?:\w+:)?drawing\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?drawing>)/, ''), `rIdChart${n}`);
      nz.file(nRelsName, nRels);
      nz.file(ns.part, nSheetXml);
    }
    const dRelsName = relsOf(drawing);
    let dRels = (await nz.file(dRelsName)?.async('string')) ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    let shapeId = Math.max(0, ...[...dXml.matchAll(/<(?:[\w.-]+:)?cNvPr\b[^>]*\bid="(\d+)"/g)].map((m) => Number(m[1])));
    let anchors = '';
    for (const c of list) {
      const part = freshName(used, 'xl/charts/chart1.xml');
      nz.file(part, refreshChartXml(chartXml(c.spec as ChartSpec), sheet, read, undefined));
      addOverride(part, CT_CHART);
      let k = 1;
      while (new RegExp(`\\bId="rIdNewChart${k}"`).test(dRels)) k++;
      dRels = dRels.replace('</Relationships>', `<Relationship Id="rIdNewChart${k}" Type="${REL_CHART}" Target="${esc(relPath(dirOf(drawing), part))}"/></Relationships>`);
      anchors += anchorXml(c.pos ?? { col: 0, row: 0 }, `rIdNewChart${k}`, ++shapeId);
    }
    dXml = dXml.replace(/<\/((?:[\w.-]+:)?)wsDr>\s*$/, (m) => anchors + m);
    nz.file(drawing, dXml);
    nz.file(dRelsName, dRels);
    used.add(dRelsName);
    changed = true;
  }

  if (!changed) return out;
  for (const m of await orphanMedia(nz)) { nz.remove(m); dropOverride(m); }
  nz.file('[Content_Types].xml', typesXml);
  return nz.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
