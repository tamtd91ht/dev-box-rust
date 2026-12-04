//! Thao tác Redis — port từ `web/lib/redisClient.ts`, giữ nguyên mô hình an toàn:
//!   • duyệt bằng SCAN theo cursor, KHÔNG BAO GIỜ dùng KEYS
//!   • TTL tối đa 30 ngày, không có PERSIST
//!   • xoá từng key một, luôn ghi audit log, cảnh báo key `:lock:`
//!   • giá trị từ trình duyệt đi thành từng argv riêng, không ghép chuỗi lệnh
//!
//! Một socket sống (multiplexed) cho mỗi connection+db, bỏ đi sau 10 phút không
//! dùng — giống cache client của bản ioredis.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use redis::aio::{ConnectionLike, MultiplexedConnection};
use redis::cluster_async::ClusterConnection;
use redis::{AsyncConnectionConfig, Cmd, FromRedisValue, Pipeline, Value as RV};
use serde_json::{json, Map, Value};

use super::conns::{RedisConnection, RedisNode};

pub const MAX_TTL_SECONDS: i64 = 2_592_000;
pub const VALUE_LIMIT: i64 = 500;
const SCAN_COUNT_MAX: i64 = 1000;
const IDLE_EVICT: Duration = Duration::from_secs(10 * 60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(20);

const HIT_MIN_LOOKUPS: f64 = 200.0;
const HIT_MAX_AGE: Duration = Duration::from_secs(15 * 60);

#[derive(Clone)]
pub enum Conn {
    Single(MultiplexedConnection),
    Cluster(ClusterConnection),
}

impl Conn {
    pub async fn q<T: FromRedisValue>(&mut self, cmd: &Cmd) -> redis::RedisResult<T> {
        match self {
            Conn::Single(c) => cmd.query_async(c).await,
            Conn::Cluster(c) => cmd.query_async(c).await,
        }
    }
}

struct Cached {
    conn: Conn,
    sig: String,
    last_used: Instant,
}

struct HitBase {
    hits: f64,
    misses: f64,
    at: Instant,
    recent: Option<f64>,
}

#[derive(Default)]
pub struct Pool {
    clients: Mutex<HashMap<String, Cached>>,
    /// Socket thẳng tới từng master của cluster (SCAN / INFO theo node).
    nodes: Mutex<HashMap<String, Cached>>,
    hit_base: Mutex<HashMap<String, HitBase>>,
}

fn pct_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn url_for(host: &str, port: u16, password: Option<&str>, db: i64) -> String {
    let auth = password.filter(|p| !p.is_empty()).map(|p| format!(":{}@", pct_encode(p))).unwrap_or_default();
    let h = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.to_string() };
    format!("redis://{auth}{h}:{port}/{db}")
}

fn single_config() -> AsyncConnectionConfig {
    AsyncConnectionConfig::new()
        .set_connection_timeout(Some(CONNECT_TIMEOUT))
        .set_response_timeout(Some(RESPONSE_TIMEOUT))
}

async fn connect_single(host: &str, port: u16, password: Option<&str>, db: i64) -> Result<MultiplexedConnection, String> {
    let client = redis::Client::open(url_for(host, port, password, db)).map_err(|e| e.to_string())?;
    client
        .get_multiplexed_async_connection_with_config(&single_config())
        .await
        .map_err(|e| e.to_string())
}

async fn connect_cluster(nodes: &[RedisNode], password: Option<&str>) -> Result<ClusterConnection, String> {
    let seeds: Vec<String> = nodes.iter().map(|n| url_for(&n.host, n.port, None, 0)).collect();
    let mut b = redis::cluster::ClusterClientBuilder::new(seeds)
        .connection_timeout(CONNECT_TIMEOUT)
        .response_timeout(RESPONSE_TIMEOUT)
        .retries(1);
    if let Some(p) = password.filter(|p| !p.is_empty()) {
        b = b.password(p.to_string());
    }
    let client = b.build().map_err(|e| e.to_string())?;
    client.get_async_connection().await.map_err(|e| e.to_string())
}

/// Cluster chỉ có DB 0; single giữ db 0–15 đã chọn.
pub fn effective_db(c: &RedisConnection, db: i64) -> i64 {
    if c.is_cluster() { 0 } else { db }
}

