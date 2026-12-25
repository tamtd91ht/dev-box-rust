// Server-only Google Sheets API v4 client — đường GHI DUY NHẤT của tab Google
// lên tài liệu có sẵn. Cố ý hẹp: đọc MỘT ô (values.get) và ghi MỘT ô
// (values.update). Không có batchUpdate, không xoá hàng/cột/sheet, không ghi
// vùng — một lỗi ở UI nhiều nhất làm sai một ô, và Google Sheets giữ lịch sử
// phiên bản để lấy lại.
//
// Cần scope `spreadsheets` (lib/googleAuth.ts → getSheetsToken). Sheets API phải
// được BẬT trong project Google Cloud của OAuth client, nếu không Google trả 403
// "Google Sheets API has not been used in project …".
//
// Chỉ dùng được cho Google Sheets gốc. File .xlsx tải lên Drive không phải bảng
// tính Sheets — API trả "This operation is not supported for this document".

import { getSheetsToken } from './googleAuth';

/** Một ô A1: tối đa 3 chữ cột (ZZZ) + số hàng. Không nhận vùng (A1:B2). */
const CELL_RE = /^[A-Z]{1,3}[1-9]\d{0,6}$/;

/** Trần độ dài một ô của Google Sheets. */
const MAX_CELL_CHARS = 50000;

/** `'Tên sheet'!B3` — tên sheet luôn bọc nháy đơn, nháy trong tên thì gấp đôi. */
function a1Range(sheet: string, cell: string): string {
  const name = sheet.trim();
  if (!name) throw new Error('Thiếu tên sheet.');
  const c = cell.trim().toUpperCase();
  if (!CELL_RE.test(c)) throw new Error(`Địa chỉ ô không hợp lệ: "${cell}" (cần dạng B3).`);
  return `'${name.replace(/'/g, "''")}'!${c}`;
}

interface ValuesBody {
  values?: unknown[][];
  updatedData?: { values?: unknown[][] };
  error?: { message?: string; status?: string };
}

async function sheetsFetch(
  accountId: string,
  spreadsheetId: string,
  range: string,
  params: Record<string, string>,
  init?: { method: 'PUT'; body: unknown },
): Promise<ValuesBody> {
  if (!/^[\w-]{10,}$/.test(spreadsheetId)) throw new Error('fileId không hợp lệ.');
  const token = await getSheetsToken(accountId);
  const u = new URL(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
  );
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, {
    method: init?.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      ...(init ? { 'content-type': 'application/json' } : {}),
    },
    body: init ? JSON.stringify(init.body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as ValuesBody;
  if (!r.ok) throw new Error(friendly(r.status, data.error?.message ?? `HTTP ${r.status}`));
  return data;
}

/** Lỗi Google → lời khuyên làm được. Thông báo gốc luôn giữ lại ở cuối. */
function friendly(status: number, msg: string): string {
  if (/has not been used in project|is disabled/i.test(msg)) {
    return (
      'Google Sheets API chưa được bật cho OAuth client của DevBox. Vào console.cloud.google.com → ' +
      `APIs & Services → Library → "Google Sheets API" → Enable, đợi vài phút rồi thử lại.\n(Google: ${msg})`
    );
  }
  if (/insufficient authentication scopes/i.test(msg)) {
    return (
      'Token chưa có quyền sửa Google Sheets — bấm "🔓 Cấp quyền sửa Sheets" và TICK ô quyền Google Sheets ' +
      `ở màn hình Google.\n(Google: ${msg})`
    );
  }
  if (status === 403) {
    return `Tài khoản này chỉ có quyền XEM bảng tính, hoặc ô/sheet đang được bảo vệ.\n(Google: ${msg})`;
  }
  if (/not supported for this document/i.test(msg)) {
    return 'File này là Excel (.xlsx) nằm trên Drive chứ không phải Google Sheets — không sửa ô qua API được.';
  }
  if (/Unable to parse range/i.test(msg)) {
    return `Không tìm thấy sheet/ô này trong bảng tính (sheet vừa bị đổi tên hoặc xoá?) — bấm ⟳ tải lại.\n(Google: ${msg})`;
  }
  if (status === 401) return `Google từ chối token (${msg}) — thử "🔗 Liên kết lại".`;
  return `Google Sheets API: ${msg}`;
}

const first = (rows: unknown[][] | undefined): string => {
  const v = rows?.[0]?.[0];
  return v === undefined || v === null ? '' : String(v);
};

/**
 * Nội dung GỐC của một ô — công thức ra công thức (`=SUM(A1:A3)`), số ra số chưa
 * định dạng. Bản xem trước chỉ có giá trị đã hiển thị, nên phải hỏi lại trước
 * khi cho sửa: không thì sửa một ô công thức là ghi đè nó bằng kết quả.
 */
export async function readCellRaw(
  accountId: string,
  spreadsheetId: string,
  sheet: string,
  cell: string,
): Promise<{ raw: string }> {
  const data = await sheetsFetch(accountId, spreadsheetId, a1Range(sheet, cell), {
    valueRenderOption: 'FORMULA',
    dateTimeRenderOption: 'FORMATTED_STRING',
  });
  return { raw: first(data.values) };
}

/**
 * Ghi MỘT ô, hiểu như người gõ tay (USER_ENTERED: `=A1+1` thành công thức, `12/3`
 * thành ngày, chuỗi rỗng = xoá ô). Trả về chữ Google hiển thị sau khi ghi.
 */
export async function writeCell(
  accountId: string,
  spreadsheetId: string,
  sheet: string,
  cell: string,
  value: string,
): Promise<{ text: string }> {
  if (value.length > MAX_CELL_CHARS) {
    throw new Error(`Nội dung quá dài (${value.length} ký tự) — một ô Google Sheets tối đa ${MAX_CELL_CHARS}.`);
  }
  const range = a1Range(sheet, cell);
  const data = await sheetsFetch(
    accountId,
    spreadsheetId,
    range,
    {
      valueInputOption: 'USER_ENTERED',
      includeValuesInResponse: 'true',
      responseValueRenderOption: 'FORMATTED_VALUE',
    },
    { method: 'PUT', body: { range, majorDimension: 'ROWS', values: [[value]] } },
  );
  return { text: first(data.updatedData?.values) };
}
