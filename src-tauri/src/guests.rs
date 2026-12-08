//! Guest webview — thay thẻ `<webview>` của Electron.
//!
//! Trang chính (React) vẫn viết `<webview src partition …>` như cũ. Một custom
//! element trong `shim/webview.js` báo vị trí của thẻ đó về đây, rồi Rust đặt một
//! WebView2 con (child webview của cùng cửa sổ) đè lên đúng chỗ ấy.
//!
//! TIẾT KIỆM RAM — lý do chính của cả bản v2:
//!   • Mỗi partition là một **WebView2 profile** chứ không phải một thư mục dữ
//!     liệu riêng: mọi guest dùng chung MỘT browser process (cookie vẫn tách
//!     biệt). Electron tách mỗi partition một session nhưng vẫn phải mang theo
//!     Chromium riêng của nó.
//!   • Guest thường (Browser, Links…) bị ẩn (tab khác, modal đè) →
//!     `MemoryUsageTargetLevel=Low` và `IsVisible=false` (Chromium giảm tốc
//!     timer/render), ẩn quá `suspend_after()` (mặc định 5 phút) thì `TrySuspend` (đóng băng hẳn,
//!     hiện lại là chạy tiếp).
//!   • Guest **workspace** (`ws-*`, `zaloapi-*`: Zalo, Telegram…) KHÔNG bị đóng
//!     băng, giảm tốc hay hạ bộ nhớ xuống Low: automation đọc/gửi tin trong đó khi người dùng đang ở
//!     tab khác. Chỉ dời ra ngoài màn hình — đúng như bản Electron
//!     (`backgroundThrottling:false`).
//!
//! Chạy JS / gõ phím / chụp ảnh đi qua DevTools Protocol (`Runtime.evaluate`,
//! `Input.dispatchKeyEvent`…): cùng ngữ nghĩa với `executeJavaScript` của
//! Electron (chờ Promise, cờ userGesture, không vướng CSP của trang).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl};

/// Ẩn bao lâu thì đóng băng guest thường. Đổi bằng DEVBOX_SUSPEND_SECS (0 = không bao giờ).
fn suspend_after() -> Option<Duration> {
    static V: std::sync::OnceLock<Option<Duration>> = std::sync::OnceLock::new();
    *V.get_or_init(|| match std::env::var("DEVBOX_SUSPEND_SECS").ok().and_then(|v| v.trim().parse::<u64>().ok()) {
        Some(0) => None,
        Some(s) => Some(Duration::from_secs(s)),
        None => Some(Duration::from_secs(5 * 60)),
    })
}
const OFFSCREEN: i32 = -32000;

/// Partition của app workspace: không bao giờ giảm tốc/đóng băng (xem đầu file).
fn keep_running(partition: &str) -> bool {
    let p = partition.strip_prefix("persist:").unwrap_or(partition);
    (p.starts_with("ws-") && p != "ws-google-viewer") || p.starts_with("zaloapi-")
}

fn is_workspace_app(partition: &str) -> bool {
    let p = partition.strip_prefix("persist:").unwrap_or(partition);
    p.starts_with("ws-") && p != "ws-google-viewer"
}

pub fn is_browser(partition: &str) -> bool {
    partition.strip_prefix("persist:").unwrap_or(partition).starts_with("browser-")
}

/// Partition → 16 byte định danh profile (FNV-1a 128 bit, ổn định giữa các lần chạy).
pub fn profile_id(partition: &str) -> [u8; 16] {
    let mut h: u128 = 0x6c62272e07bb014262b821756295c58d;
    for b in partition.as_bytes() {
        h ^= *b as u128;
        h = h.wrapping_mul(0x0000000001000000000000000000013B);
    }
    h.to_be_bytes()
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

struct Guest {
    webview: Webview,
    partition: String,
    url: String,
    hidden_since: Option<Instant>,
    suspended: bool,
    rect: Option<Rect>,
    /// `seq` của lệnh wv_bounds đã áp gần nhất (lệnh tới trễ, cũ hơn thì bỏ).
    bounds_seq: u64,
    /// Popup extension (`chrome-extension://…` trong guest browser-*): không bắt
    /// phím tắt kiểu trình duyệt, không được tự điều hướng ra web.
    ext_popup: bool,
}

/// Token ngẫu nhiên mỗi lần chạy: dòng console báo phím tắt phải mang nó. Script
/// báo phím chạy trong isolated world nên trang không đọc được token để giả dòng log.
pub fn key_mark() -> &'static str {
    static MARK: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    MARK.get_or_init(|| {
        use aes_gcm::aead::rand_core::RngCore;
        let mut b = [0u8; 6];
        aes_gcm::aead::OsRng.fill_bytes(&mut b);
        format!("[dbx-key:{}] ", b.iter().map(|x| format!("{x:02x}")).collect::<String>())
    })
}

