//! Extension Chrome cho tab Browser. Thay khối "Chrome extension cho tab Browser"
//! và các IPC `browserExt:*` của `electron/main.cjs`.
//!
//! Chỉ áp cho partition `browser-*`. Workspace, Links, Google viewer và Zalo API
//! không nạp extension, vì đó là app-trong-app đang đăng nhập thật.
//!
//! Khác v1: WebView2 nạp extension **vào profile** (`ICoreWebView2Profile7`) và
//! profile NHỚ extension qua các lần chạy. Electron thì quên hết mỗi lần mở app.
//! Vì vậy ở đây không "nạp lại lúc khởi động" mà **đồng bộ** profile với danh sách
//! `extensions.json`: thiếu thì thêm, bị tắt thì Enable(false), không còn trong
//! danh sách thì gỡ. Mỗi profile browser-* được đồng bộ khi guest đầu tiên của nó
//! được tạo, và mỗi lần người dùng thêm/bật/tắt/gỡ/nạp lại.
//!
//! Id extension giải nén do Chromium tính từ đường dẫn thư mục, nên giống nhau ở
//! mọi profile. Id được lưu vào `extensions.json` (trường `wv2Id`) để lần sau
//! nhận ra extension đã có trong profile.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Webview;
#[cfg(windows)]
use webview2_com::{
    BrowserExtensionEnableCompletedHandler, BrowserExtensionRemoveCompletedHandler,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2BrowserExtension, ICoreWebView2Profile7, ICoreWebView2_13},
    ProfileAddBrowserExtensionCompletedHandler, ProfileGetBrowserExtensionsCompletedHandler,
};
#[cfg(windows)]
use windows::core::{Interface, BOOL, HSTRING, PWSTR};

use crate::guests::SharedGuests;

static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Mọi thao tác đọc/ghi danh sách + profile đi tuần tự: tránh hai tab Browser mở
/// cùng lúc cùng thêm một extension, hay ghi đè `extensions.json` của nhau.
fn op_lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

pub fn dir() -> PathBuf {
    DIR.get().cloned().unwrap_or_else(|| PathBuf::from("extensions"))
}

fn registry_file() -> PathBuf {
    dir().join("extensions.json")
}

/// Đặt thư mục extension (`<app data>/extensions`). Lần đầu chạy v2 mà v1 đã có
/// danh sách thì chép danh sách đó sang: người dùng không phải thêm lại.
pub fn init(app_data: &Path, web_dir: &Path) {
    let d = app_data.join("extensions");
    let _ = DIR.set(d.clone());
    let file = d.join("extensions.json");
    if file.exists() {
        return;
    }
    let v1 = std::env::var("DEVBOX_V1_EXTENSIONS").map(PathBuf::from).unwrap_or_else(|_| {
        web_dir
            .parent()
            .and_then(|p| p.parent())
            .map(|p| p.join("vhs-dev-box").join("data").join("browser").join("extensions").join("extensions.json"))
            .unwrap_or_default()
    });
    if let Ok(raw) = std::fs::read_to_string(&v1) {
        if serde_json::from_str::<Vec<Entry>>(&raw).is_ok() && std::fs::create_dir_all(&d).is_ok() && std::fs::write(&file, raw).is_ok() {
            println!("[devbox] đã chép danh sách extension từ v1 ({})", v1.display());
        }
    }
}

// ── Danh sách extensions.json (cùng định dạng v1, thêm wv2Id) ─────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub version: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub wv2_id: String,
    /// Trường lạ (của v1 hoặc người dùng tự thêm) được giữ nguyên khi ghi lại.
    #[serde(flatten)]
    pub extra: serde_json::Map<String, Value>,
}

fn yes() -> bool {
    true
}

/// Chưa có file = danh sách rỗng. File có mà hỏng (người dùng sửa tay lỗi) thì
/// báo lỗi chứ KHÔNG coi là rỗng: coi là rỗng thì lần ghi kế tiếp đè mất cả danh sách.
fn read_registry() -> Result<Vec<Entry>, String> {
    match std::fs::read_to_string(registry_file()) {
        Ok(s) => serde_json::from_str::<Vec<Entry>>(s.trim_start_matches('﻿'))
            .map_err(|e| format!("extensions.json hỏng ({e}) — sửa lại hoặc xoá file đó")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("không đọc được extensions.json: {e}")),
    }
}

