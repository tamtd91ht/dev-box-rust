//! Cài đặt tải file (nút ⚙ trên thanh tiêu đề) và lưu thẳng file tải về.

use super::*;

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
    fn unique_names() {
        let d = std::env::temp_dir().join(format!("dvbx-uniq-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("a.pdf"), b"").unwrap();
        assert_eq!(unique_path(&d, "a.pdf"), d.join("a (1).pdf"));
        assert_eq!(unique_path(&d, "b.pdf"), d.join("b.pdf"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
