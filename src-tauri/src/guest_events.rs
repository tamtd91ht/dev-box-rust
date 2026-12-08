//! Phần COM/WebView2 của guest: sự kiện → custom element `<webview>`, gọi
//! DevTools Protocol, hạ bộ nhớ, đóng băng, điều hướng lịch sử.
//!
//! Tên + dữ liệu sự kiện bám theo `<webview>` của Electron (did-navigate,
//! did-fail-load {errorCode, validatedURL}, page-title-updated {title}…) để
//! component cũ không phải sửa.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    AcceleratorKeyPressedEventHandler, CallDevToolsProtocolMethodCompletedHandler, ClearBrowsingDataCompletedHandler, CoTaskMemPWSTR,
    DOMContentLoadedEventHandler, DevToolsProtocolEventReceivedEventHandler, DocumentTitleChangedEventHandler, FaviconChangedEventHandler,
    HistoryChangedEventHandler, IsDocumentPlayingAudioChangedEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NotificationReceivedEventHandler,
    ProcessFailedEventHandler, SourceChangedEventHandler, TrySuspendCompletedHandler,
};
use windows::core::{Interface, BOOL, HSTRING, PWSTR};

use crate::guests::{emit_channel, emit_host, SharedGuests};

fn take(p: PWSTR) -> String {
    CoTaskMemPWSTR::from(p).to_string()
}

/// Mã lỗi kiểu Chromium/Electron cho did-fail-load. -3 (ABORTED) được các
/// component bỏ qua — đúng với điều hướng bị huỷ giữa chừng.
fn error_code(s: COREWEBVIEW2_WEB_ERROR_STATUS) -> (i32, &'static str) {
    match s {
        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED => (-3, "ERR_ABORTED"),
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED => (-103, "ERR_CONNECTION_ABORTED"),
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => (-101, "ERR_CONNECTION_RESET"),
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => (-106, "ERR_INTERNET_DISCONNECTED"),
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => (-102, "ERR_CONNECTION_REFUSED"),
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => (-105, "ERR_NAME_NOT_RESOLVED"),
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => (-118, "ERR_CONNECTION_TIMED_OUT"),
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID => (-200, "ERR_CERT_INVALID"),
        COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => (-310, "ERR_TOO_MANY_REDIRECTS"),
        _ => (-2, "ERR_FAILED"),
    }
}

pub fn attach(app: &AppHandle, guests: &SharedGuests, id: u32, wv: &Webview) {
    let app = app.clone();
    let guests = guests.clone();
    let _ = wv.with_webview(move |pw| {
        if let Err(e) = unsafe { attach_inner(app, guests, id, &pw.controller()) } {
            eprintln!("[guest {id}] gắn sự kiện thất bại: {e}");
        }
    });
}