fn signature(c: &RedisConnection, db: i64) -> String {
    if c.is_cluster() {
        let seeds: Vec<String> = c.nodes.iter().flatten().map(|n| format!("{}:{}", n.host, n.port)).collect();
        format!("cluster:{}:{}", seeds.join(","), c.password.as_deref().unwrap_or("").len())
    } else {
        format!("single:{}:{}:{}:{}", c.host, c.port, db, c.password.as_deref().unwrap_or("").len())
    }
}

fn evict(map: &mut HashMap<String, Cached>) {
    let now = Instant::now();
    map.retain(|_, v| now.duration_since(v.last_used) <= IDLE_EVICT);
}

impl Pool {
    /// Lấy (hoặc mở) client cho connection+db. Hồ sơ đổi (host/port/seed) thì mở lại.
    pub async fn conn(&self, c: &RedisConnection, db: i64) -> Result<Conn, String> {
        let eff = effective_db(c, db);
        let key = if c.is_cluster() { format!("{}:cluster", c.id) } else { format!("{}:{}", c.id, eff) };
        let sig = signature(c, eff);
        {
            let mut m = self.clients.lock().unwrap();
            evict(&mut m);
            if let Some(e) = m.get_mut(&key) {
                if e.sig == sig {
                    e.last_used = Instant::now();
                    return Ok(e.conn.clone());
                }
            }
        }
        let conn = if c.is_cluster() {
            Conn::Cluster(connect_cluster(c.nodes.as_deref().unwrap_or_default(), c.password.as_deref()).await?)
        } else {
            Conn::Single(connect_single(&c.host, c.port, c.password.as_deref(), eff).await?)
        };
        self.clients
            .lock()
            .unwrap()
            .insert(key, Cached { conn: conn.clone(), sig, last_used: Instant::now() });
        Ok(conn)
    }

    async fn node_conn(&self, c: &RedisConnection, addr: &RedisNode) -> Result<MultiplexedConnection, String> {
        let key = format!("{}|{}:{}", c.id, addr.host, addr.port);
        let sig = signature(c, 0);
        {
            let mut m = self.nodes.lock().unwrap();
            evict(&mut m);
            if let Some(e) = m.get_mut(&key) {
                if e.sig == sig {
                    e.last_used = Instant::now();
                    if let Conn::Single(s) = &e.conn {
                        return Ok(s.clone());
                    }
                }
            }
        }
        let s = connect_single(&addr.host, addr.port, c.password.as_deref(), 0).await?;
        self.nodes
            .lock()
            .unwrap()
            .insert(key, Cached { conn: Conn::Single(s.clone()), sig, last_used: Instant::now() });
        Ok(s)
    }

    /// Các MASTER để chạy lệnh theo node: single → chính nó; cluster → theo CLUSTER SLOTS.
    pub async fn masters(&self, c: &RedisConnection) -> Result<Vec<(RedisNode, MultiplexedConnection)>, String> {
        if !c.is_cluster() {
            let Conn::Single(s) = self.conn(c, 0).await? else { unreachable!() };
            return Ok(vec![(RedisNode { host: c.host.clone(), port: c.port }, s)]);
        }
        let mut cc = self.conn(c, 0).await?;
        let slots: RV = cc.q(redis::cmd("CLUSTER").arg("SLOTS")).await.map_err(|e| e.to_string())?;
        let mut addrs: Vec<RedisNode> = vec![];
        if let RV::Array(ranges) = slots {
            for r in ranges {
                let RV::Array(parts) = r else { continue };
                let Some(RV::Array(master)) = parts.get(2) else { continue };
                let host = master.first().and_then(|v| String::from_redis_value(v.clone()).ok()).unwrap_or_default();
                let port = master.get(1).and_then(|v| i64::from_redis_value(v.clone()).ok()).unwrap_or(0);
                let n = RedisNode { host, port: port as u16 };
                if !n.host.is_empty() && !addrs.contains(&n) {
                    addrs.push(n);
                }
            }
        }
        addrs.sort_by(|a, b| (a.host.as_str(), a.port).cmp(&(b.host.as_str(), b.port)));
        let mut out = vec![];
        for a in addrs {
            let s = self.node_conn(c, &a).await?;
            out.push((a, s));
        }
        Ok(out)
    }