fn write_registry(list: &[Entry]) -> bool {
    // Ghi ra file tạm rồi đổi tên: tắt app giữa chừng không để lại file cụt.
    let _ = std::fs::create_dir_all(dir());
    let tmp = registry_file().with_extension("json.tmp");
    let Ok(json) = serde_json::to_string_pretty(list) else { return false };
    std::fs::write(&tmp, json).is_ok() && std::fs::rename(&tmp, registry_file()).is_ok()
}

/// So khớp đường dẫn không phân biệt hoa thường và dấu `\` cuối, như `path.resolve` trên Windows.
fn same_path(a: &str, b: &str) -> bool {
    let n = |s: &str| s.trim_end_matches(['\\', '/']).replace('/', "\\").to_lowercase();
    n(a) == n(b)
}

// ── manifest.json ────────────────────────────────────────────────────────────

#[derive(Default, Debug)]
pub struct Manifest {
    pub name: String,
    pub version: String,
    pub wants_tabs: bool,
    pub has_action: bool,
    pub has_content_scripts: bool,
    pub matches: Vec<String>,
    pub popup: String,
    pub action_title: String,
    pub icon: String,
}

fn pick_icon(m: &Value, action: &Value) -> String {
    for set in [&action["default_icon"], &m["icons"]] {
        if let Some(o) = set.as_object() {
            for size in ["32", "48", "16", "64", "128"] {
                if let Some(s) = o.get(size).and_then(|v| v.as_str()) {
                    return s.into();
                }
            }
            if let Some(s) = o.values().find_map(|v| v.as_str()) {
                return s.into();
            }
        }
    }
    action["default_icon"].as_str().unwrap_or("").into()
}

pub fn read_manifest(dir: &Path) -> Option<Manifest> {
    let raw = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
    // manifest.json được phép có BOM ở đầu.
    let m: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    if !m.is_object() {
        return None;
    }
    let action = [&m["action"], &m["browser_action"], &m["page_action"]].into_iter().find(|a| a.is_object()).cloned().unwrap_or(Value::Null);
    let perms = m["permissions"].to_string();
    let scripts = m["content_scripts"].as_array().cloned().unwrap_or_default();
    Some(Manifest {
        name: m["name"].as_str().map(String::from).unwrap_or_else(|| dir.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default()),
        version: m["version"].as_str().unwrap_or("?").into(),
        wants_tabs: perms.contains("tabs"),
        has_action: action.is_object(),
        has_content_scripts: !scripts.is_empty(),
        matches: scripts.iter().flat_map(|c| c["matches"].as_array().cloned().unwrap_or_default()).filter_map(|v| v.as_str().map(String::from)).collect(),
        popup: action["default_popup"].as_str().unwrap_or("").into(),
        action_title: action["default_title"].as_str().unwrap_or("").into(),
        icon: pick_icon(&m, &action),
    })
}

/// Icon thành data: URI. UI DevBox ở origin http://127.0.0.1 không đọc được
/// `chrome-extension://…/icon.png` (trừ khi extension khai web_accessible_resources).
fn icon_data_uri(dir: &Path, rel: &str) -> String {
    if rel.is_empty() {
        return String::new();
    }
    let Ok(base) = dir.canonicalize() else { return String::new() };
    let Ok(abs) = base.join(rel.trim_start_matches(['/', '\\'])).canonicalize() else { return String::new() };
    if !abs.starts_with(&base) {
        return String::new(); // chặn ../../ thoát khỏi thư mục extension
    }
    let mime = match abs.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        _ => return String::new(),
    };
    match std::fs::read(&abs) {
        Ok(b) if b.len() <= 256 * 1024 => format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(b)),
        _ => String::new(),
    }
}

fn ext_url(id: &str, rel: &str) -> String {
    if id.is_empty() || rel.is_empty() {
        return String::new();
    }
    format!("chrome-extension://{id}/{}", rel.trim_start_matches('/'))
}