unsafe fn attach_inner(app: AppHandle, guests: SharedGuests, id: u32, ctl: &ICoreWebView2Controller) -> windows::core::Result<()> {
    let core = ctl.CoreWebView2()?;
    let mut tok = Default::default();

    // Không cho trang con mở menu chuột phải mặc định "Inspect"? Giữ mặc định: hữu ích để soi trang.
    if let Ok(s) = core.Settings() {
        let _ = s.SetIsStatusBarEnabled(false);
    }

    let (a, g0) = (app.clone(), guests.clone());
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let url = args.as_ref().map(|a| { let mut u = PWSTR::null(); let _ = a.Uri(&mut u); take(u) }).unwrap_or_default();
            // Popup extension không bao giờ tự thành trình duyệt: mọi điều hướng ra
            // ngoài chrome-extension:// (link, form, location.href…) bị chặn, URL
            // http(s) được đẩy ra tab Browser như v1.
            if g0.is_ext_popup(id) && !url.starts_with("chrome-extension://") && url != "about:blank" {
                if let Some(args) = &args {
                    let _ = args.SetCancel(true);
                }
                if crate::extensions::http_only(&url) {
                    emit_channel(&a, "browserExt:navigate", json!(url));
                }
                return Ok(());
            }
            emit_host(&a, id, "did-start-loading", json!({}));
            emit_host(&a, id, "will-navigate", json!({ "url": url }));
            Ok(())
        })),
        &mut tok,
    )?;

    let (a, g) = (app.clone(), guests.clone());
    core.add_SourceChanged(
        &SourceChangedEventHandler::create(Box::new(move |sender, args| {
            let Some(w) = sender else { return Ok(()) };
            let mut u = PWSTR::null();
            w.Source(&mut u)?;
            let url = take(u);
            let mut new_doc = BOOL(0);
            if let Some(a) = args {
                let _ = a.IsNewDocument(&mut new_doc);
            }
            g.set_url(id, url.clone());
            if new_doc.as_bool() {
                emit_host(&a, id, "did-navigate", json!({ "url": url, "httpResponseCode": 200 }));
            } else {
                emit_host(&a, id, "did-navigate-in-page", json!({ "url": url, "isMainFrame": true }));
            }
            Ok(())
        })),
        &mut tok,
    )?;

    let a = app.clone();
    core.add_HistoryChanged(
        &HistoryChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(w) = sender else { return Ok(()) };
            let (mut b, mut f) = (BOOL(0), BOOL(0));
            let _ = w.CanGoBack(&mut b);
            let _ = w.CanGoForward(&mut f);
            emit_host(&a, id, "__history", json!({ "canGoBack": b.as_bool(), "canGoForward": f.as_bool() }));
            Ok(())
        })),
        &mut tok,
    )?;

    if let Ok(c2) = core.cast::<ICoreWebView2_2>() {
        let (a, g) = (app.clone(), guests.clone());
        c2.add_DOMContentLoaded(
            &DOMContentLoadedEventHandler::create(Box::new(move |_, _| {
                // Trang chrome-extension:// chạy ở tiến trình extension: binding gắn
                // lúc còn about:blank không theo sang → gắn lại cho tài liệu mới.
                // Popup chỉ gọi cầu khi người dùng bấm, nên gắn lúc này là kịp.
                if g.is_ext_popup(id) {
                    if let Some(wv) = g.by_id(id) {
                        tauri::async_runtime::spawn(async move {
                            let _ = cdp(&wv, "Runtime.addBinding", r#"{"name":"__dvbxExt"}"#).await;
                        });
                    }
                }
                emit_host(&a, id, "dom-ready", json!({}));
                Ok(())
            })),
            &mut tok,
        )?;
    }

    let (a, g) = (app.clone(), guests.clone());
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut ok = BOOL(0);
            let _ = args.IsSuccess(&mut ok);
            if ok.as_bool() {
                emit_host(&a, id, "did-finish-load", json!({}));
            } else {
                let mut st = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                let _ = args.WebErrorStatus(&mut st);
                let (code, desc) = error_code(st);
                emit_host(
                    &a,
                    id,
                    "did-fail-load",
                    json!({ "errorCode": code, "errorDescription": desc, "validatedURL": g.current_url(id), "isMainFrame": true }),
                );
            }
            emit_host(&a, id, "did-stop-loading", json!({}));
            Ok(())
        })),
        &mut tok,
    )?;

    let a = app.clone();
    core.add_DocumentTitleChanged(
        &DocumentTitleChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(w) = sender else { return Ok(()) };
            let mut t = PWSTR::null();
            w.DocumentTitle(&mut t)?;
            emit_host(&a, id, "page-title-updated", json!({ "title": take(t), "explicitSet": true }));
            Ok(())
        })),
        &mut tok,
    )?;

    if let Ok(c15) = core.cast::<ICoreWebView2_15>() {
        let a = app.clone();
        c15.add_FaviconChanged(
            &FaviconChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(w) = sender.and_then(|s| s.cast::<ICoreWebView2_15>().ok()) else { return Ok(()) };
                let mut u = PWSTR::null();
                w.FaviconUri(&mut u)?;
                let u = take(u);
                if !u.is_empty() {
                    emit_host(&a, id, "page-favicon-updated", json!({ "favicons": [u] }));
                }
                Ok(())
            })),
            &mut tok,
        )?;
    }

    if let Ok(c8) = core.cast::<ICoreWebView2_8>() {
        let a = app.clone();
        c8.add_IsDocumentPlayingAudioChanged(
            &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(w) = sender.and_then(|s| s.cast::<ICoreWebView2_8>().ok()) else { return Ok(()) };
                let mut p = BOOL(0);
                let _ = w.IsDocumentPlayingAudio(&mut p);
                emit_host(&a, id, if p.as_bool() { "media-started-playing" } else { "media-paused" }, json!({}));
                Ok(())
            })),
            &mut tok,
        )?;
    }

    let a = app.clone();
    core.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                let _ = args.ProcessFailedKind(&mut kind);
            }
            // Chỉ renderer của CHÍNH trang chết mới là "render-process-gone" (component
            // tự nạp lại trang khi nhận sự kiện này). Trước đây mọi loại đều bị coi là
            // crash, nên trang treo vài giây (UNRESPONSIVE), GPU process khởi động lại
            // (bắn cho MỌI webview) hay iframe chết đều làm guest nạp lại, trắng màn hình,
            // mất trạng thái. Electron cũng tách 'unresponsive' khỏi 'render-process-gone'.
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                emit_host(&a, id, "render-process-gone", json!({ "details": { "reason": "crashed" } }));
                emit_host(&a, id, "crashed", json!({}));
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE {
                println!("[guest {id}] trang không phản hồi (renderer treo)");
                emit_host(&a, id, "unresponsive", json!({}));
            } else {
                println!("[guest {id}] tiến trình phụ của WebView2 thoát (kind={})", kind.0);
            }
            Ok(())
        })),
        &mut tok,
    )?;

    // 🔕 Tài khoản Workspace đang ẩn thông báo: nhận thông báo của trang về host
    // (Handled = true) thay vì để WebView2 hiện toast Windows. Đọc cờ mỗi lần nên
    // bật/tắt ăn ngay, không cần nạp lại guest.
    if let Ok(c24) = core.cast::<ICoreWebView2_24>() {
        let g = guests.clone();
        c24.add_NotificationReceived(
            &NotificationReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                if !crate::features::notif_allowed(&g.partition_of(id).unwrap_or_default()) {
                    let _ = args.SetHandled(true);
                }
                Ok(())
            })),
            &mut tok,
        )?;
    }

    // Phím tắt trong guest: phím giữ chặt (Ctrl+T/W/R/±, Ctrl+`…) chặn ngay ở đây.
    let (a, g) = (app.clone(), guests.clone());
    ctl.add_AcceleratorKeyPressed(
        &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            args.KeyEventKind(&mut kind)?;
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                return Ok(());
            }
            let mut vk = 0u32;
            args.VirtualKey(&mut vk)?;
            use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_SHIFT};
            let down = |k: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY| GetKeyState(k.0 as i32) < 0;
            let shift = down(VK_SHIFT);
            let (key, code) = crate::keys::from_vk(vk, shift);
            if code.is_empty() {
                return Ok(());
            }
            let input = crate::keys::KeyInput { key, code, control: down(VK_CONTROL), shift, alt: down(VK_MENU), meta: down(VK_LWIN) };
            // Ctrl+Shift+Y: dịch nhanh, điền sẵn chữ đang bôi đen trong guest.
            if input.control && input.shift && !input.alt && !input.meta && input.code == "KeyY" {
                let _ = args.SetHandled(true);
                crate::translate::toggle_from(&a, g.by_id(id));
                return Ok(());
            }
            if let Some(sc) = crate::keys::app_shortcut(&input) {
                let _ = args.SetHandled(true);
                crate::commands::focus_host(&a);
                emit_channel(&a, "desktop:shortcut", json!(sc));
                return Ok(());
            }
            let partition = g.partition_of(id).unwrap_or_default();
            if crate::guests::is_browser(&partition) && !g.is_ext_popup(id) {
                if let Some(bk) = crate::keys::browser_key(&input).filter(|k| crate::keys::reserved(k)) {
                    let _ = args.SetHandled(true);
                    if bk == "newTab" {
                        crate::commands::focus_host(&a);
                    }
                    emit_channel(&a, "browser:key", json!({ "key": bk, "id": id }));
                }
            }
            Ok(())
        })),
        &mut tok,
    )?;

    // Cầu của popup extension (binding CDP `__dvbxExt`, xem extensions::POPUP_JS).
    let (a, g) = (app.clone(), guests.clone());
    let recv = core.GetDevToolsProtocolEventReceiver(&HSTRING::from("Runtime.bindingCalled"))?;
    recv.add_DevToolsProtocolEventReceived(
        &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut p = PWSTR::null();
            args.ParameterObjectAsJson(&mut p)?;
            let v: Value = serde_json::from_str(&take(p)).unwrap_or(Value::Null);
            if v["name"] != "__dvbxExt" || !g.is_ext_popup(id) {
                return Ok(());
            }
            let msg: Value = serde_json::from_str(v["payload"].as_str().unwrap_or("")).unwrap_or(Value::Null);
            let (seq, ctx) = (msg["seq"].as_u64().unwrap_or(0), v["executionContextId"].as_i64().unwrap_or(0));
            let url = msg["data"]["url"].as_str().unwrap_or("");
            match msg["kind"].as_str().unwrap_or("") {
                "navigate" | "openTab" if crate::extensions::http_only(url) => {
                    let ch = if msg["kind"] == "navigate" { "browserExt:navigate" } else { "browserExt:openTab" };
                    emit_channel(&a, ch, json!(url));
                }
                "cookies" => {
                    let Some(wv) = g.by_id(id) else { return Ok(()) };
                    let domain = msg["data"]["domain"].as_str().unwrap_or("").to_string();
                    let names: Option<Vec<String>> = serde_json::from_value(msg["data"]["names"].clone()).ok();
                    tauri::async_runtime::spawn(async move {
                        let r = crate::extensions::cookies(&wv, &domain, names).await;
                        let p = json!({ "expression": format!("window.__dvbxExtReply&&window.__dvbxExtReply({seq},{r})"), "contextId": ctx });
                        let _ = cdp(&wv, "Runtime.evaluate", &p.to_string()).await;
                    });
                }
                _ => {}
            }
            Ok(())
        })),
        &mut tok,
    )?;

    // console-message: chỉ có dữ liệu sau khi bật Runtime.enable (tab Browser
    // bật sẵn cho phím tắt; guest khác bật khi trang chính nghe 'console-message').
    let (a, g) = (app.clone(), guests.clone());
    let recv = core.GetDevToolsProtocolEventReceiver(&HSTRING::from("Runtime.consoleAPICalled"))?;
    recv.add_DevToolsProtocolEventReceived(
        &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut p = PWSTR::null();
            args.ParameterObjectAsJson(&mut p)?;
            let v: Value = serde_json::from_str(&take(p)).unwrap_or(Value::Null);
            // Phím KHÔNG giữ chặt mà trang bỏ qua (script trong isolated world, có token).
            if let Some(s) = v["args"][0]["value"].as_str() {
                if let Some(rest) = s.strip_prefix(crate::guests::key_mark()) {
                    // Nút "文 Dịch" (isolated world dbx-tf) → mở bảng dịch với chữ đó.
                    if let Some(t) = rest.strip_prefix("tf:") {
                        if let Ok(text) = serde_json::from_str::<String>(t) {
                            crate::translate::open_with(&a, &text);
                        }
                        return Ok(());
                    }
                    if let Ok(k) = serde_json::from_str::<Value>(rest) {
                        let key = k["key"].as_str().unwrap_or("");
                        let code = match k["code"].as_str().unwrap_or("") {
                            "" => crate::keys::code_from_key(key),
                            c => c.to_string(),
                        };
                        let input = crate::keys::KeyInput {
                            key: key.into(),
                            code,
                            control: k["control"].as_bool().unwrap_or(false),
                            shift: k["shift"].as_bool().unwrap_or(false),
                            alt: k["alt"].as_bool().unwrap_or(false),
                            meta: k["meta"].as_bool().unwrap_or(false),
                        };
                        if let Some(bk) = crate::keys::browser_key(&input).filter(|k| !crate::keys::reserved(k)) {
                            emit_channel(&a, "browser:key", json!({ "key": bk, "id": id }));
                        }
                    }
                    return Ok(());
                }
            }
            if !g.wants_console(id) {
                return Ok(());
            }
            let level = match v["type"].as_str().unwrap_or("log") {
                "debug" => 0,
                "warning" => 2,
                "error" | "assert" => 3,
                _ => 1,
            };
            let msg: Vec<String> = v["args"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|x| match &x["value"] {
                            Value::String(s) => s.clone(),
                            Value::Null => x["description"].as_str().unwrap_or("").to_string(),
                            other => other.to_string(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            emit_host(&a, id, "console-message", json!({ "level": level, "message": msg.join(" "), "line": 0, "sourceId": "" }));
            Ok(())
        })),
        &mut tok,
    )?;
    Ok(())
}

