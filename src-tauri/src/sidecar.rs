//! Next sidecar: server giao diện + các /api chưa port sang Rust.
//!
//! Chạy bằng Node hệ thống (`node`, hoặc `DEVBOX_NODE`) chứ không phải
//! Electron-làm-Node như bản cũ. Mặc định chế độ prod (`next start`), vì `next dev`
//! giữ cả bộ biên dịch webpack trong RAM (thường 1–2 GB).
//!
//! Trước khi start, bản chạy từ repo tự làm cho code mới nhất chạy được: build lại exe
//! Rust, `npm install`, `next build` khi cần. Quy tắc "khi nào cần" chỉ nằm ở
//! `autobuild.rs`; file này chỉ chạy các bước theo thứ tự.
//!
//! Tiến trình con nằm chung Job Object với app (xem `job::adopt_children`), nên
//! app chết kiểu gì thì Node cũng chết theo, không để lại tiến trình mồ côi giữ cổng.

use std::collections::VecDeque;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use tauri::AppHandle;

use crate::autobuild;
use crate::config::{AppConfig, NextMode};

const LOG_CAP: usize = 300;

#[derive(Clone, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Starting,
    Building,
    Ready,
    Failed,
}

#[derive(Serialize, Clone)]
pub struct Status {
    pub phase: Phase,
    pub message: String,
    pub log: Vec<String>,
}

#[derive(Default)]
struct Inner {
    phase: Option<Phase>,
    message: String,
    log: VecDeque<String>,
}

#[derive(Clone, Default)]
pub struct Sidecar {
    inner: Arc<Mutex<Inner>>,
}

impl Sidecar {
    pub fn status(&self) -> Status {
        let g = self.inner.lock().unwrap();
        Status {
            phase: g.phase.clone().unwrap_or(Phase::Starting),
            message: g.message.clone(),
            log: g.log.iter().rev().take(40).rev().cloned().collect(),
        }
    }

    pub fn is_ready(&self) -> bool {
        self.inner.lock().unwrap().phase == Some(Phase::Ready)
    }

    /// Toàn bộ log đang giữ (cho /__devbox/logs).
    pub fn logs(&self) -> Vec<String> {
        self.inner.lock().unwrap().log.iter().cloned().collect()
    }

    pub(crate) fn set(&self, phase: Phase, message: impl Into<String>) {
        let mut g = self.inner.lock().unwrap();
        g.phase = Some(phase);
        g.message = message.into();
    }

    pub(crate) fn push_log(&self, line: String) {
        let mut g = self.inner.lock().unwrap();
        if g.log.len() >= LOG_CAP {
            g.log.pop_front();
        }
        g.log.push_back(line);
    }

    /// Khởi động Next ở nền; trả về ngay. Trạng thái đọc qua `status()`.
    pub fn spawn(&self, cfg: &AppConfig, app: AppHandle) {
        let me = self.clone();
        let web = cfg.web_dir.clone();
        let port = cfg.next_port;
        let mode = cfg.next_mode;
        tauri::async_runtime::spawn(async move {
            // 1. Lõi Rust mới → build lại rồi mở exe mới; Next chưa chạy nên không tốn gì thêm.
            autobuild::cleanup_old_exe();
            if let Some(job) = autobuild::rust_job() {
                if let autobuild::RustOutcome::Relaunched = autobuild::rebuild_rust(&me, &app, job).await {
                    return;
                }
            }
            if let Err(e) = me.run(web, port, mode).await {
                me.push_log(format!("[devbox] {e}"));
                me.set(Phase::Failed, format!("Không chạy được server giao diện: {e}"));
            }
        });
    }