// ── Profile WebView2 (chạy trên luồng UI, kết quả qua oneshot) ─────────────────

#[derive(Clone, Debug)]
pub struct Installed {
    pub id: String,
    pub name: String,
    pub enabled: bool,
}

type Tx<T> = Arc<Mutex<Option<tokio::sync::oneshot::Sender<Result<T, String>>>>>;

fn done<T>(tx: &Tx<T>, v: Result<T, String>) {
    if let Some(tx) = tx.lock().unwrap().take() {
        let _ = tx.send(v);
    }
}

/// Chạy `f` với profile của guest trên luồng UI; `f` tự gọi `done` khi xong.
#[cfg(windows)]
async fn on_profile<T: Send + 'static>(
    wv: &Webview,
    f: impl FnOnce(ICoreWebView2Profile7, Tx<T>) -> windows::core::Result<()> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<T, String>>();
    let tx: Tx<T> = Arc::new(Mutex::new(Some(tx)));
    let tx2 = tx.clone();
    wv.with_webview(move |pw| unsafe {
        let r = (|| -> windows::core::Result<()> {
            let profile = pw.controller().CoreWebView2()?.cast::<ICoreWebView2_13>()?.Profile()?.cast::<ICoreWebView2Profile7>()?;
            f(profile, tx2.clone())
        })();
        if let Err(e) = r {
            done(&tx2, Err(e.message().to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    match tokio::time::timeout(Duration::from_secs(30), rx).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err("guest đã đóng".into()),
        Err(_) => Err("hết thời gian chờ WebView2".into()),
    }
}

#[cfg(windows)]
unsafe fn pwstr(f: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut p = PWSTR::null();
    if f(&mut p).is_err() {
        return String::new();
    }
    webview2_com::CoTaskMemPWSTR::from(p).to_string()
}

#[cfg(windows)]
unsafe fn info(e: &ICoreWebView2BrowserExtension) -> Installed {
    let mut en = BOOL(0);
    let _ = e.IsEnabled(&mut en);
    Installed { id: pwstr(|p| e.Id(p)), name: pwstr(|p| e.Name(p)), enabled: en.as_bool() }
}

/// Gọi `act` lên extension có id cho trước trong profile (Remove/Enable cần đối
/// tượng COM, mà đối tượng đó không được mang ra khỏi luồng UI).
#[cfg(windows)]
async fn with_ext(
    wv: &Webview,
    id: &str,
    act: impl FnOnce(ICoreWebView2BrowserExtension, Tx<()>) -> windows::core::Result<()> + Send + 'static,
) -> Result<(), String> {
    let id = id.to_string();
    on_profile(wv, move |profile, tx| unsafe {
        let mut act = Some(act);
        let h = ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(move |hr, list| {
            let (Ok(()), Some(list)) = (hr, list) else {
                done(&tx, Err("không đọc được danh sách extension".into()));
                return Ok(());
            };
            let mut n = 0u32;
            list.Count(&mut n)?;
            for i in 0..n {
                let e = list.GetValueAtIndex(i)?;
                if info(&e).id == id {
                    if let Some(act) = act.take() {
                        if let Err(err) = act(e, tx.clone()) {
                            done(&tx, Err(err.message().to_string()));
                        }
                    }
                    return Ok(());
                }
            }
            done(&tx, Ok(())); // không còn trong profile — coi như xong
            Ok(())
        }));
        profile.GetBrowserExtensions(&h)
    })
    .await
}

#[cfg(windows)]
pub async fn installed(wv: &Webview) -> Result<Vec<Installed>, String> {
    on_profile(wv, |profile, tx| unsafe {
        let h = ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(move |hr, list| {
            let mut out = vec![];
            if let (Ok(()), Some(list)) = (hr, list) {
                let mut n = 0u32;
                list.Count(&mut n)?;
                for i in 0..n {
                    out.push(info(&list.GetValueAtIndex(i)?));
                }
            }
            done(&tx, Ok(out));
            Ok(())
        }));
        profile.GetBrowserExtensions(&h)
    })
    .await
}

#[cfg(windows)]
async fn add(wv: &Webview, path: &str) -> Result<Installed, String> {
    let path = path.to_string();
    on_profile(wv, move |profile, tx| unsafe {
        let h = ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |hr, ext| {
            done(
                &tx,
                match (hr, ext) {
                    (Ok(()), Some(e)) => Ok(info(&e)),
                    (Err(e), _) => Err(e.message().to_string()),
                    _ => Err("WebView2 không trả về extension".into()),
                },
            );
            Ok(())
        }));
        profile.AddBrowserExtension(&HSTRING::from(path), &h)
    })
    .await
}