/// Bắt phím tắt kiểu trình duyệt mà TRANG bỏ qua (Ctrl+F/L/D…) — y bản v1 (BK_SCRIPT).
fn browser_key_script() -> String {
    format!(
        r#"(() => {{
  if (window.__dbxKeysArmed) return; window.__dbxKeysArmed = true;
  window.addEventListener('keydown', (e) => {{
    if (e.isComposing || (e.repeat && !(e.ctrlKey || e.metaKey))) return;
    const fk = /^F[0-9]{{1,2}}$/.test(e.key);
    if (!(e.ctrlKey || e.metaKey || e.altKey || fk)) return;
    const info = JSON.stringify({{ key: e.key, code: e.code, control: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey }});
    setTimeout(() => {{ if (!e.defaultPrevented) console.log({} + info); }}, 0);
  }}, true);
}})()"#,
        serde_json::to_string(key_mark()).unwrap()
    )
}

/// Nút "文 Dịch" nổi cạnh đoạn chữ vừa bôi đen — port TF_SELECTION_SCRIPT của v1.
///
/// Không dựa vào menu chuột phải: Zalo (và nhiều web app) tự chặn chuột phải. Chạy
/// trong isolated world `dbx-tf` (JS của trang không thấy/không sửa được), nút nằm
/// trong shadow root đóng nên CSS của trang không làm méo nó. Bấm nút → một dòng
/// console mang token `key_mark()` + `tf:` → guest_events mở bảng dịch với chữ đó.
fn translate_bubble_script() -> String {
    format!(
        r#"(() => {{
  if (window.__devboxTranslateBubble) return;
  window.__devboxTranslateBubble = true;
  const MARK = {mark};
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
  const root = host.attachShadow({{ mode: 'closed' }});
  root.innerHTML = '<style>button{{all:initial;position:fixed;display:none;box-sizing:border-box;'
    + 'font:600 12px/1 system-ui,"Segoe UI",sans-serif;color:#fff;cursor:pointer;user-select:none;white-space:nowrap;'
    + 'padding:6px 10px;border-radius:999px;background:linear-gradient(135deg,#6366f1,#0ea5e9);'
    + 'box-shadow:0 4px 14px rgba(0,0,0,.3)}}button:hover{{filter:brightness(1.12)}}</style>'
    + '<button type="button" title="Dịch đoạn đang bôi đen (Ctrl+Shift+Y)">文 Dịch</button>';
  const btn = root.querySelector('button');
  let text = '';
  const hide = () => {{ btn.style.display = 'none'; text = ''; }};
  const current = () => {{
    const el = document.activeElement;
    if (el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|url|email)?$/i.test(el.type || '')))) {{
      const s = el.selectionStart, e = el.selectionEnd;
      if (s == null || e == null || s === e) return null;
      return {{ t: el.value.slice(s, e), r: el.getBoundingClientRect() }};
    }}
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    return {{ t: String(sel), r: rects.length ? rects[rects.length - 1] : range.getBoundingClientRect() }};
  }};
  const show = () => {{
    const c = current();
    const t = c && c.t.trim();
    if (!t || !c.r || (!c.r.width && !c.r.height)) return hide();
    if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
    text = t;
    btn.style.display = 'block';
    const w = btn.offsetWidth || 64, h = btn.offsetHeight || 24;
    const x = Math.max(4, Math.min(c.r.right + 6, innerWidth - w - 4));
    const y = c.r.bottom + 6 + h > innerHeight - 4 ? Math.max(4, c.r.top - h - 6) : c.r.bottom + 6;
    btn.style.left = x + 'px';
    btn.style.top = y + 'px';
  }};
  const attach = () => (document.body || document.documentElement).appendChild(host);
  if (document.documentElement) attach(); else document.addEventListener('DOMContentLoaded', attach, {{ once: true }});
  const fromBubble = (e) => e.composedPath && e.composedPath().includes(host);
  document.addEventListener('mouseup', (e) => {{ if (!fromBubble(e) && e.button === 0) setTimeout(show, 0); }}, true);
  document.addEventListener('keyup', (e) => {{ if (e.shiftKey || e.key === 'Shift' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a')) setTimeout(show, 0); }}, true);
  document.addEventListener('mousedown', (e) => {{ if (!fromBubble(e)) hide(); }}, true);
  document.addEventListener('scroll', hide, true);
  document.addEventListener('selectionchange', () => {{ if (text && !current()) hide(); }});
  btn.addEventListener('mousedown', (e) => {{ e.preventDefault(); e.stopPropagation(); }});
  btn.addEventListener('click', (e) => {{
    e.preventDefault();
    e.stopPropagation();
    if (text) console.log(MARK + 'tf:' + JSON.stringify(text.slice(0, 2000)));
    hide();
  }});
}})()"#,
        mark = serde_json::to_string(key_mark()).unwrap()
    )
}