    async fn run(&self, web: std::path::PathBuf, port: u16, mode: NextMode) -> Result<(), String> {
        let repo = autobuild::repo_mode();
        // 2. Thư viện web đổi (package.json / lock) → npm install.
        if repo && autobuild::deps_stale(&web) {
            autobuild::install_deps(self, &web).await?;
        }
        let next_bin = web.join("node_modules").join("next").join("dist").join("bin").join("next");
        if !next_bin.is_file() {
            return Err(format!(
                "chưa cài dependency — chạy `npm install` trong {}",
                web.display()
            ));
        }

        // 3. Code giao diện mới hơn bản build → next build. Bản cài không bao giờ build
        //    (chỉ có node_modules production): thiếu .next là bộ cài hỏng.
        let first = !web.join(".next").join("BUILD_ID").is_file();
        if mode == NextMode::Prod && first && !repo {
            return Err("bản cài thiếu web/.next — cài lại bộ cài".into());
        }
        if mode == NextMode::Prod && (first || (repo && autobuild::web_stale(&web))) {
            self.set(
                Phase::Building,
                if first { "Lần đầu chạy: đang build giao diện (vài phút)…" } else { "Có code giao diện mới: đang build lại (vài phút)…" },
            );
            let code = self.run_node(&web, &[&next_bin.to_string_lossy(), "build"]).await?;
            if code != Some(0) {
                return Err(format!("next build thất bại (mã {code:?}) — xem log"));
            }
        }

        self.set(Phase::Starting, "Đang mở server giao diện…");
        let sub = if mode == NextMode::Prod { "start" } else { "dev" };
        let port_s = port.to_string();
        let mut args = vec![next_bin.to_string_lossy().to_string(), sub.into(), "-p".into(), port_s, "-H".into(), "127.0.0.1".into()];
        if mode == NextMode::Turbo {
            args.push("--turbopack".into());
        }
        let args_ref: Vec<&str> = args.iter().map(String::as_str).collect();

        // Không chờ tiến trình xong — nó chạy suốt đời app. Chờ cổng trả lời.
        let me = self.clone();
        let web2 = web.clone();
        let owned: Vec<String> = args_ref.iter().map(|s| s.to_string()).collect();
        tauri::async_runtime::spawn(async move {
            let refs: Vec<&str> = owned.iter().map(String::as_str).collect();
            match me.run_node(&web2, &refs).await {
                Ok(code) => {
                    me.push_log(format!("[devbox] next đã thoát (mã {code:?})"));
                    me.set(Phase::Failed, "Server giao diện đã dừng — mở lại app.");
                }
                Err(e) => me.set(Phase::Failed, e),
            }
        });

        for _ in 0..600 {
            if probe(port).await {
                self.set(Phase::Ready, "Sẵn sàng");
                return Ok(());
            }
            if self.inner.lock().unwrap().phase == Some(Phase::Failed) {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        Err("server giao diện không trả lời sau 3 phút".into())
    }

    /// Chạy `node <args>` trong `web/`, đẩy stdout/stderr vào log. Trả về mã thoát.
    async fn run_node(&self, web: &std::path::Path, args: &[&str]) -> Result<Option<i32>, String> {
        let node = node_path(web);
        self.run_cmd(std::path::Path::new(&node), args, web, "next").await
    }

    /// Chạy một chương trình (không qua shell, không cửa sổ console), đẩy stdout/stderr
    /// vào log với nhãn `tag`. Trả về mã thoát.
    pub(crate) async fn run_cmd(&self, program: &std::path::Path, args: &[&str], cwd: &std::path::Path, tag: &'static str) -> Result<Option<i32>, String> {
        let node = program.display().to_string();
        let mut cmd = Command::new(program);
        cmd.args(args)
            .current_dir(cwd)
            .env("NEXT_TELEMETRY_DISABLED", "1")
            .env("CARGO_TERM_COLOR", "never")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn().map_err(|e| format!("không chạy được `{node}`: {e} (cài Node hoặc đặt DEVBOX_NODE)"))?;

        for (stream, tag) in [
            (child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), tag),
            (child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), tag),
        ] {
            if let Some(s) = stream {
                let me = self.clone();
                tauri::async_runtime::spawn(async move {
                    let mut lines = BufReader::new(s).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        println!("[{tag}] {line}");
                        me.push_log(line);
                    }
                });
            }
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        Ok(status.code())
    }
}

/// Node dùng cho sidecar: `DEVBOX_NODE` → `node/node.exe` cạnh `web/` (bản cài
/// bằng installer mang Node theo) → `node` trên PATH.
pub(crate) fn node_path(web: &std::path::Path) -> String {
    if let Ok(p) = std::env::var("DEVBOX_NODE") {
        if !p.trim().is_empty() {
            return p;
        }
    }
    if let Some(root) = web.parent() {
        let bundled = root.join("node").join(if cfg!(windows) { "node.exe" } else { "node" });
        if bundled.is_file() {
            return bundled.to_string_lossy().into_owned();
        }
    }
    "node".into()
}

async fn probe(port: u16) -> bool {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let Ok(Ok(mut s)) = tokio::time::timeout(Duration::from_millis(500), tokio::net::TcpStream::connect(("127.0.0.1", port))).await else {
        return false;
    };
    let req = b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
    if s.write_all(req).await.is_err() {
        return false;
    }
    let mut buf = [0u8; 16];
    matches!(tokio::time::timeout(Duration::from_secs(60), s.read(&mut buf)).await, Ok(Ok(n)) if n > 0)
}
