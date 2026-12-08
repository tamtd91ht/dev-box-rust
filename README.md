# VHS DevBox v2 — vỏ Rust (Tauri) thay cho Electron

Bản v2 của `../vhs-dev-box`, mục tiêu là **tốn ít RAM/CPU hơn**, để máy bớt treo và lag.

```
vhs-dev-box-v2/
├── src-tauri/   vỏ desktop Rust: cửa sổ WebView2 + gateway HTTP + các /api đã port
└── web/         Next app chép từ v1 (UI React + các /api chưa port)
```

## Kiến trúc

```
 Cửa sổ Tauri (WebView2 có sẵn trong Windows)
        │  http://127.0.0.1:3210  (origin cố định)
        ▼
 Gateway Rust (axum, cùng tiến trình với cửa sổ)
   ├─ /api/redis, /api/redis-connections   → Rust trả lời thẳng
   ├─ /__devbox/status, /__devbox/logs     → trạng thái vỏ desktop
   └─ mọi đường khác                       → Next sidecar 127.0.0.1:3211
                                              (UI + /api chưa port)
```

- **UI không phải sửa.** React vẫn gọi `/api/*` cùng origin như trước. Route nào
  port xong thì gateway tự trả lời, route chưa port thì chuyển sang Next.
- **`window.desktopApi.fetch`** (cầu dùng trong `lib/apiFetch.ts`) đi qua IPC
  Tauri vào thẳng router trong cùng tiến trình. Cầu này không mở socket, nên
  không bị giới hạn 6 socket/host của Chromium.
- **Next sidecar chạy bằng Node hệ thống**, ở chế độ `next start` (prod). Node
  nằm trong Job Object của app: app chết kiểu gì thì Node cũng chết theo.
- **Thu nhỏ cửa sổ thì WebView2 hạ bộ nhớ** (`MemoryUsageTargetLevel=Low`), nhưng
  script vẫn chạy, nên automation và Monitor không bị dừng.

## Chạy

Cần: Rust (MSVC), Node 20+, WebView2 Runtime (Windows 11 có sẵn).

```bash
cd web && npm install && npm run build   # lần đầu (app tự build nếu thiếu .next)
cd ../src-tauri && cargo run             # bản debug, có console log
cargo build --release                    # → src-tauri/target/release/vhs-devbox.exe
```

### Chạy thẳng từ repo (cách dùng hằng ngày)

