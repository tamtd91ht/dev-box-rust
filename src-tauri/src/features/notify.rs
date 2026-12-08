//! 🔕 tắt thông báo Workspace, cảnh báo critical của Monitor (nháy taskbar + toast).

use super::*;

// ── 🔕 Tắt thông báo theo tài khoản Workspace ─────────────────────────────────

#[derive(Default)]
struct NotifMuted {
    all: bool,
    parts: HashSet<String>,
}

fn notif_state() -> &'static Mutex<NotifMuted> {
    static S: std::sync::OnceLock<Mutex<NotifMuted>> = std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

/// Chỉ quản partition Workspace (ws-*): browser/links/google không có nút 🔕.
pub fn notif_allowed(partition: &str) -> bool {
    let key = bare(partition);
    if !key.starts_with("ws-") {
        return true;
    }
    let s = notif_state().lock().unwrap();
    !s.all && !s.parts.contains(key)
}

#[tauri::command]
pub fn ws_set_notif_muted(partitions: Option<Vec<String>>, all: Option<bool>) -> Value {
    let mut s = notif_state().lock().unwrap();
    s.all = all.unwrap_or(false);
    s.parts = partitions.unwrap_or_default().iter().map(|p| bare(p).to_string()).collect();
    json!({ "ok": true })
}

// ── Cảnh báo critical của Monitor ─────────────────────────────────────────────

/// Cửa sổ không ở trước mặt → nháy nút taskbar tới khi người dùng quay lại, kèm
/// một toast Windows (tối đa một toast mỗi 15s: chập chờn đỏ/xanh thì chỉ nháy).
/// Bấm toast → đưa app lên và mở tab Monitor (kênh `alert:open`).
#[tauri::command]
pub fn app_alert_critical(app: AppHandle, title: Option<String>, body: Option<String>) {
    let Some(w) = app.get_window("main") else { return };
    if w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
        return;
    }
    let _ = w.request_user_attention(Some(tauri::UserAttentionType::Critical));

    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    {
        let mut last = LAST.lock().unwrap();
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(15)) {
            return;
        }
        *last = Some(std::time::Instant::now());
    }
    let title = title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "DevBox Monitor".into());
    let body = body.unwrap_or_default();
    // WinRT chặn vài chục ms — không làm trên luồng gọi lệnh.
    std::thread::spawn(move || {
        if let Err(e) = show_toast(&app, &title, &body) {
            eprintln!("[devbox] toast lỗi: {e}");
        }
    });
}

/// Báo người dùng bằng toast Windows (không chặn luồng gọi). Dùng cho thông báo của vỏ
/// desktop, ví dụ build lõi Rust thất bại lúc mở app.
pub fn notify_user(app: &AppHandle, title: &str, body: &str) {
    let (app, title, body) = (app.clone(), title.to_string(), body.to_string());
    std::thread::spawn(move || {
        if let Err(e) = show_toast(&app, &title, &body) {
            eprintln!("[devbox] toast lỗi: {e}");
        }
    });
}

/// AppUserModelID của toast. Bản cài / bản chạy từ `target/release` của repo: shortcut Start Menu mang ID
/// `com.vihat.vhs-devbox` → toast hiện tên + icon app, bấm toast mà app đã tắt thì
/// Windows mở lại app. Chạy từ source (không có shortcut, không có uninstall.exe): mượn ID của PowerShell
/// để toast vẫn hiện được.
#[cfg(windows)]
fn toast_app_id(app: &AppHandle) -> String {
    if crate::config::is_installed() || runs_from_repo_release() {
        app.config().identifier.clone()
    } else {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    }
}

#[cfg(windows)]
fn show_toast(app: &AppHandle, title: &str, body: &str) -> R<()> {
    use tauri_winrt_notification::{Sound, Toast};
    let h = app.clone();
    Toast::new(&toast_app_id(app))
        .title(title)
        .text1(body)
        .sound(Some(Sound::Default))
        .on_activated(move |_| {
            if let Some(w) = h.get_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            crate::guests::emit_channel(&h, "alert:open", json!(null));
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn show_toast(_: &AppHandle, _: &str, _: &str) -> R<()> {
    Ok(())
}
