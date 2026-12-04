//! Reverse proxy tối giản sang Next sidecar — truyền body theo luồng cả hai
//! chiều, nên SSE (/api/term/:id, automation…) và file lớn đi qua không bị gom
//! vào RAM.

use axum::body::Body;
use axum::extract::Request;
use axum::http::{header, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;

#[derive(Clone)]
pub struct NextProxy {
    port: u16,
    client: Client<HttpConnector, Body>,
}

/// Header hop-by-hop: không được chuyển tiếp nguyên trạng (RFC 9110 §7.6.1).
const HOP: [&str; 7] = [
    "connection",
    "keep-alive",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

impl NextProxy {
    pub fn new(port: u16) -> Self {
        let mut conn = HttpConnector::new();
        conn.set_nodelay(true);
        let client = Client::builder(TokioExecutor::new())
            .pool_idle_timeout(std::time::Duration::from_secs(30))
            .build(conn);
        Self { port, client }
    }

    pub async fn forward(&self, mut req: Request) -> Response {
        let pq = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/").to_string();
        let uri: Uri = match format!("http://127.0.0.1:{}{}", self.port, pq).parse() {
            Ok(u) => u,
            Err(_) => return (StatusCode::BAD_REQUEST, "bad uri").into_response(),
        };
        *req.uri_mut() = uri;
        let headers = req.headers_mut();
        for h in HOP {
            headers.remove(h);
        }
        // Giữ nguyên header Host của request gốc (127.0.0.1:<gateway>): URL tuyệt
        // đối Next sinh ra (redirect…) vẫn trỏ về origin của cửa sổ.

        match self.client.request(req).await {
            Ok(resp) => {
                let (mut parts, body) = resp.into_parts();
                for h in HOP {
                    parts.headers.remove(h);
                }
                parts.headers.insert("x-devbox-backend", HeaderValue::from_static("next"));
                // SSE: tắt buffer ở mọi tầng trung gian.
                if parts
                    .headers
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v.starts_with("text/event-stream"))
                {
                    parts.headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
                }
                Response::from_parts(parts, Body::new(body))
            }
            Err(e) => (StatusCode::BAD_GATEWAY, format!("Next sidecar không trả lời: {e}")).into_response(),
        }
    }
}
