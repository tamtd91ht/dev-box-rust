//! Tab Remote: bật client điều khiển từ xa có sẵn trên máy.

use super::*;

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
    // Không cho bắt đầu bằng `-`/`/`: AnyDesk/TeamViewer/VNC nhận địa chỉ là tham số vị trí, `-x` sẽ thành cờ.
    if addr.len() > 128 || addr.starts_with(['-', '/']) || !addr.chars().all(|c| c.is_ascii_alphanumeric() || "._-:@ ".contains(c)) {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_rejects_unknown_kind() {
        assert!(remote_command("cmd", "x").is_err());
        assert_eq!(remote_command("rdp", "10.0.0.1").unwrap().1, vec!["/v:10.0.0.1".to_string()]);
    }
}