    fn recent_hit_pct(&self, id: &str, hits: f64, misses: f64) -> Option<f64> {
        let now = Instant::now();
        let mut m = self.hit_base.lock().unwrap();
        let reset = match m.get(id) {
            None => true,
            Some(b) => hits < b.hits || misses < b.misses || now.duration_since(b.at) > HIT_MAX_AGE,
        };
        if reset {
            let keep = m.get(id).filter(|b| now.duration_since(b.at) <= HIT_MAX_AGE).and_then(|b| b.recent);
            m.insert(id.into(), HitBase { hits, misses, at: now, recent: keep });
            return None;
        }
        let b = m.get_mut(id).unwrap();
        let (dh, dm) = (hits - b.hits, misses - b.misses);
        if dh + dm < HIT_MIN_LOOKUPS {
            return b.recent;
        }
        let recent = dh / (dh + dm) * 100.0;
        *b = HitBase { hits, misses, at: now, recent: Some(recent) };
        Some(recent)
    }
}

fn err(e: redis::RedisError) -> String {
    e.to_string()
}

fn lossy(v: Vec<u8>) -> String {
    String::from_utf8(v).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

pub fn parse_info(raw: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in raw.lines() {
        let s = line.trim();
        if s.is_empty() || s.starts_with('#') {
            continue;
        }
        if let Some(i) = s.find(':') {
            if i > 0 {
                out.insert(s[..i].to_string(), s[i + 1..].to_string());
            }
        }
    }
    out
}

fn num(info: &HashMap<String, String>, k: &str) -> f64 {
    info.get(k).and_then(|v| v.trim().parse().ok()).unwrap_or(0.0)
}

/// Số như JSON.stringify của JS: nguyên thì in `428`, không in `428.0`.
fn jnum(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9.0e15 { json!(n as i64) } else { json!(n) }
}

fn to_stats(pool: &Pool, addr: &str, info: &HashMap<String, String>, conn_id: &str, not_cache: bool) -> Value {
    let hits = num(info, "keyspace_hits");
    let misses = num(info, "keyspace_misses");
    let total = (hits + misses > 0.0).then(|| hits / (hits + misses) * 100.0);
    let recent = pool.recent_hit_pct(&format!("{conn_id}|{addr}"), hits, misses);
    json!({
        "addr": addr,
        "role": info.get("role").cloned().unwrap_or_else(|| "?".into()),
        "usedMemoryBytes": jnum(num(info, "used_memory")),
        "maxMemoryBytes": jnum(num(info, "maxmemory")),
        "systemMemoryBytes": jnum(num(info, "total_system_memory")),
        "connectedClients": jnum(num(info, "connected_clients")),
        "opsPerSec": jnum(num(info, "instantaneous_ops_per_sec")),
        "hitRatePct": recent.or(total),
        "hitRateRecentPct": if not_cache { None } else { recent },
        "hitRateTotalPct": total,
        "fragmentationRatio": info.get("mem_fragmentation_ratio").and_then(|v| v.trim().parse::<f64>().ok()),
        "uptimeSec": jnum(num(info, "uptime_in_seconds")),
        "connectedSlaves": jnum(num(info, "connected_slaves")),
    })
}

/// INFO mỗi node (single, hoặc mọi master của cluster) — cho dải Monitor 30s.
pub async fn info_stats(pool: &Pool, c: &RedisConnection) -> Result<Value, String> {
    let masters = pool.masters(c).await?;
    let futs = masters.into_iter().map(|(addr, mut s)| async move {
        let raw: String = redis::cmd("INFO").query_async(&mut s).await.map_err(err)?;
        Ok::<_, String>((addr, parse_info(&raw)))
    });
    let mut out = vec![];
    for r in futures::future::join_all(futs).await {
        let (addr, info) = r?;
        out.push(to_stats(pool, &format!("{}:{}", addr.host, addr.port), &info, &c.id, c.not_cache == Some(true)));
    }
    Ok(Value::Array(out))
}

pub async fn ping(pool: &Pool, c: &RedisConnection, db: i64) -> Result<Value, String> {
    let mut conn = pool.conn(c, db).await?;
    let t0 = Instant::now();
    let _: String = conn.q(&redis::cmd("PING")).await.map_err(err)?;
    Ok(json!({ "latencyMs": t0.elapsed().as_millis() as u64 }))
}

/// Thử một kết nối CHƯA lưu từ form: mở socket dùng một lần, PING, đóng.
pub async fn test_connection(body: &Value) -> Result<Value, String> {
    let password = body.get("password").and_then(Value::as_str).filter(|s| !s.is_empty());
    let t0 = Instant::now();
    if body.get("mode").and_then(Value::as_str) == Some("cluster") {
        let seeds: Vec<RedisNode> = body
            .get("nodes")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|n| {
                        let host = n.get("host").and_then(Value::as_str).unwrap_or("").trim().to_string();
                        let port = match n.get("port") {
                            Some(Value::Number(p)) => p.as_f64(),
                            Some(Value::String(s)) => s.trim().parse().ok(),
                            _ => None,
                        }?;
                        (!host.is_empty() && port.fract() == 0.0 && (1.0..=65535.0).contains(&port))
                            .then(|| RedisNode { host, port: port as u16 })
                    })
                    .collect()
            })
            .unwrap_or_default();
        if seeds.is_empty() {
            return Err("cluster test needs at least one seed node (host:port)".into());
        }
        let mut cc = connect_cluster(&seeds, password).await?;
        let _: String = redis::cmd("PING").query_async(&mut cc).await.map_err(err)?;
    } else {
        let host = body.get("host").and_then(Value::as_str).unwrap_or("").trim().to_string();
        if host.is_empty() {
            return Err("host is required".into());
        }
        let port = match body.get("port") {
            Some(Value::Number(p)) => p.as_f64(),
            Some(Value::String(s)) => s.trim().parse().ok(),
            _ => None,
        }
        .filter(|p| p.fract() == 0.0 && (1.0..=65535.0).contains(p))
        .ok_or("port must be 1–65535")?;
        let mut s = connect_single(&host, port as u16, password, 0).await?;
        let _: String = redis::cmd("PING").query_async(&mut s).await.map_err(err)?;
    }
    Ok(json!({ "latencyMs": t0.elapsed().as_millis() as u64 }))
}