/// Cài một script vào isolated world `world` của guest: cho mọi tài liệu sau
/// (addScriptToEvaluateOnNewDocument) và cả tài liệu đang nạp (script có cờ chống
/// cài hai lần). Bật Runtime để nhận dòng console báo về.
///
/// PHẢI `Page.enable` trước: tắt domain Page thì Chromium vẫn tạo isolated world
/// cho tài liệu mới nhưng KHÔNG chạy script đã đăng ký (đã đo trên Zalo: trang tự
/// chuyển chat.zalo.me → id.zalo.me là mất nút dịch / phím tắt).
async fn install_isolated(wv: &Webview, world: &str, script: String) {
    use crate::guest_events::cdp;
    let _ = cdp(wv, "Page.enable", "{}").await;
    let src = json!({ "source": script, "worldName": world }).to_string();
    let _ = cdp(wv, "Page.addScriptToEvaluateOnNewDocument", &src).await;
    let _ = cdp(wv, "Runtime.enable", "{}").await;
    let Ok(tree) = cdp(wv, "Page.getFrameTree", "{}").await else { return };
    let tree: Value = serde_json::from_str(&tree).unwrap_or_default();
    let Some(frame) = tree["frameTree"]["frame"]["id"].as_str() else { return };
    let p = json!({ "frameId": frame, "worldName": world }).to_string();
    let Ok(w) = cdp(wv, "Page.createIsolatedWorld", &p).await else { return };
    let w: Value = serde_json::from_str(&w).unwrap_or_default();
    if let Some(ctx) = w["executionContextId"].as_i64() {
        let p = json!({ "expression": script, "contextId": ctx }).to_string();
        let _ = cdp(wv, "Runtime.evaluate", &p).await;
    }
}

#[derive(Default)]
pub struct Guests {
    /// Guest mà trang chính đang nghe 'console-message'.
    console: Mutex<std::collections::HashSet<u32>>,
    map: Mutex<HashMap<u32, Guest>>,
    next: AtomicU32,
    /// Khoá để huỷ tạo guest khi thẻ <webview> đã gỡ trước khi Rust tạo xong.
    destroyed_early: Mutex<std::collections::HashSet<u32>>,
}

pub type SharedGuests = Arc<Guests>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOpts {
    partition: Option<String>,
    src: Option<String>,
    useragent: Option<String>,
    rect: Option<Rect>,
}

impl CreateOpts {
    /// Guest ẩn (ngoài màn hình) cho việc nền như in PDF.
    pub fn hidden(partition: &str, src: &str) -> Self {
        Self { partition: Some(partition.into()), src: Some(src.into()), useragent: None, rect: None }
    }
}

/// Đánh dấu URL mở bằng Ctrl+click / chuột giữa (GUEST_INIT): fragment
/// `#__dvbxbg:<fragment gốc>`. → (URL đã gỡ dấu, có dấu không)
pub fn strip_bg_mark(u: &str) -> (String, bool) {
    let Ok(mut url) = url::Url::parse(u) else { return (u.to_string(), false) };
    let Some(rest) = url.fragment().and_then(|f| f.strip_prefix(BG_MARK)).map(str::to_string) else {
        return (u.to_string(), false);
    };
    url.set_fragment(if rest.is_empty() { None } else { Some(&rest) });
    (url.to_string(), true)
}