#[cfg(windows)]
async fn remove(wv: &Webview, id: &str) -> Result<(), String> {
    with_ext(wv, id, |e, tx| unsafe {
        let h = BrowserExtensionRemoveCompletedHandler::create(Box::new(move |hr| {
            done(&tx, hr.map_err(|e| e.message().to_string()));
            Ok(())
        }));
        e.Remove(&h)
    })
    .await
}

#[cfg(windows)]
async fn enable(wv: &Webview, id: &str, on: bool) -> Result<(), String> {
    with_ext(wv, id, move |e, tx| unsafe {
        let h = BrowserExtensionEnableCompletedHandler::create(Box::new(move |hr| {
            done(&tx, hr.map_err(|e| e.message().to_string()));
            Ok(())
        }));
        e.Enable(on, &h)
    })
    .await
}

// ── Đồng bộ một profile với danh sách ─────────────────────────────────────────

/// Kết quả đồng bộ: số extension đang chạy và lỗi nạp đầu tiên (nếu có).
#[derive(Default)]
struct Synced {
    loaded: usize,
    error: Option<String>,
}

/// Extension trong profile ứng với một mục của danh sách: theo `wv2Id`, hoặc theo
/// tên khi mục chưa có id (danh sách vừa chép từ v1).
fn matches(e: &Entry, x: &Installed) -> bool {
    if e.wv2_id.is_empty() {
        !x.name.is_empty() && x.name == e.name
    } else {
        x.id == e.wv2_id
    }
}

/// `fresh` = gỡ hết rồi nạp lại từ thư mục (nút "Nạp lại" sau khi sửa code extension).
#[cfg(windows)]
async fn sync_profile(partition: &str, wv: &Webview, reg: &mut Vec<Entry>, fresh: bool) -> Synced {
    let mut out = Synced::default();
    let mut have = match installed(wv).await {
        Ok(v) => v,
        Err(e) => {
            out.error = Some(e);
            return out;
        }
    };
    if fresh {
        for x in &have {
            let _ = remove(wv, &x.id).await;
        }
        have.clear();
    }
    let mut keep: Vec<String> = vec![];
    for e in reg.iter_mut() {
        let usable = e.enabled && Path::new(&e.path).exists();
        if let Some(x) = have.iter().find(|x| matches(e, x)) {
            e.wv2_id = x.id.clone();
            keep.push(x.id.clone());
            // Tắt (hoặc thư mục mất) thì Enable(false): còn trong profile, không mất dữ liệu.
            if x.enabled != usable {
                if let Err(err) = enable(wv, &x.id, usable).await {
                    out.error.get_or_insert(err);
                }
            }
            if usable {
                out.loaded += 1;
            }
            continue;
        }
        if !usable {
            continue;
        }
        match add(wv, &e.path).await {
            Ok(x) => {
                println!("[devbox] extension: nạp {} vào {partition} ({})", x.name, e.path);
                e.wv2_id = x.id.clone();
                keep.push(x.id);
                out.loaded += 1;
            }
            Err(err) => {
                eprintln!("[devbox] extension: lỗi nạp {} — {err}", e.path);
                out.error.get_or_insert(err);
            }
        }
    }
    // Extension trong profile mà danh sách không còn nhận → gỡ. Mọi extension của
    // profile browser-* đều do DevBox quản lý, không có nguồn nào khác.
    for x in &have {
        if !keep.contains(&x.id) {
            let _ = remove(wv, &x.id).await;
        }
    }
    out
}

