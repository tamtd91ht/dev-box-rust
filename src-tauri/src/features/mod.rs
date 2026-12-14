//! Các tính năng desktop còn lại của v1 (electron/main.cjs), port sang WebView2:
//!
//!   • fetchImage / exportGoogleDoc / googleLinks: tải bằng PHIÊN của guest qua CDP
//!     `Network.loadNetworkResource` (tầng mạng của trình duyệt, không có CORS, gửi
//!     đúng cookie), thay cho `net.request` / `session.fetch` của Electron.
//!   • htmlToPdf: guest ẩn tắt JS, `Page.setDocumentContent` + `Page.printToPDF`.
//!   • openRemote: bật client điều khiển từ xa theo bảng khai sẵn (renderer không
//!     đưa được đường dẫn .exe).
//!   • 🔕 tắt thông báo theo partition Workspace (`NotificationReceived` của WebView2).
//!   • Chụp vùng cửa sổ chính cho trợ lý AI, cửa sổ terminal rời, nháy taskbar khi
//!     Monitor báo critical, khởi động lại / dọn cache / chế độ server, cài đặt tải file.
//!
//! Hợp đồng JSON giữ nguyên như IPC của v1 để UI không phải sửa.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State, Webview, WebviewUrl, WebviewWindowBuilder};

use crate::config::{self, NextMode};
use crate::guest_events::cdp;
use crate::guests::{CreateOpts, SharedGuests};

type R<T> = Result<T, String>;

mod app_windows;
mod downloads;
mod guest_fetch;
mod lifecycle;
mod notify;
mod open_link;
mod remote;
mod shortcuts;

pub use app_windows::*;
pub use downloads::*;
pub use guest_fetch::*;
pub use lifecycle::*;
pub use notify::*;
pub use open_link::*;
pub use remote::*;
pub use shortcuts::*;

/// Thông tin chung cho các lệnh cần mở cửa sổ mới / đọc thư mục app.
pub struct AppInfo {
    pub gateway_url: String,
    /// Script tiêm vào cửa sổ của app (cầu desktopApi + shim `<webview>`).
    pub init_js: String,
    pub next_mode: NextMode,
}

async fn cdp_json(wv: &Webview, method: &str, params: Value) -> R<Value> {
    let s = cdp(wv, method, &params.to_string()).await?;
    serde_json::from_str(&s).map_err(|e| format!("{method}: {e}"))
}

/// Có hạn: guest đang đóng băng / tải dở có thể không bao giờ trả lời (v1: withDeadline).
async fn deadline<T>(secs: u64, label: &str, f: impl std::future::Future<Output = R<T>>) -> R<T> {
    tokio::time::timeout(Duration::from_secs(secs), f).await.map_err(|_| format!("{label}: hết thời gian chờ"))?
}

fn bare(partition: &str) -> &str {
    partition.strip_prefix("persist:").unwrap_or(partition)
}

/// `^(persist:)?ws-(?!google-viewer)[a-z0-9-]+$` của v1.
fn is_workspace_partition(partition: &str) -> bool {
    let p = bare(partition);
    p.starts_with("ws-")
        && p != "ws-google-viewer"
        && p.len() > 3
        && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_partition_rule() {
        assert!(is_workspace_partition("persist:ws-zalo-1"));
        assert!(!is_workspace_partition("persist:ws-google-viewer"));
        assert!(!is_workspace_partition("persist:browser-1"));
        assert!(!is_workspace_partition("ws-a/b"));
    }
}
