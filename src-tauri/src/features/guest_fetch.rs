//! Tải bằng phiên của guest (avatar, xuất Google) và in HTML ra PDF.

use super::*;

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
}
