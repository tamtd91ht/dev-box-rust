// Dựng XML cho biểu đồ SỬA / TẠO trong app (lib/chartSpec → xl/charts/chartN.xml + anchor trong drawing). XML tối
// giản theo đúng thứ tự schema DrawingML mà Excel đòi; số liệu là tham chiếu ô, bộ nhớ đệm được điền sau bởi
// refreshChartXml (lib/xlsxChartKeep) từ giá trị ô lúc lưu.

import type { ChartPos, ChartSpec, SpecSeries } from './chartSpec';

export const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
export const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const NS_XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
export const CT_CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
export const CT_DRAWING = 'application/vnd.openxmlformats-officedocument.drawing+xml';
export const REL_CHART = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';

/** Bảng màu mặc định của Office — chuỗi không chọn màu thì lấy theo thứ tự. */
export const OFFICE_COLORS = ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#264478', '#9E480E', '#636363', '#997300'];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = (c: string) => c.replace('#', '').toUpperCase();

/** Khối tiêu đề <c:title> (chữ cố định). */
export function titleXml(title: string, p = 'c:', a = 'a:'): string {
  return `<${p}title><${p}tx><${p}rich><${a}bodyPr/><${a}lstStyle/><${a}p><${a}pPr><${a}defRPr sz="1400" b="0"/></${a}pPr>`
    + `<${a}r><${a}rPr lang="vi-VN" sz="1400" b="0"/><${a}t>${esc(title)}</${a}t></${a}r></${a}p></${p}rich></${p}tx>`
    + `<${p}overlay val="0"/></${p}title>`;
}

const ref = (tag: 'numRef' | 'strRef', f: string) => `<c:${tag}><c:f>${esc(f)}</c:f></c:${tag}>`;

function seriesXml(spec: ChartSpec, s: SpecSeries, i: number): string {
  const color = hex(s.color ?? OFFICE_COLORS[i % OFFICE_COLORS.length]);
  const fill = `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
  const tx = s.nameRef ? `<c:tx>${ref('strRef', s.nameRef)}</c:tx>` : `<c:tx><c:v>${esc(s.name ?? `Chuỗi ${i + 1}`)}</c:v></c:tx>`;
  const head = `<c:idx val="${i}"/><c:order val="${i}"/>${tx}`;
  const cat = s.cat ? `<c:cat>${ref('strRef', s.cat)}</c:cat>` : '';
  const val = `<c:val>${ref('numRef', s.val)}</c:val>`;
  switch (spec.kind) {
    case 'column':
    case 'bar':
      return `<c:ser>${head}<c:spPr>${fill}</c:spPr><c:invertIfNegative val="0"/>${cat}${val}</c:ser>`;
    case 'area':
      return `<c:ser>${head}<c:spPr>${fill}</c:spPr>${cat}${val}</c:ser>`;
    case 'line':
      return `<c:ser>${head}<c:spPr><a:ln w="28575" cap="rnd">${fill}<a:round/></a:ln></c:spPr>`
        + `<c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr>${fill}<a:ln>${fill}</a:ln></c:spPr></c:marker>${cat}${val}<c:smooth val="0"/></c:ser>`;
    case 'pie':
    case 'doughnut':
      // Màu từng miếng do Excel tự chia (varyColors); viền trắng giữa các miếng.
      return `<c:ser>${head}<c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr>${cat}${val}</c:ser>`;
    case 'scatter':
      return `<c:ser>${head}<c:spPr><a:ln w="25400" cap="rnd"><a:noFill/><a:round/></a:ln></c:spPr>`
        + `<c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${fill}<a:ln>${fill}</a:ln></c:spPr></c:marker>`
        + `${s.cat ? `<c:xVal>${ref('numRef', s.cat)}</c:xVal>` : ''}<c:yVal>${ref('numRef', s.val)}</c:yVal><c:smooth val="0"/></c:ser>`;
  }
}

const AX_CAT = 500000001;
const AX_VAL = 500000002;

function catAx(id: number, cross: number, pos: string): string {
  return `<c:catAx><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>`
    + `<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>`
    + `<c:crossAx val="${cross}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
}
function valAx(id: number, cross: number, pos: string, grid: boolean, between: 'between' | 'midCat', pct = false): string {
  return `<c:valAx><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>`
    + `${grid ? '<c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>' : ''}`
    + `<c:numFmt formatCode="${pct ? '0%' : 'General'}" sourceLinked="${pct ? 0 : 1}"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>`
    + `<c:crossAx val="${cross}"/><c:crosses val="autoZero"/><c:crossBetween val="${between}"/></c:valAx>`;
}