`cargo build --release` trong `src-tauri/` rồi mở `src-tauri\target\release\vhs-devbox.exe` một lần:
exe tự tạo shortcut **"VHS DevBox 2"** ở Start Menu (+ Desktop lần đầu), kèm AppUserModelID
`com.vihat.vhs-devbox` cho toast, và đăng ký "Open with → VHS DevBox 2" cho các đuôi file
(`open_with.rs`, cùng khoá HKCU với `installer-hooks.nsh`). App đọc `web\.env.local` và `web\configs\` của repo mỗi lần mở.
Thêm tính năng thì **chỉ cần đóng rồi mở lại app**: lúc mở, vỏ tự làm cho code mới nhất của
repo chạy được (`src-tauri/src/autobuild.rs`). Màn hình chờ hiện bước đang chạy và log.

| Thứ tự | Đổi gì | App tự làm | Nguồn ⟶ sản phẩm (so mtime) |
|---|---|---|---|
| 1 | Rust (`src-tauri/src`, `shim`, `capabilities`, `Cargo.*`, `build.rs`…) | `cargo build --release`, rồi mở lại bằng exe mới | `RUST_SOURCES` ⟶ exe đang chạy |
| 2 | `web/package.json`, `package-lock.json` | `npm install` (npm-cli.js cạnh node.exe) | ⟶ `web/node_modules/.package-lock.json` |
| 3 | Code giao diện (`app`, `components`, `lib`, `public`…) | `next build` (chỉ chế độ Prod) | `WEB_SOURCES` ⟶ `web/.next/BUILD_ID` |

- **Một quy tắc duy nhất: nguồn mới hơn sản phẩm thì làm lại.** Tính cả mtime thư mục, nên xoá
  một file cũng bị nhận ra. Không có file stamp riêng: build tay (`npm run build`, `cargo build --release`)
  cũng được tính, mở app không build lại lần nữa.
- **Build Rust khi exe đang chạy**: exe được đổi tên thành `vhs-devbox.exe.old` rồi chép lại một bản ở
  tên cũ, sau đó cargo ghi đè bản chép đó. Build bị ngắt giữa chừng thì shortcut vẫn mở được bản cũ.
  Lần mở sau tự xoá `.old`.
- **Build Rust lỗi** thì app vẫn chạy bản cũ, hiện toast và ghi log (`/__devbox/logs`). Nó cũng để lại
  dấu `target/release/vhs-devbox.build-failed`, nên lần mở sau không build lại cùng một đống code lỗi.
  Sửa code xong (mtime mới hơn dấu) thì nó thử lại.
- Cần `cargo` trên PATH (hoặc `%USERPROFILE%\.cargo\bin`). Không có cargo thì bỏ qua bước 1.
- **Bản cài không bao giờ tự cài / build** (`config::is_installed`): nó chỉ có `node_modules` production
  và không có cargo. Bản cài thiếu `web\.next` thì báo cài lại.
- Đổi `.env.local` **không** kích hoạt build: cờ server được đọc lúc chạy.

Muốn build tay khi app đang mở thì làm như vỏ: đổi tên `vhs-devbox.exe` thành `vhs-devbox.exe.old`
rồi `cargo build --release`.

`find_root` bỏ qua `target/<profile>/web` (bản sao do build bộ cài để lại) để luôn lấy `web/` của repo.

### Bộ cài Windows (.exe)

```powershell
powershell -ExecutionPolicy Bypass -File build-installer.ps1   # -SkipWebBuild nếu web/ đã build
# → src-tauri\target\release\bundle\nsis\VHS DevBox 2_<version>_x64-setup.exe
```

Bộ cài NSIS cài theo user (không cần admin), tên hiển thị **"VHS DevBox 2"** để không đè
shortcut Start Menu "VHS DevBox" của v1. Nó mang theo `web\` đã build + `node_modules`
production và `node\node.exe`, nên máy đích không cần cài Node. Không đóng gói
`.env.local`, `configs\*` (trừ `*.shared.json`), `data\`.

Bản cài (nhận ra nhờ `uninstall.exe` cạnh exe, `config::is_installed`) đọc cấu hình ở thư mục
dữ liệu người dùng `%LOCALAPPDATA%\com.vihat.vhs-devbox\`: `.env.local` ở đó, và
`DEVBOX_CONFIG_DIR` mặc định trỏ vào `configs\` ở đó (lần đầu chép `*.shared.json` đi kèm sang).
Nhờ vậy gỡ / cài đè không mất cấu hình. Muốn dùng y như v1 thì chép `.env.local` (và nếu cần
`configs\`) của v1 vào thư mục đó. Bản cài cũng đặt `DEVBOX_INSTALLED=1`: nút Cập nhật không
chạy `git pull` mà hướng dẫn cài đè bộ cài mới.

Cấu hình bundle nằm ở `src-tauri/tauri.installer.conf.json`, chỉ dùng khi build bộ cài.

File `.exe` tự tìm thư mục `web/` bằng cách đi ngược lên từ chỗ nó nằm. Có thể
đặt `DEVBOX_ROOT` để chỉ định thẳng.

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `DEVBOX_PORT` | 3210 | Cổng gateway = origin của UI. Đổi cổng thì mất localStorage của UI. |
| `DEVBOX_NEXT_PORT` | 3211 | Cổng nội bộ của Next |
| `DEVBOX_NEXT_MODE` | chế độ đã lưu, không có thì `prod` | `dev` (`next dev`, hot reload, tốn RAM hơn nhiều) hoặc `turbo` (`next dev --turbopack`). Thắng chế độ chọn ở nút footer (`%LOCALAPPDATA%\com.vihat.vhs-devbox\server-mode.json`). |
| `DEVBOX_NODE` | `node\node.exe` cạnh `web\` nếu có, không thì `node` | Đường dẫn node.exe |
| `DEVBOX_ROOT` | tự tìm | Thư mục chứa `web/` |
| `DEVBOX_SUSPEND_SECS` | 300 | Webview tab Browser/Links bị ẩn quá số giây này thì cho ngủ (`TrySuspend`). `0` = không bao giờ. Không áp cho Workspace. |
| `DEVBOX_V1_LOCAL_STATE` | tự tìm | File `Local State` của v1, dùng để lấy khoá giải mã mật khẩu đã lưu ở v1 |
| `DEVBOX_V1_EXTENSIONS` | tự tìm | `extensions.json` của v1, chép sang v2 ở lần chạy đầu |

Cờ của từng tab (`REDIS_TOOL_ENABLED`, …) vẫn đặt trong `web/.env.local`. Rust và
Next đọc chung file này. Registry kết nối nằm ở `web/configs/`, cùng định dạng
với v1.

## Tiến độ port

| Phần | Trạng thái |
|---|---|
| Vỏ desktop: cửa sổ, Job Object, trang chờ, cầu `desktopApi` | ✅ Rust |
| Redis: connections CRUD, test/ping/stats/scan/lookup/value/setTtl/set/del | ✅ Rust |
| Redis: chạy lệnh, các bộ chẩn đoán Monitor, cờ key-miss | ↪ Next (chuyển tiếp) |
| Kafka, Mongo, PG, ES, Rabbit, Git, … | ↪ Next |
| Tab Workspace (Zalo/Telegram…), Browser, Links: `<webview>` giả lập trên WebView2 con | ✅ Rust |
| Niêm phong mật khẩu (tương thích safeStorage v1), phím tắt trong guest | ✅ Rust |
| Extension trình duyệt: danh sách, nạp/tắt/gỡ/nạp lại, popup, `chrome.tabs`/`chrome.cookies` | ✅ Rust |
| fetchImage (avatar), xuất Google Doc + link ẩn, htmlToPdf, 🔕 tắt thông báo, openRemote | ✅ Rust (`features/`) |
| Chụp vùng cửa sổ chính cho trợ lý AI, cửa sổ terminal rời, nháy taskbar khi Monitor critical | ✅ Rust (`features/`) |
| Khởi động lại, Nạp lại sạch (kể cả xoá cache build), chế độ server Prod/Dev/Turbo, cài đặt tải file | ✅ Rust (`features/`) |
| Dịch nổi (Ctrl+Shift+Y, kéo chấm, chừa chỗ cho trợ lý AI) | ✅ Rust (`translate.rs`) |
| Mở file từ Explorer ("Open with", một app duy nhất), kéo thả file vào cửa sổ | ✅ Rust + hook NSIS |
| Ctrl+click / chuột giữa trong Links mở tab trong app | ✅ Rust |
| Nút "文 Dịch" cạnh chữ bôi đen trong guest | ✅ Rust (`guests.rs`, isolated world `dbx-tf`) |
| Menu chuột phải "Dịch" | ❌ chưa có (dùng nút 文 hoặc Ctrl+Shift+Y) |
| Toast Windows khi Monitor critical | ✅ Rust (`features/notify.rs`, `tauri-winrt-notification`) |
| DevTools dock trong khung | ⛔ WebView2 không nhúng được DevTools vào webview — giữ cửa sổ DevTools rời |

### `<webview>` trên WebView2

v1 dùng thẻ `<webview>` của Electron. WebView2 không có thẻ này, nên v2 giả lập nó:

- `src-tauri/shim/webview.js` được nạp vào trang chính, cho `document.createElement(webview)`
  trả về phần tử có đủ API mà UI dùng (`executeJavaScript`, `loadURL`, `getWebContentsId`,
  sự kiện `did-navigate`, `page-title-updated`, `found-in-page`…). Mỗi khung hình phần tử
  báo vị trí của nó, Rust đặt một **WebView2 con** (`Window::add_child`) đè đúng chỗ đó.
  Component React không phải sửa. CSS đẩy webview ra khỏi màn hình khi mở modal vẫn chạy như cũ.
- **Mỗi partition là một profile WebView2**, cùng một browser process: cookie tách
  riêng, nhưng không tốn thêm một Chromium cho mỗi tài khoản. Partition không có `persist:` thì dùng incognito.
- **Tiết kiệm RAM khi ẩn**: webview bị ẩn được hạ `MemoryUsageTargetLevel=Low`. Tab Browser/Links
  ẩn quá `DEVBOX_SUSPEND_SECS` thì cho ngủ hẳn. **Workspace (`ws-*`, `zaloapi-*`) chỉ bị đẩy
  ra khỏi màn hình**, không bị giảm tốc và không bị cho ngủ, vì automation chạy trong trang.
- Chạy JS trong frame, chụp màn hình, gửi phím, lấy cookie: dùng DevTools Protocol
  (`CallDevToolsProtocolMethod`). Sự kiện từ Rust về trang đi qua `window.__dvbxWv`.
- **Profile v2 là profile mới.** Zalo, Telegram… phải đăng nhập lại một lần. Mật khẩu
  đã niêm phong ở v1 vẫn giải mã được (khoá lấy từ `Local State` của v1, bọc DPAPI).

### Extension trình duyệt (tab Browser)

- Chỉ nạp vào profile `browser-*`. Workspace, Links, Google viewer không bao giờ có extension.
- **Danh sách** nằm ở `%LOCALAPPDATA%\com.vihat.vhs-devbox\extensions\extensions.json`, cùng
  định dạng v1, thêm trường `wv2Id`. Lần đầu chạy, danh sách được **chép từ v1** nếu có.
  Nếu file này hỏng, app báo lỗi và không bao giờ ghi đè.
- WebView2 nạp extension **vào profile** (`ICoreWebView2Profile7::AddBrowserExtension`), và
  profile nhớ extension qua các lần mở app. Vì vậy `extensions.rs` không nạp lại mỗi lần khởi
  động mà **đồng bộ** profile với danh sách: thiếu thì thêm, tắt thì `Enable(false)` (giữ dữ
  liệu), gỡ khỏi danh sách thì gỡ khỏi profile. "Nạp lại" gỡ hết rồi thêm lại để đọc code mới.
- Đây là bộ extension Chromium thật: content script, `chrome.storage` (cả `sync`),
  `chrome.runtime`, service worker MV3, `chrome.cookies` đều là hàng thật.
- **Popup** (nút trên thanh công cụ) là một guest mở `chrome-extension://<id>/popup.html`.
  `extensions::POPUP_JS` được tiêm vào trước script của popup qua `initialization_script`:
  - `chrome.tabs` được thay bằng tab giả lập mang URL của tab đang xem, vì `chrome.tabs`
    thật sẽ coi chính popup là tab.
  - `chrome.cookies` chỉ được vá khi extension không xin quyền `cookies`.
  - `tabs.update` / `tabs.create` / bấm link trong popup đều không điều hướng chính popup:
    URL http(s) được đẩy ra tab Browser, mọi thứ khác bị chặn.
  - Cầu về Rust là binding CDP `__dvbxExt`. Binding này được gắn lúc `DOMContentLoaded`,
    vì trang extension chạy ở tiến trình khác với lúc guest còn ở about:blank.
