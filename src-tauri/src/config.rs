//! Đường dẫn + biến môi trường dùng chung cho cả vỏ desktop.
//!
//! Gốc dự án (thư mục chứa `web/package.json`) được tìm theo thứ tự:
//!   1. biến `DEVBOX_ROOT`
//!   2. đi ngược từ thư mục của file .exe lên trên
//!   3. đi ngược từ thư mục hiện tại
//! nhờ vậy chạy `cargo run` trong `src-tauri/` hay bấm thẳng file .exe đã build
//! đều tìm đúng `web/`.

use std::path::{Path, PathBuf};

pub struct AppConfig {
    /// Thư mục `web/` (Next app: UI + các /api chưa port sang Rust).
    pub web_dir: PathBuf,
    /// Cổng gateway Rust — origin cố định của cửa sổ app. Đừng đổi tùy tiện:
    /// localStorage/IndexedDB của WebView gắn theo origin (gồm cả cổng), đổi cổng
    /// là UI mất hết trạng thái đã lưu ở trình duyệt.
    pub gateway_port: u16,
    /// Cổng nội bộ của Next sidecar (chỉ gateway gọi tới).
    pub next_port: u16,
    /// `prod` (next start, mặc định), `dev` (next dev, hot reload, tốn RAM hơn nhiều)
    /// hoặc `turbo` (next dev --turbopack).
    pub next_mode: NextMode,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum NextMode {
    Prod,
    Dev,
    Turbo,
}

pub fn parse_mode(s: &str) -> Option<NextMode> {
    match s.trim().to_lowercase().as_str() {
        "prod" => Some(NextMode::Prod),
        "dev" => Some(NextMode::Dev),
        "turbo" => Some(NextMode::Turbo),
        _ => None,
    }
}

/// Thư mục dữ liệu riêng của app (= `app_local_data_dir` của Tauri):
/// `%LOCALAPPDATA%\com.vihat.vhs-devbox`.
pub fn data_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("com.vihat.vhs-devbox")
}

fn mode_file() -> PathBuf {
    data_dir().join("server-mode.json")
}

/// Chế độ ép bằng biến môi trường `DEVBOX_NEXT_MODE` (thắng chế độ đã lưu).
pub fn env_mode() -> Option<NextMode> {
    std::env::var("DEVBOX_NEXT_MODE").ok().and_then(|v| parse_mode(&v))
}

/// Chế độ người dùng chọn ở nút footer (lưu cho lần mở sau).
pub fn saved_mode() -> Option<NextMode> {
    let s = std::fs::read_to_string(mode_file()).ok()?;
    let v: serde_json::Value = serde_json::from_str(&s).ok()?;
    parse_mode(v["mode"].as_str()?)
}

pub fn save_mode(m: NextMode) -> Result<(), String> {
    let name = match m {
        NextMode::Prod => "prod",
        NextMode::Dev => "dev",
        NextMode::Turbo => "turbo",
    };
    std::fs::create_dir_all(data_dir()).map_err(|e| e.to_string())?;
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    std::fs::write(mode_file(), serde_json::json!({ "mode": name, "at": at as u64 }).to_string()).map_err(|e| e.to_string())
}

impl AppConfig {
    pub fn load() -> Self {
        let root = find_root().unwrap_or_else(|| {
            eprintln!("[devbox] không tìm thấy web/package.json — đặt DEVBOX_ROOT trỏ tới thư mục vhs-dev-box-v2");
            std::env::current_dir().unwrap_or_default()
        });
        let web_dir = root.join("web");

        // Bản cài: .env.local và configs/ ở thư mục dữ liệu người dùng, để gỡ / cài đè
        // không mất. Biến set ở đây (dotenvy cũng vậy) được Next sidecar kế thừa.
        if is_installed() {
            let data = data_dir();
            let _ = dotenvy::from_path(data.join(".env.local"));
            if std::env::var("DEVBOX_CONFIG_DIR").map(|v| v.trim().is_empty()).unwrap_or(true) {
                let cfg = data.join("configs");
                seed_shared_configs(&web_dir.join("configs"), &cfg);
                std::env::set_var("DEVBOX_CONFIG_DIR", &cfg);
            }
            std::env::set_var("DEVBOX_INSTALLED", "1");
        }

        // Rust đọc chung .env.local/.env với Next để hai bên thấy cùng cờ
        // (REDIS_TOOL_ENABLED…). Biến đã có trong môi trường được ưu tiên.
        let _ = dotenvy::from_path(web_dir.join(".env.local"));
        let _ = dotenvy::from_path(web_dir.join(".env"));

        let gateway_port = env_u16("DEVBOX_PORT", 3210);
        let next_port = env_u16("DEVBOX_NEXT_PORT", 3211);
        let next_mode = env_mode().or_else(saved_mode).unwrap_or(NextMode::Prod);
        Self { web_dir, gateway_port, next_port, next_mode }
    }

    /// `web/configs` — cùng chỗ Next lưu registry (lib/configDir.ts), có hỗ trợ DEVBOX_CONFIG_DIR.
    pub fn config_dir(&self) -> PathBuf {
        match std::env::var("DEVBOX_CONFIG_DIR") {
            Ok(p) if !p.trim().is_empty() => resolve(&self.web_dir, &p),
            _ => self.web_dir.join("configs"),
        }
    }
}

/// Chạy từ bản cài NSIS (bộ cài luôn đặt uninstall.exe cạnh exe của app).
pub fn is_installed() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join("uninstall.exe").is_file()))
        .unwrap_or(false)
}

/// Chép `*.shared.json` đi kèm bản cài sang thư mục configs của người dùng nếu ở đó chưa có
/// (không ghi đè: người dùng có thể đã sửa).
fn seed_shared_configs(from: &Path, to: &Path) {
    let _ = std::fs::create_dir_all(to);
    let Ok(rd) = std::fs::read_dir(from) else { return };
    for e in rd.flatten() {
        let name = e.file_name();
        if !name.to_string_lossy().ends_with(".shared.json") { continue; }
        let dst = to.join(&name);
        if !dst.exists() {
            let _ = std::fs::copy(e.path(), dst);
        }
    }
}

/// Đường dẫn tương đối trong env được hiểu theo `web/` (giống process.cwd() của Next).
pub fn resolve(base: &Path, p: &str) -> PathBuf {
    let pb = PathBuf::from(p);
    if pb.is_absolute() { pb } else { base.join(pb) }
}

pub fn env_flag(name: &str) -> bool {
    matches!(
        std::env::var(name).unwrap_or_default().trim().to_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn env_u16(name: &str, default: u16) -> u16 {
    std::env::var(name).ok().and_then(|v| v.trim().parse().ok()).unwrap_or(default)
}

fn find_root() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("DEVBOX_ROOT") {
        let pb = PathBuf::from(p);
        if pb.join("web").join("package.json").is_file() {
            return Some(pb);
        }
    }
    let starts = [
        std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)),
        std::env::current_dir().ok(),
    ];
    for start in starts.into_iter().flatten() {
        let mut cur: Option<&Path> = Some(&start);
        while let Some(dir) = cur {
            // `target/<profile>/web` là bản sao do build bộ cài để lại (resources), không phải repo:
            // chạy exe trong target thì phải lấy `web/` của repo để sửa code xong mở lại là nhận.
            let in_target = dir.parent().and_then(|p| p.file_name()).map(|n| n == "target").unwrap_or(false);
            if !in_target && dir.join("web").join("package.json").is_file() {
                return Some(dir.to_path_buf());
            }
            cur = dir.parent();
        }
    }
    None
}
