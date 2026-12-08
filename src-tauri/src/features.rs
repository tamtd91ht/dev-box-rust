//! Các tính năng desktop còn lại của v1 (electron/main.cjs), port sang WebView2:
//!
//!   • fetchImage / exportGoogleDoc / googleLinks: tải bằng PHIÊN của guest qua CDP
//!     `Network.loadNetworkResource` (tầng mạng của trình duyệt, không có CORS, gửi
//!     đúng cookie), thay cho `net.request` / `session.fetch` của Electron.
//!   • htmlToPdf: guest ẩn tắt JS, `Page.setDocumentContent` + `Page.printToPDF`.
//!   • openRemote: bật client điều khiển từ xa theo bảng khai sẵn (renderer không
//!     đưa được đường dẫn .exe).
//!   • 🔕 tắt thông báo theo partition Workspace (`NotificationReceived` của WebView2).
//!   • Chụp vùng cửa sổ chính cho trợ lý AI, cửa sổ terminal rời, nháy taskbar khi
//!     Monitor báo critical, khởi động lại / dọn cache / chế độ server, cài đặt tải file.
//!
//! Hợp đồng JSON giữ nguyên như IPC của v1 để UI không phải sửa.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State, Webview, WebviewUrl, WebviewWindowBuilder};

use crate::config::{self, NextMode};
use crate::guest_events::cdp;
use crate::guests::{CreateOpts, SharedGuests};

type R<T> = Result<T, String>;

/// Thông tin chung cho các lệnh cần mở cửa sổ mới / đọc thư mục app.
pub struct AppInfo {
    pub gateway_url: String,
    /// Script tiêm vào cửa sổ của app (cầu desktopApi + shim `<webview>`).
    pub init_js: String,
    pub next_mode: NextMode,
}

async fn cdp_json(wv: &Webview, method: &str, params: Value) -> R<Value> {
    let s = cdp(wv, method, &params.to_string()).await?;
    serde_json::from_str(&s).map_err(|e| format!("{method}: {e}"))
}

/// Có hạn: guest đang đóng băng / tải dở có thể không bao giờ trả lời (v1: withDeadline).
async fn deadline<T>(secs: u64, label: &str, f: impl std::future::Future<Output = R<T>>) -> R<T> {
    tokio::time::timeout(Duration::from_secs(secs), f).await.map_err(|_| format!("{label}: hết thời gian chờ"))?
}

// ── Tải tài nguyên bằng phiên của guest ───────────────────────────────────────

struct Loaded {
    status: u16,
    ctype: String,
    body: Vec<u8>,
    truncated: bool,
}

