//! Chạy thẳng từ repo: shortcut "VHS DevBox 2", AppUserModelID, "Open with".

use super::*;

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
