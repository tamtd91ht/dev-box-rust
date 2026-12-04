//! Các API desktop không gắn với guest: mở link ngoài, niêm phong mật khẩu.
//!
//! NIÊM PHONG MẬT KHẨU — tương thích `safeStorage` của Electron trên Windows
//! (os_crypt của Chromium): `"v10" + nonce(12) + AES-256-GCM(plain) + tag(16)`,
//! khoá AES được bọc bằng DPAPI của user Windows. Lần đầu chạy, khoá được NHẬP từ
//! `Local State` của bản v1 (`../vhs-dev-box/data/browser/Local State`) nên mật
//! khẩu v1 đã lưu (configs/passwords.json, remote-hosts.json — đã chép sang v2)
//! vẫn mở được. Không có v1 thì sinh khoá mới.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{AeadCore, Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;

static KEY: OnceLock<Result<[u8; 32], String>> = OnceLock::new();

pub fn open_external(url: &str) {
    #[cfg(windows)]
    unsafe {
        use windows::core::HSTRING;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from(url), None, None, SW_SHOWNORMAL);
    }
}

/// Hộp thoại chọn thư mục (IFileOpenDialog + FOS_PICKFOLDERS). KHÔNG gắn cửa sổ
/// cha: webview con giữ input, hộp thoại modal gắn vào cửa sổ sẽ kẹt phía sau
/// (cùng lý do như v1). Chạy trên luồng riêng có COM STA, chặn đến khi đóng.
/// `Ok(None)` = người dùng bấm Cancel.
pub fn pick_folder(title: &str, start: Option<&Path>) -> Result<Option<String>, String> {
    #[cfg(windows)]
    unsafe {
        use windows::core::HSTRING;
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
        use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let r = (|| -> windows::core::Result<Option<String>> {
            let d: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            d.SetOptions(d.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
            d.SetTitle(&HSTRING::from(title))?;
            if let Some(p) = start.filter(|p| p.exists()) {
                if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(p.as_os_str()), None) {
                    let _ = d.SetFolder(&item);
                }
            }
            if d.Show(None).is_err() {
                return Ok(None); // Cancel trả về HRESULT lỗi ERROR_CANCELLED
            }
            let pw = d.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let s = pw.to_string().unwrap_or_default();
            CoTaskMemFree(Some(pw.0 as *const _));
            Ok(Some(s))
        })();
        CoUninitialize();
        r.map_err(|e| e.message().to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (title, start);
        Err("chỉ hỗ trợ Windows".into())
    }
}

#[cfg(windows)]
fn dpapi(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    unsafe {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB::default();
        let r = if protect {
            CryptProtectData(&input, None, None, None, None, 0, &mut out)
        } else {
            CryptUnprotectData(&input, None, None, None, None, 0, &mut out)
        };
        r.map_err(|e| format!("DPAPI: {}", e.message()))?;
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(out.pbData as *mut _)));
        Ok(v)
    }
}

#[cfg(not(windows))]
fn dpapi(_: &[u8], _: bool) -> Result<Vec<u8>, String> {
    Err("unavailable".into())
}

/// Khoá từ `Local State` của Chromium/Electron: base64("DPAPI" + blob).
fn key_from_local_state(path: &Path) -> Option<[u8; 32]> {
    let raw = std::fs::read_to_string(path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let enc = B64.decode(v["os_crypt"]["encrypted_key"].as_str()?).ok()?;
    let blob = enc.strip_prefix(b"DPAPI")?;
    dpapi(blob, false).ok()?.try_into().ok()
}

fn load_key(key_file: &Path, v1_local_state: &Path) -> Result<[u8; 32], String> {
    if let Ok(blob) = std::fs::read(key_file) {
        return dpapi(&blob, false)?.try_into().map_err(|_| "khoá hỏng".to_string());
    }
    let key = match key_from_local_state(v1_local_state) {
        Some(k) => {
            println!("[devbox] đã nhập khoá niêm phong mật khẩu từ bản v1");
            k
        }
        None => {
            let k = Aes256Gcm::generate_key(&mut OsRng);
            k.into()
        }
    };
    if let Some(dir) = key_file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    std::fs::write(key_file, dpapi(&key, true)?).map_err(|e| e.to_string())?;
    Ok(key)
}

/// Gọi một lần lúc khởi động (biết đường dẫn app data + v1).
pub fn init_secrets(app_data: PathBuf, web_dir: &Path) {
    let v1 = std::env::var("DEVBOX_V1_LOCAL_STATE").map(PathBuf::from).unwrap_or_else(|_| {
        web_dir
            .parent()
            .and_then(Path::parent)
            .map(|p| p.join("vhs-dev-box").join("data").join("browser").join("Local State"))
            .unwrap_or_default()
    });
    let _ = KEY.set(load_key(&app_data.join("os_crypt_key"), &v1));
}

fn key() -> Result<&'static [u8; 32], String> {
    match KEY.get() {
        Some(Ok(k)) => Ok(k),
        Some(Err(e)) => Err(e.clone()),
        None => Err("unavailable".into()),
    }
}

pub fn encrypt(plain: &str) -> Result<String, String> {
    let cipher = Aes256Gcm::new(key()?.into());
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let ct = cipher.encrypt(&nonce, plain.as_bytes()).map_err(|_| "encrypt failed".to_string())?;
    let mut out = b"v10".to_vec();
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    Ok(B64.encode(out))
}

pub fn decrypt(b64: &str) -> Result<String, String> {
    let raw = B64.decode(b64.trim()).map_err(|_| "bad base64".to_string())?;
    let body = raw.strip_prefix(b"v10").ok_or("không phải định dạng v10")?;
    if body.len() < 12 + 16 {
        return Err("dữ liệu quá ngắn".into());
    }
    let (nonce, ct) = body.split_at(12);
    let cipher = Aes256Gcm::new(key()?.into());
    let pt = cipher
        .decrypt(Nonce::from_slice(nonce), ct)
        .map_err(|_| "không giải mã được (khoá khác máy/user?)".to_string())?;
    String::from_utf8(pt).map_err(|_| "không phải UTF-8".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_v10() {
        let _ = KEY.set(Ok([7u8; 32]));
        let c = encrypt("mật khẩu").unwrap();
        assert!(B64.decode(&c).unwrap().starts_with(b"v10"));
        assert_eq!(decrypt(&c).unwrap(), "mật khẩu");
        assert!(decrypt("dGVzdA==").is_err());
    }
}