/// Tải `url` bằng cookie/phiên của guest (CDP Network.loadNetworkResource). Đọc tối
/// đa `max` byte; quá thì dừng, `truncated = true`.
async fn load_resource(wv: &Webview, url: &str, max: usize) -> R<Loaded> {
    let tree = cdp_json(wv, "Page.getFrameTree", json!({})).await?;
    let frame = tree["frameTree"]["frame"]["id"].as_str().ok_or("guest chưa có frame")?.to_string();
    let r = cdp_json(
        wv,
        "Network.loadNetworkResource",
        json!({ "frameId": frame, "url": url, "options": { "disableCache": false, "includeCredentials": true } }),
    )
    .await?;
    let res = &r["resource"];
    let status = res["httpStatusCode"].as_f64().unwrap_or(0.0) as u16;
    let stream = res["stream"].as_str().map(str::to_string);
    let close = |h: Option<String>| async move {
        if let Some(h) = h {
            let _ = cdp_json(wv, "IO.close", json!({ "handle": h })).await;
        }
    };
    if !res["success"].as_bool().unwrap_or(false) {
        close(stream).await;
        let e = res["netErrorName"].as_str().unwrap_or("");
        return Err(if status > 0 { format!("http {status}") } else if e.is_empty() { "tải thất bại".into() } else { e.into() });
    }
    let ctype = res["headers"]
        .as_object()
        .and_then(|h| h.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-type")))
        .and_then(|(_, v)| v.as_str())
        .unwrap_or("")
        .to_string();
    let Some(handle) = stream else {
        return Ok(Loaded { status, ctype, body: vec![], truncated: false });
    };
    let mut body = Vec::new();
    let mut truncated = false;
    loop {
        let chunk = cdp_json(wv, "IO.read", json!({ "handle": handle, "size": 1 << 20 })).await;
        let chunk = match chunk {
            Ok(c) => c,
            Err(e) => {
                close(Some(handle)).await;
                return Err(e);
            }
        };
        let data = chunk["data"].as_str().unwrap_or("");
        if chunk["base64Encoded"].as_bool().unwrap_or(false) {
            body.extend(B64.decode(data).map_err(|e| e.to_string())?);
        } else {
            body.extend_from_slice(data.as_bytes());
        }
        if body.len() > max {
            body.truncate(max);
            truncated = true;
            break;
        }
        if chunk["eof"].as_bool().unwrap_or(true) {
            break;
        }
    }
    close(Some(handle)).await;
    Ok(Loaded { status, ctype, body, truncated })
}

fn bare(partition: &str) -> &str {
    partition.strip_prefix("persist:").unwrap_or(partition)
}

/// `^(persist:)?ws-(?!google-viewer)[a-z0-9-]+$` của v1.
fn is_workspace_partition(partition: &str) -> bool {
    let p = bare(partition);
    p.starts_with("ws-")
        && p != "ws-google-viewer"
        && p.len() > 3
        && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

const AVATAR_MAX_BYTES: usize = 2 * 1024 * 1024;

/// Ảnh đại diện tài khoản Workspace: CDN khác gốc không kèm CORS, trong guest
/// fetch/canvas đều chết. Chỉ cho partition ws-*, chỉ trả về ảnh, tối đa 2 MB.
#[tauri::command]
pub async fn ws_fetch_image(g: State<'_, SharedGuests>, partition: String, url: String) -> R<Value> {
    if !is_workspace_partition(&partition) {
        return Ok(json!({ "ok": false, "error": "partition khong hop le" }));
    }
    let Ok(u) = url::Url::parse(&url) else { return Ok(json!({ "ok": false, "error": "url khong hop le" })) };
    if u.scheme() != "https" && u.scheme() != "http" {
        return Ok(json!({ "ok": false, "error": "chi ho tro http(s)" }));
    }
    let Some((_, wv)) = g.by_partition(&partition) else {
        return Ok(json!({ "ok": false, "error": "tài khoản chưa mở (không có guest)" }));
    };
    let r = deadline(20, "fetchImage", load_resource(&wv, u.as_str(), AVATAR_MAX_BYTES + 1)).await;
    Ok(match r {
        Err(e) => json!({ "ok": false, "error": e }),
        Ok(l) if !(200..300).contains(&l.status) && l.status != 0 => json!({ "ok": false, "error": format!("http {}", l.status) }),
        Ok(l) if l.truncated => json!({ "ok": false, "error": "anh qua lon" }),
        Ok(l) => {
            let mime = l.ctype.split(';').next().unwrap_or("").trim().to_string();
            if !mime.to_ascii_lowercase().starts_with("image/") {
                json!({ "ok": false, "error": format!("khong phai anh ({})", if mime.is_empty() { "trong" } else { &mime }) })
            } else {
                json!({ "ok": true, "dataUrl": format!("data:{mime};base64,{}", B64.encode(&l.body)) })
            }
        }
    })
}

// ── Google Sheets / Docs / Slides: dữ liệu xuất + link ẩn (trợ lý AI) ─────────

#[derive(Debug, PartialEq)]
struct GoogleExport {
    kind: &'static str,
    url: String,
}

/// URL xuất của tài liệu Google đang mở — y `googleExportUrl` của v1. Renderer KHÔNG
/// đưa URL vào: dựng từ URL guest đang mở, chỉ docs.google.com.
fn google_export_url(page: &str) -> Option<GoogleExport> {
    let u = url::Url::parse(page).ok()?;
    if u.scheme() != "https" || u.host_str() != Some("docs.google.com") {
        return None;
    }
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(r"^/(?:a/[^/]+/)?(spreadsheets|document|presentation)/(u/\d+/)?d/([\w-]{10,})").unwrap()
    });
    let c = re.captures(u.path())?;
    let (kind, acct, id) = (&c[1], c.get(2).map_or("", |m| m.as_str()), &c[3]);
    let base = format!("https://docs.google.com/{kind}/{acct}d/{id}");
    Some(match kind {
        "spreadsheets" => {
            static GID: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
            let gid_re = GID.get_or_init(|| regex::Regex::new(r"(?:^|[#&?])gid=(\d+)").unwrap());
            let hay = format!("#{}&?{}", u.fragment().unwrap_or(""), u.query().unwrap_or(""));
            let gid = gid_re.captures(&hay).map(|c| format!("&gid={}", &c[1])).unwrap_or_default();
            GoogleExport { kind: "sheet", url: format!("{base}/export?format=csv{gid}") }
        }
        "document" => GoogleExport { kind: "doc", url: format!("{base}/export?format=txt") },
        _ => GoogleExport { kind: "slides", url: format!("{base}/export/txt") },
    })
}

const GOOGLE_EXPORT_MAX: usize = 3 * 1024 * 1024;
const GOOGLE_LINKS_XLSX_MAX: usize = 15 * 1024 * 1024;
const NO_DOWNLOAD: &str = "Google không cho tải xuống (chưa đăng nhập trong tab này hoặc chủ sở hữu tắt quyền tải xuống)";

#[tauri::command]
pub async fn ws_google_export(g: State<'_, SharedGuests>, id: u32, links: Option<bool>) -> R<Value> {
    let Some(wv) = g.by_id(id) else { return Ok(json!({ "ok": false, "error": "gone" })) };
    let links = links.unwrap_or(false);
    let Some(ex) = google_export_url(&g.current_url(id)) else {
        return Ok(json!({ "ok": false, "error": if links { "not a Google Sheets/Docs page" } else { "not a Google Sheets/Docs/Slides page" } }));
    };
    let kind = ex.kind;
    if !links {
        let r = deadline(20, "exportGoogleDoc", load_resource(&wv, &ex.url, GOOGLE_EXPORT_MAX)).await;
        return Ok(match r {
            Err(e) => json!({ "ok": false, "kind": kind, "error": e }),
            Ok(l) if !(200..300).contains(&l.status) => json!({ "ok": false, "kind": kind, "error": format!("HTTP {}", l.status) }),
            Ok(l) if l.ctype.to_ascii_lowercase().contains("text/html") => json!({ "ok": false, "kind": kind, "error": NO_DOWNLOAD }),
            Ok(l) => json!({ "ok": true, "kind": kind, "text": String::from_utf8_lossy(&l.body), "truncated": l.truncated }),
        });
    }
    if kind == "slides" {
        return Ok(json!({ "ok": false, "error": "not a Google Sheets/Docs page" }));
    }
    let url = if kind == "sheet" {
        let i = ex.url.find("export?format=csv").unwrap_or(ex.url.len());
        format!("{}export?format=xlsx", &ex.url[..i])
    } else {
        ex.url.replace("export?format=txt", "export?format=html")
    };
    let max = if kind == "sheet" { GOOGLE_LINKS_XLSX_MAX } else { 8 * 1024 * 1024 };
    let l = match deadline(30, "googleLinks", load_resource(&wv, &url, max)).await {
        Err(e) => return Ok(json!({ "ok": false, "kind": kind, "error": e })),
        Ok(l) => l,
    };
    if !(200..300).contains(&l.status) {
        return Ok(json!({ "ok": false, "kind": kind, "error": format!("HTTP {}", l.status) }));
    }
    if kind == "sheet" {
        if l.ctype.to_ascii_lowercase().contains("text/html") {
            return Ok(json!({ "ok": false, "kind": kind, "error": NO_DOWNLOAD }));
        }
        if l.truncated {
            return Ok(json!({ "ok": false, "kind": kind, "error": format!("bảng tính quá lớn (>{} MB)", GOOGLE_LINKS_XLSX_MAX >> 20) }));
        }
        return Ok(json!({ "ok": true, "kind": kind, "xlsx": B64.encode(&l.body) }));
    }
    Ok(json!({ "ok": true, "kind": kind, "links": doc_links(&String::from_utf8_lossy(&l.body)) }))
}

