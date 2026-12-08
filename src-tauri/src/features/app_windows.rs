//! Chụp vùng cửa sổ chính cho trợ lý AI, cửa sổ terminal rời.

use super::*;

// ── Trợ lý AI: chụp một vùng cửa sổ chính ─────────────────────────────────────

#[derive(Deserialize)]
pub struct CssRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Vùng pane của cửa sổ chính (toạ độ CSS), JPEG, thu về tối đa 1400px ngang.
#[tauri::command]
pub async fn ws_capture_app(app: AppHandle, rect: CssRect) -> R<Value> {
    if rect.width <= 0.0 || rect.height <= 0.0 {
        return Ok(json!({ "ok": false, "error": "rect rỗng" }));
    }
    let main = app.get_webview("main").ok_or("không có cửa sổ chính")?;
    let scale = (1400.0 / rect.width).min(1.0);
    let clip = json!({ "x": rect.x.max(0.0).round(), "y": rect.y.max(0.0).round(), "width": rect.width.round(), "height": rect.height.round(), "scale": scale });
    let r = deadline(8, "capture app", cdp_json(&main, "Page.captureScreenshot", json!({ "format": "jpeg", "quality": 75, "clip": clip }))).await;
    Ok(match r {
        Ok(v) => json!({ "ok": true, "data": v["data"] }),
        Err(e) => json!({ "ok": false, "error": e }),
    })
}

// ── Terminal: cửa sổ rời ──────────────────────────────────────────────────────

/// Cửa sổ chỉ là màn hình gắn vào phiên đang chạy trên Next: đóng nó không giết
/// shell. Mở lại cùng id thì focus cửa sổ đang có.
#[tauri::command]
pub async fn ws_open_terminal(app: AppHandle, info: State<'_, AppInfo>, id: String, title: Option<String>) -> R<Value> {
    let is_uuid = id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    if !is_uuid {
        return Ok(json!({ "ok": false, "error": "id phiên không hợp lệ" }));
    }
    let label = format!("term-{}", id.to_ascii_lowercase());
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(json!({ "ok": true, "focused": true }));
    }
    let url: url::Url = format!("{}terminal/{}", info.gateway_url, id).parse().map_err(|e| format!("{e}"))?;
    let title = format!("{} — VHS Terminal", title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Terminal".into()));
    let r = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
        .title(title)
        .inner_size(980.0, 620.0)
        .initialization_script(&info.init_js)
        // Cùng thư mục dữ liệu WebView2 với cửa sổ chính ⇒ phải cùng tuỳ chọn môi trường.
        .browser_extensions_enabled(true)
        // Link trong output terminal → trình duyệt ngoài, không biến cửa sổ thành trình duyệt.
        .on_new_window(|u, _| {
            let s = u.to_string();
            if s.starts_with("http://") || s.starts_with("https://") {
                crate::desktop::open_external(&s);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build();
    Ok(match r {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    })
}
