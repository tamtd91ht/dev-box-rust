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

/**
 * Chép biểu đồ của file gốc sang bản ExcelJS vừa ghi. `read` đọc ô của workbook SAU khi lưu (để làm cache).
 * Trả bytes mới, hoặc nguyên `out` nếu file gốc không có biểu đồ.
 */
export async function keepCharts(orig: Uint8Array, out: Uint8Array, read: CellReader, edits: ChartRefEdits = {}): Promise<Uint8Array> {
  const oz = await JSZip.loadAsync(orig);
  if (!Object.keys(oz.files).some((n) => /^xl\/charts\/[^/]+\.xml$/.test(n))) return out;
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
      data = refreshChartXml(await f.async('string'), chartSheet, read, edits[src]);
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
  if (!changed) return out;
  for (const m of await orphanMedia(nz)) { nz.remove(m); dropOverride(m); }
  nz.file('[Content_Types].xml', typesXml);
  return nz.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