/// `<a href>` trong bản HTML của Google Docs, bỏ lớp chuyển hướng google.com/url?q=.
fn doc_links(html: &str) -> Vec<Value> {
    static A: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static TAG: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static WS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let a = A.get_or_init(|| regex::Regex::new(r#"(?is)<a\b[^>]*\bhref="([^"]+)"[^>]*>(.*?)</a>"#).unwrap());
    let tag = TAG.get_or_init(|| regex::Regex::new(r"<[^>]+>").unwrap());
    let ws = WS.get_or_init(|| regex::Regex::new(r"\s+").unwrap());
    let strip = |t: &str| {
        let t = tag.replace_all(t, "");
        let t = t.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'");
        ws.replace_all(&t, " ").trim().chars().take(120).collect::<String>()
    };
    let mut out = vec![];
    let mut seen = HashSet::new();
    for c in a.captures_iter(html) {
        let mut href = c[1].replace("&amp;", "&");
        let Ok(u) = url::Url::parse(&href) else { continue };
        if u.host_str() == Some("www.google.com") && u.path() == "/url" {
            if let Some((_, q)) = u.query_pairs().find(|(k, _)| k == "q") {
                href = q.into_owned();
            }
        }
        let l = href.to_ascii_lowercase();
        if !(l.starts_with("http://") || l.starts_with("https://")) || !seen.insert(href.clone()) {
            continue;
        }
        out.push(json!({ "text": strip(&c[2]), "url": href }));
        if out.len() >= 500 {
            break;
        }
    }
    out
}

// ── In HTML ra PDF (tab Tools → Chuyển đổi file) ──────────────────────────────

/// Guest ẩn, profile tạm (incognito), JS tắt — chỉ cần layout tĩnh.
#[tauri::command]
pub async fn ws_html_to_pdf(app: AppHandle, g: State<'_, SharedGuests>, html: String) -> R<Value> {
    if html.is_empty() {
        return Ok(json!({ "ok": false, "error": "empty html" }));
    }
    let guests = g.inner().clone();
    let id = match guests.create(&app, CreateOpts::hidden("dvbx-print", "about:blank")).await {
        Ok(id) => id,
        Err(e) => return Ok(json!({ "ok": false, "error": e })),
    };
    let r = async {
        let wv = guests.by_id(id).ok_or("guest in đã đóng")?;
        cdp_json(&wv, "Emulation.setScriptExecutionDisabled", json!({ "value": true })).await?;
        let tree = cdp_json(&wv, "Page.getFrameTree", json!({})).await?;
        let frame = tree["frameTree"]["frame"]["id"].as_str().ok_or("không có frame")?.to_string();
        cdp_json(&wv, "Page.setDocumentContent", json!({ "frameId": frame, "html": html })).await?;
        // Ảnh/font trong HTML tải không đồng bộ — chờ một nhịp ngắn trước khi in.
        tokio::time::sleep(Duration::from_millis(400)).await;
        let pdf = cdp_json(&wv, "Page.printToPDF", json!({ "printBackground": true, "preferCSSPageSize": true })).await?;
        pdf["data"].as_str().map(str::to_string).ok_or_else(|| "printToPDF không trả dữ liệu".to_string())
    };
    let r = deadline(60, "htmlToPdf", r).await;
    guests.destroy(id);
    Ok(match r {
        Ok(b64) => json!({ "ok": true, "base64": b64 }),
        Err(e) => json!({ "ok": false, "error": e }),
    })
}

// ── Tab Remote: bật client điều khiển từ xa có sẵn trên máy ──────────────────

fn first_existing(cands: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    cands.into_iter().find(|p| p.is_file())
}

fn program_dirs() -> Vec<PathBuf> {
    ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(|k| std::env::var_os(k)).map(PathBuf::from).collect()
}

/// `{ kind, address }` → (chương trình, tham số, manual). Renderer chỉ chọn `kind`.
fn remote_command(kind: &str, addr: &str) -> Result<(PathBuf, Vec<String>, bool), String> {
    let under = |rel: &[&str]| first_existing(program_dirs().into_iter().map(|b| rel.iter().fold(b, |p, s| p.join(s))));
    match kind {
        "rdp" => Ok((PathBuf::from("mstsc.exe"), vec![format!("/v:{addr}")], false)),
        "ultraviewer" => under(&["UltraViewer", "UltraViewer_Desktop.exe"])
            .map(|p| (p, vec![], true))
            .ok_or_else(|| "Không thấy UltraViewer trên máy — cài rồi thử lại".into()),
        "anydesk" => under(&["AnyDesk", "AnyDesk.exe"])
            .map(|p| (p, vec![addr.into()], false))
            .ok_or_else(|| "Không thấy AnyDesk trên máy — cài rồi thử lại".into()),
        "teamviewer" => under(&["TeamViewer", "TeamViewer.exe"])
            .map(|p| (p, vec!["-i".into(), addr.into()], false))
            .ok_or_else(|| "Không thấy TeamViewer trên máy — cài rồi thử lại".into()),
        "vnc" => under(&["RealVNC", "VNC Viewer", "vncviewer.exe"])
            .or_else(|| under(&["uvnc bvba", "UltraVNC", "vncviewer.exe"]))
            .or_else(|| under(&["TightVNC", "tvnviewer.exe"]))
            .map(|p| (p, vec![addr.into()], false))
            .ok_or_else(|| "Không thấy VNC Viewer (RealVNC/UltraVNC/TightVNC) trên máy".into()),
        _ => Err(format!("Loại kết nối không hỗ trợ: {kind}")),
    }
}

/// Chạy một chương trình sống độc lập với app: ra khỏi Job Object (không bị giết
/// khi app đóng), không console, không qua shell.
pub fn spawn_detached(exe: &Path, args: &[String]) -> std::io::Result<()> {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
        if cmd.spawn().is_ok() {
            return Ok(());
        }
        // Job không cho breakaway (chạy trong job của tiến trình khác) → chạy thường.
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    cmd.spawn().map(|_| ())
}

#[derive(Deserialize)]
pub struct RemotePayload {
    kind: Option<String>,
    address: Option<String>,
}

#[tauri::command]
pub async fn ws_open_remote(payload: RemotePayload) -> R<Value> {
    let (Some(kind), Some(address)) = (payload.kind, payload.address) else {
        return Ok(json!({ "ok": false, "error": "thiếu thông tin máy" }));
    };
    let addr = address.trim();
    if addr.is_empty() {
        return Ok(json!({ "ok": false, "error": "thiếu thông tin máy" }));
    }
    // ADDRESS_OK của v1 (đồng bộ lib/remoteHosts.ts): chặn chèn tham số dòng lệnh.
    if addr.len() > 128 || !addr.chars().all(|c| c.is_ascii_alphanumeric() || "._-:@ ".contains(c)) {
        return Ok(json!({ "ok": false, "error": "địa chỉ chứa ký tự không hợp lệ" }));
    }
    let (exe, args, manual) = match remote_command(&kind, addr) {
        Ok(x) => x,
        Err(e) => return Ok(json!({ "ok": false, "error": e })),
    };
    Ok(match spawn_detached(&exe, &args) {
        Ok(()) => json!({ "ok": true, "manual": manual }),
        Err(e) => json!({ "ok": false, "error": format!("không bật được client: {e}") }),
    })
}

// ── 🔕 Tắt thông báo theo tài khoản Workspace ─────────────────────────────────

#[derive(Default)]
struct NotifMuted {
    all: bool,
    parts: HashSet<String>,
}

fn notif_state() -> &'static Mutex<NotifMuted> {
    static S: std::sync::OnceLock<Mutex<NotifMuted>> = std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

/// Chỉ quản partition Workspace (ws-*): browser/links/google không có nút 🔕.
pub fn notif_allowed(partition: &str) -> bool {
    let key = bare(partition);
    if !key.starts_with("ws-") {
        return true;
    }
    let s = notif_state().lock().unwrap();
    !s.all && !s.parts.contains(key)
}

#[tauri::command]
pub fn ws_set_notif_muted(partitions: Option<Vec<String>>, all: Option<bool>) -> Value {
    let mut s = notif_state().lock().unwrap();
    s.all = all.unwrap_or(false);
    s.parts = partitions.unwrap_or_default().iter().map(|p| bare(p).to_string()).collect();
    json!({ "ok": true })
}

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

// ── Cảnh báo critical của Monitor ─────────────────────────────────────────────

/// Cửa sổ không ở trước mặt → nháy nút taskbar tới khi người dùng quay lại, kèm
/// một toast Windows (tối đa một toast mỗi 15s: chập chờn đỏ/xanh thì chỉ nháy).
/// Bấm toast → đưa app lên và mở tab Monitor (kênh `alert:open`).
#[tauri::command]
pub fn app_alert_critical(app: AppHandle, title: Option<String>, body: Option<String>) {
    let Some(w) = app.get_window("main") else { return };
    if w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
        return;
    }
    let _ = w.request_user_attention(Some(tauri::UserAttentionType::Critical));

    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    {
        let mut last = LAST.lock().unwrap();
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(15)) {
            return;
        }
        *last = Some(std::time::Instant::now());
    }
    let title = title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "DevBox Monitor".into());
    let body = body.unwrap_or_default();
    // WinRT chặn vài chục ms — không làm trên luồng gọi lệnh.
    std::thread::spawn(move || {
        if let Err(e) = show_toast(&app, &title, &body) {
            eprintln!("[devbox] toast lỗi: {e}");
        }
    });
}

