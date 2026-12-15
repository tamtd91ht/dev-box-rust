'use client';

// HỎI / BÁO / NHẬP trong app — thay cho window.confirm / alert / prompt.
//
// Ba hàm gốc của trình duyệt bị cấm trong repo (web/CLAUDE.md):
//   • Hộp thoại native nằm DƯỚI các guest <webview> (ở v2 là WebView2 con do Rust
//     đặt đè lên khung, ở v1 là tầng native của Electron). Guest vẽ đè lên hộp
//     thoại và giữ input, còn confirm/alert/prompt chặn ĐỒNG BỘ JS của trang →
//     không thấy, không bấm được, cả app như treo.
//   • Electron không hỗ trợ prompt() — trả null không báo gì.
//
// Ở đây mỗi lời gọi trả về một Promise; `components/DialogHost.tsx` (gắn một lần
// trong app/layout.tsx) vẽ hộp thoại HTML qua portal ra <body> và bật
// useModalOverWebview trong lúc hỏi để đẩy mọi guest ra khỏi màn hình.
//
//   if (!(await confirmDialog(`Xoá "${x}"?`))) return;
//   await alertDialog('Không lưu được: …');
//   const name = await promptDialog('Tên mới:', 'abc');   // null = Huỷ
//
// Nhiều lời gọi cùng lúc thì xếp hàng, hiện lần lượt.

export interface DialogOptions {
  /** Tiêu đề in đậm phía trên. Bỏ trống thì chỉ hiện nội dung. */
  title?: string;
  /** Nút đồng ý (mặc định "OK"). */
  okLabel?: string;
  /** Nút huỷ (mặc định "Huỷ"). */
  cancelLabel?: string;
  /** Nút đồng ý tô đỏ — thao tác xoá / không hoàn tác được. */
  danger?: boolean;
}

export type DialogRequest =
  | { id: number; kind: 'confirm'; message: string; opts: DialogOptions; resolve: (v: boolean) => void }
  | { id: number; kind: 'alert'; message: string; opts: DialogOptions; resolve: (v: void) => void }
  | {
      id: number;
      kind: 'prompt';
      message: string;
      defaultValue: string;
      opts: DialogOptions;
      resolve: (v: string | null) => void;
    };

let seq = 0;
const queue: DialogRequest[] = [];
const listeners = new Set<() => void>();

function push(req: DialogRequest) {
  queue.push(req);
  listeners.forEach((l) => l());
}

/** Hộp thoại đang chờ hiện (đầu hàng), hoặc null. Dùng bởi DialogHost. */
export function currentDialog(): DialogRequest | null {
  return queue[0] ?? null;
}

/** DialogHost gọi khi người dùng trả lời hộp thoại đầu hàng. */
export function finishDialog(id: number) {
  const i = queue.findIndex((r) => r.id === id);
  if (i >= 0) queue.splice(i, 1);
  listeners.forEach((l) => l());
}

export function subscribeDialogs(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Hỏi Có/Không. Huỷ, Esc, bấm ra ngoài → false. */
export function confirmDialog(message: string, opts: DialogOptions = {}): Promise<boolean> {
  return new Promise((resolve) => push({ id: ++seq, kind: 'confirm', message, opts, resolve }));
}

/** Báo một dòng, chờ người dùng bấm OK. */
export function alertDialog(message: string, opts: DialogOptions = {}): Promise<void> {
  return new Promise((resolve) => push({ id: ++seq, kind: 'alert', message, opts, resolve }));
}

/** Xin một dòng chữ. Huỷ / Esc → null (giống window.prompt). */
export function promptDialog(message: string, defaultValue = '', opts: DialogOptions = {}): Promise<string | null> {
  return new Promise((resolve) => push({ id: ++seq, kind: 'prompt', message, defaultValue, opts, resolve }));
}