- Bật extension là tuỳ chọn môi trường WebView2, nên cửa sổ chính và mọi guest đều phải bật
  (cùng thư mục dữ liệu thì phải cùng tuỳ chọn). Bật chỉ *cho phép* extension, không tốn gì
  khi profile chưa nạp extension nào.

### Tab Browser khôi phục phiên kiểu "lazy"

Mở lại app thì thanh tab hiện đủ các tab cũ, nhưng **chỉ tab đang xem được tạo webview**.
Tab nào được bấm vào thì mới tải (giống Chrome). Trước đây 15 tab khôi phục là 15 tiến trình
renderer chạy ngay lúc mở app.

### Ghi chú các tính năng desktop đã port

- **Tải bằng phiên của guest** (avatar, xuất Google Sheets/Docs): CDP `Network.loadNetworkResource`
  trên chính guest. Không có CORS, gửi đúng cookie. `fetchImage` cần tài khoản Workspace đó đang mở (có guest).
- **🔕**: chặn ở sự kiện `NotificationReceived` (WebView2 ≥ 1.0.2420), đọc cờ mỗi lần nên bật/tắt ăn ngay.
- **Dịch nổi**: webview con trong suốt label `tf`. Guest tạo sau vẽ đè lên nó, nên mỗi lần tạo guest
  thì `translate::raise` đưa nó lên lại. Lệnh `tf_*` chỉ nhận từ view `tf` (`tf_inset` chỉ từ `main`).