/// AppUserModelID của toast. Bản cài / bản chạy từ `target/release` của repo: shortcut Start Menu mang ID
/// `com.vihat.vhs-devbox` → toast hiện tên + icon app, bấm toast mà app đã tắt thì
/// Windows mở lại app. Chạy từ source (không có shortcut, không có uninstall.exe): mượn ID của PowerShell
/// để toast vẫn hiện được.
#[cfg(windows)]
fn toast_app_id(app: &AppHandle) -> String {
    if crate::config::is_installed() || runs_from_repo_release() {
        app.config().identifier.clone()
    } else {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    }
}

#[cfg(windows)]
fn show_toast(app: &AppHandle, title: &str, body: &str) -> R<()> {
    use tauri_winrt_notification::{Sound, Toast};
    let h = app.clone();
    Toast::new(&toast_app_id(app))
        .title(title)
        .text1(body)
        .sound(Some(Sound::Default))
        .on_activated(move |_| {
            if let Some(w) = h.get_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            crate::guests::emit_channel(&h, "alert:open", json!(null));
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn show_toast(_: &AppHandle, _: &str, _: &str) -> R<()> {
    Ok(())
}

// ── Vòng đời app: khởi động lại, dọn cache, chế độ server ─────────────────────

fn mode_str(m: NextMode) -> &'static str {
    match m {
        NextMode::Prod => "prod",
        NextMode::Dev => "dev",
        NextMode::Turbo => "turbo",
    }
}

fn server_mode_info(info: &AppInfo) -> Value {
    let saved = config::saved_mode().unwrap_or(NextMode::Prod);
    let env = config::env_mode();
    json!({
        "saved": mode_str(saved),
        "wanted": mode_str(env.unwrap_or(saved)),
        "running": mode_str(info.next_mode),
        "envForced": env.map(mode_str).unwrap_or(""),
        "buildFailedAt": 0,
    })
}

#[tauri::command]
pub fn app_server_mode(info: State<'_, AppInfo>) -> Value {
    server_mode_info(&info)
}

#[tauri::command]
pub fn app_set_server_mode(info: State<'_, AppInfo>, mode: String) -> Value {
    let Some(m) = config::parse_mode(&mode) else {
        let mut v = server_mode_info(&info);
        v["ok"] = json!(false);
        v["error"] = json!(format!("chế độ không hợp lệ: {mode}"));
        return v;
    };
    let r = config::save_mode(m);
    let mut v = server_mode_info(&info);
    match r {
        Ok(()) => v["ok"] = json!(true),
        Err(e) => {
            v["ok"] = json!(false);
            v["error"] = json!(e);
        }
    }
    v
}

/// Mở lại chính app: tiến trình mới ra khỏi Job Object của tiến trình này (không
/// bị giết theo), rồi thoát — job giết Node sidecar cũ. Bản mới tự chờ cổng
/// gateway và thư mục WebView2 được nhả (main.rs).
pub fn relaunch(app: &AppHandle) -> R<()> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // Bản mới chờ bản này thoát hẳn rồi mới khởi động (khoá single-instance, cổng gateway).
    let mut args: Vec<String> = std::env::args().skip(1).filter(|a| !a.starts_with(WAIT_FLAG)).collect();
    args.push(format!("{WAIT_FLAG}{}", std::process::id()));
    spawn_detached(&exe, &args).map_err(|e| format!("không mở được bản mới: {e}"))?;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        app.exit(0);
    });
    Ok(())
}

