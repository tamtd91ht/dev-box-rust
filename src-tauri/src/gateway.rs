//! Gateway HTTP của app (127.0.0.1:DEVBOX_PORT), origin duy nhất của cửa sổ.
//!
//!   /__devbox/*          trạng thái vỏ desktop (trang chờ, log)
//!   /api/<đã port>        Rust trả lời trực tiếp (hiện có: Redis)
//!   mọi đường khác       chuyển tiếp sang Next sidecar (UI + /api chưa port)
//!
//! Vì UI chỉ biết gọi `/api/*` cùng origin, port dần từng nhóm route sang Rust
//! không cần sửa dòng React nào. Khi port hết thì bỏ Next: UI build tĩnh do
//! chính gateway phục vụ.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};

use crate::config::AppConfig;
use crate::proxy::NextProxy;
use crate::redis;
use crate::sidecar::Sidecar;

const LOADING_HTML: &str = include_str!("../loading/index.html");

pub struct AppState {
    pub sidecar: Sidecar,
    pub proxy: NextProxy,
    pub redis: redis::RedisState,
}

pub type Shared = Arc<AppState>;

pub fn build(cfg: &AppConfig, sidecar: Sidecar) -> Router {
    let state: Shared = Arc::new(AppState {
        sidecar,
        proxy: NextProxy::new(cfg.next_port),
        redis: redis::RedisState::new(cfg),
    });

    Router::new()
        .route("/__devbox/status", get(status))
        .route("/__devbox/logs", get(logs))
        .merge(redis::routes())
        .fallback(fallback)
        .with_state(state)
}

async fn status(State(s): State<Shared>) -> impl IntoResponse {
    Json(s.sidecar.status())
}

async fn logs(State(s): State<Shared>) -> impl IntoResponse {
    s.sidecar.logs().join("\n")
}

/// Mọi đường chưa port: chuyển cho Next. Next chưa lên mà là điều hướng trang
/// thì trả trang chờ (tự nạp lại khi sẵn sàng) thay vì lỗi 502 trắng màn hình.
async fn fallback(State(s): State<Shared>, req: Request) -> Response {
    if !s.sidecar.is_ready() {
        let wants_html = req
            .headers()
            .get(header::ACCEPT)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("text/html"));
        if wants_html {
            let mut r = Html(LOADING_HTML).into_response();
            r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return r;
        }
        return (StatusCode::SERVICE_UNAVAILABLE, "server giao diện chưa sẵn sàng").into_response();
    }
    s.proxy.forward(req).await
}

/// Chuyển tiếp một request mà handler Rust đã đọc body (vd action Redis chưa port).
pub async fn forward_bytes(s: &AppState, parts: axum::http::request::Parts, body: axum::body::Bytes) -> Response {
    let req = Request::from_parts(parts, Body::from(body));
    s.proxy.forward(req).await
}