- **Nút 文 Dịch**: script chạy trong isolated world `dbx-tf` (trang không đụng được), bấm nút thì in
  dòng console có token `key_mark()`; `guest_events.rs` bắt dòng đó rồi `translate::open_with`.
  Script đăng ký bằng `Page.addScriptToEvaluateOnNewDocument` **phải có `Page.enable` trước**, không
  thì sang trang mới là mất (lỗi này từng làm hỏng cả phím tắt tab Browser).
- **Toast critical**: chỉ hiện khi cửa sổ chính không ở trước mặt, tối đa 1 cái / 15 giây, bấm vào thì
  mở app + Monitor. Bản cài dùng AUMID = identifier (shortcut Start Menu do NSIS tạo); chạy dev thì
  mượn AUMID của PowerShell.
- **Khởi động lại**: Job Object có `BREAKAWAY_OK`. Bản mới được tạo với `CREATE_BREAKAWAY_FROM_JOB`
  và cờ `--dvbx-wait=<pid>`, chờ bản cũ thoát rồi mới lấy khoá single-instance và cổng.
- **"Open with"**: bộ cài ghi `OpenWithProgids` cho ProgID `VhsDevBox2.Document` (HKCU, không giành
  mặc định, xem `src-tauri/windows/installer-hooks.nsh`). Lần chạy thứ hai chuyển argv sang bản đang chạy.