#[tauri::command]
pub fn app_relaunch(app: AppHandle) -> Value {
    match relaunch(&app) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

const WAIT_FLAG: &str = "--dvbx-wait=";

/// `--dvbx-wait=<pid>` (do relaunch thêm vào): chờ tiến trình cũ thoát, tối đa 15s.
pub fn wait_for_previous() {
    let Some(pid) = std::env::args().find_map(|a| a.strip_prefix(WAIT_FLAG).and_then(|p| p.parse::<u32>().ok())) else { return };
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};
        const SYNCHRONIZE: u32 = 0x0010_0000;
        let h = OpenProcess(SYNCHRONIZE, 0, pid);
        if !h.is_null() {
            WaitForSingleObject(h, 15_000);
            CloseHandle(h);
        }
    }
    #[cfg(not(windows))]
    let _ = pid;
}

// ── Mở file từ Explorer ("Open with → VHS DevBox") ────────────────────────────

/// Đuôi file app mở được — y OPENABLE_EXTS của v1 (tab Office / Tools / Ảnh).
const OPENABLE_EXTS: &[&str] = &[
    "xlsx", "xlsm", "csv", "docx", "doc", "md", "markdown", "mdown", "mkd", "mdx", "json", "xml", "svg", "html", "htm",
    "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "avif",
];

/// Một file có thật, đuôi mở được, trong argv (bỏ argv[0] và các cờ).
pub fn file_from_argv(argv: &[String], cwd: Option<&Path>) -> Option<String> {
    argv.iter().skip(1).filter(|a| !a.starts_with('-')).find_map(|raw| {
        let p = Path::new(raw);
        let ext = p.extension()?.to_string_lossy().to_ascii_lowercase();
        if !OPENABLE_EXTS.contains(&ext.as_str()) {
            return None;
        }
        let abs = if p.is_absolute() { p.to_path_buf() } else { cwd.map(|c| c.join(p)).unwrap_or_else(|| p.to_path_buf()) };
        abs.is_file().then(|| abs.to_string_lossy().into_owned())
    })
}

/// File mở lúc khởi động nguội — chờ trang đăng ký onOpenLocalFile rồi lấy.
static PENDING_OPEN: Mutex<Option<String>> = Mutex::new(None);

pub fn set_pending_open(p: Option<String>) {
    *PENDING_OPEN.lock().unwrap() = p;
}

#[tauri::command]
pub fn app_take_open_file() -> Option<String> {
    PENDING_OPEN.lock().unwrap().take()
}

/// Lần chạy thứ hai (bấm "Open with" khi app đang mở): đưa cửa sổ lên và mở file.
pub fn on_second_instance(app: &AppHandle, argv: Vec<String>, cwd: String) {
    if let Some(w) = app.get_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    if let Some(f) = file_from_argv(&argv, Some(Path::new(&cwd))) {
        crate::guests::emit_channel(app, "desktop:openLocalFile", json!(f));
    }
}