/// TYPE + TTL cho cả lô key trong một pipeline (một round-trip thay vì 2N).
async fn enrich<C: ConnectionLike + Send>(conn: &mut C, keys: Vec<Vec<u8>>) -> Result<Vec<Value>, String> {
    if keys.is_empty() {
        return Ok(vec![]);
    }
    let mut p = Pipeline::new();
    for k in &keys {
        p.cmd("TYPE").arg(k).cmd("TTL").arg(k);
    }
    let res: Vec<RV> = p.query_async(conn).await.map_err(err)?;
    let mut out = vec![];
    for (i, k) in keys.into_iter().enumerate() {
        let ty = res.get(i * 2).and_then(|v| String::from_redis_value(v.clone()).ok()).unwrap_or_else(|| "none".into());
        let ttl = res.get(i * 2 + 1).and_then(|v| i64::from_redis_value(v.clone()).ok()).unwrap_or(-1);
        out.push(json!({ "key": lossy(k), "type": ty, "ttl": ttl }));
    }
    Ok(out)
}

/// Một vòng SCAN (không bao giờ KEYS). Cluster: đi lần lượt từng master,
/// cursor dạng `n<idx>:<cursor>` — y hệt bản TS để UI không phải đổi.
pub async fn scan(pool: &Pool, c: &RedisConnection, db: i64, pattern: &str, cursor: &str, count: i64) -> Result<Value, String> {
    let pattern = if pattern.trim().is_empty() { "*" } else { pattern.trim() };
    let count = count.clamp(1, SCAN_COUNT_MAX);

    if !c.is_cluster() {
        let Conn::Single(mut s) = pool.conn(c, db).await? else { unreachable!() };
        let cur = if cursor.is_empty() { "0" } else { cursor };
        let (next, keys): (String, Vec<Vec<u8>>) = redis::cmd("SCAN")
            .arg(cur)
            .arg("MATCH")
            .arg(pattern)
            .arg("COUNT")
            .arg(count)
            .query_async(&mut s)
            .await
            .map_err(err)?;
        return Ok(json!({ "cursor": next, "keys": enrich(&mut s, keys).await? }));
    }

    let masters = pool.masters(c).await?;
    if masters.is_empty() {
        return Ok(json!({ "cursor": "0", "keys": [] }));
    }
    let re = regex::Regex::new(r"^n(\d+):(.+)$").unwrap();
    let (mut idx, mut node_cursor) = match re.captures(cursor) {
        Some(m) => (m[1].parse::<usize>().unwrap_or(0).min(masters.len() - 1), m[2].to_string()),
        None => (0, "0".to_string()),
    };
    while idx < masters.len() {
        let mut s = masters[idx].1.clone();
        let (next, keys): (String, Vec<Vec<u8>>) = redis::cmd("SCAN")
            .arg(&node_cursor)
            .arg("MATCH")
            .arg(pattern)
            .arg("COUNT")
            .arg(count)
            .query_async(&mut s)
            .await
            .map_err(err)?;
        if next == "0" {
            let out_cursor = if idx == masters.len() - 1 { "0".to_string() } else { format!("n{}:0", idx + 1) };
            if !keys.is_empty() {
                return Ok(json!({ "cursor": out_cursor, "keys": enrich(&mut s, keys).await? }));
            }
            idx += 1;
            node_cursor = "0".into();
            continue;
        }
        return Ok(json!({ "cursor": format!("n{idx}:{next}"), "keys": enrich(&mut s, keys).await? }));
    }
    Ok(json!({ "cursor": "0", "keys": [] }))
}

