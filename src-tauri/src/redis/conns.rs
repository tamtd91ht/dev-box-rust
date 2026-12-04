//! Registry kết nối Redis — port 1:1 từ `web/lib/redisConnections.ts`.
//!
//! Cùng file (`web/configs/redisconnections.json`, ghi đè được bằng
//! REDIS_CONNECTIONS_PATH), cùng định dạng `{ "connections": [...] }`, cùng luật
//! kiểm tra + tạo id. Nhờ vậy phần Redis còn chạy bên Next (chẩn đoán, chạy lệnh)
//! vẫn đọc đúng dữ liệu Rust ghi ra. Mật khẩu KHÔNG bao giờ trả về trình duyệt —
//! chỉ `hasPassword`.

use std::collections::HashSet;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedisNode {
    pub host: String,
    pub port: u16,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisConnection {
    pub id: String,
    pub name: String,
    pub project: String,
    /// "single" | "cluster"
    pub mode: String,
    pub host: String,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nodes: Option<Vec<RedisNode>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_cache: Option<bool>,
    pub read_only: bool,
}

impl RedisConnection {
    pub fn is_cluster(&self) -> bool {
        self.mode == "cluster" && self.nodes.as_ref().is_some_and(|n| !n.is_empty())
    }

    /// Bản an toàn cho trình duyệt: bỏ password, thêm hasPassword.
    pub fn to_public(&self) -> Value {
        let mut v = serde_json::to_value(self).unwrap_or(Value::Null);
        if let Value::Object(m) = &mut v {
            m.remove("password");
            m.insert(
                "hasPassword".into(),
                Value::Bool(self.password.as_ref().is_some_and(|p| !p.is_empty())),
            );
        }
        v
    }
}

pub struct Registry {
    file: PathBuf,
    write_lock: tokio::sync::Mutex<()>,
}

impl Registry {
    pub fn new(file: PathBuf) -> Self {
        Self { file, write_lock: tokio::sync::Mutex::new(()) }
    }

    /// Danh sách thô (CÓ password). File thiếu/hỏng → rỗng, giống bản TS.
    pub async fn read_raw(&self) -> Vec<RedisConnection> {
        let Ok(raw) = tokio::fs::read_to_string(&self.file).await else { return vec![] };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else { return vec![] };
        let arr = match &parsed {
            Value::Object(m) => m.get("connections").and_then(Value::as_array).cloned().unwrap_or_default(),
            Value::Array(a) => a.clone(),
            _ => vec![],
        };
        arr.iter().filter_map(normalize).collect()
    }

    async fn write_raw(&self, list: &[RedisConnection]) -> Result<(), String> {
        if let Some(dir) = self.file.parent() {
            let _ = tokio::fs::create_dir_all(dir).await;
        }
        let body = serde_json::to_string_pretty(&serde_json::json!({ "connections": list })).map_err(|e| e.to_string())?;
        tokio::fs::write(&self.file, body + "\n").await.map_err(|e| e.to_string())
    }

    pub async fn list_public(&self) -> Vec<Value> {
        self.read_raw().await.iter().map(RedisConnection::to_public).collect()
    }

    pub async fn get(&self, id: &str) -> Option<RedisConnection> {
        self.read_raw().await.into_iter().find(|c| c.id == id)
    }

    pub async fn add(&self, body: &Value) -> Result<Vec<Value>, String> {
        let _g = self.write_lock.lock().await;
        let mut clean = validate(body)?;
        let mut list = self.read_raw().await;
        let existing: HashSet<String> = list.iter().map(|c| c.id.clone()).collect();
        clean.id = make_id(&clean.name, &clean.project, &existing);
        list.push(clean);
        self.write_raw(&list).await?;
        Ok(list.iter().map(RedisConnection::to_public).collect())
    }

    pub async fn update(&self, body: &Value) -> Result<Vec<Value>, String> {
        let _g = self.write_lock.lock().await;
        let id = body.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or("connection id is required")?;
        let mut list = self.read_raw().await;
        let idx = list.iter().position(|c| c.id == id).ok_or("connection not found")?;
        let mut clean = validate(body)?;
        clean.id = id.to_string();
        // Bỏ trống password khi sửa = giữ mật khẩu cũ.
        if clean.password.is_none() {
            clean.password = list[idx].password.clone();
        }
        // Không gửi cờ readOnly = giữ giá trị cũ.
        if body.get("readOnly").is_none() {
            clean.read_only = list[idx].read_only;
        }
        list[idx] = clean;
        self.write_raw(&list).await?;
        Ok(list.iter().map(RedisConnection::to_public).collect())
    }

    pub async fn remove(&self, body: &Value) -> Result<Vec<Value>, String> {
        let _g = self.write_lock.lock().await;
        let id = body.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or("connection id is required")?;
        let list: Vec<_> = self.read_raw().await.into_iter().filter(|c| c.id != id).collect();
        self.write_raw(&list).await?;
        Ok(list.iter().map(RedisConnection::to_public).collect())
    }
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

/// `Number.isInteger(x)` của JS: chỉ nhận số nguyên thật trong JSON.
fn int_of(v: &Value, k: &str) -> Option<i64> {
    let n = v.get(k)?;
    n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64))
}