const BG_MARK: &str = "__dvbxbg:";

/// Gửi sự kiện về custom element trong trang chính.
pub fn emit_host(app: &AppHandle, id: u32, name: &str, payload: Value) {
    if let Some(main) = app.get_webview("main") {
        let js = format!(
            "window.__dvbxWv&&window.__dvbxWv({id},{},{})",
            serde_json::to_string(name).unwrap(),
            payload
        );
        let _ = main.eval(js);
    }
}

/// Gửi một "kênh" kiểu ipcRenderer.on của Electron (workspace:openRequest…) về trang chính.
pub fn emit_channel(app: &AppHandle, channel: &str, payload: Value) {
    if let Some(main) = app.get_webview("main") {
        let js = format!(
            "window.__dvbxChan&&window.__dvbxChan({},{})",
            serde_json::to_string(channel).unwrap(),
            payload
        );
        let _ = main.eval(js);
    }
}

/// Script tiêm vào MỌI guest trước script của trang.
///
/// `window.open` trả về một cửa sổ giả thay vì null. Lý do (giữ nguyên từ bản
/// Electron): Zalo kiểm `w === null || w.closed` ngay sau khi mở và cả sau một
/// nhịp; thấy null là hiện toast "Có lỗi xảy ra khi mở popup mới" dù link đã mở
/// đúng chỗ. URL thật vẫn đi qua `window.open` gốc → NewWindowRequested → Rust
/// định tuyến (tab Links / tab Browser / trình duyệt ngoài) rồi chặn cửa sổ.
const GUEST_INIT: &str = r#"
(function () {
  if (window.__dvbxGuest) return; window.__dvbxGuest = 1;
  var orig = window.open;
  window.open = function (url, target, features) {
    var abs = '';
    try { abs = url ? new URL(String(url), location.href).href : ''; } catch (e) { abs = String(url || ''); }
    if (abs && abs !== 'about:blank') { try { orig.call(window, abs, '_blank', features); } catch (e) {} }
    var href = abs;
    var go = function (v) { try { href = new URL(String(v), location.href).href; } catch (e) { href = String(v); } try { orig.call(window, href, '_blank'); } catch (e) {} };
    var loc = { assign: go, replace: go, reload: function () {}, toString: function () { return href; } };
    Object.defineProperty(loc, 'href', { get: function () { return href; }, set: go });
    var fake = { closed: false, opener: window, name: target || '', focus: function () {}, blur: function () {},
      postMessage: function () {}, close: function () { fake.closed = true; },
      document: { open: function () {}, write: function () {}, writeln: function () {}, close: function () {} } };
    Object.defineProperty(fake, 'location', { get: function () { return loc; }, set: go });
    setTimeout(function () { fake.closed = true; }, 15000);
    return fake;
  };
  // Ctrl+click / chuột giữa vào link: WebView2 không cho biết "mở tab nền", nên
  // tự mở qua window.open gốc với dấu ở fragment — Rust gỡ dấu rồi định tuyến
  // (tab Links mở thành tab mới trong app như v1, nơi khác giữ luật cũ).
  var bg = function (e) {
    if (e.defaultPrevented || !(e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey)))) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var u;
    try { u = new URL(a.href, location.href); } catch (x) { return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    e.preventDefault(); e.stopPropagation();
    if (e.type === 'auxclick' || e.type === 'click') {
      u.hash = '__dvbxbg:' + (u.hash ? u.hash.slice(1) : '');
      try { orig.call(window, u.href, '_blank'); } catch (x) {}
    }
  };
  window.addEventListener('click', bg, true);
  window.addEventListener('auxclick', bg, true);
})();
"#;

fn host_of(u: &str) -> String {
    url::Url::parse(u).ok().and_then(|u| u.host_str().map(|h| h.to_lowercase())).unwrap_or_default()
}

/// Cùng "app" = cùng tên miền gốc (chat.zalo.me ↔ id.zalo.me).
fn same_app(a: &str, b: &str) -> bool {
    let root = |h: &str| {
        let parts: Vec<&str> = h.split('.').collect();
        if parts.len() >= 2 { parts[parts.len() - 2..].join(".") } else { h.to_string() }
    };
    !a.is_empty() && root(a) == root(b)
}

