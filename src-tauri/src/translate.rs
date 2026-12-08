//! Dịch nhanh nổi (Ctrl+Shift+Y) — port `attachTranslateFloat` của v1.
//!
//! Trang `/translate-float` chạy trong một WebView2 con TRONG SUỐT (label `tf`) đặt
//! chồng lên cửa sổ, đúng bằng phần đang vẽ: thu gọn thì chỉ cái chấm, mở thì
//! chấm + bảng. Ngoài khung đó chuột vẫn tới guest bên dưới (Zalo…).
//!
//! Trang tự đo phần đang vẽ và báo lên (`tf_size`, px CSS); Rust đặt view theo góc
//! của chấm và báo lại hướng bung (flipX/flipY) qua kênh `tf:state`. Kéo chấm gửi
//! độ dời theo toạ độ MÀN HÌNH (view chạy theo con trỏ).
//!
//! WebView2 con vẽ theo thứ tự tạo: guest tạo SAU sẽ đè lên bảng dịch, nên mỗi lần
//! có guest mới `raise()` đưa HWND chứa view `tf` lên trên cùng.

use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};

pub const LABEL: &str = "tf";
const DOT: f64 = 52.0; // chấm 38px + chỗ cho bóng đổ

#[derive(Clone, Copy)]
struct Drag {
    right: f64,
    bottom: f64,
}

struct State {
    open: bool,
    right: f64,
    bottom: f64,
    w: f64,
    h: f64,
    open_w: f64,
    open_h: f64,
    flip_x: bool,
    flip_y: bool,
    cw: f64,
    ch: f64,
    inset: f64,
    drag: Option<Drag>,
}

fn state() -> &'static Mutex<State> {
    static S: std::sync::OnceLock<Mutex<State>> = std::sync::OnceLock::new();
    S.get_or_init(|| {
        Mutex::new(State {
            open: false,
            right: 22.0,
            bottom: 64.0,
            w: DOT,
            h: DOT,
            open_w: 694.0,
            open_h: 230.0,
            flip_x: false,
            flip_y: false,
            cw: 0.0,
            ch: 0.0,
            inset: 0.0,
            drag: None,
        })
    })
}

fn public(s: &State) -> Value {
    json!({ "open": s.open, "flipX": s.flip_x, "flipY": s.flip_y, "maxW": s.cw, "maxH": s.ch })
}

/// Kích thước vùng nội dung cửa sổ chính (px CSS) — cùng hệ toạ độ với trang.
fn content_size(app: &AppHandle) -> Option<(f64, f64)> {
    let w = app.get_window("main")?;
    let sf = w.scale_factor().ok()?;
    let s = w.inner_size().ok()?;
    Some((s.width as f64 / sf, s.height as f64 / sf))
}

fn inset_of(s: &State, full_w: f64) -> f64 {
    s.inset.max(0.0).min((full_w - 240.0).max(0.0))
}

fn send(app: &AppHandle, extra: Option<Value>) {
    let Some(tf) = app.get_webview(LABEL) else { return };
    let mut v = public(&state().lock().unwrap());
    if let (Some(Value::Object(e)), Value::Object(o)) = (extra, &mut v) {
        o.extend(e);
    }
    let _ = tf.eval(format!("window.__dvbxChan&&window.__dvbxChan('tf:state',{v})"));
}

