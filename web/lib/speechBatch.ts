// Giọng nói › Import file — phần không dính giao diện: đọc file Excel / CSV đầu
// vào, dựng bảng theo dòng tiêu đề, và xuất Excel kết quả (giữ nguyên các cột
// gốc, nối thêm cột kết quả + metadata để file tự giải thích được).
// Browser-safe: exceljs / papaparse nạp động khi cần.


export type BatchKind = 'stt' | 'tts';
export type Cell = string | number | boolean | Date | null;

export interface SheetData { name: string; rows: Cell[][] }

export interface BatchRow {
  /** Số dòng trong sheet gốc (1-based) — để người dùng dò lại file nguồn. */
  rowNo: number;
  cells: Cell[];
}

export interface BatchTable { headers: string[]; rows: BatchRow[] }

export type RowStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';

export interface RowResult {
  status: RowStatus;
  /** Cùng nguồn (STT) / cùng chữ + ngôn ngữ (TTS) với dòng này (rowNo) → dùng lại kết quả, không chạy lại. */
  dupOf?: number;
  /** Bước đang làm (chỉ lúc running) — vd "Đang tải file…". */
  step?: string;
  /** STT: chữ nhận dạng (sửa được trong bảng). */
  text?: string;
  error?: string;
  /** TTS: cụm + bucket + object đã lưu, link presigned. */
  connId?: string;
  bucket?: string;
  object?: string;
  /** TTS lưu local: đường dẫn tuyệt đối của file. */
  file?: string;
  url?: string;
  urlExpires?: string;
  mime?: string;
  bytes?: number;
  /** Độ dài âm thanh (giây). */
  seconds?: number;
  /** Số ký tự (TTS: chữ đầu vào; STT: chữ nhận ra). */
  chars?: number;
  elapsedMs?: number;
  at?: string;
  language?: string;
  provider?: string;
  model?: string;
}

/**
 * Giới hạn số dòng dữ liệu được nạp vào bảng chạy — người dùng đặt ngay trên giao diện (Giọng nói › Import file),
 * 0 = KHÔNG giới hạn (mặc định, người dùng yêu cầu). Trước đây cố định 500.
 */
export const DEFAULT_MAX_ROWS = 0;
/** Âm thanh TTS nằm dưới prefix này trong bucket; luật tự xoá chỉ áp cho prefix này. */
export const TTS_PREFIX_ROOT = 'devbox-tts/';
export const TTS_EXPIRY_DAYS = 7;
export const TTS_EXPIRY_RULE = 'devbox-tts-expire-7d';

export const STATUS_LABEL: Record<RowStatus, string> = {
  pending: 'Chờ', running: 'Đang chạy', done: 'Xong', error: 'Lỗi', skipped: 'Bỏ qua',
};

// ── Đọc file ────────────────────────────────────────────────────────────────

/** Ô exceljs → giá trị thuần (công thức lấy kết quả, rich text nối chữ, link lấy chữ). */
function plain(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('result' in o) return plain(o.result);
    if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((r) => r.text ?? '').join('');
    if ('text' in o) return plain(o.text);
    if ('error' in o) return String(o.error);
  }
  return String(v);
}

/** Chữ của file CSV: UTF-8 (bỏ BOM); không hợp lệ thì Windows-1258 (CSV xuất từ Excel tiếng Việt bản cũ). */
export function decodeCsv(bytes: Uint8Array): string {
  const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    try { return new TextDecoder('windows-1258').decode(body); } catch { return new TextDecoder('latin1').decode(body); }
  }
}