/// File đánh dấu "xoá cache build ở lần mở sau" — .next đang bị Node giữ nên không
/// xoá được khi app còn chạy.
fn wipe_marker() -> PathBuf {
    config::data_dir().join("wipe-build")
}

/// Gọi lúc khởi động, TRƯỚC khi chạy sidecar.
pub fn wipe_build_if_requested(web_dir: &Path, mode: NextMode) {
    let marker = wipe_marker();
    if !marker.is_file() {
        return;
    }
    let dir = web_dir.join(if mode == NextMode::Prod { ".next" } else { ".next-dev" });
    match std::fs::remove_dir_all(&dir) {
        Ok(()) => println!("[devbox] đã xoá {} theo yêu cầu Nạp lại sạch", dir.display()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => eprintln!("[devbox] không xoá được {}: {e}", dir.display()),
    }
    let _ = std::fs::remove_file(marker);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardReloadOpts {
    wipe_build: Option<bool>,
    presets: Option<Vec<Value>>,
}

async fn clear_http_cache(wv: &Webview) -> R<()> {
    use webview2_com::ClearBrowsingDataCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows::core::Interface;
    let (tx, rx) = tokio::sync::oneshot::channel::<R<()>>();
    let tx = std::sync::Arc::new(Mutex::new(Some(tx)));
    let tx2 = tx.clone();
    wv.with_webview(move |pw| unsafe {
        let r = (|| -> windows::core::Result<()> {
            let core = pw.controller().CoreWebView2()?;
            let profile = core.cast::<ICoreWebView2_13>()?.Profile()?.cast::<ICoreWebView2Profile2>()?;
            let kinds = COREWEBVIEW2_BROWSING_DATA_KINDS(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0 | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0);
            profile.ClearBrowsingData(
                kinds,
                &ClearBrowsingDataCompletedHandler::create(Box::new(move |hr| {
                    if let Some(tx) = tx2.lock().unwrap().take() {
                        let _ = tx.send(hr.map_err(|e| e.message().to_string()));
                    }
                    Ok(())
                })),
            )
        })();
        if let Err(e) = r {
            if let Some(tx) = tx.lock().unwrap().take() {
                let _ = tx.send(Err(e.message().to_string()));
            }
        }
    })
    .map_err(|e| e.to_string())?;
    deadline(30, "dọn cache", async { rx.await.map_err(|_| "webview đã đóng".to_string())? }).await
}

/// "Nạp lại sạch": sao lưu preset lên configs/ (qua router trong tiến trình, không
/// socket) → dọn HTTP cache của UI → tuỳ chọn đánh dấu xoá cache build.
#[tauri::command]
pub async fn app_hard_reload(app: AppHandle, bridge: State<'_, crate::bridge::Bridge>, opts: HardReloadOpts) -> R<Value> {
    let mut cleared: Vec<&str> = vec![];
    let presets = opts.presets.unwrap_or_default();
    let mut backed = false;
    for p in &presets {
        let (Some(kind), Some(list)) = (p["kind"].as_str(), p["list"].as_array()) else { continue };
        if list.is_empty() {
            continue;
        }
        let body = json!({ "kind": kind, "list": list }).to_string();
        let ok = crate::bridge::call(&bridge, "POST", "/api/presets", Some(body), Duration::from_secs(8)).await.is_ok_and(|(s, _)| (200..300).contains(&s));
        if !ok {
            return Ok(json!({
                "ok": false,
                "error": format!("Chưa sao lưu được nút tìm nhanh ({kind}) — huỷ dọn để không mất dữ liệu. Thử lại sau."),
                "cleared": cleared,
            }));
        }
        backed = true;
    }
    if backed {
        cleared.push("presets-backed-up");
    }
    if let Some(main) = app.get_webview("main") {
        if let Err(e) = clear_http_cache(&main).await {
            return Ok(json!({ "ok": false, "error": e, "cleared": cleared }));
        }
        cleared.push("http-cache");
    }
    let wipe = opts.wipe_build.unwrap_or(false);
    if wipe {
        if let Err(e) = std::fs::create_dir_all(config::data_dir()).and_then(|_| std::fs::write(wipe_marker(), b"1")) {
            return Ok(json!({ "ok": false, "error": format!("không ghi được dấu xoá cache build: {e}"), "cleared": cleared }));
        }
        cleared.push("build-cache (lần mở sau)");
    }
    Ok(json!({ "ok": true, "cleared": cleared, "needsRelaunch": wipe }))
}

// ── Cài đặt tải file (nút ⚙ trên thanh tiêu đề) ───────────────────────────────

fn prefs_file() -> PathBuf {
    config::data_dir().join("workspace.config.json")
}

fn read_prefs_raw() -> Value {
    std::fs::read_to_string(prefs_file()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| json!({}))
}

/// (mode, dir) — file có thể ở dạng `{ workspace: {...} }` hoặc phẳng như v1.
fn prefs() -> (String, String) {
    let raw = read_prefs_raw();
    let o = if raw["workspace"].is_object() { &raw["workspace"] } else { &raw };
    let mode = if o["downloadMode"] == "auto" { "auto" } else { "ask" };
    (mode.into(), o["downloadDir"].as_str().unwrap_or("").to_string())
}

pub fn downloads_dir() -> PathBuf {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Com::CoTaskMemFree;
        use windows::Win32::UI::Shell::{FOLDERID_Downloads, SHGetKnownFolderPath, KNOWN_FOLDER_FLAG};
        if let Ok(p) = SHGetKnownFolderPath(&FOLDERID_Downloads, KNOWN_FOLDER_FLAG(0), None) {
            let s = p.to_string().unwrap_or_default();
            CoTaskMemFree(Some(p.0 as *const _));
            if !s.is_empty() {
                return PathBuf::from(s);
            }
        }
    }
    std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("Downloads")).unwrap_or_else(|| PathBuf::from("."))
}