/// Tra ĐÚNG một key theo tên — TYPE + TTL O(1), không quét (cluster tự route theo slot).
pub async fn lookup(pool: &Pool, c: &RedisConnection, db: i64, key: &str) -> Result<Value, String> {
    let k = key.trim();
    if k.is_empty() {
        return Ok(json!({ "cursor": "0", "keys": [] }));
    }
    let mut conn = pool.conn(c, db).await?;
    let ty: String = conn.q(redis::cmd("TYPE").arg(k)).await.map_err(err)?;
    if ty == "none" {
        return Ok(json!({ "cursor": "0", "keys": [] }));
    }
    let ttl: i64 = conn.q(redis::cmd("TTL").arg(k)).await.map_err(err)?;
    Ok(json!({ "cursor": "0", "keys": [{ "key": k, "type": ty, "ttl": ttl }] }))
}

/// Giá trị của key (collection cắt ở VALUE_LIMIT) + type + ttl.
pub async fn get_value(pool: &Pool, c: &RedisConnection, db: i64, key: &str) -> Result<Value, String> {
    if key.is_empty() {
        return Err("key is required".into());
    }
    let mut conn = pool.conn(c, db).await?;
    let ty: String = conn.q(redis::cmd("TYPE").arg(key)).await.map_err(err)?;
    let ttl: i64 = conn.q(redis::cmd("TTL").arg(key)).await.map_err(err)?;
    let mut value = Value::Null;
    let mut truncated = false;
    let mut size: Option<i64> = None;

    match ty.as_str() {
        "none" => {}
        "string" => {
            let v: Option<Vec<u8>> = conn.q(redis::cmd("GET").arg(key)).await.map_err(err)?;
            value = v.map(lossy).map(Value::String).unwrap_or(Value::Null);
        }
        "list" => {
            let n: i64 = conn.q(redis::cmd("LLEN").arg(key)).await.map_err(err)?;
            let items: Vec<Vec<u8>> = conn.q(redis::cmd("LRANGE").arg(key).arg(0).arg(VALUE_LIMIT - 1)).await.map_err(err)?;
            value = Value::Array(items.into_iter().map(|v| Value::String(lossy(v))).collect());
            truncated = n > VALUE_LIMIT;
            size = Some(n);
        }
        "set" => {
            let n: i64 = conn.q(redis::cmd("SCARD").arg(key)).await.map_err(err)?;
            let (_, members): (String, Vec<Vec<u8>>) =
                conn.q(redis::cmd("SSCAN").arg(key).arg("0").arg("COUNT").arg(VALUE_LIMIT)).await.map_err(err)?;
            value = Value::Array(members.into_iter().take(VALUE_LIMIT as usize).map(|v| Value::String(lossy(v))).collect());
            truncated = n > VALUE_LIMIT;
            size = Some(n);
        }
        "zset" => {
            let n: i64 = conn.q(redis::cmd("ZCARD").arg(key)).await.map_err(err)?;
            let flat: Vec<Vec<u8>> =
                conn.q(redis::cmd("ZRANGE").arg(key).arg(0).arg(VALUE_LIMIT - 1).arg("WITHSCORES")).await.map_err(err)?;
            let mut pairs = vec![];
            let mut it = flat.into_iter();
            while let (Some(m), Some(s)) = (it.next(), it.next()) {
                pairs.push(json!({ "member": lossy(m), "score": lossy(s) }));
            }
            value = Value::Array(pairs);
            truncated = n > VALUE_LIMIT;
            size = Some(n);
        }
        "hash" => {
            let n: i64 = conn.q(redis::cmd("HLEN").arg(key)).await.map_err(err)?;
            let (_, flat): (String, Vec<Vec<u8>>) =
                conn.q(redis::cmd("HSCAN").arg(key).arg("0").arg("COUNT").arg(VALUE_LIMIT)).await.map_err(err)?;
            let mut obj = Map::new();
            let mut it = flat.into_iter();
            while let (Some(f), Some(v)) = (it.next(), it.next()) {
                obj.insert(lossy(f), Value::String(lossy(v)));
            }
            truncated = n > obj.len() as i64;
            value = Value::Object(obj);
            size = Some(n);
        }
        other => value = Value::String(format!("({other} — preview not supported)")),
    }

    let mut out = json!({ "key": key, "type": ty, "ttl": ttl, "value": value, "truncated": truncated });
    if let Some(n) = size {
        out["size"] = json!(n);
    }
    Ok(out)
}