export async function readWorkbook(file: File): Promise<SheetData[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.tsv') || name.endsWith('.txt')) {
    const Papa = (await import('papaparse')).default;
    const text = decodeCsv(new Uint8Array(await file.arrayBuffer()));
    const r = Papa.parse<string[]>(text, { skipEmptyLines: false, delimiter: name.endsWith('.tsv') ? '\t' : '' });
    return [{ name: file.name.replace(/\.[^.]+$/, ''), rows: r.data.map((row) => row.map((c) => (c === '' ? null : c))) }];
  }
  if (!name.endsWith('.xlsx') && !name.endsWith('.xlsm')) throw new Error('Chỉ nhận .xlsx, .xlsm hoặc .csv (file .xls cũ: mở bằng Excel rồi lưu lại thành .xlsx).');
  const mod = await import('exceljs');
  const ExcelJS = (mod as unknown as { default?: typeof mod }).default ?? mod;
  const bytes = await file.arrayBuffer();
  let wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(bytes);
  } catch (e) {
    // ExcelJS vỡ với ghi chú / hình vẽ đặt tên lạ ('comments' / 'anchors') → sửa zip trong bộ nhớ rồi nạp lại.
    const { isRepairableXlsxError, repairXlsx } = await import('./xlsxRepair'); // nạp động: chỉ khi cần (JSZip)
    const fixed = isRepairableXlsxError(e) ? await repairXlsx(bytes).catch(() => null) : null;
    if (!fixed) throw new Error(`Không đọc được file Excel: ${(e as Error).message}`);
    wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(fixed.buffer.slice(fixed.byteOffset, fixed.byteOffset + fixed.byteLength) as ArrayBuffer);
    } catch (e2) {
      throw new Error(`Không đọc được file Excel: ${(e2 as Error).message}`);
    }
  }
  const out: SheetData[] = [];
  wb.eachSheet((ws) => {
    const rows: Cell[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const cells: Cell[] = [];
      row.eachCell({ includeEmpty: true }, (cell, c) => { cells[c - 1] = plain(cell.value); });
      for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = null;
      rows[n - 1] = cells;
    });
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    out.push({ name: ws.name, rows });
  });
  if (!out.length) throw new Error('File không có sheet nào.');
  return out;
}

