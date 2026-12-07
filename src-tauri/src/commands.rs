//! Lệnh IPC cho trang chính (shim `<webview>` + `window.workspace`). Chỉ origin
//! gateway 127.0.0.1 được gọi — xem capabilities/default.json. Guest (trang web
//! bên thứ ba) KHÔNG có IPC.

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use crate::guest_events;
use crate::guests::{CreateOpts, Rect, SharedGuests};

type R<T> = Result<T, String>;

fn guest(g: &SharedGuests, id: u32) -> R<tauri::Webview> {
    g.by_id(id).ok_or_else(|| format!("guest {id} không còn"))
}

#[tauri::command]
pub async fn wv_create(app: AppHandle, g: State<'_, SharedGuests>, opts: CreateOpts) -> R<u32> {
    g.inner().create(&app, opts).await
}

// Lệnh `fn` thường của Tauri chạy trên LUỒNG GIAO DIỆN: lệnh nào chậm là cả cửa
// sổ đơ. Mọi lệnh ở đây là `async` (chạy trên pool tokio); thao tác webview bên
// trong tự được Tauri chuyển về luồng giao diện, còn việc có thể chặn
// (ShellExecute, file system) đi qua `spawn_blocking`.

#[tauri::command]
pub async fn wv_destroy(g: State<'_, SharedGuests>, id: u32) -> R<()> {
    g.destroy(id);
    Ok(())
}

/// `seq` tăng dần từ shim: lệnh async có thể tới lệch thứ tự, lệnh cũ hơn lệnh đã áp thì bỏ.
#[tauri::command]
pub async fn wv_bounds(g: State<'_, SharedGuests>, id: u32, rect: Option<Rect>, seq: Option<u64>) -> R<()> {
    g.set_bounds(id, rect, seq);
    Ok(())
}

/// DevTools Protocol thô: executeJavaScript, sendInputEvent, capturePage… đều đi qua đây.
#[tauri::command]
pub async fn wv_cdp(g: State<'_, SharedGuests>, id: u32, method: String, params: Value) -> R<Value> {
    let wv = guest(&g, id)?;
    let out = guest_events::cdp(&wv, &method, &params.to_string()).await?;
    Ok(serde_json::from_str(&out).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn wv_cmd(g: State<'_, SharedGuests>, id: u32, cmd: String, arg: Option<Value>) -> R<()> {
    let wv = guest(&g, id)?;
    let arg = arg.unwrap_or(Value::Null);
    match cmd.as_str() {
        "load" => {
            let u = arg.as_str().unwrap_or("about:blank");
            let url = u.parse().map_err(|e| format!("bad url {u}: {e}"))?;
            wv.navigate(url).map_err(|e| e.to_string())?;
        }
        "reload" => wv.reload().map_err(|e| e.to_string())?,
        "zoom" => wv.set_zoom(arg.as_f64().unwrap_or(1.0).clamp(0.25, 5.0)).map_err(|e| e.to_string())?,
        "devtools" => wv.open_devtools(),
        "closeDevtools" => wv.close_devtools(),
        "print" => wv.print().map_err(|e| e.to_string())?,
        "console" => {
            let on = arg.as_bool().unwrap_or(false);
            g.set_console(id, on);
            if on {
                let wv = wv.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = guest_events::cdp(&wv, "Runtime.enable", "{}").await;
                });
            }
        }
        other => guest_events::command(&wv, other, &arg),
    }
    Ok(())
}

/// Nút Đăng xuất: xoá dữ liệu profile. Partition chưa có guest sống thì mở tạm một guest ẩn.
#[tauri::command]
pub async fn ws_clear_session(app: AppHandle, g: State<'_, SharedGuests>, partition: String) -> R<Value> {
    let (temp, wv) = match g.by_partition(&partition) {
        Some((_, wv)) => (None, wv),
        None => {
            let opts: CreateOpts = serde_json::from_value(json!({ "partition": partition, "src": "about:blank" })).unwrap();
            let id = g.inner().create(&app, opts).await?;
            (Some(id), guest(&g, id)?)
        }
    };
    let r = guest_events::clear_profile(&wv).await;
    if let Some(id) = temp {
        g.destroy(id);
    }
    Ok(match r {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    })
}

