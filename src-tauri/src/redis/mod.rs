//! Tab Redis — `/api/redis` + `/api/redis-connections` chạy native bằng Rust.
//!
//! Hợp đồng HTTP giữ y hệt các route Next cũ (web/app/api/redis*/route.ts) nên
//! components/RedisWorkspace.tsx không phải sửa. Các action CHƯA port
//! (chạy lệnh, các bộ chẩn đoán Monitor, cờ key-miss) được chuyển tiếp nguyên
//! body sang Next — người dùng không thấy khác biệt, và có thể port tiếp từng
//! action một.

mod client;
mod conns;

use axum::body::Bytes;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::config::{env_flag, resolve, AppConfig};
use crate::gateway::{forward_bytes, Shared};

pub struct RedisState {
    enabled: bool,
    allow_write: bool,
    registry: conns::Registry,
    pool: client::Pool,
}

impl RedisState {
    pub fn new(cfg: &AppConfig) -> Self {
        let file = match std::env::var("REDIS_CONNECTIONS_PATH") {
            Ok(p) if !p.trim().is_empty() => resolve(&cfg.web_dir, &p),
            _ => cfg.config_dir().join("redisconnections.json"),
        };
        Self {
            enabled: env_flag("REDIS_TOOL_ENABLED"),
            allow_write: env_flag("REDIS_ALLOW_WRITE"),
            registry: conns::Registry::new(file),
            pool: client::Pool::default(),
        }
    }
}

/// Action do Rust xử lý. Action khác → Next.
const NATIVE: [&str; 9] = ["test", "ping", "stats", "scan", "lookup", "value", "setTtl", "set", "del"];

pub fn routes() -> Router<Shared> {
    Router::new()
        .route(
            "/api/redis-connections",
            get(list_conns).post(add_conn).put(update_conn).delete(remove_conn),
        )
        .route("/api/redis", post(dispatch))
}

fn tagged(status: StatusCode, body: Value) -> Response {
    let mut r = (status, Json(body)).into_response();
    r.headers_mut().insert("x-devbox-backend", "rust".parse().unwrap());
    r
}

fn disabled() -> Response {
    tagged(
        StatusCode::FORBIDDEN,
        json!({ "error": "Redis tool is disabled. Set REDIS_TOOL_ENABLED=true to enable it (local dev only)." }),
    )
}

fn parse_body(b: &Bytes) -> Value {
    serde_json::from_slice(b).unwrap_or(Value::Null)
}

async fn list_conns(State(s): State<Shared>) -> Response {
    let r = &s.redis;
    if !r.enabled {
        return tagged(StatusCode::OK, json!({ "enabled": false, "allowWrite": false, "connections": [] }));
    }
    tagged(
        StatusCode::OK,
        json!({ "enabled": true, "allowWrite": r.allow_write, "connections": r.registry.list_public().await }),
    )
}

fn conn_result(res: Result<Vec<Value>, String>) -> Response {
    match res {
        Ok(list) => tagged(StatusCode::OK, json!({ "connections": list })),
        Err(e) => tagged(StatusCode::BAD_REQUEST, json!({ "error": e })),
    }
}

async fn add_conn(State(s): State<Shared>, body: Bytes) -> Response {
    if !s.redis.enabled {
        return disabled();
    }
    conn_result(s.redis.registry.add(&parse_body(&body)).await)
}

async fn update_conn(State(s): State<Shared>, body: Bytes) -> Response {
    if !s.redis.enabled {
        return disabled();
    }
    conn_result(s.redis.registry.update(&parse_body(&body)).await)
}

async fn remove_conn(State(s): State<Shared>, body: Bytes) -> Response {
    if !s.redis.enabled {
        return disabled();
    }
    conn_result(s.redis.registry.remove(&parse_body(&body)).await)
}

fn fail(status: StatusCode, e: String) -> Response {
    tagged(status, json!({ "ok": false, "error": e, "detail": e }))
}

/// Logical DB 0–15, mặc định 0 (normalizeDb của TS).
fn normalize_db(v: Option<&Value>) -> i64 {
    client::js_int(v).filter(|n| (0..=15).contains(n)).unwrap_or(0)
}

async fn dispatch(State(s): State<Shared>, req: Request) -> Response {
    let r = &s.redis;
    if !r.enabled {
        return tagged(
            StatusCode::FORBIDDEN,
            json!({ "ok": false, "error": "Redis tool is disabled. Set REDIS_TOOL_ENABLED=true (local dev only)." }),
        );
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, 8 * 1024 * 1024).await else {
        return fail(StatusCode::BAD_REQUEST, "body too large".into());
    };
    let b = parse_body(&bytes);
    let Some(action) = b.get("action").and_then(Value::as_str).map(str::to_string) else {
        return tagged(StatusCode::BAD_REQUEST, json!({ "ok": false, "error": "Missing action" }));
    };

    if !NATIVE.contains(&action.as_str()) {
        if !s.sidecar.is_ready() {
            return fail(StatusCode::SERVICE_UNAVAILABLE, format!("action '{action}' cần server Next — chưa sẵn sàng"));
        }
        return forward_bytes(&s, parts, bytes).await;
    }

    if action == "test" {
        return match client::test_connection(&b).await {
            Ok(v) => tagged(StatusCode::OK, json!({ "ok": true, "result": v })),
            Err(e) => fail(StatusCode::BAD_GATEWAY, e),
        };
    }

    let Some(id) = b.get("connectionId").and_then(Value::as_str) else {
        return tagged(StatusCode::BAD_REQUEST, json!({ "ok": false, "error": "Missing connectionId" }));
    };
    let Some(conn) = r.registry.get(id).await else {
        return tagged(StatusCode::NOT_FOUND, json!({ "ok": false, "error": format!("Unknown connection: {id}") }));
    };
    let db = normalize_db(b.get("db"));
    let key = b.get("key").and_then(Value::as_str).unwrap_or("").to_string();
    let pool = &r.pool;

    let res = match action.as_str() {
        "ping" => client::ping(pool, &conn, db).await,
        "stats" => client::info_stats(pool, &conn).await,
        "scan" => {
            let m = b.get("match").and_then(Value::as_str).unwrap_or("*");
            let cur = b.get("cursor").and_then(Value::as_str).unwrap_or("0");
            let count = client::js_int(b.get("count")).filter(|n| *n != 0).unwrap_or(100);
            client::scan(pool, &conn, db, m, cur, count).await
        }
        "lookup" => client::lookup(pool, &conn, db, &key).await,
        "value" => client::get_value(pool, &conn, db, &key).await,
        "setTtl" => client::set_ttl(pool, &conn, db, &key, b.get("seconds")).await,
        "set" => client::set_value(pool, &conn, db, &b).await,
        "del" => client::del(pool, &conn, db, &key).await,
        _ => unreachable!(),
    };
    match res {
        Ok(v) => tagged(StatusCode::OK, json!({ "ok": true, "result": v })),
        Err(e) => fail(StatusCode::BAD_GATEWAY, e),
    }
}