/** A, B, …, Z, AA… */
export function colLetter(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const isBlank = (c: Cell) => c === null || (typeof c === 'string' && c.trim() === '');

/** Dựng bảng từ sheet với dòng tiêu đề `headerRow` (1-based). Bỏ dòng trống hẳn. */
export function tableOf(sheet: SheetData, headerRow: number): BatchTable {
  const h = Math.max(1, Math.floor(headerRow) || 1);
  const body = sheet.rows.slice(h);
  const width = Math.max(sheet.rows[h - 1]?.length ?? 0, ...body.map((r) => r.length), 0);
  const head = sheet.rows[h - 1] ?? [];
  const headers = Array.from({ length: width }, (_, i) => {
    const v = head[i];
    return isBlank(v ?? null) ? `Cột ${colLetter(i)}` : cellText(v ?? null);
  });
  const rows: BatchRow[] = [];
  body.forEach((r, i) => {
    if (r.every(isBlank)) return;
    rows.push({ rowNo: h + i + 1, cells: Array.from({ length: width }, (_, c) => r[c] ?? null) });
  });
  return { headers, rows };
}

const pad = (n: number) => String(n).padStart(2, '0');

export function cellText(c: Cell): string {
  if (c === null) return '';
  if (c instanceof Date) {
    const hasTime = c.getUTCHours() || c.getUTCMinutes() || c.getUTCSeconds();
    // exceljs trả ngày ở UTC (Excel không có múi giờ) → hiện theo UTC cho đúng như ô.
    const d = `${pad(c.getUTCDate())}/${pad(c.getUTCMonth() + 1)}/${c.getUTCFullYear()}`;
    return hasTime ? `${d} ${pad(c.getUTCHours())}:${pad(c.getUTCMinutes())}:${pad(c.getUTCSeconds())}` : d;
  }
  return String(c);
}

// ── Phân tích cột (đoán theo NỘI DUNG ô, không theo tên tiêu đề) ───────────

const AUDIO_RE = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|weba|amr|wma|mp4|mkv|mov|3gp)(\?.*)?$/i;
const ID_RE = /^([0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+([.,]\d+)?)$/i;
const LANG_RE = /^[a-z]{2,3}([-_][A-Za-z]{2,4})?$/;

/** Ô trông như đường dẫn / URL file âm thanh. */
export function looksAudio(v: string): boolean {
  const s = v.trim().replace(/^["']|["']$/g, '');
  if (!s) return false;
  if (/^https?:\/\//i.test(s)) return AUDIO_RE.test(new URL(s, 'http://x').pathname) || AUDIO_RE.test(s);
  return AUDIO_RE.test(s) && (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s) || /^file:/i.test(s) || /[\\/]/.test(s) || !/\s/.test(s));
}

export interface ColumnStat {
  index: number;
  header: string;
  /** Số ô có giá trị. */
  filled: number;
  /** Tỉ lệ ô (có giá trị) trông như file âm thanh. */
  audio: number;
  /** Tỉ lệ ô trông như mã / số (ID, uuid, STT…). */
  idLike: number;
  /** Tỉ lệ ô trông như mã ngôn ngữ (vi, en, zh-CN). */
  langLike: number;
  /** Độ dài trung bình (ký tự). */
  avgLen: number;
  /** Số giá trị khác nhau. */
  distinct: number;
  /** Vài giá trị mẫu. */
  samples: string[];
}

export function columnStats(table: BatchTable): ColumnStat[] {
  return table.headers.map((header, index) => {
    let filled = 0, audio = 0, idLike = 0, langLike = 0, len = 0;
    const seen = new Set<string>();
    const samples: string[] = [];
    for (const r of table.rows) {
      const v = cellText(r.cells[index]).trim();
      if (!v) continue;
      filled++;
      len += v.length;
      seen.add(v);
      if (samples.length < 3 && !samples.includes(v)) samples.push(v);
      if (looksAudio(v)) audio++;
      if (ID_RE.test(v)) idLike++;
      if (LANG_RE.test(v) && v.length <= 6) langLike++;
    }
    const d = filled || 1;
    return { index, header, filled, audio: audio / d, idLike: idLike / d, langLike: langLike / d, avgLen: len / d, distinct: seen.size, samples };
  });
}

export interface BatchSuggestion {
  kind: BatchKind;
  /** Lý do chọn chế độ (hiện cho người dùng). */
  why: string;
  stt: number;
  tts: number;
  lang: number;
  info: number[];
}

/** Đề xuất chế độ, cột đích cho từng chế độ, cột ngôn ngữ và vài cột "nhận diện" để hiện trong bảng. */
export function suggest(table: BatchTable): BatchSuggestion {
  const st = columnStats(table);
  const audioCol = [...st].sort((a, b) => b.audio * b.filled - a.audio * a.filled)[0];
  const textCol = [...st].filter((c) => c.audio < 0.2 && c.idLike < 0.5).sort((a, b) => b.avgLen * b.filled - a.avgLen * a.filled)[0];
  const langCol = st.find((c) => /^(lang|language|ngôn ngữ|ngon ngu|locale)$/i.test(c.header.trim()))
    ?? st.find((c) => c.langLike >= 0.8 && c.filled > 0 && c.distinct <= 12);
  const isStt = !!audioCol && audioCol.audio >= 0.5;
  const stt = audioCol?.index ?? 0;
  const tts = textCol?.index ?? 0;
  const target = isStt ? stt : tts;
  const lang = langCol && langCol.index !== target ? langCol.index : -1;
  // Cột nhận diện: ưu tiên tiêu đề kiểu "Tên…/Name/Title", bỏ cột ID / số thứ tự / cột đích.
  const usable = st.filter((c) => c.index !== stt && c.index !== tts && c.index !== lang && c.filled > 0 && c.idLike < 0.5 && c.audio < 0.5);
  const named = usable.filter((c) => /(tên|ten |name|title|tiêu đề|tieu de|mô tả|mo ta|khách|khach|phiên|phien)/i.test(c.header));
  const info = [...named, ...usable.filter((c) => !named.includes(c))].slice(0, 3).map((c) => c.index).sort((a, b) => a - b);
  const why = isStt
    ? `cột ${colLetter(stt)} có ${Math.round(audioCol.audio * audioCol.filled)}/${audioCol.filled} ô là file âm thanh`
    : `không thấy cột nào chứa file âm thanh, cột ${colLetter(tts)} có nhiều chữ nhất`;
  return { kind: isStt ? 'stt' : 'tts', why, stt, tts, lang, info };
}

/** Khoá gộp trùng: cùng khoá → chạy một lần, các dòng sau dùng lại kết quả. */
export function dedupeKey(kind: BatchKind, value: string, lang: string): string {
  const v = kind === 'stt' ? value.trim().replace(/^["']|["']$/g, '') : value.replace(/\s+/g, ' ').trim();
  return `${lang}\u0000${v}`;
}

/** Tên ngắn của nguồn âm thanh (tên file cuối đường dẫn / URL). */
export function sourceName(v: string): string {
  const s = v.trim().replace(/^["']|["']$/g, '');
  try { if (/^https?:\/\//i.test(s)) return decodeURIComponent(new URL(s).pathname.split('/').pop() || s); } catch { /* giữ nguyên */ }
  return s.split(/[\\/]/).pop() || s;
}

// ── File mẫu ────────────────────────────────────────────────────────────────

export async function sampleWorkbook(kind: BatchKind): Promise<Blob> {
  const mod = await import('exceljs');
  const ExcelJS = (mod as unknown as { default?: typeof mod }).default ?? mod;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Dữ liệu');
  if (kind === 'stt') {
    ws.columns = [{ header: 'Mã', width: 10 }, { header: 'Tên khách hàng', width: 24 }, { header: 'File ghi âm', width: 70 }, { header: 'Ngôn ngữ', width: 10 }];
    ws.addRow(['KH001', 'Nguyễn Văn A', 'D:\\ghi-am\\cuoc-goi-001.mp3', 'vi']);
    ws.addRow(['KH002', 'Trần Thị B', 'https://example.com/recordings/cuoc-goi-002.m4a', '']);
    ws.addRow(['KH003', 'John Smith', 'cuoc-goi-003.wav', 'en']);
  } else {
    ws.columns = [{ header: 'Mã', width: 10 }, { header: 'Nội dung', width: 80 }, { header: 'Ngôn ngữ', width: 10 }];
    ws.addRow(['L001', 'Xin chào quý khách, cảm ơn quý khách đã gọi tới tổng đài.', 'vi']);
    ws.addRow(['L002', 'Thank you for calling. Please hold the line.', 'en']);
    ws.addRow(['L003', 'Cuộc gọi của quý khách đang được chuyển tới nhân viên hỗ trợ.', '']);
  }
  ws.getRow(1).font = { bold: true };
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ── Xuất Excel ──────────────────────────────────────────────────────────────

export interface BatchExportInfo {
  kind: BatchKind;
  sourceFile: string;
  sheet: string;
  headerRow: number;
  targetHeader: string;
  langHeader: string | null;
  provider: string;
  language: string;
  model?: string;
  baseDir?: string;
  local?: { folder: string };
  /** Đánh dấu của trợ lý AI (theo chỉ số dòng) + câu hỏi đã dùng. */
  ai?: { question: string; tags: Record<number, { label?: string; reason?: string }> };
  minio?: { connection: string; bucket: string; prefix: string; expiryDays: number; expiryNote: string };
}

const fmtTime = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const round1 = (n?: number) => (n === undefined ? null : Math.round(n * 10) / 10);

interface ExtraCol { header: string; width: number; get: (r: RowResult) => Cell | { text: string; hyperlink: string } }

function extraCols(kind: BatchKind): ExtraCol[] {
  const common: ExtraCol[] = [
    { header: 'Trạng thái', width: 12, get: (r) => STATUS_LABEL[r.status] },
    { header: 'Lỗi', width: 40, get: (r) => r.error ?? null },
    { header: 'Dùng lại kết quả của dòng', width: 12, get: (r) => r.dupOf ?? null },
    { header: 'Nhà cung cấp', width: 22, get: (r) => r.provider ?? null },
    { header: 'Ngôn ngữ', width: 11, get: (r) => r.language ?? null },
  ];
  const tail: ExtraCol[] = [
    { header: 'Thời gian xử lý (giây)', width: 12, get: (r) => round1(r.elapsedMs === undefined ? undefined : r.elapsedMs / 1000) },
    { header: 'Thời điểm chạy', width: 20, get: (r) => fmtTime(r.at) || null },
  ];
  if (kind === 'stt') {
    return [
      { header: 'Kết quả (văn bản)', width: 60, get: (r) => r.text ?? null },
      ...common,
      { header: 'Model', width: 22, get: (r) => r.model ?? null },
      { header: 'Thời lượng audio (giây)', width: 12, get: (r) => round1(r.seconds) },
      { header: 'Số ký tự', width: 10, get: (r) => r.chars ?? null },
      ...tail,
    ];
  }
  return [
    {
      header: 'Kết quả (âm thanh)', width: 16,
      get: (r) => (r.url ? { text: '▶ Nghe', hyperlink: r.url } : r.file ? { text: '▶ Mở file', hyperlink: r.file } : null),
    },
    ...common,
    { header: 'Nơi lưu', width: 60, get: (r) => r.file ?? (r.object ? `${r.bucket ?? ''}/${r.object}` : null) },
    { header: 'Link hết hạn', width: 20, get: (r) => fmtTime(r.urlExpires) || (r.file ? 'không (file trên máy)' : null) },
    { header: 'Số ký tự', width: 10, get: (r) => r.chars ?? null },
    { header: 'Thời lượng audio (giây)', width: 12, get: (r) => round1(r.seconds) },
    { header: 'Định dạng', width: 12, get: (r) => r.mime ?? null },
    { header: 'Dung lượng (KB)', width: 12, get: (r) => (r.bytes === undefined ? null : Math.round(r.bytes / 102.4) / 10) },
    ...tail,
  ];
}

export async function exportBatchXlsx(table: BatchTable, results: RowResult[], info: BatchExportInfo): Promise<Blob> {
  const mod = await import('exceljs');
  const ExcelJS = (mod as unknown as { default?: typeof mod }).default ?? mod;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'VHS DevBox';
  wb.created = new Date();

  const ws = wb.addWorksheet('Kết quả', { views: [{ state: 'frozen', ySplit: 1 }] });
  const extras = extraCols(info.kind);
  if (info.ai) {
    const tags = info.ai.tags;
    // Cột AI đứng ngay sau cột kết quả để đọc liền mạch.
    const idx = new Map(table.rows.map((_, i) => [results[i], i]));
    extras.splice(1, 0,
      { header: `AI chọn — ${info.ai.question.slice(0, 60)}`, width: 18, get: (r) => { const t = tags[idx.get(r) ?? -1]; return t ? (t.label || 'Có') : null; } },
      { header: 'AI — lý do', width: 50, get: (r) => tags[idx.get(r) ?? -1]?.reason ?? null });
  }
  ws.columns = [
    { header: 'Dòng gốc', width: 9 },
    ...table.headers.map((h, i) => ({ header: h, width: Math.min(48, Math.max(10, h.length + 2, ...table.rows.slice(0, 50).map((r) => cellText(r.cells[i]).length * 0.9))) })),
    ...extras.map((c) => ({ header: c.header, width: c.width })),
  ];
  table.rows.forEach((row, i) => {
    const r = results[i] ?? { status: 'pending' as const };
    const added = ws.addRow([row.rowNo, ...row.cells, ...extras.map((c) => c.get(r))]);
    // Ô ngày của file gốc: không có numFmt thì Excel hiện số serial (46365).
    row.cells.forEach((c, ci) => {
      if (c instanceof Date) added.getCell(ci + 2).numFmt = c.getUTCHours() || c.getUTCMinutes() || c.getUTCSeconds() ? 'dd/mm/yyyy hh:mm:ss' : 'dd/mm/yyyy';
    });
    // Cột kết quả văn bản dài → xuống dòng trong ô.
    if (info.kind === 'stt') added.getCell(table.headers.length + 2).alignment = { wrapText: true, vertical: 'top' };
    const link = added.getCell(table.headers.length + 2);
    if (info.kind === 'tts' && (r.url || r.file)) link.font = { color: { argb: 'FF0563C1' }, underline: true };
    if (r.status === 'error') added.getCell(table.headers.length + 3).font = { color: { argb: 'FFC00000' }, bold: true };
  });

  // Tiêu đề: cột gốc xám, cột do DevBox thêm xanh nhạt — nhìn là biết cột nào mới.
  const head = ws.getRow(1);
  head.font = { bold: true };
  head.alignment = { vertical: 'middle', wrapText: true };
  head.height = 30;
  const nOrig = table.headers.length + 1;
  head.eachCell((cell, c) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c <= nOrig ? 'FFE7E6E6' : 'FFDDEBF7' } };
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: nOrig + extras.length } };

  // Sheet thông tin lượt chạy — đọc file sau này vẫn biết chạy bằng gì.
  const meta = wb.addWorksheet('Thông tin');
  meta.columns = [{ header: 'Mục', width: 26 }, { header: 'Giá trị', width: 70 }];
  meta.getRow(1).font = { bold: true };
  const done = results.filter((r) => r.status === 'done').length;
  const errs = results.filter((r) => r.status === 'error').length;
  const lines: [string, string | number][] = [
    ['Chế độ', info.kind === 'stt' ? 'STT — Âm thanh → Chữ' : 'TTS — Chữ → Âm thanh'],
    ['File nguồn', info.sourceFile],
    ['Sheet', info.sheet],
    ['Dòng tiêu đề', info.headerRow],
    ['Cột đích', info.targetHeader],
    ['Cột ngôn ngữ theo dòng', info.langHeader ?? '(không dùng)'],
    ['Nhà cung cấp', info.provider],
    ['Ngôn ngữ mặc định', info.language],
  ];
  if (info.model) lines.push(['Model', info.model]);
  if (info.ai) lines.push(['Câu hỏi cho trợ lý AI', info.ai.question], ['AI chọn', `${Object.keys(info.ai.tags).length} dòng`]);
  if (info.baseDir) lines.push(['Thư mục gốc', info.baseDir]);
  if (info.local) {
    lines.push(['Nơi lưu âm thanh', 'Máy này (local)']);
    lines.push(['Thư mục', info.local.folder]);
  }
  if (info.minio) {
    lines.push(['Nơi lưu âm thanh', 'MinIO']);
    lines.push(['MinIO', info.minio.connection]);
    lines.push(['Bucket', info.minio.bucket]);
    lines.push(['Thư mục trong bucket', info.minio.prefix]);
    lines.push(['Tự xoá sau', `${info.minio.expiryDays} ngày — ${info.minio.expiryNote}`]);
  }
  lines.push(['Số dòng', table.rows.length], ['Xong', done], ['Lỗi', errs], ['Xuất lúc', fmtTime(new Date().toISOString())]);
  for (const l of lines) meta.addRow(l);

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