impl Guests {
    fn label(id: u32) -> String {
        format!("guest-{id}")
    }

    pub fn by_id(&self, id: u32) -> Option<Webview> {
        self.map.lock().unwrap().get(&id).map(|g| g.webview.clone())
    }

    /// Guest đang sống của một partition (mới nhất) — cho sendKey / clearSession / cookies.
    pub fn by_partition(&self, partition: &str) -> Option<(u32, Webview)> {
        let m = self.map.lock().unwrap();
        m.iter()
            .filter(|(_, g)| g.partition == partition)
            .max_by_key(|(id, _)| **id)
            .map(|(id, g)| (*id, g.webview.clone()))
    }

    pub fn wants_console(&self, id: u32) -> bool {
        self.console.lock().unwrap().contains(&id)
    }

    pub fn set_console(&self, id: u32, on: bool) {
        let mut c = self.console.lock().unwrap();
        if on { c.insert(id); } else { c.remove(&id); }
    }

    pub fn is_ext_popup(&self, id: u32) -> bool {
        self.map.lock().unwrap().get(&id).is_some_and(|g| g.ext_popup)
    }

    /// Một guest sống cho mỗi profile browser-* (ưu tiên tab thường hơn popup) —
    /// để đồng bộ extension vào profile đó.
    pub fn browser_profiles(&self) -> Vec<(String, Webview)> {
        let m = self.map.lock().unwrap();
        let mut out: Vec<(String, Webview, bool)> = vec![];
        let mut ids: Vec<&u32> = m.keys().collect();
        ids.sort();
        for id in ids {
            let g = &m[id];
            if !is_browser(&g.partition) {
                continue;
            }
            match out.iter_mut().find(|(p, _, _)| *p == g.partition) {
                Some(slot) if slot.2 && !g.ext_popup => *slot = (g.partition.clone(), g.webview.clone(), false),
                Some(_) => {}
                None => out.push((g.partition.clone(), g.webview.clone(), g.ext_popup)),
            }
        }
        out.into_iter().map(|(p, w, _)| (p, w)).collect()
    }

    pub fn partition_of(&self, id: u32) -> Option<String> {
        self.map.lock().unwrap().get(&id).map(|g| g.partition.clone())
    }

    pub fn set_url(&self, id: u32, url: String) {
        if let Some(g) = self.map.lock().unwrap().get_mut(&id) {
            g.url = url;
        }
    }

