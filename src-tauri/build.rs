fn main() {
    // Khai báo lệnh của app để sinh permission `allow-api-fetch`; capability
    // (capabilities/default.json) chỉ cấp nó cho origin gateway 127.0.0.1.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&[
                "api_fetch",
                "wv_create",
                "wv_destroy",
                "wv_bounds",
                "wv_cdp",
                "wv_cmd",
                "ws_clear_session",
                "ws_send_key",
                "ws_cookies",
                "ws_open_external",
                "ws_encrypt",
                "ws_decrypt",
                "ws_focus_host",
        "ext_list",
        "ext_pick_dir",
        "ext_add",
        "ext_toggle",
        "ext_remove",
        "ext_reload",
        "ext_open_dir",
        "ext_cookies",
            ])),
    )
    .expect("tauri build script failed");
}
