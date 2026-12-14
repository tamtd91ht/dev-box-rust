// VHS DevBox v2 — `<webview>` giả lập + `window.workspace`.
//
// Tiêm vào trang chính (origin gateway 127.0.0.1) trước mọi script của trang.
// Component React của v1 viết `<webview src partition …>` và gọi
// `el.executeJavaScript(...)`, `el.loadURL(...)`… như với Electron. Ở đây mỗi
// thẻ đó chỉ là một "khung giữ chỗ": vị trí của nó được báo về Rust, Rust đặt
// một WebView2 thật đè lên (src-tauri/src/guests.rs).
//
// Không dùng customElements.define được: tên custom element bắt buộc có dấu
// gạch ngang, "webview" thì không. Vì vậy vá document.createElement để thẻ
// <webview> có ngay các phương thức lúc vừa được tạo (ref/useLayoutEffect của
// React chạy trước MutationObserver).
(function () {
  if (location.hostname !== '127.0.0.1' || window.__dvbxShim) return;
  window.__dvbxShim = true;

  var inv = function (cmd, args) {
    var t = window.__TAURI_INTERNALS__;
    if (!t || !t.invoke) return Promise.reject(new Error('tauri ipc unavailable'));
    return t.invoke(cmd, args || {});
  };

  /** id guest → phần tử <webview> */
  var byId = new Map();
  /** mọi phần tử đã nâng cấp còn đang sống */
  var live = new Set();

  // ── Định nghĩa phương thức (nối vào prototype của từng thẻ <webview>) ─────
  var Base = HTMLUnknownElement.prototype;
  var addEL = Base.addEventListener;
  var Proto = Object.create(Base);

  function st(el) { return el.__s; }

  function whenId(el) {
    var s = st(el);
    if (s.id != null) return Promise.resolve(s.id);
    return new Promise(function (res, rej) { s.waiters.push({ res: res, rej: rej }); });
  }

  function cdp(el, method, params) {
    return whenId(el).then(function (id) { return inv('wv_cdp', { id: id, method: method, params: params || {} }); });
  }

  function cmd(el, name, arg) {
    return whenId(el).then(function (id) { return inv('wv_cmd', { id: id, cmd: name, arg: arg === undefined ? null : arg }); });
  }

  function evaluate(el, code, userGesture, contextId) {
    var p = { expression: String(code), awaitPromise: true, returnByValue: true, userGesture: !!userGesture, allowUnsafeEvalBlockedByCSP: true };
    if (contextId != null) p.contextId = contextId;
    return cdp(el, 'Runtime.evaluate', p).then(function (r) {
      if (r && r.exceptionDetails) {
        var ex = r.exceptionDetails;
        throw new Error((ex.exception && (ex.exception.description || ex.exception.value)) || ex.text || 'script error');
      }
      return r && r.result ? r.result.value : undefined;
    });
  }

  Proto.addEventListener = function (type) {
    if (type === 'console-message') {
      var s = st(this);
      if (!s.wantConsole) { s.wantConsole = true; if (s.id != null) inv('wv_cmd', { id: s.id, cmd: 'console', arg: true }); }
    }
    return addEL.apply(this, arguments);
  };

  Proto.getWebContentsId = function () {
    var s = st(this);
    if (s.id == null) throw new Error('The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.');
    return s.id;
  };
  Proto.getURL = function () { return st(this).url || ''; };
  Proto.getTitle = function () { return st(this).title || ''; };
  Proto.isLoading = function () { return !!st(this).loading; };
  Proto.isLoadingMainFrame = Proto.isLoading;
  Proto.canGoBack = function () { return !!st(this).canBack; };
  Proto.canGoForward = function () { return !!st(this).canFwd; };
  Proto.goBack = function () { cmd(this, 'back'); };
  Proto.goForward = function () { cmd(this, 'forward'); };
  Proto.reload = function () { cmd(this, 'reload'); };
  Proto.reloadIgnoringCache = function () { cdp(this, 'Page.reload', { ignoreCache: true }); };
  Proto.stop = function () { cmd(this, 'stop'); };
  Proto.clearHistory = function () {};
  Proto.getUserAgent = function () { return st(this).ua || navigator.userAgent; };
  Proto.setUserAgent = function (ua) { st(this).ua = ua; cdp(this, 'Network.setUserAgentOverride', { userAgent: String(ua) }); };
  Proto.loadURL = function (url) {
    var el = this, s = st(el);
    s.url = String(url);
    if (s.id == null && !s.creating) { el.setAttribute('src', s.url); return Promise.resolve(); }
    return new Promise(function (res) {
      s.loadWaiters.push(res);
      setTimeout(res, 60000);
      cmd(el, 'load', s.url).catch(function () { res(); });
    });
  };
  Proto.executeJavaScript = function (code, userGesture) { return evaluate(this, code, userGesture); };
  Proto.insertText = function (text) { return cdp(this, 'Input.insertText', { text: String(text) }).then(function () {}); };
  Proto.setZoomFactor = function (f) { st(this).zoom = Number(f) || 1; cmd(this, 'zoom', st(this).zoom); };
  Proto.getZoomFactor = function () { return st(this).zoom || 1; };
  Proto.setZoomLevel = function (l) { this.setZoomFactor(Math.pow(1.2, Number(l) || 0)); };
  Proto.getZoomLevel = function () { return Math.log(this.getZoomFactor()) / Math.log(1.2); };
  Proto.openDevTools = function () { cmd(this, 'devtools'); };
  Proto.closeDevTools = function () { cmd(this, 'closeDevtools'); };
  Proto.isDevToolsOpened = function () { return false; };
  Proto.inspectElement = function () { cmd(this, 'devtools'); };
  Proto.setAudioMuted = function (m) { st(this).muted = !!m; cmd(this, 'mute', !!m); };
  Proto.isAudioMuted = function () { return !!st(this).muted; };
  Proto.print = function () { cmd(this, 'print'); return Promise.resolve(); };
  Proto.focus = function () { cmd(this, 'focus'); };
  Proto.capturePage = function () {
    return cdp(this, 'Page.captureScreenshot', { format: 'png' }).then(function (r) {
      var data = (r && r.data) || '';
      return {
        toDataURL: function () { return 'data:image/png;base64,' + data; },
        toPNG: function () { return Uint8Array.from(atob(data), function (c) { return c.charCodeAt(0); }); },
        isEmpty: function () { return !data; },
        getSize: function () { return { width: 0, height: 0 }; },
      };
    });
  };

  // Tìm trong trang: WebView2 chưa có Find API ổn định trên mọi runtime →
  // window.find (bôi chọn kết quả) + đếm trên innerText.
  Proto.findInPage = function (text, opts) {
    var el = this, s = st(el), o = opts || {};
    var reqId = ++s.findReq;
    var newSearch = text !== s.findText;
    if (newSearch) { s.findText = text; s.findIdx = 0; }
    var forward = o.forward !== false;
    var mc = !!o.matchCase;
    var code = '(function(t,mc,back,fresh){try{if(fresh)window.getSelection().removeAllRanges();' +
      'var esc=t.replace(/[.*+?^${}()|[\\]\\\\]/g,"\\\\$&");var n=((document.body&&document.body.innerText)||"").match(new RegExp(esc,mc?"g":"gi"));' +
      'var ok=window.find(t,mc,back,true,false,false,false);return {n:n?n.length:0,ok:ok}}catch(e){return {n:0,ok:false}}})(' +
      JSON.stringify(String(text)) + ',' + mc + ',' + !forward + ',' + newSearch + ')';
    evaluate(el, code, false).then(function (r) {
      var total = (r && r.n) || 0;
      if (total) s.findIdx = newSearch ? 1 : ((s.findIdx + (forward ? 1 : -1) - 1 + total) % total) + 1;
      else s.findIdx = 0;
      var ev = new Event('found-in-page');
      ev.result = { requestId: reqId, activeMatchOrdinal: s.findIdx, matches: total, finalUpdate: true };
      el.dispatchEvent(ev);
    }).catch(function () {});
    return reqId;
  };
  Proto.stopFindInPage = function (action) {
    var s = st(this);
    s.findText = '';
    if (action !== 'keepSelection') evaluate(this, 'window.getSelection().removeAllRanges()', false).catch(function () {});
  };

  var VK = { Enter: 13, Tab: 9, Backspace: 8, Escape: 27, Space: 32, ' ': 32, Delete: 46, Left: 37, Up: 38, Right: 39, Down: 40,
    ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
  function mods(list) {
    var m = 0;
    (list || []).forEach(function (x) {
      x = String(x).toLowerCase();
      if (x === 'alt') m |= 1; else if (x === 'control' || x === 'ctrl') m |= 2; else if (x === 'meta' || x === 'command') m |= 4; else if (x === 'shift') m |= 8;
    });
    return m;
  }
  Proto.sendInputEvent = function (e) {
    var t = e && e.type;
    if (t === 'keyDown' || t === 'keyUp' || t === 'char') {
      var k = String(e.keyCode || '');
      var vk = VK[k] || (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0);
      var p = { type: t === 'keyDown' ? 'rawKeyDown' : t, key: k === 'Space' ? ' ' : k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods(e.modifiers) };
      if (t === 'char') p.text = k === 'Enter' ? '\r' : k === 'Space' ? ' ' : k;
      cdp(this, 'Input.dispatchKeyEvent', p);
      return;
    }
    var map = { mouseDown: 'mousePressed', mouseUp: 'mouseReleased', mouseMove: 'mouseMoved', mouseWheel: 'mouseWheel' };
    if (map[t]) {
      cdp(this, 'Input.dispatchMouseEvent', {
        type: map[t], x: e.x || 0, y: e.y || 0, button: e.button || (t === 'mouseMove' ? 'none' : 'left'),
        clickCount: e.clickCount || 1, deltaX: -(e.deltaX || 0), deltaY: -(e.deltaY || 0), modifiers: mods(e.modifiers),
      });
    }
  };

  // ── Vòng đời ──────────────────────────────────────────────────────────────
  function upgrade(el) {
    if (el.__s) return el;
    Object.setPrototypeOf(el, Proto);
    el.__s = { id: null, creating: null, waiters: [], loadWaiters: [], url: '', title: '', loading: false,
      canBack: false, canFwd: false, zoom: 1, muted: false, findReq: 0, findText: '', findIdx: 0, last: '', hiddenStyle: false };
    return el;
  }

  function create(el) {
    var s = st(el);
    if (s.id != null || s.creating || !el.isConnected) return;
    var src = el.getAttribute('src');
    if (!src) return; // Electron cũng chỉ tạo guest khi có src
    s.url = src;
    s.lastSrc = src;
    live.add(el);
    if (ro) ro.observe(el);
    kick();
    s.creating = inv('wv_create', { opts: {
      partition: el.getAttribute('partition') || '',
      src: src,
      useragent: el.getAttribute('useragent') || '',
      rect: rectOf(el),
    } }).then(function (id) {
      s.creating = null;
      if (!live.has(el)) { inv('wv_destroy', { id: id }); return; }
      s.id = id;
      byId.set(id, el);
      if (s.wantConsole) inv('wv_cmd', { id: id, cmd: 'console', arg: true });
      s.waiters.splice(0).forEach(function (w) { w.res(id); });
      kick();
      var ev = new Event('did-attach'); el.dispatchEvent(ev);
    }, function (err) {
      s.creating = null;
      console.error('[webview] tạo guest lỗi', err);
      s.waiters.splice(0).forEach(function (w) { w.rej(new Error(String(err))); });
    });
  }

  function destroy(el) {
    var s = st(el);
    live.delete(el);
    if (ro) ro.unobserve(el);
    if (s.id != null) { inv('wv_destroy', { id: s.id }); byId.delete(s.id); s.id = null; s.last = ''; }
    // Còn đang tạo: create() tự huỷ khi xong (live không còn el).
  }

  /** Toạ độ VẬT LÝ trong cửa sổ, hoặc null khi phần tử không nhìn thấy. */
  function rectOf(el) {
    if (!el.isConnected) return null;
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return null;
    if (el.__s && el.__s.hiddenStyle) return null;
    var d = window.devicePixelRatio || 1;
    return { x: r.left * d, y: r.top * d, w: r.width * d, h: r.height * d };
  }

  // ── Đồng bộ vị trí guest ─────────────────────────────────────────────────
  // KHÔNG đo mỗi khung hình mãi mãi: getBoundingClientRect ép trình duyệt tính
  // lại bố cục, và mỗi lần vị trí đổi là một lần dời/đổi cỡ WebView2 con (nháy
  // trắng). Chỉ đo từng khung trong ACTIVE_FRAMES khung sau một tín hiệu có thể
  // làm dời chỗ (DOM/class/style đổi, resize, cuộn, transition/animation,
  // ResizeObserver) — còn đang dời thì gia hạn. Ngoài ra một lượt đo POLL_MS
  // làm lưới an toàn cho thay đổi bố cục không phát tín hiệu nào.
  var ACTIVE_FRAMES = 20;
  var POLL_MS = 500;
  var framesLeft = 0;
  var rafOn = false;
  var boundsSeq = 0;

  function check() {
    var moved = false;
    live.forEach(function (el) {
      var s = st(el);
      var cs = getComputedStyle(el);
      s.hiddenStyle = cs.visibility === 'hidden' || cs.display === 'none';
      if (s.id == null) return;
      var r = rectOf(el);
      var key = r ? [Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)].join(',') : 'hidden';
      if (key !== s.last) {
        s.last = key;
        moved = true;
        // seq: lệnh chạy bất đồng bộ phía Rust, có thể tới lệch thứ tự → Rust bỏ lệnh cũ.
        inv('wv_bounds', { id: s.id, rect: r, seq: ++boundsSeq }).catch(function () {});
      }
    });
    return moved;
  }

  function frame() {
    rafOn = false;
    if (!live.size) { framesLeft = 0; return; }
    if (check()) framesLeft = Math.max(framesLeft, ACTIVE_FRAMES);
    if (framesLeft-- > 0) { rafOn = true; requestAnimationFrame(frame); }
  }

  function kick() {
    framesLeft = ACTIVE_FRAMES;
    if (!rafOn && live.size) { rafOn = true; requestAnimationFrame(frame); }
  }

  var ro = typeof ResizeObserver === 'function' ? new ResizeObserver(kick) : null;
  addEventListener('resize', kick);
  addEventListener('scroll', kick, { capture: true, passive: true });
  ['transitionrun', 'transitionend', 'animationstart', 'animationend'].forEach(function (t) {
    document.addEventListener(t, kick, true);
  });
  document.addEventListener('visibilitychange', kick);
  setInterval(function () { if (!rafOn && live.size && check()) kick(); }, POLL_MS);
  new MutationObserver(kick).observe(document, { attributes: true, subtree: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });

  function scan(node, fn) {
    if (node.nodeType !== 1) return;
    if (node.localName === 'webview') fn(node);
    if (node.querySelectorAll) node.querySelectorAll('webview').forEach(fn);
  }

  new MutationObserver(function (recs) {
    recs.forEach(function (rec) {
      if (rec.type === 'attributes') {
        var el = rec.target;
        if (el.localName !== 'webview') return;
        upgrade(el);
        var src = el.getAttribute('src');
        var s = st(el);
        if (s.id == null && !s.creating) create(el);
        else if (src && src !== s.lastSrc) { s.lastSrc = src; el.loadURL(src); }
        return;
      }
      kick();
      rec.removedNodes.forEach(function (n) { scan(n, function (el) { if (!el.isConnected && el.__s) destroy(el); }); });
      rec.addedNodes.forEach(function (n) { scan(n, function (el) { upgrade(el); if (el.isConnected) create(el); }); });
    });
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });

  var ce = Document.prototype.createElement;
  Document.prototype.createElement = function (name) {
    var el = ce.apply(this, arguments);
    if (typeof name === 'string' && name.toLowerCase() === 'webview') upgrade(el);
    return el;
  };

  // Sự kiện từ Rust (guest_events.rs).
  window.__dvbxWv = function (id, name, p) {
    var el = byId.get(id);
    if (!el) return;
    var s = st(el);
    switch (name) {
      case 'did-navigate': case 'did-navigate-in-page': s.url = p.url; break;
      case 'page-title-updated': s.title = p.title; break;
      case '__history': s.canBack = p.canGoBack; s.canFwd = p.canGoForward; return;
      case 'did-start-loading': s.loading = true; break;
      case 'did-stop-loading': s.loading = false; s.loadWaiters.splice(0).forEach(function (f) { f(); }); break;
      case 'will-navigate': if (p.url) s.url = s.url || p.url; break;
    }
    var ev = new Event(name);
    for (var k in p) { try { ev[k] = p[k]; } catch (e) {} }
    el.dispatchEvent(ev);
  };

  // ── window.workspace (thay electron/preload.cjs) ─────────────────────────
  var chans = {};
  window.__dvbxChan = function (c, p) {
    (chans[c] || new Set()).forEach(function (cb) { try { cb(p); } catch (e) { console.error(e); } });
  };
  function on(c) {
    return function (cb) { (chans[c] = chans[c] || new Set()).add(cb); return function () { chans[c].delete(cb); }; };
  }
  function elOf(id) {
    var el = byId.get(id);
    if (!el) throw new Error('guest ' + id + ' không còn');
    return el;
  }

  window.workspace = {
    isDesktop: true,
    version: 'tauri',
    config: {},
    clearSession: function (partition) { return inv('ws_clear_session', { partition: partition }); },
    focusHost: function () { return inv('ws_focus_host'); },
    execInFrames: function (id, code) {
      var el;
      try { el = elOf(id); } catch (e) { return Promise.resolve({ ok: false, error: 'gone' }); }
      if (typeof code !== 'string') return Promise.resolve({ ok: false, error: 'bad code' });
      var deadline = function (p) { return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error('timeout')); }, 6000); })]); };
      var main = deadline(evaluate(el, code, true)).then(function (v) { return { url: st(el).url, value: v }; }, function () { return null; });
      var subs = cdp(el, 'Page.getFrameTree').then(function (r) {
        var out = [];
        (function walk(n) { (n.childFrames || []).forEach(function (c) { out.push(c.frame); walk(c); }); })((r && r.frameTree) || {});
        return Promise.all(out.filter(function (f) { return /^https?:/.test(f.url || ''); }).map(function (f) {
          return deadline(cdp(el, 'Page.createIsolatedWorld', { frameId: f.id, worldName: 'dbx-exec', grantUniveralAccess: true })
            .then(function (w) { return evaluate(el, code, true, w.executionContextId); }))
            .then(function (v) { return { url: f.url, value: v }; }, function () { return null; });
        }));
      }).catch(function () { return []; });
      return Promise.all([main, subs]).then(function (x) {
        return { ok: true, frames: [x[0]].concat(x[1]).filter(Boolean) };
      });
    },
    captureScreen: function (rect, guestIds) {
      // Như v1: chụp tối đa 2 guest đang hiện; không có guest thì chụp vùng pane của cửa sổ chính.
      var limit = function (p) { return Promise.race([p, new Promise(function (res) { setTimeout(function () { res(null); }, 8000); })]); };
      return Promise.all((guestIds || []).slice(0, 2).map(function (id) {
        var el = byId.get(id);
        if (!el) return null;
        return limit(cdp(el, 'Page.captureScreenshot', { format: 'jpeg', quality: 75 })
          .then(function (r) { return { kind: 'web', url: st(el).url, data: r.data }; }, function () { return null; }));
      })).then(function (shots) {
        shots = shots.filter(Boolean);
        if (shots.length || !rect || !(rect.width > 0) || !(rect.height > 0)) return { ok: true, shots: shots };
        return inv('ws_capture_app', { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }).then(function (r) {
          return { ok: true, shots: r && r.ok && r.data ? [{ kind: 'app', data: r.data }] : [] };
        }, function (e) { return { ok: false, error: String(e), shots: [] }; });
      });
    },
    wheel: function (id, x, y, dx, dy) {
      var el;
      try { el = elOf(id); } catch (e) { return Promise.resolve({ ok: false, error: 'gone' }); }
      return cdp(el, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: x, y: y, deltaX: dx, deltaY: dy })
        .then(function () { return { ok: true, via: 'cdp' }; }, function (e) { return { ok: false, error: String(e) }; });
    },
    exportGoogleDoc: function (id) { return inv('ws_google_export', { id: Number(id), links: false }); },
    googleLinks: function (id) { return inv('ws_google_export', { id: Number(id), links: true }); },
    setNotifMuted: function (partitions, allMuted) {
      return inv('ws_set_notif_muted', { partitions: Array.isArray(partitions) ? partitions.filter(function (p) { return typeof p === 'string'; }) : [], all: !!allMuted });
    },
    fetchImage: function (partition, url) { return inv('ws_fetch_image', { partition: String(partition || ''), url: String(url || '') }); },
    sendKey: function (partition, keyCode) { return inv('ws_send_key', { partition: partition, keyCode: keyCode }); },
    encryptSecret: function (plain) { return inv('ws_encrypt', { plain: String(plain || '') }); },
    decryptSecret: function (b64) { return inv('ws_decrypt', { b64: String(b64 || '') }); },
    openExternal: function (url) { return inv('ws_open_external', { url: String(url) }); },
    // Mở link ra Chrome ngoài (đang mở → tab mới; chưa mở → bật Chrome; không có Chrome → trình duyệt mặc định).
    openInChrome: function (url) { return inv('ws_open_chrome', { url: String(url) }); },
    onOpenRequest: on('workspace:openRequest'),
    onOpenInApp: on('workspace:openInApp'),
    onOpenInBrowserTab: on('workspace:openInBrowserTab'),
    onOpenInLinksTab: on('workspace:openInLinksTab'),
    onBrowserKey: on('browser:key'),
    onShortcut: on('desktop:shortcut'),
    // File mở lúc khởi động nguội nằm chờ ở Rust: giao cho người đăng ký đầu tiên.
    onOpenLocalFile: function (cb) {
      var off = on('desktop:openLocalFile')(cb);
      inv('app_take_open_file').then(function (p) { if (p) cb(p); }, function () {});
      return off;
    },
    htmlToPdf: function (html) { return inv('ws_html_to_pdf', { html: typeof html === 'string' ? html : '' }); },
    openRemote: function (payload) {
      var p = payload || {};
      // UltraViewer không nhận ID qua dòng lệnh: chép sẵn ID để người dùng dán (như v1).
      var pre = p.kind === 'ultraviewer' && typeof p.address === 'string'
        ? navigator.clipboard.writeText(p.address.trim()).catch(function () {}) : Promise.resolve();
      return pre.then(function () {
        return inv('ws_open_remote', { payload: { kind: typeof p.kind === 'string' ? p.kind : null, address: typeof p.address === 'string' ? p.address : null } });
      });
    },
    copyText: function (t) {
      return navigator.clipboard.writeText(String(t)).then(function () { return { ok: true }; }, function (e) { return { ok: false, error: String(e) }; });
    },
    pathForFile: function () { return ''; },
    setFloatInset: function (px) { inv('tf_inset', { px: Number(px) || 0 }).catch(function () {}); },
    // Dịch nhanh nổi (src/translate.rs). Lệnh tf_* chỉ được chấp nhận từ view `tf`.
    translateFloat: {
      init: function (pos) { return inv('tf_init', { pos: pos || null }); },
      setSize: function (w, h) { inv('tf_size', { w: Number(w), h: Number(h) }).catch(function () {}); },
      setOpen: function (open) { inv('tf_open', { open: !!open }).catch(function () {}); },
      dragStart: function () { inv('tf_drag_start').catch(function () {}); },
      dragMove: function (dx, dy) { inv('tf_drag_move', { dx: Number(dx), dy: Number(dy) }).catch(function () {}); },
      dragEnd: function () { return inv('tf_drag_end'); },
      onState: on('tf:state'),
    },
    openTerminalWindow: function (payload) {
      var p = payload || {};
      return inv('ws_open_terminal', { id: String(p.id || ''), title: typeof p.title === 'string' ? p.title : null });
    },
    onDevToolsRequest: on('devtools:request'),
    onDevToolsClosed: on('devtools:closed'),
    devtoolsClaim: function () {},
    devtoolsOpen: function (id) { return inv('wv_cmd', { id: id, cmd: 'devtools', arg: null }).then(function () { return { ok: true }; }); },
    devtoolsBounds: function () {},
    devtoolsClose: function (id) { return inv('wv_cmd', { id: id, cmd: 'closeDevtools', arg: null }).then(function () { return { ok: true }; }); },
    readZaloCookies: function (partition, names) { return inv('ws_cookies', { partition: partition, names: names || null }); },
  };

  // Ctrl+Shift+Y trong trang chính / bảng dịch: bật/tắt dịch nhanh (guest bắt ở Rust).
  window.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyY')) return;
    e.preventDefault();
    var sel = '';
    try { sel = String(window.getSelection ? window.getSelection() : ''); } catch (x) {}
    inv('tf_toggle', { text: sel || null }).catch(function () {});
  }, true);

  // ── Cảnh báo critical của Monitor: nháy taskbar khi cửa sổ không ở trước mặt ──
  window.desktopAlert = {
    critical: function (title, body) { inv('app_alert_critical', { title: String(title), body: String(body) }).catch(function () {}); },
    onOpen: on('alert:open'),
  };

  // ── Vòng đời app (nút Cập nhật / Nạp lại sạch / chế độ server) ──────────────
  window.desktopUpdate = {
    relaunch: function () { return inv('app_relaunch'); },
    hardReload: function (opts) { return inv('app_hard_reload', { opts: opts || {} }); },
    getServerMode: function () { return inv('app_server_mode'); },
    setServerMode: function (mode) { return inv('app_set_server_mode', { mode: String(mode || '') }); },
  };

  // ── Cài đặt tải file (bảng ⚙ trên thanh tiêu đề) ───────────────────────────
  window.downloadPrefs = {
    get: function () { return inv('dl_prefs_get'); },
    set: function (payload) { return inv('dl_prefs_set', { payload: payload || {} }); },
    pickDir: function () { return inv('dl_prefs_pick_dir'); },
    openDir: function () { return inv('dl_prefs_open_dir'); },
  };

  // ── window.browserExt: extension của tab Browser (src/extensions.rs) ──────
  window.browserExt = {
    list: function () { return inv('ext_list', {}); },
    pickDir: function () { return inv('ext_pick_dir', {}); },
    add: function (dirPath) { return inv('ext_add', { path: String(dirPath || '') }); },
    toggle: function (dirPath, enabled) { return inv('ext_toggle', { path: String(dirPath || ''), enabled: !!enabled }); },
    remove: function (dirPath) { return inv('ext_remove', { path: String(dirPath || '') }); },
    reload: function () { return inv('ext_reload', {}); },
    openDir: function () { return inv('ext_open_dir', {}); },
    onNavigate: on('browserExt:navigate'),
    onOpenTab: on('browserExt:openTab'),
  };
  window.browserExtCookies = {
    get: function (partition, domain, names) {
      return inv('ext_cookies', { partition: String(partition || ''), domain: String(domain || ''), names: names || null });
    },
  };
})();