    pub async fn create(self: &Arc<Self>, app: &AppHandle, o: CreateOpts) -> Result<u32, String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let partition = o.partition.unwrap_or_default();
        let src = o.src.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "about:blank".into());
        let url: url::Url = src.parse().map_err(|e| format!("bad src {src}: {e}"))?;
        // Popup extension: tạo ở about:blank, bật Runtime (cho binding cầu) rồi mới
        // điều hướng — các handler đã gắn xong trước trang đầu tiên.
        let ext_popup = is_browser(&partition) && url.scheme() == "chrome-extension";
        let first = if ext_popup { "about:blank".parse().unwrap() } else { url.clone() };

        // Tuỳ chọn môi trường WebView2 phải GIỐNG NHAU ở mọi webview dùng chung thư
        // mục dữ liệu (cửa sổ chính cũng bật). Bật chỉ cho phép extension; profile
        // nào được nạp extension là do extensions.rs quyết định (chỉ browser-*).
        let mut b = WebviewBuilder::new(Self::label(id), WebviewUrl::External(first))
            .browser_extensions_enabled(true)
            .initialization_script(GUEST_INIT)
            .zoom_hotkeys_enabled(false);
        if ext_popup {
            // Shim chrome.tabs/chrome.cookies cho popup (extensions::POPUP_JS). Chạy
            // trước mọi script của popup — kể cả trên chrome-extension:// (đã thử).
            b = b.initialization_script(crate::extensions::POPUP_JS);
        }
        if !partition.is_empty() {
            b = b.profile_identifier(profile_id(&partition));
            if !partition.starts_with("persist:") {
                b = b.incognito(true); // partition không persist: như session in-memory của Electron
            }
        }
        if let Some(ua) = o.useragent.filter(|s| !s.is_empty()) {
            b = b.user_agent(&ua);
        }

        let me = self.clone();
        let app2 = app.clone();
        let part2 = partition.clone();
        b = b.on_new_window(move |target, _features| {
            me.route_popup(&app2, id, &part2, target.as_str());
            NewWindowResponse::Deny
        });

        let window = app.get_window("main").ok_or("main window missing")?;
        let (pos, size) = match o.rect {
            Some(r) if r.w > 0.0 && r.h > 0.0 => (PhysicalPosition::new(r.x as i32, r.y as i32), PhysicalSize::new(r.w as u32, r.h as u32)),
            _ => (PhysicalPosition::new(OFFSCREEN, OFFSCREEN), PhysicalSize::new(800, 600)),
        };
        let webview = window.add_child(b, pos, size).map_err(|e| e.to_string())?;
        // Guest mới vẽ đè lên mọi webview con tạo trước — đưa bảng dịch nổi lên lại.
        crate::translate::raise(app);

        if self.destroyed_early.lock().unwrap().remove(&id) {
            let _ = webview.close();
            return Err("destroyed".into());
        }
        self.map.lock().unwrap().insert(
            id,
            Guest {
                webview,
                partition,
                url: src,
                hidden_since: if o.rect.is_some() { None } else { Some(Instant::now()) },
                suspended: false,
                rect: o.rect,
                bounds_seq: 0,
                ext_popup,
            },
        );
        let webview = self.by_id(id).unwrap();
        crate::guest_events::attach(app, self, id, &webview);
        crate::features::attach_downloads(&webview);
        if ext_popup {
            // Binding cầu `__dvbxExt` được gắn lúc DOMContentLoaded (guest_events.rs):
            // trang extension chạy ở tiến trình khác với about:blank, binding gắn sớm
            // không theo sang.
            let wv = webview.clone();
            tauri::async_runtime::spawn(async move {
                let _ = crate::guest_events::cdp(&wv, "Runtime.enable", "{}").await;
                let _ = wv.navigate(url);
            });
        } else {
            let browser = is_browser(&self.partition_of(id).unwrap_or_default());
            if browser {
                crate::extensions::on_browser_guest(self.partition_of(id).unwrap_or_default(), webview.clone());
            }
            let wv = webview.clone();
            tauri::async_runtime::spawn(async move {
                // Tab Browser: phím tắt kiểu trình duyệt mà trang bỏ qua (Ctrl+F/L/D…).
                if browser {
                    install_isolated(&wv, "dbx-keys", browser_key_script()).await;
                }
                // Mọi guest: nút "文 Dịch" cạnh chữ bôi đen.
                install_isolated(&wv, "dbx-tf", translate_bubble_script()).await;
            });
        }
        Ok(id)
    }

    pub fn destroy(&self, id: u32) {
        self.set_console(id, false);
        if let Some(g) = self.map.lock().unwrap().remove(&id) {
            let _ = g.webview.close();
        } else {
            self.destroyed_early.lock().unwrap().insert(id);
        }
    }

    /// Đặt vị trí (toạ độ vật lý trong cửa sổ). `None`/0×0 = ẩn.
    pub fn set_bounds(&self, id: u32, rect: Option<Rect>, seq: Option<u64>) {
        let mut m = self.map.lock().unwrap();
        let Some(g) = m.get_mut(&id) else { return };
        if let Some(seq) = seq {
            if seq <= g.bounds_seq {
                return;
            }
            g.bounds_seq = seq;
        }
        let visible = rect.is_some_and(|r| r.w >= 1.0 && r.h >= 1.0);
        if visible {
            let r = rect.unwrap();
            if g.rect != Some(r) || g.hidden_since.is_some() {
                let _ = g.webview.set_position(PhysicalPosition::new(r.x.round() as i32, r.y.round() as i32));
                let _ = g.webview.set_size(PhysicalSize::new(r.w.round() as u32, r.h.round() as u32));
            }
            if g.hidden_since.is_some() {
                let _ = g.webview.show();
                if !keep_running(&g.partition) {
                    crate::guest_events::set_memory_low(&g.webview, false);
                }
                g.hidden_since = None;
                g.suspended = false; // hiện lại thì WebView2 tự resume
            }
            g.rect = Some(r);
        } else if g.hidden_since.is_none() {
            g.hidden_since = Some(Instant::now());
            if keep_running(&g.partition) {
                // Workspace: dời ra ngoài, vẫn "đang hiện" với Chromium → không giảm tốc.
                // Cũng KHÔNG hạ bộ nhớ xuống LOW: trang vẫn chạy automation, bộ nhớ bị
                // đẩy ra pagefile rồi kéo vào liên tục làm cả máy ì.
                let _ = g.webview.set_position(PhysicalPosition::new(OFFSCREEN, OFFSCREEN));
            } else {
                let _ = g.webview.hide();
                crate::guest_events::set_memory_low(&g.webview, true);
            }
        }
    }

    /// Chạy mỗi phút: guest thường bị ẩn quá suspend_after() thì đóng băng.
    pub fn sweep(&self) {
        let Some(after) = suspend_after() else { return };
        let mut m = self.map.lock().unwrap();
        for g in m.values_mut() {
            if g.suspended || keep_running(&g.partition) {
                continue;
            }
            if g.hidden_since.is_some_and(|t| t.elapsed() >= after) {
                g.suspended = true;
                crate::guest_events::try_suspend(&g.webview);
            }
        }
    }

    pub fn current_url(&self, id: u32) -> String {
        self.map.lock().unwrap().get(&id).map(|g| g.url.clone()).unwrap_or_default()
    }

    /// target=_blank / window.open trong guest — luật y bản Electron (main.cjs, setWindowOpenHandler).
    fn route_popup(&self, app: &AppHandle, id: u32, partition: &str, url: &str) {
        let (url, background) = strip_bg_mark(url);
        let url = url.as_str();
        let lower = url.to_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            // mailto:/tel:/msteams:… → giao HĐH; chặn javascript:/data:/blob:/file:.
            if !["javascript:", "data:", "blob:", "file:", "about:"].iter().any(|p| lower.starts_with(p)) {
                crate::desktop::open_external(url);
            }
            return;
        }
        let opener = self.current_url(id);
        if is_workspace_app(partition) {
            if same_app(&host_of(url), &host_of(&opener)) {
                // App tự điều hướng (quét QR xong Zalo mở lại chính nó) → chạy ngay trong guest.
                if let (Some(wv), Ok(u)) = (self.by_id(id), url.parse()) {
                    let _ = wv.navigate(u);
                }
            } else {
                emit_channel(app, "workspace:openRequest", json!(url));
            }
        } else if is_browser(partition) {
            emit_channel(app, "workspace:openInBrowserTab", json!({ "url": url, "opener": opener, "session": [] }));
        } else if background && (partition.starts_with("persist:links-") || partition == "persist:ws-google-viewer") {
            // Ctrl+click / chuột giữa trong tab Links hay viewer Google → tab mới trong tab Links.
            emit_channel(app, "workspace:openInLinksTab", json!(url));
        } else {
            crate::desktop::open_external(url);
        }
    }
}