/** Spec → toàn bộ xl/charts/chartN.xml (chưa có cache — refreshChartXml điền sau). */
export function chartXml(spec: ChartSpec): string {
  const sers = spec.series.map((s, i) => seriesXml(spec, s, i)).join('');
  const ax = `<c:axId val="${AX_CAT}"/><c:axId val="${AX_VAL}"/>`;
  const stacked = spec.grouping !== 'standard';
  const pct = spec.grouping === 'percentStacked';
  let plot: string;
  switch (spec.kind) {
    case 'column':
    case 'bar': {
      const horiz = spec.kind === 'bar';
      plot = `<c:barChart><c:barDir val="${horiz ? 'bar' : 'col'}"/><c:grouping val="${stacked ? spec.grouping : 'clustered'}"/><c:varyColors val="0"/>${sers}`
        + `<c:gapWidth val="${stacked ? 150 : 219}"/>${stacked ? '<c:overlap val="100"/>' : '<c:overlap val="-27"/>'}${ax}</c:barChart>`
        + catAx(AX_CAT, AX_VAL, horiz ? 'l' : 'b') + valAx(AX_VAL, AX_CAT, horiz ? 'b' : 'l', true, 'between', pct);
      break;
    }
    case 'line':
      plot = `<c:lineChart><c:grouping val="${spec.grouping}"/><c:varyColors val="0"/>${sers}<c:marker val="1"/>${ax}</c:lineChart>`
        + catAx(AX_CAT, AX_VAL, 'b') + valAx(AX_VAL, AX_CAT, 'l', true, 'between', pct);
      break;
    case 'area':
      plot = `<c:areaChart><c:grouping val="${spec.grouping}"/><c:varyColors val="0"/>${sers}${ax}</c:areaChart>`
        + catAx(AX_CAT, AX_VAL, 'b') + valAx(AX_VAL, AX_CAT, 'l', true, 'midCat', pct);
      break;
    case 'pie':
      plot = `<c:pieChart><c:varyColors val="1"/>${sers}<c:firstSliceAng val="0"/></c:pieChart>`;
      break;
    case 'doughnut':
      plot = `<c:doughnutChart><c:varyColors val="1"/>${sers}<c:firstSliceAng val="0"/><c:holeSize val="50"/></c:doughnutChart>`;
      break;
    case 'scatter':
      plot = `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${sers}${ax}</c:scatterChart>`
        + valAx(AX_CAT, AX_VAL, 'b', false, 'midCat') + valAx(AX_VAL, AX_CAT, 'l', true, 'midCat');
      break;
  }
  const title = spec.title ? `${titleXml(spec.title)}<c:autoTitleDeleted val="0"/>` : '<c:autoTitleDeleted val="1"/>';
  const legend = spec.legend ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:roundedCorners val="0"/>`
    + `<c:chart>${title}<c:plotArea><c:layout/>${plot}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>`
    + `<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr>`
    + `</c:chartSpace>`;
}

/** Cỡ mặc định của biểu đồ mới (như Excel: ~8 cột × 15 dòng). */
export const NEW_COLS = 8;
export const NEW_ROWS = 15;

/**
 * Một <xdr:twoCellAnchor> chứa biểu đồ — tự khai namespace nên chèn được vào drawing bất kỳ (có tiền tố `xdr:` hay
 * namespace mặc định như openpyxl).
 */
export function anchorXml(pos: ChartPos, rId: string, shapeId: number): string {
  const c2 = pos.col + (pos.cols ?? NEW_COLS), r2 = pos.row + (pos.rows ?? NEW_ROWS);
  return `<xdr:twoCellAnchor xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:c="${NS_C}">`
    + `<xdr:from><xdr:col>${pos.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${pos.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>`
    + `<xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>`
    + `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${shapeId}" name="Chart ${shapeId}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`
    + `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>`
    + `<a:graphic><a:graphicData uri="${NS_C}"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
}

/** Drawing mới (sheet chưa có drawing nào). */
export function drawingXml(anchors: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}">${anchors}</xdr:wsDr>`;
}

/** Đổi tiêu đề ngay trong XML gốc (giữ mọi định dạng khác). Tiêu đề rỗng → xoá tiêu đề. */
export function replaceTitle(xml: string, title: string): string {
  const pre = /<((?:[\w.-]+:)?)chartSpace\b/.exec(xml)?.[1] ?? '';
  const aPre = /xmlns:(\w+)="http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/main"/.exec(xml)?.[1];
  const a = aPre ? `${aPre}:` : 'a:';
  const declareA = aPre ? '' : ` xmlns:a="${NS_A}"`;
  const open = new RegExp(`<${pre}chart>`).exec(xml);
  if (!open) return xml;
  const at = open.index + open[0].length;
  // Chỉ gỡ tiêu đề CỦA BIỂU ĐỒ — phần tử con đầu của <c:chart>. <c:title> nằm sâu hơn là tiêu đề trục, giữ nguyên.
  let head = xml.slice(at);
  const lead = new RegExp(`^\\s*<${pre}title\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${pre}title>)`).exec(head);
  if (lead) head = head.slice(lead[0].length);
  const atd = new RegExp(`^\\s*<${pre}autoTitleDeleted\\b[^>]*\\/>`).exec(head);
  if (atd) head = head.slice(atd[0].length);
  const block = title
    ? titleXml(title, pre, a).replace(`<${pre}title>`, `<${pre}title${declareA}>`) + `<${pre}autoTitleDeleted val="0"/>`
    : `<${pre}autoTitleDeleted val="1"/>`;
  return xml.slice(0, at) + block + head;
}
