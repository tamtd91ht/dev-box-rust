//! Tiết kiệm RAM của WebView2 khi cửa sổ không được nhìn thấy.
//!
//! Thu nhỏ/ẩn cửa sổ → `MemoryUsageTargetLevel = LOW`: WebView2 dồn bộ nhớ của
//! renderer ra pagefile/trả lại cho hệ thống, nhưng script VẪN CHẠY. Cố ý không
//! dùng `TrySuspend`: automation, Monitor, cảnh báo đều chạy trong trang, đóng
//! băng trang là chúng ngừng mà không ai biết.

use std::sync::atomic::{AtomicU8, Ordering};

use tauri::WebviewWindow;

/// 0 = chưa đặt, 1 = normal, 2 = low — tránh gọi COM lặp lại mỗi lần resize.
static LEVEL: AtomicU8 = AtomicU8::new(0);

pub fn attach(win: &WebviewWindow) {
    on_visibility(win);
}

pub fn on_visibility(win: &WebviewWindow) {
    let hidden = win.is_minimized().unwrap_or(false) || !win.is_visible().unwrap_or(true);
    let want = if hidden { 2 } else { 1 };
    if LEVEL.swap(want, Ordering::SeqCst) == want {
        return;
    }
    set_level(win, hidden);
}

#[cfg(windows)]
fn set_level(win: &WebviewWindow, low: bool) {
    let _ = win.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        // ICoreWebView2_19 có từ WebView2 Runtime 1.0.2210 (2023) — runtime cũ hơn thì bỏ qua.
        if let Ok(c19) = core.cast::<ICoreWebView2_19>() {
            let lvl = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
            let _ = c19.SetMemoryUsageTargetLevel(lvl);
            println!("[devbox] webview memory level → {}", if low { "low" } else { "normal" });
        }
    });
}

#[cfg(not(windows))]
fn set_level(_win: &WebviewWindow, _low: bool) {}