/// Gọi một method DevTools Protocol trên guest, trả JSON kết quả.
pub async fn cdp(wv: &Webview, method: &str, params: &str) -> Result<String, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let tx = Arc::new(Mutex::new(Some(tx)));
    let tx2 = tx.clone();
    let (m, p) = (method.to_string(), params.to_string());
    wv.with_webview(move |pw| unsafe {
        let r = (|| -> windows::core::Result<()> {
            let core = pw.controller().CoreWebView2()?;
            let h = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json| {
                if let Some(tx) = tx2.lock().unwrap().take() {
                    let _ = tx.send(match hr {
                        Ok(()) => Ok(json),
                        Err(e) => Err(if json.is_empty() { e.message().to_string() } else { json }),
                    });
                }
                Ok(())
            }));
            core.CallDevToolsProtocolMethod(&HSTRING::from(m), &HSTRING::from(p), &h)
        })();
        if let Err(e) = r {
            if let Some(tx) = tx.lock().unwrap().take() {
                let _ = tx.send(Err(e.message().to_string()));
            }
        }
    })
    .map_err(|e| e.to_string())?;
    match tokio::time::timeout(Duration::from_secs(60), rx).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err("guest đã đóng".into()),
        Err(_) => Err(format!("{method}: hết thời gian chờ")),
    }
}