/// Đặt view theo trạng thái. Gọi khi đổi cỡ cửa sổ, mở/đóng, kéo, trang báo cỡ.
pub fn layout(app: &AppHandle) {
    let Some(tf) = app.get_webview(LABEL) else { return };
    let Some((full_w, ch)) = content_size(app) else { return };
    let changed;
    let (x, y, w, h);
    {
        let mut s = state().lock().unwrap();
        let cw = (full_w - inset_of(&s, full_w)).max(DOT);
        // Vừa mở mà trang chưa báo cỡ mới (còn cỡ cái chấm) → dùng cỡ lần mở trước.
        let open_w = if s.w > DOT { s.w } else { s.open_w };
        let open_h = if s.w > DOT { s.h } else { s.open_h };
        w = (if s.open { open_w } else { DOT }).max(DOT).min(cw);
        h = (if s.open { open_h } else { DOT }).max(DOT).min(ch);
        let right = s.right.max(0.0).min(cw - DOT);
        let bottom = s.bottom.max(0.0).min(ch - DOT);
        let dot_x = cw - right - DOT;
        let dot_y = ch - bottom - DOT;
        let flip_x = dot_x + DOT / 2.0 < cw / 2.0;
        let flip_y = dot_y + DOT / 2.0 < ch / 2.0;
        x = (if flip_x { dot_x } else { dot_x + DOT - w }).max(0.0).min(cw - w);
        y = (if flip_y { dot_y } else { dot_y + DOT - h }).max(0.0).min(ch - h);
        changed = s.flip_x != flip_x || s.flip_y != flip_y || s.cw != cw || s.ch != ch;
        s.flip_x = flip_x;
        s.flip_y = flip_y;
        s.cw = cw;
        s.ch = ch;
    }
    let _ = tf.set_position(LogicalPosition::new(x.round(), y.round()));
    let _ = tf.set_size(LogicalSize::new(w.round(), h.round()));
    if changed {
        send(app, None);
    }
}

/// Tạo view dịch nổi. Gọi khi server giao diện đã sẵn sàng (trang phải nạp được).
pub fn create(app: &AppHandle, gateway_url: &str, init_js: &str) {
    if app.get_webview(LABEL).is_some() {
        return;
    }
    let Some(window) = app.get_window("main") else { return };
    let Ok(url) = format!("{gateway_url}translate-float").parse() else { return };
    let page = format!("{gateway_url}translate-float");
    let b = WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        .transparent(true)
        .initialization_script(init_js)
        .browser_extensions_enabled(true)
        .zoom_hotkeys_enabled(false)
        // Bảng dịch không được điều hướng đi trang khác hay mở cửa sổ mới.
        .on_navigation(move |u| u.as_str().starts_with(&page))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    match window.add_child(b, LogicalPosition::new(-100.0, -100.0), LogicalSize::new(DOT, DOT)) {
        Ok(_) => {
            layout(app);
            raise(app);
        }
        Err(e) => eprintln!("[devbox] không tạo được bảng dịch nổi: {e}"),
    }
}

/// Đưa view dịch lên trên mọi WebView2 con khác (guest tạo sau vẽ đè lên nó).
pub fn raise(app: &AppHandle) {
    let Some(tf) = app.get_webview(LABEL) else { return };
    let _ = tf.with_webview(|pw| unsafe {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE};
        let mut hwnd = HWND::default();
        if pw.controller().ParentWindow(&mut hwnd).is_ok() && !hwnd.is_invalid() {
            let _ = SetWindowPos(hwnd, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    });
}

/// Mở/đóng bảng. `prefill` = chữ đang bôi đen ở nơi bấm phím tắt.
pub fn toggle(app: &AppHandle, prefill: Option<String>) {
    let open = {
        let mut s = state().lock().unwrap();
        s.open = !s.open;
        s.open
    };
    layout(app);
    let text = prefill.map(|t| t.trim().chars().take(2000).collect::<String>()).filter(|t| open && !t.is_empty());
    send(app, text.map(|t| json!({ "prefill": t })));
    if open {
        raise(app);
        if let Some(tf) = app.get_webview(LABEL) {
            let _ = tf.set_focus();
        }
    } else {
        crate::commands::focus_host(app);
    }
}

/// Nút "文 Dịch" bấm trong guest: mở bảng (đang mở thì giữ) và đổ chữ vào ô dịch.
pub fn open_with(app: &AppHandle, text: &str) {
    let t: String = text.trim().chars().take(2000).collect();
    if t.is_empty() || app.get_webview(LABEL).is_none() {
        return;
    }
    state().lock().unwrap().open = true;
    layout(app);
    send(app, Some(json!({ "prefill": t })));
    raise(app);
    if let Some(tf) = app.get_webview(LABEL) {
        let _ = tf.set_focus();
    }
}

/// Ctrl+Shift+Y bấm trong một guest: lấy chữ đang chọn ở guest đó rồi bật/tắt.
pub fn toggle_from(app: &AppHandle, source: Option<Webview>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let opening = !state().lock().unwrap().open;
        let mut text = None;
        if let (true, Some(wv)) = (opening, source) {
            let p = json!({ "expression": "String(window.getSelection ? window.getSelection() : '')", "returnByValue": true });
            if let Ok(Ok(r)) = tokio::time::timeout(std::time::Duration::from_secs(2), crate::guest_events::cdp(&wv, "Runtime.evaluate", &p.to_string())).await {
                text = serde_json::from_str::<Value>(&r).ok().and_then(|v| v["result"]["value"].as_str().map(str::to_string));
            }
        }
        toggle(&app, text);
    });
}

