//! `window.desktopApi.fetch` — cầu gọi `/api/*` không đi qua socket.
//!
//! Bản Electron có cầu này vì renderer Chromium chỉ mở 6 socket HTTP/1.1 tới
//! một host: vài terminal SSE + automation chiếm hết là mọi fetch() xếp hàng vô
//! hạn (xem web/lib/apiFetch.ts). Ở đây request đi qua IPC của Tauri rồi chạy
//! thẳng vào router axum trong cùng tiến trình (`oneshot`) — không mở socket nào,
//! nên không dính giới hạn đó. Route chưa port vẫn được router chuyển sang Next.

use std::time::Duration;

use axum::body::Body;
use axum::http::{header, Method, Request};
use axum::Router;
use serde::{Deserialize, Serialize};
use tower::ServiceExt;

/// Tiêm vào mọi trang của cửa sổ chính trước khi script của trang chạy. Chỉ
/// gắn cầu khi đúng origin gateway (127.0.0.1) và IPC của Tauri có mặt.
pub const INIT_SCRIPT: &str = r#"
(function () {
  if (location.hostname !== '127.0.0.1') return;
  var inv = function () { return window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke; };
  window.desktopApi = {
    fetch: function (opts) {
      var f = inv();
      if (!f) return Promise.resolve({ ok: false, error: 'tauri ipc unavailable' });
      return f('api_fetch', { opts: opts }).catch(function (e) { return { ok: false, error: String(e) }; });
    }
  };
})();
"#;

pub struct Bridge {
    router: Router,
}

impl Bridge {
    pub fn new(router: Router) -> Self {
        Self { router }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchOpts {
    path: String,
    method: Option<String>,
    body: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Serialize)]
pub struct FetchResult {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn failed(e: impl Into<String>) -> FetchResult {
    FetchResult { ok: false, status: None, body: None, error: Some(e.into()) }
}

/// Gọi router trong tiến trình (không socket). → (status, body)
pub async fn call(bridge: &Bridge, method: &str, path: &str, body: Option<String>, timeout: Duration) -> Result<(u16, String), String> {
    let method = Method::from_bytes(method.as_bytes()).unwrap_or(Method::GET);
    let mut b = Request::builder().method(method).uri(path).header(header::HOST, "127.0.0.1");
    if body.is_some() {
        b = b.header(header::CONTENT_TYPE, "application/json");
    }
    let req = b.body(Body::from(body.unwrap_or_default())).map_err(|_| "bad request".to_string())?;
    let fut = async {
        // Lỗi của Router là Infallible — mọi lỗi đã thành response HTTP.
        let resp = match bridge.router.clone().oneshot(req).await {
            Ok(r) => r,
            Err(never) => match never {},
        };
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 256 * 1024 * 1024).await.map_err(|e| e.to_string())?;
        Ok::<_, String>((status.as_u16(), String::from_utf8_lossy(&bytes).into_owned()))
    };
    tokio::time::timeout(timeout, fut).await.map_err(|_| format!("timeout sau {}ms", timeout.as_millis()))?
}

#[tauri::command]
pub async fn api_fetch(state: tauri::State<'_, Bridge>, opts: FetchOpts) -> Result<FetchResult, ()> {
    // Chỉ cho gọi API của chính app — không biến cầu này thành proxy đi đâu cũng được.
    if !opts.path.starts_with("/api/") {
        return Ok(failed("path must start with /api/"));
    }
    let timeout = Duration::from_millis(opts.timeout_ms.unwrap_or(30_000).clamp(1_000, 600_000));
    let method = opts.method.as_deref().unwrap_or("GET").to_string();
    Ok(match call(&state, &method, &opts.path, opts.body, timeout).await {
        Err(e) => failed(e),
        Ok((status, body)) => FetchResult { ok: (200..300).contains(&status), status: Some(status), body: Some(body), error: None },
    })
}