fn effective_dir(dir: &str) -> PathBuf {
    let d = dir.trim();
    if !d.is_empty() && Path::new(d).is_dir() {
        PathBuf::from(d)
    } else {
        downloads_dir()
    }
}

#[tauri::command]
pub fn dl_prefs_get() -> Value {
    let (mode, dir) = prefs();
    json!({
        "ok": true,
        "mode": mode,
        "dir": dir,
        "effectiveDir": effective_dir(&dir).to_string_lossy(),
        "defaultDir": downloads_dir().to_string_lossy(),
    })
}

#[derive(Deserialize)]
pub struct PrefsPayload {
    mode: Option<String>,
    dir: Option<String>,
}

#[tauri::command]
pub fn dl_prefs_set(payload: PrefsPayload) -> Value {
    let mut next = serde_json::Map::new();
    if let Some(m) = payload.mode.filter(|m| m == "ask" || m == "auto") {
        next.insert("downloadMode".into(), json!(m));
    }
    if let Some(d) = payload.dir {
        let d = d.trim().to_string();
        if !d.is_empty() && !Path::new(&d).is_dir() {
            return json!({ "ok": false, "error": "thư mục không tồn tại" });
        }
        next.insert("downloadDir".into(), json!(d));
    }
    if next.is_empty() {
        return json!({ "ok": false, "error": "không có gì để lưu" });
    }
    // Chỉ ghi đúng hai khoá này, giữ nguyên phần còn lại của file.
    let mut raw = read_prefs_raw();
    if !raw.is_object() {
        raw = json!({});
    }
    let target = if raw["workspace"].is_object() { raw["workspace"].as_object_mut().unwrap() } else { raw.as_object_mut().unwrap() };
    for (k, v) in next {
        target.insert(k, v);
    }
    let r = std::fs::create_dir_all(config::data_dir())
        .and_then(|_| std::fs::write(prefs_file(), serde_json::to_string_pretty(&raw).unwrap_or_default()));
    if let Err(e) = r {
        return json!({ "ok": false, "error": e.to_string() });
    }
    let (mode, dir) = prefs();
    json!({ "ok": true, "mode": mode, "dir": dir, "effectiveDir": effective_dir(&dir).to_string_lossy() })
}

#[tauri::command]
pub async fn dl_prefs_pick_dir() -> R<Value> {
    let start = effective_dir(&prefs().1);
    let r = tauri::async_runtime::spawn_blocking(move || crate::desktop::pick_folder("Chọn thư mục lưu file tải về", Some(&start)))
        .await
        .map_err(|e| e.to_string())?;
    Ok(match r {
        Ok(Some(p)) => json!({ "ok": true, "path": p }),
        Ok(None) => json!({ "ok": false, "canceled": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    })
}

#[tauri::command]
pub async fn dl_prefs_open_dir() -> R<Value> {
    let dir = effective_dir(&prefs().1);
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return Ok(json!({ "ok": false, "error": e.to_string() }));
    }
    let d = dir.clone();
    tauri::async_runtime::spawn_blocking(move || crate::desktop::open_external(&d.to_string_lossy())).await.map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "path": dir.to_string_lossy() }))
}

/// `a.pdf` đã có → `a (1).pdf`, `a (2).pdf`…
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.into());
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (1..10_000).map(|i| dir.join(format!("{stem} ({i}){ext}"))).find(|c| !c.exists()).unwrap_or(first)
}