- **Kéo thả file**: WebView2 không cho trang biết đường dẫn thật (`pathForFile` trả `''`). Vỏ bắt sự kiện
  thả native và đưa từng file qua kênh "Open with", nên vùng thả trong trang không còn đổi màu khi rê file.
- **Ctrl+click**: WebView2 không báo "mở tab nền", nên `GUEST_INIT` tự mở link với dấu `#__dvbxbg:` và
  Rust gỡ dấu trước khi định tuyến.

## Quy tắc chung (để các commit không đá nhau)

Mỗi việc chỉ có **một chỗ quyết định**. Thêm tính năng thì sửa đúng chỗ đó, đừng viết thêm
một quy tắc song song ở nơi khác.

| Việc | Chỗ duy nhất |
|---|---|
| Khi nào `npm install` / `next build` / `cargo build` lúc mở app | `src-tauri/src/autobuild.rs` (`WEB_SOURCES`, `RUST_SOURCES`, `deps_stale`, `web_stale`, `rust_job`) |
| Thứ tự các bước lúc khởi động (Rust → npm → next build → next start) | `Sidecar::spawn` / `Sidecar::run` trong `sidecar.rs` |
| Nút Cập nhật báo cần làm gì sau `git pull` | `decideFollowUp` trong `web/lib/selfUpdate.ts` (v2 chỉ còn `restart` / `reload`, vì mở lại app là đủ) |
| Mở lại app (nút Khởi động lại, sau build Rust) | `features::relaunch` / `relaunch_exe`, luôn mở exe ở tên thật (`autobuild::canonical_exe`) |
| Ai được gọi lệnh IPC | `capabilities/default.json`, khai theo **webview** (`main`, `tf`, `term-*`) |
| Bản cài hay bản repo | `config::is_installed` (có `uninstall.exe` cạnh exe) |

- **Thêm lệnh IPC mới**: viết `#[tauri::command]` trong module hợp chủ đề dưới `src/features/`
  (`guest_fetch`, `remote`, `notify`, `app_windows`, `lifecycle`, `downloads`, `shortcuts`), hoặc tạo module
  mới, rồi khai ở **cả ba chỗ**: `generate_handler!` trong `main.rs`, `build.rs`, `capabilities/default.json`.
  Thiếu chỗ nào thì lệnh bị chặn mà không báo gì rõ ràng.
- **Capability khai theo webview, không theo cửa sổ.** Guest (`guest-N`, trang web ngoài) là webview
  con nằm *trong* cửa sổ `main`. Khai `"windows": ["main"]` là guest cũng có quyền gọi mọi lệnh, chỉ
  còn danh sách URL `127.0.0.1` chặn: guest mở `http://127.0.0.1:xxxx` là gọi được hết. Webview mới
  của app cần IPC thì thêm label của nó vào `"webviews"`. Guest thì không bao giờ được thêm.
- **Thêm thư mục nguồn mới** cho `web/` (vd `web/hooks/`) hoặc `src-tauri/` thì thêm vào
  `WEB_SOURCES` / `RUST_SOURCES`, không thì sửa trong đó mà mở app không build lại. Thư mục sinh ra
  lúc build (như `gen/`, `permissions/autogenerated`) thì **không** thêm, kẻo build lại mãi.
- **Đừng thêm bước build / cài ở chỗ khác** (script, nút UI, hook…). Cần thì thêm vào `autobuild.rs`
  và gọi từ `Sidecar::spawn`.

## Cách port tiếp một nhóm route

1. Đọc `web/app/api/<x>/route.ts` và `web/lib/<x>*.ts`. Giữ **nguyên hợp đồng
   JSON** (tên field, mã HTTP, thông báo lỗi).
2. Viết `src-tauri/src/<x>/`, rồi gắn `routes()` vào `gateway::build`.
3. Action nào chưa kịp port thì gọi `forward_bytes` sang Next, như `redis/mod.rs`.
4. Response của Rust có header `x-devbox-backend: rust`, response từ Next có
   `x-devbox-backend: next`. Dùng header này để kiểm tra route đang chạy ở đâu.