fn check_ttl(s: i64) -> Result<(), String> {
    if s < 1 {
        return Err("ttl must be a whole number of seconds ≥ 1".into());
    }
    if s > MAX_TTL_SECONDS {
        return Err(format!("ttl must be ≤ 30 days ({MAX_TTL_SECONDS}s) — eternal keys are not allowed"));
    }
    Ok(())
}

/// Số nguyên theo kiểu `Number(x)` + `Number.isInteger` của JS.
pub fn js_int(v: Option<&Value>) -> Option<i64> {
    let f = match v? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        Value::Bool(b) => (*b as i64) as f64,
        Value::Null => 0.0,
        _ => return None,
    };
    (f.fract() == 0.0 && f.is_finite()).then_some(f as i64)
}

pub async fn set_ttl(pool: &Pool, c: &RedisConnection, db: i64, key: &str, seconds: Option<&Value>) -> Result<Value, String> {
    if key.is_empty() {
        return Err("key is required".into());
    }
    let s = js_int(seconds).filter(|s| *s >= 1).ok_or("ttl must be a whole number of seconds ≥ 1")?;
    check_ttl(s)?;
    let mut conn = pool.conn(c, db).await?;
    let r: i64 = conn.q(redis::cmd("EXPIRE").arg(key).arg(s)).await.map_err(err)?;
    Ok(json!({ "applied": r == 1 }))
}

fn to_s(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string().trim_matches('"').to_string(),
    }
}