/// `Number(x)` của JS cho port: nhận cả số lẫn chuỗi số.
fn num_of(v: &Value, k: &str) -> Option<f64> {
    match v.get(k)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn valid_port(p: Option<f64>) -> Option<u16> {
    p.filter(|f| f.fract() == 0.0 && *f >= 1.0 && *f <= 65535.0).map(|f| f as u16)
}

/// Bản ghi đọc từ file → kết nối hợp lệ với mặc định an toàn (normalize của TS).
fn normalize(v: &Value) -> Option<RedisConnection> {
    let id = v.get("id")?.as_str()?.to_string();
    let name = v.get("name")?.as_str()?.to_string();
    let mode = if str_of(v, "mode") == "cluster" { "cluster" } else { "single" };
    let nodes: Vec<RedisNode> = v
        .get("nodes")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|n| {
                    let host = str_of(n, "host").trim().to_string();
                    if host.is_empty() {
                        return None;
                    }
                    let port = int_of(n, "port").and_then(|p| u16::try_from(p).ok()).unwrap_or(6379);
                    Some(RedisNode { host, port })
                })
                .collect()
        })
        .unwrap_or_default();
    let project = match str_of(v, "project").trim() {
        "" => "default".to_string(),
        p => p.to_string(),
    };
    let host = match str_of(v, "host").trim() {
        "" => nodes.first().map(|n| n.host.clone()).unwrap_or_default(),
        h => h.to_string(),
    };
    let port = int_of(v, "port")
        .and_then(|p| u16::try_from(p).ok())
        .or_else(|| nodes.first().map(|n| n.port))
        .unwrap_or(6379);
    let password = v.get("password").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    Some(RedisConnection {
        id,
        name,
        project,
        mode: mode.into(),
        host,
        port,
        nodes: (mode == "cluster").then_some(nodes),
        password,
        not_cache: (v.get("notCache") == Some(&Value::Bool(true))).then_some(true),
        read_only: v.get("readOnly") != Some(&Value::Bool(false)),
    })
}

/// Một seed node: `{host, port}` hoặc chuỗi "host:port".
fn parse_node(raw: &Value) -> Result<RedisNode, String> {
    if let Some(s) = raw.as_str() {
        let s = s.trim();
        let (host, port) = match s.rfind(':') {
            None => (s, Some(6379.0)),
            Some(i) => (&s[..i], s[i + 1..].trim().parse::<f64>().ok()),
        };
        let host = host.trim();
        if host.is_empty() {
            return Err(format!("invalid node \"{s}\" — host is empty"));
        }
        let port = valid_port(port).ok_or_else(|| format!("invalid port in node \"{s}\""))?;
        return Ok(RedisNode { host: host.into(), port });
    }
    let host = str_of(raw, "host").trim();
    if host.is_empty() {
        return Err("cluster node host is required".into());
    }
    let port = valid_port(num_of(raw, "port")).ok_or("cluster node port must be 1–65535")?;
    Ok(RedisNode { host: host.into(), port })
}

