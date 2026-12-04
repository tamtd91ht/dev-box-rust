// Ẩn cửa sổ console ở bản release (bản debug giữ console để xem log).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod commands;
mod config;
mod desktop;
mod extensions;
mod gateway;
mod guest_events;
mod guests;
mod job;
mod keys;
mod memory;
mod proxy;
mod redis;
mod sidecar;

use std::sync::Arc;

use serde_json::json;
use tauri::webview::NewWindowResponse;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// `<webview>` giả lập + `window.workspace` (xem shim/webview.js).
const SHIM_JS: &str = include_str!("../shim/webview.js");

fn main() {
    job::adopt_children();
    let cfg = config::AppConfig::load();
    println!(
        "[devbox] web={} gateway=:{} next=:{} mode={:?}",
        cfg.web_dir.display(),
        cfg.gateway_port,
        cfg.next_port,
        cfg.next_mode
    );

    let side = sidecar::Sidecar::default();
    let router = gateway::build(&cfg, side.clone());
    let gateway_url = format!("http://127.0.0.1:{}/", cfg.gateway_port);
    let guests: guests::SharedGuests = Arc::new(guests::Guests::default());

    tauri::Builder::default()
        .manage(bridge::Bridge::new(router.clone()))
        .manage(guests.clone())
        .invoke_handler(tauri::generate_handler![
            bridge::api_fetch,
            commands::wv_create,
            commands::wv_destroy,
            commands::wv_bounds,
            commands::wv_cdp,
            commands::wv_cmd,
            commands::ws_clear_session,
            commands::ws_send_key,
            commands::ws_cookies,
            commands::ws_open_external,
            commands::ws_encrypt,
            commands::ws_decrypt,
            commands::ws_focus_host,
            commands::ext_list,
            commands::ext_pick_dir,
            commands::ext_add,
            commands::ext_toggle,
            commands::ext_remove,
            commands::ext_reload,
            commands::ext_open_dir,
            commands::ext_cookies,
        ])
        .setup(move |app| {
            // Gateway phải bind được TRƯỚC khi mở cửa sổ; cổng bận (bản khác đang
            // chạy) thì báo rõ thay vì mở một cửa sổ trắng.
            let port = cfg.gateway_port;
            let listener = tauri::async_runtime::block_on(tokio::net::TcpListener::bind(("127.0.0.1", port)))
                .map_err(|e| format!("cổng {port} đang bận ({e}) — có thể VHS DevBox đã mở rồi"))?;
            tauri::async_runtime::spawn(async move {
                if let Err(e) = axum::serve(listener, router).await {
                    eprintln!("[devbox] gateway dừng: {e}");
                }
            });

            side.spawn(&cfg);
            let app_data = app.path().app_local_data_dir().unwrap_or_default();
            desktop::init_secrets(app_data.clone(), &cfg.web_dir);
            extensions::init(&app_data, &cfg.web_dir);
            guests::spawn_sweeper(guests.clone());

            let handle = app.handle().clone();
            let init = format!("{}\n{}", bridge::INIT_SCRIPT, SHIM_JS);
            // Mở lại app ngay sau khi tắt: browser process WebView2 của lần trước có
            // thể còn giữ thư mục dữ liệu vài giây (0x800700AA "resource in use") →
            // thử lại thay vì chết ngay ở màn hình khởi động.
            let mut attempt = 0;
            let win = loop {
            let handle = handle.clone();
            let r = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(gateway_url.parse().unwrap()))
                .title("VHS DevBox")
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .maximized(true)
                .initialization_script(&init)
                // Phải khớp với guest (cùng thư mục dữ liệu WebView2 ⇒ cùng tuỳ chọn môi trường).
                .browser_extensions_enabled(true)
                // window.open() từ chính UI DevBox → mở TRONG app (tab Links/Browser),
                // như v1; không bật cửa sổ WebView2 rời.
                .on_new_window(move |url, _| {
                    let u = url.to_string();
                    if u.starts_with("http://") || u.starts_with("https://") {
                        guests::emit_channel(&handle, "workspace:openInApp", json!(u));
                    } else {
                        desktop::open_external(&u);
                    }
                    NewWindowResponse::Deny
                })
                .build();
            match r {
                Ok(w) => break w,
                Err(e) if attempt < 20 && e.to_string().contains("0x800700AA") => {
                    attempt += 1;
                    eprintln!("[devbox] WebView2 còn bận (lần {attempt}) — thử lại sau 500ms");
                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
                Err(e) => return Err(e.into()),
            }
            };

            memory::attach(&win);
            let w2 = win.clone();
            win.on_window_event(move |ev| {
                if let WindowEvent::Resized(_) | WindowEvent::Focused(_) = ev {
                    memory::on_visibility(&w2);
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("không chạy được VHS DevBox");
}