/// Phím thật vào guest của partition (automation gửi tin Zalo: gõ chữ xong Enter).
#[tauri::command]
pub async fn ws_send_key(g: State<'_, SharedGuests>, partition: String, key_code: String) -> R<Value> {
    let Some((_, wv)) = g.by_partition(&partition) else {
        return Ok(json!({ "ok": false, "error": "tài khoản chưa mở trong tab Workspace" }));
    };
    let (key, code, vk) = match key_code.as_str() {
        "Enter" | "Return" => ("Enter", "Enter", 13),
        "Tab" => ("Tab", "Tab", 9),
        "Escape" | "Esc" => ("Escape", "Escape", 27),
        "Backspace" => ("Backspace", "Backspace", 8),
        "Space" | " " => (" ", "Space", 32),
        other => return Ok(json!({ "ok": false, "error": format!("phím chưa hỗ trợ: {other}") })),
    };
    for ty in ["rawKeyDown", "char", "keyUp"] {
        if ty == "char" && key != "Enter" && key != " " {
            continue;
        }
        let mut p = json!({ "type": ty, "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk });
        if ty == "char" {
            p["text"] = json!(if key == "Enter" { "\r" } else { " " });
        }
        guest_events::cdp(&wv, "Input.dispatchKeyEvent", &p.to_string()).await?;
    }
    Ok(json!({ "ok": true, "via": "cdp" }))
}

/// Cookie (gồm HttpOnly) của guest một partition — Zalo API thử nghiệm.
#[tauri::command]
pub async fn ws_cookies(g: State<'_, SharedGuests>, partition: String, names: Option<Vec<String>>) -> R<Value> {
    let Some((_, wv)) = g.by_partition(&partition) else {
        return Ok(json!({ "ok": false, "error": "phiên chưa mở" }));
    };
    let raw = guest_events::cdp(&wv, "Network.getAllCookies", "{}").await?;
    let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let all = v["cookies"].as_array().cloned().unwrap_or_default();
    let mut map = serde_json::Map::new();
    let mut header = vec![];
    let mut seen = vec![];
    for c in &all {
        let (n, val) = (c["name"].as_str().unwrap_or(""), c["value"].as_str().unwrap_or(""));
        seen.push(json!(n));
        header.push(format!("{n}={val}"));
        if names.as_ref().map_or(true, |ns| ns.iter().any(|x| x == n)) {
            map.insert(n.into(), json!(val));
        }
    }
    Ok(json!({ "ok": true, "cookies": map, "header": header.join("; "), "seen": seen }))
}

#[tauri::command]
pub async fn ws_open_external(url: String) -> R<Value> {
    let l = url.to_lowercase();
    if ["javascript:", "data:", "file:", "blob:"].iter().any(|p| l.starts_with(p)) {
        return Ok(json!({ "ok": false, "error": "scheme bị chặn" }));
    }
    // ShellExecuteW có thể chặn vài giây (mở trình duyệt, ứng dụng xử lý giao thức).
    tauri::async_runtime::spawn_blocking(move || crate::desktop::open_external(&url)).await.map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub fn ws_encrypt(plain: String) -> Value {
    if plain.is_empty() {
        return json!({ "ok": false, "error": "empty" });
    }
    match crate::desktop::encrypt(&plain) {
        Ok(v) => json!({ "ok": true, "value": v }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[tauri::command]
pub fn ws_decrypt(b64: String) -> Value {
    if b64.is_empty() {
        return json!({ "ok": false, "error": "empty" });
    }
    match crate::desktop::decrypt(&b64) {
        Ok(v) => json!({ "ok": true, "value": v }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

/// Kéo focus bàn phím về trang chính (guest native đang giữ focus thì ô nhập của modal gõ không ra chữ).
#[tauri::command]
pub fn ws_focus_host(app: AppHandle) {
    focus_host(&app);
}

pub fn focus_host(app: &AppHandle) {
    if let Some(main) = app.get_webview("main") {
        let _ = main.set_focus();
        let _ = main.with_webview(|pw| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC;
            let _ = pw.controller().MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        });
    }
}


// ── window.browserExt (extension của tab Browser, xem extensions.rs) ─────────

#[tauri::command]
pub async fn ext_list(g: State<'_, SharedGuests>) -> R<Value> {
    Ok(crate::extensions::list(g.inner()).await)
}

#[tauri::command]
pub async fn ext_pick_dir() -> R<Value> {
    let start = crate::extensions::dir();
    let _ = std::fs::create_dir_all(&start);
    let r = tauri::async_runtime::spawn_blocking(move || {
        crate::desktop::pick_folder("Chọn thư mục extension (thư mục chứa manifest.json)", Some(&start))
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(match r {
        Ok(Some(p)) => json!({ "ok": true, "path": p }),
        Ok(None) => json!({ "ok": false, "canceled": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    })
}

#[tauri::command]
pub async fn ext_add(g: State<'_, SharedGuests>, path: String) -> R<Value> {
    Ok(crate::extensions::add_dir(g.inner(), path).await)
}

#[tauri::command]
pub async fn ext_toggle(g: State<'_, SharedGuests>, path: String, enabled: bool) -> R<Value> {
    Ok(crate::extensions::toggle(g.inner(), path, enabled).await)
}

#[tauri::command]
pub async fn ext_remove(g: State<'_, SharedGuests>, path: String) -> R<Value> {
    Ok(crate::extensions::remove_dir(g.inner(), path).await)
}

#[tauri::command]
pub async fn ext_reload(g: State<'_, SharedGuests>) -> R<Value> {
    Ok(crate::extensions::reload(g.inner()).await)
}

#[tauri::command]
pub async fn ext_open_dir() -> R<Value> {
    tauri::async_runtime::spawn_blocking(|| {
        let d = crate::extensions::dir();
        match std::fs::create_dir_all(&d) {
            Ok(()) => {
                crate::desktop::open_external(&d.to_string_lossy());
                json!({ "ok": true })
            }
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// `window.browserExtCookies.get` — chỉ partition browser-*, bắt buộc có domain.
#[tauri::command]
pub async fn ext_cookies(g: State<'_, SharedGuests>, partition: String, domain: String, names: Option<Vec<String>>) -> R<Value> {
    if !crate::guests::is_browser(&partition) {
        return Ok(json!({ "ok": false, "error": "partition khong phai browser-*" }));
    }
    let Some((_, wv)) = g.by_partition(&partition) else {
        return Ok(json!({ "ok": false, "error": "phiên chưa mở" }));
    };
    Ok(crate::extensions::cookies(&wv, &domain, names).await)
}
