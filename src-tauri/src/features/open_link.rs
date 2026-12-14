//! Mở link ra CHROME bên ngoài (hộp "Mở liên kết ở đâu?" khi bấm link trong Zalo…).
//!
//! Gọi thẳng `chrome.exe <url>`: Chrome là ứng dụng một-phiên-bản, nên
//!   · Chrome đang mở  → tiến trình mới chỉ chuyển URL cho cửa sổ đang có (tab mới) rồi thoát;
//!   · Chrome chưa mở  → khởi động Chrome với đúng URL đó.
//! Không thấy Chrome trên máy thì rơi về trình duyệt MẶC ĐỊNH (ShellExecute) và báo
//! `via: "default"` để UI nói rõ cho người dùng.
//!
//! Chỉ nhận http(s): URL lấy từ trang web trong guest, không được biến thành tham số
//! dòng lệnh tuỳ ý cho Chrome (`--flag`), nên còn chặn cả URL bắt đầu bằng `-`.

use super::*;

const APP_PATHS: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe";

#[cfg(windows)]
fn reg_default(root: windows::Win32::System::Registry::HKEY, key: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_SZ};
    let k: Vec<u16> = key.encode_utf16().chain(std::iter::once(0)).collect();
    let mut buf = vec![0u16; 1024];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe { RegGetValueW(root, PCWSTR(k.as_ptr()), PCWSTR::null(), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr().cast()), Some(&mut len)) };
    if r.is_err() {
        return None;
    }
    let chars = (len as usize / 2).saturating_sub(1).min(buf.len());
    let s = String::from_utf16_lossy(&buf[..chars]).trim().trim_matches('"').to_string();
    (!s.is_empty()).then_some(s)
}

/// Đường dẫn chrome.exe: App Paths (HKCU rồi HKLM — bản cài theo user hay cho cả máy),
/// sau đó các thư mục cài mặc định.
pub fn chrome_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            if let Some(p) = reg_default(root, APP_PATHS).map(PathBuf::from).filter(|p| p.is_file()) {
                return Some(p);
            }
        }
    }
    ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .iter()
        .filter_map(|k| std::env::var_os(k))
        .map(|b| PathBuf::from(b).join("Google").join("Chrome").join("Application").join("chrome.exe"))
        .find(|p| p.is_file())
}

/// URL được phép đưa cho Chrome: http(s) tuyệt đối, không khoảng trắng / ký tự điều khiển.
fn safe_http(url: &str) -> bool {
    let l = url.trim().to_ascii_lowercase();
    (l.starts_with("http://") || l.starts_with("https://"))
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

#[tauri::command]
pub async fn ws_open_chrome(url: String) -> R<Value> {
    let url = url.trim().to_string();
    if !safe_http(&url) {
        return Ok(json!({ "ok": false, "error": "Chỉ mở được link http(s)." }));
    }
    tauri::async_runtime::spawn_blocking(move || {
        // Cho phép Chrome tự đưa cửa sổ của nó lên trước (Windows mặc định chặn app
        // khác cướp focus — không có dòng này Chrome đang mở chỉ nháy ở taskbar).
        #[cfg(windows)]
        unsafe {
            use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        if let Some(exe) = chrome_path() {
            if spawn_detached(&exe, &[url.clone()]).is_ok() {
                return json!({ "ok": true, "via": "chrome" });
            }
        }
        crate::desktop::open_external(&url);
        json!({ "ok": true, "via": "default" })
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_http_urls() {
        assert!(safe_http("https://zalo.me/abc?x=1#y"));
        assert!(safe_http("HTTP://example.com"));
        assert!(!safe_http("--renderer-cmd-prefix=calc"));
        assert!(!safe_http("javascript:alert(1)"));
        assert!(!safe_http("file:///C:/x"));
        assert!(!safe_http("https://a.com --disable-web-security"));
        assert!(!safe_http("https://a.com\n--x"));
    }
}
