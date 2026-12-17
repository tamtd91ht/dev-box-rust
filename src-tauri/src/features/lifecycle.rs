//! Vòng đời app: khởi động lại, Nạp lại sạch, chế độ server, mở file từ Explorer.

use super::*;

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
    // Không dùng current_exe: tiến trình này có thể đang chạy từ `vhs-devbox.exe.old`
    // (exe đã được đổi tên để build lại) — bản mới phải là exe ở tên thật.
    let exe = crate::autobuild::canonical_exe().ok_or("không biết đường dẫn exe")?;
    relaunch_exe(app, &exe)
}

/// Mở `exe` (chờ tiến trình này thoát hẳn) rồi thoát.
pub fn relaunch_exe(app: &AppHandle, exe: &Path) -> R<()> {
    // Bản mới chờ bản này thoát hẳn rồi mới khởi động (khoá single-instance, cổng gateway).
    let mut args: Vec<String> = std::env::args().skip(1).filter(|a| !a.starts_with(WAIT_FLAG)).collect();
    args.push(format!("{WAIT_FLAG}{}", std::process::id()));
    spawn_detached(exe, &args).map_err(|e| format!("không mở được bản mới: {e}"))?;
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
    "xlsx", "xlsm", "csv", "docx", "doc", "pptx", "md", "markdown", "mdown", "mkd", "mdx", "json", "xml", "svg", "html", "htm",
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