/// Tạo (hoặc ghi đè) key theo kiểu: string→SET, list→RPUSH, set→SADD, hash→HSET.
pub async fn set_value(pool: &Pool, c: &RedisConnection, db: i64, body: &Value) -> Result<Value, String> {
    let key = body.get("key").map(to_s).unwrap_or_default().trim().to_string();
    if key.is_empty() {
        return Err("key is required".into());
    }
    let ty = body.get("type").and_then(Value::as_str).unwrap_or("");
    if !["string", "list", "set", "hash"].contains(&ty) {
        return Err(format!("unsupported type: {ty}"));
    }
    let mut ttl = 0;
    match body.get("ttl") {
        None | Some(Value::Null) => {}
        Some(v) if js_int(Some(v)) == Some(0) => {}
        Some(v) => {
            ttl = js_int(Some(v)).filter(|t| *t >= 1).ok_or("ttl must be a whole number of seconds ≥ 1")?;
            check_ttl(ttl)?;
        }
    }
    let overwrite = body.get("overwrite") == Some(&Value::Bool(true));
    let value = body.get("value").cloned().unwrap_or(Value::Null);

    // Kiểm dữ liệu TRƯỚC khi đụng vào Redis, để ghi đè hỏng không xoá mất key cũ.
    let mut cmd = match ty {
        "string" => {
            let mut c = redis::cmd("SET");
            c.arg(&key).arg(to_s(&value));
            c
        }
        "list" | "set" => {
            let arr = value.as_array().ok_or_else(|| format!("{ty} value must be an array of strings"))?;
            let members: Vec<String> = arr.iter().map(to_s).filter(|s| !s.is_empty()).collect();
            if members.is_empty() {
                return Err(if ty == "list" { "list requires at least one element" } else { "set requires at least one member" }.into());
            }
            let mut c = redis::cmd(if ty == "list" { "RPUSH" } else { "SADD" });
            c.arg(&key).arg(members);
            c
        }
        _ => {
            let mut pairs: Vec<String> = vec![];
            match &value {
                Value::Array(a) => {
                    for e in a {
                        let f = e.get("field").map(to_s).unwrap_or_default().trim().to_string();
                        if !f.is_empty() {
                            pairs.push(f);
                            pairs.push(e.get("value").map(to_s).unwrap_or_default());
                        }
                    }
                }
                Value::Object(m) => {
                    for (f, v) in m {
                        if !f.is_empty() {
                            pairs.push(f.clone());
                            pairs.push(to_s(v));
                        }
                    }
                }
                _ => return Err("hash value must be an object or [{field,value}] array".into()),
            }
            if pairs.is_empty() {
                return Err("hash requires at least one field".into());
            }
            let mut c = redis::cmd("HSET");
            c.arg(&key).arg(pairs);
            c
        }
    };

    let mut conn = pool.conn(c, db).await?;
    let exists: i64 = conn.q(redis::cmd("EXISTS").arg(&key)).await.map_err(err)?;
    if exists == 1 && !overwrite {
        return Err(format!("key \"{key}\" already exists — enable overwrite to replace it"));
    }
    if exists == 1 {
        let _: i64 = conn.q(redis::cmd("DEL").arg(&key)).await.map_err(err)?;
    }
    let _: RV = conn.q(&mut cmd).await.map_err(err)?;
    if ttl > 0 {
        let _: i64 = conn.q(redis::cmd("EXPIRE").arg(&key).arg(ttl)).await.map_err(err)?;
    }
    println!(
        "REDIS_AUDIT operation=SET connection={} host={}:{}/{} key={} type={} overwrite={} ttl={} ts={}",
        c.name,
        c.host,
        c.port,
        effective_db(c, db),
        sanitize(&key),
        ty,
        exists == 1,
        ttl,
        now_iso()
    );
    Ok(json!({ "created": true, "type": ty }))
}

/// Xoá MỘT key. Luôn audit-log; cờ cảnh báo khi là key lock.
pub async fn del(pool: &Pool, c: &RedisConnection, db: i64, key: &str) -> Result<Value, String> {
    if key.is_empty() {
        return Err("key is required".into());
    }
    let mut conn = pool.conn(c, db).await?;
    let deleted: i64 = conn.q(redis::cmd("DEL").arg(key)).await.map_err(err)?;
    let lock = key.to_lowercase().contains(":lock:");
    println!(
        "REDIS_AUDIT operation=DELETE connection={} host={}:{}/{} key={} deleted={} ts={}",
        c.name,
        c.host,
        c.port,
        effective_db(c, db),
        sanitize(key),
        deleted,
        now_iso()
    );
    Ok(json!({ "deleted": deleted, "lockKeyWarning": lock }))
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Bỏ ký tự điều khiển + cắt độ dài để key cố ý không chèn được dòng giả vào audit log.
fn sanitize(s: &str) -> String {
    s.chars().take(200).map(|c| if (c as u32) < 0x20 || c as u32 == 0x7f { '?' } else { c }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_encodes_password() {
        assert_eq!(url_for("h", 6379, Some("p@ss:/"), 3), "redis://:p%40ss%3A%2F@h:6379/3");
        assert_eq!(url_for("h", 1, None, 0), "redis://h:1/0");
    }

    #[test]
    fn js_int_semantics() {
        assert_eq!(js_int(Some(&json!("60"))), Some(60));
        assert_eq!(js_int(Some(&json!(1.5))), None);
        assert_eq!(js_int(None), None);
    }

    #[test]
    fn sanitize_strips_control() {
        assert_eq!(sanitize("a\nb\u{7f}"), "a?b?");
    }
}
