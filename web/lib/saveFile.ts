// Lưu file do trình duyệt dựng ra (.xlsx báo cáo…) — cho người dùng CHỌN NƠI LƯU.
//
// Dùng File System Access API (`showSaveFilePicker`) có sẵn trong WebView2 / Chromium: hộp "Save As" của hệ điều
// hành, không cần lệnh IPC nào. Trình duyệt chỉ cho mở hộp này ngay sau một cú bấm của người dùng (transient
// activation, vài giây) — nên luồng xuất phải HỎI NƠI LƯU TRƯỚC rồi mới tải dữ liệu, không hỏi sau khi đã chờ
// cả phút. Hỏi trước còn tốt hơn cho người dùng: bấm Huỷ ở hộp lưu thì chưa có request nào bị bắn đi.
//
// Không có API (trình duyệt lạ) hoặc bị từ chối → rơi về cách cũ: tải xuống thư mục Downloads.
// Hộp lưu nhớ thư mục lần trước theo `id` (trình duyệt tự nhớ, không lưu gì ở app). Browser-only.

export interface SaveTarget {
  /** Tên file thật sự sẽ ghi (người dùng có thể đã đổi tên trong hộp lưu). */
  name: string;
  /** true = người dùng đã chọn nơi lưu; false = tải xuống Downloads như cũ. */
  picked: boolean;
  write: (blob: Blob) => Promise<void>;
}

interface PickerHandle {
  name: string;
  createWritable: () => Promise<{ write: (b: Blob) => Promise<void>; close: () => Promise<void> }>;
}
type Picker = (opts: {
  suggestedName: string;
  id?: string;
  startIn?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}) => Promise<PickerHandle>;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Tải xuống kiểu cũ (thẻ <a download>) — vào thư mục Downloads. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const fallback = (filename: string): SaveTarget => ({
  name: filename,
  picked: false,
  write: async (blob) => downloadBlob(blob, filename),
});

/**
 * Mở hộp "Lưu thành" cho file .xlsx. PHẢI gọi ngay trong handler của cú bấm (trước mọi `await` dài).
 * Trả null khi người dùng bấm Huỷ ở hộp lưu — nơi gọi nên dừng luôn, coi như chưa xuất.
 */
export async function pickSaveTarget(suggestedName: string): Promise<SaveTarget | null> {
  const picker = (typeof window !== 'undefined' ? (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker : undefined);
  if (!picker) return fallback(suggestedName);
  let handle: PickerHandle;
  try {
    handle = await picker.call(window, {
      suggestedName,
      id: 'devbox-export',
      startIn: 'downloads',
      types: [{ description: 'Excel (.xlsx)', accept: { [XLSX_MIME]: ['.xlsx'] } }],
    });
  } catch (e) {
    // AbortError = người dùng tự đóng hộp lưu. Lỗi khác (hết hạn cú bấm, bị chính sách chặn) → cách cũ.
    if ((e as { name?: string }).name === 'AbortError') return null;
    return fallback(suggestedName);
  }
  return {
    name: handle.name,
    picked: true,
    write: async (blob) => {
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
    },
  };
}