/// Body từ trình duyệt → kết nối sạch (id để trống). Lỗi → thông báo y bản TS.
fn validate(body: &Value) -> Result<RedisConnection, String> {
    let name = str_of(body, "name").trim().to_string();
    if name.is_empty() {
        return Err("connection name is required".into());
    }
    let mode = if str_of(body, "mode") == "cluster" { "cluster" } else { "single" };
    let project = match str_of(body, "project").trim() {
        "" => "default".to_string(),
        p => p.to_string(),
    };
    let password = body.get("password").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    let not_cache = (body.get("notCache") == Some(&Value::Bool(true))).then_some(true);
    let read_only = body.get("readOnly") != Some(&Value::Bool(false));

    if mode == "cluster" {
        let nodes = body
            .get("nodes")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(parse_node).collect::<Result<Vec<_>, _>>())
            .transpose()?
            .unwrap_or_default();
        if nodes.is_empty() {
            return Err("cluster mode requires at least one seed node (host:port)".into());
        }
        return Ok(RedisConnection {
            id: String::new(),
            name,
            project,
            mode: mode.into(),
            host: nodes[0].host.clone(),
            port: nodes[0].port,
            nodes: Some(nodes),
            password,
            not_cache,
            read_only,
        });
    }

    let host = str_of(body, "host").trim().to_string();
    if host.is_empty() {
        return Err("host is required".into());
    }
    let port = valid_port(num_of(body, "port")).ok_or("port must be 1–65535")?;
    Ok(RedisConnection { id: String::new(), name, project, mode: mode.into(), host, port, nodes: None, password, not_cache, read_only })
}

/// Slug từ project+name; trùng thì thêm hậu tố -2, -3…
fn make_id(name: &str, project: &str, existing: &HashSet<String>) -> String {
    let lower = format!("{project}-{name}").to_lowercase();
    let mut base = String::new();
    let mut dash = false;
    for ch in lower.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            base.push(ch);
            dash = false;
        } else if !dash {
            base.push('-');
            dash = true;
        }
    }
    let base = base.trim_matches('-');
    let base = if base.is_empty() { "redis" } else { base };
    let mut id = base.to_string();
    let mut n = 2;
    while existing.contains(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn make_id_matches_ts() {
        let mut ex = HashSet::new();
        assert_eq!(make_id("Cache Chính", "VN", &ex), "vn-cache-ch-nh");
        ex.insert("vn-a".into());
        assert_eq!(make_id("a", "vn", &ex), "vn-a-2");
        assert_eq!(make_id("!!", "", &HashSet::new()), "redis");
    }

    #[test]
    fn validate_single_and_cluster() {
        let c = validate(&json!({"name":"x","host":" h ","port":"6380"})).unwrap();
        assert_eq!((c.host.as_str(), c.port, c.read_only), ("h", 6380, true));
        assert!(validate(&json!({"name":"x","host":"h","port":70000})).is_err());
        let c = validate(&json!({"name":"x","mode":"cluster","nodes":["a:7000",{"host":"b","port":7001}],"readOnly":false})).unwrap();
        assert_eq!(c.nodes.as_ref().unwrap().len(), 2);
        assert_eq!((c.host.as_str(), c.port, c.read_only), ("a", 7000, false));
    }

    #[test]
    fn public_strips_password() {
        let c = validate(&json!({"name":"x","host":"h","port":1,"password":"s"})).unwrap();
        let p = c.to_public();
        assert!(p.get("password").is_none());
        assert_eq!(p["hasPassword"], json!(true));
        assert_eq!(p["readOnly"], json!(true));
    }
}
