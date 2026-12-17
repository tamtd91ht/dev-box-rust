//! "Open with → VHS DevBox 2" cho bản chạy thẳng từ repo.
//!
//! Bản cài đăng ký mục này bằng `windows/installer-hooks.nsh`. Bản chạy từ `target\release` không
//! qua bộ cài, nên tự ghi cùng các khoá đó lúc mở app: khai ProgID trỏ về exe đang chạy rồi thêm
//! nó vào `OpenWithProgids` của từng đuôi file. Tất cả ở HKCU (không cần admin) và KHÔNG giành
//! làm ứng dụng mặc định của đuôi nào. ProgID riêng của v2 để không đè mục "Open with" của v1.

use std::path::Path;

use windows::core::{Result, PCWSTR};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
    REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
};
use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

/// Giữ khớp với `DVBX_PROGID` trong `installer-hooks.nsh`.
pub const PROGID: &str = "VhsDevBox2.Document";
/// Giữ khớp với `DVBX_EXTS` trong `installer-hooks.nsh`.
pub const EXTS: &[&str] = &["xlsx", "xlsm", "csv", "docx", "doc", "pptx", "md", "markdown", "json", "xml", "html", "htm"];

fn classes(sub: &str) -> String {
    format!(r"Software\Classes\{sub}")
}

/// Lệnh mở file trỏ về `exe`.
pub fn command_for(exe: &Path) -> String {
    format!("\"{}\" \"%1\"", exe.display())
}

/// Ghi (hoặc sửa lại) đăng ký. Đã đúng exe này thì không ghi gì, khỏi làm Explorer nạp lại.
pub fn register(exe: &Path, app_name: &str) -> Result<()> {
    let cmd = command_for(exe);
    let prog = classes(PROGID);
    let cmd_key = format!(r"{prog}\shell\open\command");
    let ext_key = |e: &str| classes(&format!(r".{e}\OpenWithProgids"));
    if get(&cmd_key, "").as_deref() == Some(cmd.as_str()) && EXTS.iter().all(|e| get(&ext_key(e), PROGID).is_some()) {
        return Ok(());
    }
    set(&prog, "", "Tài liệu VHS DevBox")?;
    set(&prog, "FriendlyTypeName", app_name)?;
    set(&format!(r"{prog}\DefaultIcon"), "", &format!("{},0", exe.display()))?;
    set(&cmd_key, "", &cmd)?;
    for e in EXTS {
        set(&ext_key(e), PROGID, "")?;
    }
    // Báo Explorer làm mới danh sách liên kết file.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    Ok(())
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Giá trị chuỗi trong HKCU, `None` nếu không có.
fn get(key: &str, name: &str) -> Option<String> {
    let (k, n) = (wide(key), wide(name));
    let mut buf = vec![0u16; 2048];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(k.as_ptr()),
            PCWSTR(n.as_ptr()),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut len),
        )
    };
    if r.is_err() {
        return None;
    }
    let chars = (len as usize / 2).saturating_sub(1).min(buf.len());
    Some(String::from_utf16_lossy(&buf[..chars]))
}

/// Ghi giá trị chuỗi vào HKCU, tạo khoá nếu chưa có.
fn set(key: &str, name: &str, value: &str) -> Result<()> {
    let (k, n, v) = (wide(key), wide(name), wide(value));
    let mut h = HKEY::default();
    unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(k.as_ptr()),
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &mut h,
            None,
        )
        .ok()?;
        let bytes = std::slice::from_raw_parts(v.as_ptr().cast::<u8>(), v.len() * 2);
        let r = RegSetValueExW(h, PCWSTR(n.as_ptr()), None, REG_SZ, Some(bytes)).ok();
        let _ = RegCloseKey(h);
        r
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_quotes_exe_and_arg() {
        assert_eq!(command_for(Path::new(r"E:\a b\vhs-devbox.exe")), r#""E:\a b\vhs-devbox.exe" "%1""#);
    }

    #[test]
    fn exts_match_installer_hooks() {
        let nsh = include_str!("../windows/installer-hooks.nsh");
        for e in EXTS {
            assert!(nsh.contains(&format!("${{MACRO}} \"{e}\"")), "{e} thiếu trong installer-hooks.nsh");
        }
        assert!(nsh.contains(&format!("!define DVBX_PROGID \"{PROGID}\"")));
    }
}