fn from_tf(wv: &Webview) -> bool {
    wv.label() == LABEL
}

#[derive(Deserialize)]
pub struct Pos {
    right: f64,
    bottom: f64,
}

#[tauri::command]
pub fn tf_init(app: AppHandle, webview: Webview, pos: Option<Pos>) -> Value {
    if !from_tf(&webview) {
        return Value::Null;
    }
    if let Some(p) = pos.filter(|p| p.right.is_finite() && p.bottom.is_finite()) {
        let mut s = state().lock().unwrap();
        s.right = p.right;
        s.bottom = p.bottom;
    }
    layout(&app);
    public(&state().lock().unwrap())
}

#[tauri::command]
pub fn tf_size(app: AppHandle, webview: Webview, w: f64, h: f64) {
    if !from_tf(&webview) || !w.is_finite() || !h.is_finite() {
        return;
    }
    {
        let mut s = state().lock().unwrap();
        s.w = w.ceil();
        s.h = h.ceil();
        // Cỡ lúc MỞ được nhớ riêng: lần mở sau dùng ngay, không đợi trang báo.
        if s.open && s.w > DOT {
            s.open_w = s.w;
            s.open_h = s.h;
        }
    }
    layout(&app);
}

#[tauri::command]
pub fn tf_open(app: AppHandle, webview: Webview, open: bool) {
    if from_tf(&webview) && state().lock().unwrap().open != open {
        toggle(&app, None);
    }
}

/// Phím tắt / nút từ trang chính hoặc chính bảng dịch: kèm chữ đang chọn ở đó.
#[tauri::command]
pub fn tf_toggle(app: AppHandle, text: Option<String>) {
    toggle(&app, text);
}

#[tauri::command]
pub fn tf_drag_start(webview: Webview) {
    if from_tf(&webview) {
        let mut s = state().lock().unwrap();
        s.drag = Some(Drag { right: s.right, bottom: s.bottom });
    }
}

#[tauri::command]
pub fn tf_drag_move(app: AppHandle, webview: Webview, dx: f64, dy: f64) {
    if !from_tf(&webview) || !dx.is_finite() || !dy.is_finite() {
        return;
    }
    let Some((full_w, ch)) = content_size(&app) else { return };
    {
        let mut s = state().lock().unwrap();
        let Some(d) = s.drag else { return };
        let cw = full_w - inset_of(&s, full_w);
        s.right = (d.right - dx).max(0.0).min(cw - DOT);
        s.bottom = (d.bottom - dy).max(0.0).min(ch - DOT);
    }
    layout(&app);
}

#[tauri::command]
pub fn tf_drag_end(webview: Webview) -> Value {
    if !from_tf(&webview) {
        return Value::Null;
    }
    let mut s = state().lock().unwrap();
    s.drag = None;
    json!({ "right": s.right, "bottom": s.bottom })
}

/// Trang CHÍNH báo bề rộng bảng trợ lý AI neo bên phải (0 = đóng).
#[tauri::command]
pub fn tf_inset(app: AppHandle, webview: Webview, px: f64) {
    if webview.label() != "main" {
        return;
    }
    state().lock().unwrap().inset = if px.is_finite() { px.round().max(0.0) } else { 0.0 };
    layout(&app);
}