/// Chế độ "auto": file tải về lưu thẳng vào thư mục đã chọn, không hiện bảng tải
/// của WebView2. Chế độ "ask" để WebView2 tự xử lý như mặc định.
pub fn attach_downloads(wv: &Webview) {
    let _ = wv.with_webview(|pw| unsafe {
        use webview2_com::DownloadStartingEventHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows::core::{Interface, HSTRING, PWSTR};
        let Ok(core) = pw.controller().CoreWebView2() else { return };
        let Ok(c4) = core.cast::<ICoreWebView2_4>() else { return };
        let mut tok = Default::default();
        let _ = c4.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let (mode, dir) = prefs();
                if mode != "auto" {
                    return Ok(());
                }
                let mut p = PWSTR::null();
                args.ResultFilePath(&mut p)?;
                let suggested = webview2_com::CoTaskMemPWSTR::from(p).to_string();
                let name = Path::new(&suggested).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "download".into());
                let dir = effective_dir(&dir);
                let _ = std::fs::create_dir_all(&dir);
                let target = unique_path(&dir, &name);
                args.SetResultFilePath(&HSTRING::from(target.as_os_str()))?;
                args.SetHandled(true)?;
                println!("[download] {}", target.display());
                Ok(())
            })),
            &mut tok,
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_urls() {
        let s = google_export_url("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK_lmn/edit#gid=42").unwrap();
        assert_eq!(s, GoogleExport { kind: "sheet", url: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK_lmn/export?format=csv&gid=42".into() });
        let d = google_export_url("https://docs.google.com/document/u/1/d/1AbCdEfGhIjK_lmn/edit").unwrap();
        assert_eq!(d.url, "https://docs.google.com/document/u/1/d/1AbCdEfGhIjK_lmn/export?format=txt");
        let p = google_export_url("https://docs.google.com/presentation/d/1AbCdEfGhIjK_lmn/edit").unwrap();
        assert_eq!(p.url, "https://docs.google.com/presentation/d/1AbCdEfGhIjK_lmn/export/txt");
        assert!(google_export_url("https://evil.com/spreadsheets/d/1AbCdEfGhIjK_lmn/edit").is_none());
        assert!(google_export_url("http://docs.google.com/document/d/1AbCdEfGhIjK_lmn/edit").is_none());
    }

    #[test]
    fn doc_links_unwrap_redirect() {
        let html = r#"<p><a href="https://www.google.com/url?q=https://git.x/repo&amp;sa=D">repo <b>x</b></a><a href="mailto:a@b">m</a><a href="https://git.x/repo">dup</a></p>"#;
        let l = doc_links(html);
        assert_eq!(l.len(), 1);
        assert_eq!(l[0]["url"], "https://git.x/repo");
        assert_eq!(l[0]["text"], "repo x");
    }

    #[test]
    fn workspace_partition_rule() {
        assert!(is_workspace_partition("persist:ws-zalo-1"));
        assert!(!is_workspace_partition("persist:ws-google-viewer"));
        assert!(!is_workspace_partition("persist:browser-1"));
        assert!(!is_workspace_partition("ws-a/b"));
    }

    #[test]
    fn remote_rejects_unknown_kind() {
        assert!(remote_command("cmd", "x").is_err());
        assert_eq!(remote_command("rdp", "10.0.0.1").unwrap().1, vec!["/v:10.0.0.1".to_string()]);
    }

    #[test]
    fn argv_file_pick() {
        let d = std::env::temp_dir().join(format!("dvbx-argv-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("a.xlsx"), b"").unwrap();
        std::fs::write(d.join("b.exe"), b"").unwrap();
        let argv = vec!["app.exe".to_string(), "--dvbx-wait=1".into(), "b.exe".into(), "a.xlsx".into()];
        assert_eq!(file_from_argv(&argv, Some(&d)), Some(d.join("a.xlsx").to_string_lossy().into_owned()));
        assert_eq!(file_from_argv(&argv[..3], Some(&d)), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn unique_names() {
        let d = std::env::temp_dir().join(format!("dvbx-uniq-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("a.pdf"), b"").unwrap();
        assert_eq!(unique_path(&d, "a.pdf"), d.join("a (1).pdf"));
        assert_eq!(unique_path(&d, "b.pdf"), d.join("b.pdf"));
        let _ = std::fs::remove_dir_all(&d);
    }
}

// ── Chạy thẳng từ repo: shortcut "VHS DevBox 2" ────────────────────────────────
//
// Giống v1 (shortcut trỏ vào electron của repo): exe ở `src-tauri\target\release` tự đăng ký
// shortcut Start Menu trỏ vào chính nó, kèm AppUserModelID để toast có tên + icon app. Thêm
// tính năng thì build lại trong repo rồi đóng / mở app, không cần bộ cài.

pub const APP_ID: &str = "com.vihat.vhs-devbox";
const SHORTCUT_NAME: &str = "VHS DevBox 2";

/// Exe đang chạy là `<repo>\src-tauri\target\release\vhs-devbox.exe` (không phải bản debug).
pub fn runs_from_repo_release() -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    let dir = exe.parent();
    let is = |p: Option<&Path>, n: &str| p.and_then(|p| p.file_name()).map(|f| f.eq_ignore_ascii_case(n)).unwrap_or(false);
    is(dir, "release") && is(dir.and_then(|d| d.parent()), "target")
}

/// Gắn AppUserModelID cho tiến trình (taskbar gộp đúng với shortcut, ghim được) và với bản chạy
/// từ repo thì tạo / cập nhật shortcut Start Menu. Desktop chỉ tạo lần đầu: người dùng xoá thì thôi.
#[cfg(windows)]
pub fn register_shortcuts() {
    use windows::core::HSTRING;
    let repo = runs_from_repo_release();
    if !repo && !crate::config::is_installed() {
        return;
    }
    unsafe {
        let _ = windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(APP_ID));
    }
    if !repo {
        return; // bản cài: bộ cài NSIS đã tạo shortcut
    }
    std::thread::spawn(|| {
        let Ok(exe) = std::env::current_exe() else { return };
        let Ok(appdata) = std::env::var("APPDATA") else { return };
        let start = Path::new(&appdata).join(r"Microsoft\Windows\Start Menu\Programs").join(format!("{SHORTCUT_NAME}.lnk"));
        let first = !start.exists();
        let mut links = vec![start];
        if first {
            if let Some(d) = desktop_dir() {
                links.push(d.join(format!("{SHORTCUT_NAME}.lnk")));
            }
        }
        for l in links {
            if let Err(e) = write_shortcut(&l, &exe) {
                eprintln!("[devbox] không tạo được shortcut {}: {e}", l.display());
            }
        }
        if let Err(e) = crate::open_with::register(&exe, SHORTCUT_NAME) {
            eprintln!("[devbox] không đăng ký được Open with: {e}");
        }
    });
}

#[cfg(windows)]
fn desktop_dir() -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    unsafe {
        let p = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s.map(PathBuf::from)
    }
}

#[cfg(windows)]
fn write_shortcut(lnk: &Path, exe: &Path) -> windows::core::Result<()> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&HSTRING::from(exe.as_os_str()))?;
        if let Some(dir) = exe.parent() {
            link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str()))?;
        }
        link.SetIconLocation(&HSTRING::from(exe.as_os_str()), 0)?;
        link.SetDescription(&HSTRING::from("VHS DevBox v2 (chạy từ repo)"))?;
        let store: IPropertyStore = link.cast()?;
        store.SetValue(&PKEY_AppUserModel_ID, &PROPVARIANT::from(APP_ID))?;
        store.Commit()?;
        let file: IPersistFile = link.cast()?;
        file.Save(&HSTRING::from(lnk.as_os_str()), true)?;
    }
    Ok(())
}
