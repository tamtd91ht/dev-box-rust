// Ẩn cửa sổ console ở bản release (bản debug giữ console để xem log).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod autobuild;
mod bridge;
mod commands;
mod config;
mod desktop;
mod extensions;
mod features;
mod gateway;
mod guest_events;
mod guests;
mod job;
mod keys;
mod memory;
#[cfg(windows)]
mod open_with;
mod proxy;
mod redis;
mod sidecar;
mod translate;

use std::sync::Arc;

use serde_json::json;
use tauri::webview::NewWindowResponse;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// `<webview>` giả lập + `window.workspace` (xem shim/webview.js).
const SHIM_JS: &str = include_str!("../shim/webview.js");

fn main() {
    // Vừa "khởi động lại": chờ bản cũ thoát hẳn (khoá single-instance, cổng, WebView2).
    features::wait_for_previous();
    job::adopt_children();
    let cfg = config::AppConfig::load();
    #[cfg(windows)]
    features::register_shortcuts();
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
    let init = format!("{}\n{}", bridge::INIT_SCRIPT, SHIM_JS);
    let app_info = features::AppInfo {
        gateway_url: gateway_url.clone(),
        init_js: init.clone(),
        next_mode: cfg.next_mode,
    };

    features::set_pending_open(features::file_from_argv(&std::env::args().collect::<Vec<_>>(), std::env::current_dir().ok().as_deref()));

    tauri::Builder::default()
        // Phải là plugin ĐẦU TIÊN: "Open with" lúc app đang chạy mở ra tiến trình
        // mới — nó chuyển argv sang bản đang chạy rồi thoát.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| features::on_second_instance(app, argv, cwd)))
        .manage(bridge::Bridge::new(router.clone()))
        .manage(guests.clone())
        .manage(app_info)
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
            features::ws_fetch_image,
            features::ws_google_export,
            features::ws_html_to_pdf,
            features::ws_open_remote,
            features::ws_open_chrome,
            features::ws_set_notif_muted,
            features::ws_capture_app,
            features::ws_open_terminal,
            features::app_alert_critical,
            features::app_relaunch,
            features::app_hard_reload,
            features::app_server_mode,
            features::app_set_server_mode,
            features::dl_prefs_get,
            features::dl_prefs_set,
            features::dl_prefs_pick_dir,
            features::dl_prefs_open_dir,
            features::app_take_open_file,
            translate::tf_init,
            translate::tf_size,
            translate::tf_open,
            translate::tf_toggle,
            translate::tf_drag_start,
            translate::tf_drag_move,
            translate::tf_drag_end,
            translate::tf_inset,
        ])
        .setup(move |app| {
            // Gateway phải bind được TRƯỚC khi mở cửa sổ; cổng bận (bản khác đang
            // chạy) thì báo rõ thay vì mở một cửa sổ trắng.
            let port = cfg.gateway_port;
            // Vừa "khởi động lại" thì bản cũ có thể chưa nhả cổng — chờ tối đa ~10s.
            let mut tries = 0;
            let listener = loop {
                match tauri::async_runtime::block_on(tokio::net::TcpListener::bind(("127.0.0.1", port))) {
                    Ok(l) => break l,
                    Err(_) if tries < 40 => {
                        tries += 1;
                        std::thread::sleep(std::time::Duration::from_millis(250));
                    }
                    Err(e) => return Err(format!("cổng {port} đang bận ({e}) — có thể VHS DevBox đã mở rồi").into()),
                }
            };
            tauri::async_runtime::spawn(async move {
                if let Err(e) = axum::serve(listener, router).await {
                    eprintln!("[devbox] gateway dừng: {e}");
                }
            });

            features::wipe_build_if_requested(&cfg.web_dir, cfg.next_mode);
            side.spawn(&cfg, app.handle().clone());
            // Bảng dịch nổi: chỉ tạo khi server giao diện đã lên (trang phải nạp được).
            {
                let (h, side, url, js) = (app.handle().clone(), side.clone(), gateway_url.clone(), init.clone());
                tauri::async_runtime::spawn(async move {
                    while !side.is_ready() {
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                    }
                    translate::create(&h, &url, &js);
                });
            }
            let app_data = app.path().app_local_data_dir().unwrap_or_default();
            desktop::init_secrets(app_data.clone(), &cfg.web_dir);
            extensions::init(&app_data, &cfg.web_dir);
            guests::spawn_sweeper(guests.clone());

            let handle = app.handle().clone();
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
            if let Some(main) = app.get_webview("main") {
                features::attach_downloads(&main);
            }
            let w2 = win.clone();
            let h2 = app.handle().clone();
            win.on_window_event(move |ev| {
                if let WindowEvent::Resized(_) | WindowEvent::Focused(_) = ev {
                    memory::on_visibility(&w2);
                }
                if let WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } = ev {
                    translate::layout(&h2);
                }
                // Kéo thả file từ Explorer: WebView2 không cho trang biết đường dẫn thật
                // (pathForFile của v1), nên vỏ bắt sự kiện thả native và đưa từng file qua
                // cùng đường "Open with" — trang tự định tuyến theo đuôi file.
                if let WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = ev {
                    for p in paths.iter().filter(|p| p.is_file()).take(20) {
                        guests::emit_channel(&h2, "desktop:openLocalFile", json!(p.to_string_lossy()));
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("không chạy được VHS DevBox");
}