/// Đồng bộ mọi profile browser-* đang có guest sống.
#[cfg(windows)]
async fn sync_all(g: &SharedGuests, fresh: bool) -> (usize, usize, Option<String>) {
    let mut reg = match read_registry() {
        Ok(r) => r,
        Err(e) => return (0, g.browser_profiles().len(), Some(e)),
    };
    let before = serde_json::to_string(&reg).unwrap_or_default();
    let profiles = g.browser_profiles();
    let (mut loaded, mut err) = (0, None);
    for (part, wv) in &profiles {
        let s = sync_profile(part, wv, &mut reg, fresh).await;
        loaded += s.loaded;
        if err.is_none() {
            err = s.error;
        }
    }
    if serde_json::to_string(&reg).unwrap_or_default() != before {
        write_registry(&reg);
    }
    (loaded, profiles.len(), err)
}

/// Gọi khi một guest browser-* vừa được tạo.
pub fn on_browser_guest(partition: String, wv: Webview) {
    #[cfg(windows)]
    tauri::async_runtime::spawn(async move {
        let _l = op_lock().lock().await;
        let mut reg = match read_registry() {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[devbox] extension: {e}");
                return;
            }
        };
        let before = serde_json::to_string(&reg).unwrap_or_default();
        sync_profile(&partition, &wv, &mut reg, false).await;
        if serde_json::to_string(&reg).unwrap_or_default() != before {
            write_registry(&reg);
        }
    });
    #[cfg(not(windows))]
    let _ = (partition, wv);
}

// ── API cho trang (window.browserExt) ────────────────────────────────────────