/// Vòng dọn nền: đóng băng guest ẩn lâu.
pub fn spawn_sweeper(guests: SharedGuests) {
    tauri::async_runtime::spawn(async move {
        loop {
            let tick = suspend_after().map_or(60, |d| d.as_secs().clamp(5, 60));
            tokio::time::sleep(Duration::from_secs(tick)).await;
            guests.sweep();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partition_classes() {
        assert!(keep_running("persist:ws-zalo-a1"));
        assert!(!keep_running("persist:ws-google-viewer"));
        assert!(keep_running("persist:zaloapi-x"));
        assert!(!keep_running("persist:browser-default"));
        assert!(is_browser("persist:browser-work"));
    }

    #[test]
    fn profile_ids_stable_and_distinct() {
        assert_eq!(profile_id("persist:ws-zalo-a"), profile_id("persist:ws-zalo-a"));
        assert_ne!(profile_id("persist:ws-zalo-a"), profile_id("persist:ws-zalo-b"));
    }

    #[test]
    fn bg_mark_roundtrip() {
        assert_eq!(strip_bg_mark("https://a.com/x#__dvbxbg:"), ("https://a.com/x".into(), true));
        assert_eq!(strip_bg_mark("https://a.com/x#__dvbxbg:sec"), ("https://a.com/x#sec".into(), true));
        assert_eq!(strip_bg_mark("https://a.com/x#sec"), ("https://a.com/x#sec".into(), false));
    }

    #[test]
    fn same_app_rule() {
        assert!(same_app("id.zalo.me", "chat.zalo.me"));
        assert!(!same_app("google.com", "chat.zalo.me"));
    }
}