pub fn set_memory_low(wv: &Webview, low: bool) {
    let _ = wv.with_webview(move |pw| unsafe {
        let Ok(core) = pw.controller().CoreWebView2() else { return };
        if let Ok(c19) = core.cast::<ICoreWebView2_19>() {
            let _ = c19.SetMemoryUsageTargetLevel(if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            });
        }
    });
}

pub fn try_suspend(wv: &Webview) {
    let _ = wv.with_webview(move |pw| unsafe {
        let Ok(core) = pw.controller().CoreWebView2() else { return };
        if let Ok(c3) = core.cast::<ICoreWebView2_3>() {
            let _ = c3.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(|_, ok| {
                println!("[guest] suspend → {ok}");
                Ok(())
            })));
        }
    });
}

/// Lệnh điều khiển không cần kết quả: back/forward/stop/mute/focus.
pub fn command(wv: &Webview, cmd: &str, arg: &Value) {
    let cmd = cmd.to_string();
    let arg = arg.clone();
    let _ = wv.with_webview(move |pw| unsafe {
        let ctl = pw.controller();
        let Ok(core) = ctl.CoreWebView2() else { return };
        match cmd.as_str() {
            "back" => { let _ = core.GoBack(); }
            "forward" => { let _ = core.GoForward(); }
            "stop" => { let _ = core.Stop(); }
            "mute" => {
                if let Ok(c8) = core.cast::<ICoreWebView2_8>() {
                    let _ = c8.SetIsMuted(arg.as_bool().unwrap_or(false));
                }
            }
            "focus" => { let _ = ctl.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); }
            _ => {}
        }
    });
}

/// Xoá cookie + storage + cache của profile mà guest đang dùng (nút Đăng xuất).
pub async fn clear_profile(wv: &Webview) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let tx = Arc::new(Mutex::new(Some(tx)));
    let tx2 = tx.clone();
    wv.with_webview(move |pw| unsafe {
        let r = (|| -> windows::core::Result<()> {
            let core = pw.controller().CoreWebView2()?;
            let profile = core.cast::<ICoreWebView2_13>()?.Profile()?.cast::<ICoreWebView2Profile2>()?;
            profile.ClearBrowsingDataAll(&ClearBrowsingDataCompletedHandler::create(Box::new(move |hr| {
                if let Some(tx) = tx2.lock().unwrap().take() {
                    let _ = tx.send(hr.map_err(|e| e.message().to_string()));
                }
                Ok(())
            })))
        })();
        if let Err(e) = r {
            if let Some(tx) = tx.lock().unwrap().take() {
                let _ = tx.send(Err(e.message().to_string()));
            }
        }
    })
    .map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(30), rx)
        .await
        .map_err(|_| "clear: hết thời gian chờ".to_string())?
        .map_err(|_| "guest đã đóng".to_string())?
}