pub async fn list(g: &SharedGuests) -> Value {
    let _l = op_lock().lock().await;
    let reg = match read_registry() {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let profiles = g.browser_profiles();
    #[cfg(windows)]
    let live: Vec<Installed> = match profiles.first() {
        Some((_, wv)) => installed(wv).await.unwrap_or_default(),
        None => vec![],
    };
    #[cfg(not(windows))]
    let live: Vec<Installed> = vec![];
    let items: Vec<Value> = reg
        .iter()
        .map(|e| {
            let dir = Path::new(&e.path);
            let man = read_manifest(dir);
            let gone = !dir.exists();
            let l = live.iter().find(|x| !e.wv2_id.is_empty() && x.id == e.wv2_id && x.enabled);
            let id = l.map(|x| x.id.clone()).unwrap_or_default();
            let warnings: Vec<&str> = if gone {
                vec!["thư mục không còn trên đĩa — đã xoá hoặc đổi tên?"]
            } else if let Some(m) = &man {
                [
                    m.wants_tabs.then_some("dùng chrome.tabs — popup chỉ thấy TAB ĐANG XEM, không thấy các tab khác"),
                    (m.has_action && m.popup.is_empty()).then_some("có nút trên thanh công cụ nhưng không khai popup — bấm sẽ không ra gì"),
                    (!m.has_content_scripts && m.popup.is_empty()).then_some("không có content script lẫn popup — nhiều khả năng không làm gì"),
                ]
                .into_iter()
                .flatten()
                .collect()
            } else {
                vec!["không đọc được manifest.json"]
            };
            json!({
                "path": e.path,
                "name": man.as_ref().map(|m| m.name.clone()).filter(|s| !s.is_empty()).unwrap_or_else(|| if e.name.is_empty() { dir.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default() } else { e.name.clone() }),
                "version": man.as_ref().map(|m| m.version.clone()).unwrap_or_else(|| if e.version.is_empty() { "?".into() } else { e.version.clone() }),
                "enabled": e.enabled,
                "loaded": l.is_some(),
                "missing": gone,
                "id": id,
                "popupUrl": ext_url(&id, man.as_ref().map(|m| m.popup.as_str()).unwrap_or("")),
                "actionTitle": man.as_ref().map(|m| m.action_title.clone()).unwrap_or_default(),
                "matches": man.as_ref().map(|m| m.matches.clone()).unwrap_or_default(),
                "iconUrl": man.as_ref().map(|m| icon_data_uri(dir, &m.icon)).unwrap_or_default(),
                "warnings": warnings,
            })
        })
        .collect();
    json!({ "ok": true, "items": items, "dir": dir().to_string_lossy(), "sessions": profiles.len() })
}

pub async fn add_dir(g: &SharedGuests, path: String) -> Value {
    let p = path.trim().trim_matches('"').trim().to_string();
    if p.is_empty() {
        return json!({ "ok": false, "error": "thiếu đường dẫn" });
    }
    let abs = std::path::absolute(&p).unwrap_or_else(|_| PathBuf::from(&p));
    let abs_s = abs.to_string_lossy().into_owned();
    let Some(man) = read_manifest(&abs) else {
        return json!({ "ok": false, "error": "Thư mục không có manifest.json hợp lệ. Nếu đây là file .crx, hãy giải nén ra thư mục trước." });
    };
    let _l = op_lock().lock().await;
    let mut reg = match read_registry() {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    if reg.iter().any(|e| same_path(&e.path, &abs_s)) {
        return json!({ "ok": false, "error": "Extension này đã có trong danh sách." });
    }
    reg.push(Entry { path: abs_s.clone(), name: man.name.clone(), version: man.version.clone(), enabled: true, wv2_id: String::new(), extra: Default::default() });
    if !write_registry(&reg) {
        return json!({ "ok": false, "error": "không ghi được extensions.json" });
    }
    println!("[devbox] extension: thêm {} {} · {abs_s}", man.name, man.version);
    #[cfg(windows)]
    {
        let (_, sessions, err) = sync_all(g, false).await;
        return json!({ "ok": true, "warning": err, "needsRestart": sessions == 0 });
    }
    #[cfg(not(windows))]
    json!({ "ok": true, "needsRestart": true })
}

pub async fn toggle(g: &SharedGuests, path: String, on: bool) -> Value {
    let _l = op_lock().lock().await;
    let mut reg = match read_registry() {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let Some(e) = reg.iter_mut().find(|e| same_path(&e.path, &path)) else {
        return json!({ "ok": false, "error": "không có trong danh sách" });
    };
    e.enabled = on;
    if !write_registry(&reg) {
        return json!({ "ok": false, "error": "không ghi được extensions.json" });
    }
    #[cfg(windows)]
    {
        let (_, _, err) = sync_all(g, false).await;
        return json!({ "ok": true, "warning": if on { err } else { None } });
    }
    #[cfg(not(windows))]
    json!({ "ok": true })
}

pub async fn remove_dir(g: &SharedGuests, path: String) -> Value {
    let _l = op_lock().lock().await;
    let reg: Vec<Entry> = match read_registry() {
        Ok(r) => r.into_iter().filter(|e| !same_path(&e.path, &path)).collect(),
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    if !write_registry(&reg) {
        return json!({ "ok": false, "error": "không ghi được extensions.json" });
    }
    #[cfg(windows)]
    sync_all(g, false).await;
    json!({ "ok": true })
}

pub async fn reload(g: &SharedGuests) -> Value {
    let _l = op_lock().lock().await;
    if let Err(e) = read_registry() {
        return json!({ "ok": false, "error": e, "count": 0, "sessions": g.browser_profiles().len() });
    }
    #[cfg(windows)]
    {
        let (n, sessions, _) = sync_all(g, true).await;
        return json!({ "ok": true, "count": n, "sessions": sessions });
    }
    #[cfg(not(windows))]
    json!({ "ok": true, "count": 0, "sessions": g.browser_profiles().len() })
}

/// Cookie của một profile browser-* cho extension (thay `chrome.cookies.getAll`).
/// Bắt buộc nêu domain, không cho quét sạch cookie mọi site. Trả cả HttpOnly:
/// đó là lý do cầu này tồn tại.
pub async fn cookies(wv: &Webview, domain: &str, names: Option<Vec<String>>) -> Value {
    let dom = domain.trim().trim_start_matches('.').to_lowercase();
    if dom.is_empty() || !dom.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return json!({ "ok": false, "error": "domain khong hop le" });
    }
    let raw = match crate::guest_events::cdp(wv, "Network.getAllCookies", "{}").await {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let list: Vec<Value> = v["cookies"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| {
            let d = c["domain"].as_str().unwrap_or("").trim_start_matches('.').to_lowercase();
            d == dom || d.ends_with(&format!(".{dom}"))
        })
        .filter(|c| names.as_ref().map_or(true, |ns| ns.is_empty() || ns.iter().any(|n| c["name"].as_str() == Some(n.as_str()))))
        .map(|c| {
            let session = c["session"].as_bool().unwrap_or(false);
            let mut o = json!({
                "name": c["name"], "value": c["value"], "domain": c["domain"], "path": c["path"],
                "secure": c["secure"].as_bool().unwrap_or(false), "httpOnly": c["httpOnly"].as_bool().unwrap_or(false),
                "session": session,
            });
            if !session {
                o["expirationDate"] = c["expires"].clone();
            }
            o
        })
        .collect();
    json!({ "ok": true, "cookies": list })
}

// ── Popup extension ──────────────────────────────────────────────────────────

/// Script cài vào popup (`chrome-extension://<id>/popup.html` trong một guest
/// browser-*), thay `electron/ext-popup-preload.cjs`.
///
/// Popup chạy đúng origin extension nên `chrome.storage`/`chrome.runtime` là
/// hàng thật. Nhưng nó không phải popup thật của trình duyệt: `chrome.tabs` thật
/// sẽ coi chính popup là "tab đang xem". Vì vậy `chrome.tabs` LUÔN được thay bằng
/// tab giả lập mang URL của tab Browser đang xem (nhận qua hash `#__devbox=`).
/// `chrome.cookies` chỉ vá khi thiếu (extension không xin quyền cookies).
///
/// Cầu về Rust là binding CDP `__dvbxExt` (Runtime.addBinding); Rust trả lời
/// bằng `__dvbxExtReply(seq, value)`.
pub const POPUP_JS: &str = r#"
(function () {
  if (window.__dvbxPopup) return; window.__dvbxPopup = 1;
  var ctx = { activeUrl: '' };
  try {
    var m = /(?:^|[#&])__devbox=([^&]*)/.exec(location.hash || '');
    if (m) { var p = JSON.parse(decodeURIComponent(m[1])); if (p && typeof p.activeUrl === 'string') ctx.activeUrl = p.activeUrl; }
  } catch (e) {}
  var seq = 0, wait = {};
  window.__dvbxExtReply = function (n, v) { var f = wait[n]; delete wait[n]; if (f) f(v); };
  // Binding được Rust gắn lại lúc DOMContentLoaded (xem guest_events.rs): script
  // gọi cầu ngay khi popup mở thì chờ nó tối đa 3 giây.
  function ready() {
    return new Promise(function (res) {
      var t0 = Date.now();
      (function poll() { if (typeof window.__dvbxExt === 'function' || Date.now() - t0 > 3000) res(); else setTimeout(poll, 30); })();
    });
  }
  function call(kind, data) {
    return ready().then(function () {
      return new Promise(function (res) {
        var n = ++seq; wait[n] = res;
        try { window.__dvbxExt(JSON.stringify({ seq: n, kind: kind, data: data })); } catch (e) { delete wait[n]; res(null); }
        setTimeout(function () { if (wait[n]) { delete wait[n]; res(null); } }, 15000);
      });
    });
  }
  function fakeTab() {
    return { id: 1, index: 0, windowId: 1, active: true, highlighted: true, pinned: false, incognito: false,
      selected: true, discarded: false, autoDiscardable: true, groupId: -1, url: ctx.activeUrl,
      pendingUrl: ctx.activeUrl, title: '', favIconUrl: '', status: 'complete' };
  }
  function dual(v, cb) { if (typeof cb === 'function') { try { cb(v); } catch (e) { console.error(e); } } return Promise.resolve(v); }
  var noEv = { addListener: function () {}, removeListener: function () {}, hasListener: function () { return false; } };
  var c = window.chrome || (window.chrome = {});
  function put(k, v) {
    try { Object.defineProperty(c, k, { value: v, configurable: true, writable: true, enumerable: true }); } catch (e) { try { c[k] = v; } catch (e2) {} }
  }
  put('tabs', {
    query: function (_i, cb) { return dual([fakeTab()], cb); },
    get: function (_i, cb) { return dual(fakeTab(), cb); },
    getCurrent: function (cb) { return dual(fakeTab(), cb); },
    update: function (a, b, d) {
      var props = (typeof a === 'object' && a) ? a : b, cb = (typeof b === 'function') ? b : d;
      var url = props && typeof props.url === 'string' ? props.url : '';
      if (url) call('navigate', { url: url });
      return dual(fakeTab(), cb);
    },
    create: function (props, cb) {
      var url = props && typeof props.url === 'string' ? props.url : '';
      if (url) call('openTab', { url: url });
      return dual(fakeTab(), cb);
    },
    sendMessage: function (_i, _m, o, cb) { return dual(undefined, (typeof o === 'function') ? o : cb); },
    onUpdated: noEv, onActivated: noEv, onRemoved: noEv,
  });
  var hasCookies = false; try { hasCookies = !!(c.cookies && c.cookies.getAll); } catch (e) {}
  if (!hasCookies) {
    var getAll = function (d, cb) {
      var p = call('cookies', { domain: (d && d.domain) || '', names: (d && d.name) ? [d.name] : null })
        .then(function (r) { return r && r.ok ? r.cookies : []; });
      if (typeof cb === 'function') p.then(function (v) { try { cb(v); } catch (e) { console.error(e); } });
      return p;
    };
    put('cookies', {
      getAll: getAll,
      get: function (d, cb) {
        var p = getAll(d).then(function (l) { return l[0] || null; });
        if (typeof cb === 'function') p.then(function (v) { try { cb(v); } catch (e) { console.error(e); } });
        return p;
      },
      set: function () { return Promise.resolve(null); },
      remove: function () { return Promise.resolve(null); },
      onChanged: noEv,
    });
  }
})();
"#;

/// Chỉ cho popup đẩy http(s) ra tab Browser: popup là code bên thứ ba.
pub fn http_only(url: &str) -> bool {
    url::Url::parse(url).map(|u| u.scheme() == "http" || u.scheme() == "https").unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_fields() {
        let d = std::env::temp_dir().join(format!("dvbx-ext-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(
            d.join("manifest.json"),
            "\u{feff}{\"name\":\"T\",\"version\":\"1.2\",\"permissions\":[\"tabs\",\"storage\"],\"action\":{\"default_popup\":\"/popup.html\",\"default_icon\":{\"16\":\"i16.png\",\"48\":\"i48.png\"}},\"content_scripts\":[{\"matches\":[\"https://*.x.vn/*\"],\"js\":[\"c.js\"]}]}",
        )
        .unwrap();
        let m = read_manifest(&d).unwrap();
        assert_eq!((m.name.as_str(), m.version.as_str()), ("T", "1.2"));
        assert!(m.wants_tabs && m.has_action && m.has_content_scripts);
        assert_eq!(m.icon, "i48.png");
        assert_eq!(m.matches, vec!["https://*.x.vn/*"]);
        assert_eq!(ext_url("abc", &m.popup), "chrome-extension://abc/popup.html");
        assert_eq!(icon_data_uri(&d, "../../etc/passwd"), "");
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn match_by_id_then_name() {
        let mut e: Entry = serde_json::from_str(r#"{"path":"D:/x","name":"OTool"}"#).unwrap();
        let x = Installed { id: "abc".into(), name: "OTool".into(), enabled: true };
        assert!(matches(&e, &x)); // danh sách chép từ v1 chưa có id → theo tên
        e.wv2_id = "zzz".into();
        assert!(!matches(&e, &x)); // đã có id thì chỉ theo id
        e.wv2_id = "abc".into();
        assert!(matches(&e, &x));
    }

    #[test]
    fn registry_keeps_unknown_fields() {
        let e: Vec<Entry> = serde_json::from_str(r#"[{"path":"D:\\x","name":"A","version":"1","enabled":false,"note":"giữ"}]"#).unwrap();
        assert!(!e[0].enabled && e[0].wv2_id.is_empty());
        let out = serde_json::to_string(&e).unwrap();
        assert!(out.contains("\"note\":\"giữ\"") && !out.contains("wv2Id"));
        assert!(same_path("D:\\X\\", "d:/x"));
        assert!(http_only("https://a.vn/x") && !http_only("file:///c:/x") && !http_only("chrome-extension://a/b"));
    }
}
