# VHS DevBox v2 — ghi chú cho agent

Bản port của `../vhs-dev-box` (Electron + Next) sang vỏ **Tauri 2 / Rust**. Mục
tiêu số một là **giảm RAM/CPU** trên máy người dùng. Kiến trúc và tiến độ port
xem `README.md`.

- `src-tauri/`: vỏ desktop + gateway axum (cổng 3210) + các `/api` đã port sang
  Rust. Route chưa port được chuyển tiếp sang Next sidecar (cổng 3211).
- `web/`: Next app chép từ v1. Ghi chú riêng của nó ở `web/CLAUDE.md` (tab Ảnh,
  quy ước CHANGELOG…) vẫn còn hiệu lực. Các đoạn nói về Electron
  (`electron/main.cjs`, preload) thì ở v2 tương ứng với `src-tauri/`.
- `<webview>` và `window.workspace` được giả lập: JS ở `src-tauri/shim/webview.js`,
  Rust ở `guests.rs` (tạo/vị trí/ngủ), `guest_events.rs` (sự kiện COM, CDP),
  `commands.rs` (lệnh IPC). Thêm lệnh IPC mới thì phải khai cả ở `build.rs` và
  `capabilities/default.json`, không thì bị chặn.
- Các API desktop còn lại của v1 (fetchImage, xuất Google, htmlToPdf, openRemote, 🔕,
  terminal rời, desktopUpdate, downloadPrefs, "Open with") ở `features.rs`. Dịch nổi ở
  `translate.rs`. Thử các API này trong app thật: chạy exe với
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` rồi gọi
  `window.workspace.*` trong trang chính qua CDP.
- Extension của tab Browser nằm ở `extensions.rs` (đồng bộ profile ↔ `extensions.json`,
  shim popup `POPUP_JS`). Shim popup phải đi qua `initialization_script`: script đăng ký
  bằng CDP `Page.addScriptToEvaluateOnNewDocument` không chạy chắc chắn trên
  `chrome-extension://`. `browser_extensions_enabled(true)` phải bật ở MỌI webview
  (cửa sổ chính + guest), vì đó là tuỳ chọn môi trường dùng chung thư mục dữ liệu.

## Quy ước

- Port một route thì **giữ nguyên hợp đồng JSON** của route Next cũ, để UI không
  phải sửa. Action chưa port thì `forward_bytes` sang Next, không trả lỗi.
- Giữ nguyên mô hình an toàn của bản TS: SCAN chứ không KEYS, ba lớp khoá cho
  lệnh ghi, audit log, password không bao giờ trả về trình duyệt.
- Rust đọc chung `web/.env.local` và `web/configs/*.json` với Next. Đổi định dạng
  file thì cả hai bên phải đọc được.
- Không dùng `TrySuspend` cho cửa sổ chính, cũng như cho guest Workspace
  (`ws-*`, `zaloapi-*`): automation/Monitor chạy trong trang. Workspace ẩn chỉ đẩy
  ra khỏi màn hình (`keep_running` trong `guests.rs`).
- Khi cửa sổ đã có webview con, `get_webview_window("main")` trả `None`: dùng
  `get_webview("main")`.
- Người dùng chạy app từ `src-tauri	argeteleasehs-devbox.exe` của repo (shortcut "VHS DevBox 2"),
  không dùng bộ cài: sửa Rust xong thì đổi tên exe đang chạy thành `.old` rồi `cargo build --release`,
  sửa `web/` thì app tự build lại khi mở. Xem README "Chạy thẳng từ repo".
- Kiểm tra: `cargo test` trong `src-tauri/`. Sửa `web/` thì `npm run build` trong `web/`
  (sidecar chạy `next start`). Thử app thật xong thì đóng bằng WM_CLOSE (`taskkill`
  không `/F`): giết cứng thì localStorage của UI chưa kịp ghi xuống đĩa. Để biết route đang chạy ở Rust hay
  Next, xem header `x-devbox-backend`.
