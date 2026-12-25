'use client';

// API-preview panel for the Google tab — hiển thị nội dung một file Drive
// PRIVATE ngay trong app, KHÔNG qua giao diện web của Google (webview không
// đăng nhập được vì Google chặn embedded browser). Server tải/export nội dung
// bằng token drive.readonly rồi trả descriptor (lib/google.ts → gPreview):
//   sheets → Sheets/xlsx: mỗi sheet một trang, thanh tab chuyển
//   html   → Docs thành HTML, docx qua mammoth, text/json thành <pre>
//   iframe → PDF (và Slides export PDF)     img → ảnh
//   none   → loại chưa hỗ trợ → chỉ còn nút mở browser / tải về
//
// MULTI-ACCOUNT FALLBACK: quyền Drive tính theo TỪNG FILE — cùng thư mục vẫn
// có file account này thấy, account kia không. Fail với account đang chọn →
// tự thử lần lượt các account còn lại; account nào đọc được thì dùng (hiện
// ghi chú). Chỉ để XEM — nút ✏️ mở editor thật.
//
// NGOẠI LỆ — SỬA Ô GOOGLE SHEETS: Google Sheets gốc (không phải .xlsx) mà tài
// khoản có quyền sửa VÀ đã cấp scope `spreadsheets` thì hiện thanh sửa ô phía
// trên bảng: bấm một ô → thanh nạp nội dung GỐC của ô (công thức ra công thức,
// hỏi lại Google chứ không tin bản export) → Enter ghi qua Sheets API.
//   · Bảng vẫn nằm trong iframe sandbox, nhưng thêm allow-scripts để chạy một
//     đoạn script nhỏ báo ô nào được bấm (postMessage). KHÔNG allow-same-origin:
//     trang trong khung không đụng được app, và tin nó gửi ra chỉ CHỌN ô — ghi
//     luôn cần người dùng bấm Enter/Lưu ở thanh sửa của app.
//   · Mỗi lần ghi đúng một ô. Ô khác phụ thuộc ô vừa sửa (công thức) không tự
//     tính lại trong bản xem trước — bấm ⟳ để tải lại.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  gPreview, gDownloadUrl, gSheetCell, gSheetUpdate, withAuthuser,
  type GPreview, type GoogleAccount,
} from '@/lib/google';

/** Địa chỉ một ô — kiểm lại mọi thứ khung gửi ra trước khi dùng. */
const CELL_RE = /^[A-Z]{1,3}[1-9]\d{0,6}$/;

/** Gắn vào cuối HTML của sheet khi được phép sửa: báo ô được bấm, nhận lệnh tô
 *  ô đang chọn / thay chữ ô vừa lưu. Không tự ghi gì cả. */
const EDIT_SCRIPT = `<style>
  td[data-a]{cursor:cell}
  td[data-a]:hover{box-shadow:inset 0 0 0 1px #a8c7fa}
  td.sel,td.sel:hover{outline:2px solid #1a73e8;outline-offset:-2px;box-shadow:none}
</style><script>(function(){
  var sel=null;
  function find(a){return /^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(a)?document.querySelector('td[data-a="'+a+'"]'):null;}
  function mark(td){if(sel)sel.classList.remove('sel');sel=td;if(td)td.classList.add('sel');}
  document.addEventListener('click',function(e){
    var td=e.target&&e.target.closest?e.target.closest('td[data-a]'):null;
    if(!td)return;
    parent.postMessage({src:'gp-sheet',type:'cell',a:td.getAttribute('data-a'),text:td.textContent||''},'*');
  });
  window.addEventListener('message',function(e){
    if(e.source!==parent)return;
    var d=e.data||{};
    if(d.type==='sel')mark(d.a?find(d.a):null);
    if(d.type==='set'){var td=find(d.a);if(td)td.textContent=String(d.text);}
  });
})();</script>`;

/** Ô đang chọn trên thanh sửa. */
interface Sel {
  a: string;
  /** Nội dung gốc lúc nạp — null = đang hỏi Google, chưa cho gõ. */
  orig: string | null;
}

interface Props {
  /** Account đang chọn trên toolbar — thử đầu tiên. */
  accountId: string;
  /** Mọi account đã đăng nhập DevBox — fallback khi account chính không đọc được. */
  accounts: GoogleAccount[];
  fileId: string;
  /** Tên hiển thị ban đầu (server trả tên chuẩn sau khi tải). */
  name: string;
  /** webViewLink gốc — editUrl dựng theo account THỰC SỰ đọc được (authuser). */
  webViewLink?: string;
  /** Tab này có đang được xem không — xem GoogleDocViewer: mọi tab mount song
   *  song để giữ nội dung đã tải, chỉ tab đang xem hiện ra và nhận Esc. */
  active?: boolean;
  onClose: () => void;
  /** Mở editor thật NGAY TRONG APP (webview) — cần phiên nhúng đã đăng nhập
   *  Google (nút Ⓖ trong viewer). Absent khi chạy browser thường. */
  onOpenWeb?: (editUrl: string) => void;
  /** Mời tài khoản này cấp scope `spreadsheets` (consent lại). Absent = ẩn nút. */
  onGrantSheets?: (account: GoogleAccount) => void;
}

export default function GoogleFilePreview({ accountId, accounts, fileId, name, webViewLink, active = true, onClose, onOpenWeb, onGrantSheets }: Props) {
  const [preview, setPreview] = useState<GPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** Account thực sự đọc được file (có thể khác account đang chọn). */
  const [usedId, setUsedId] = useState(accountId);
  /** Đang thử account thứ mấy (hiện trạng thái khi fallback). */
  const [tryingEmail, setTryingEmail] = useState<string | null>(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  /** Bấm ⟳ → tải lại nội dung (công thức phụ thuộc ô vừa sửa mới tính lại). */
  const [reloadKey, setReloadKey] = useState(0);

  // ── Sửa ô ──
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [sel, setSel] = useState<Sel | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [fxMsg, setFxMsg] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  /** Ô đã lưu trong phiên này, theo sheet — khung tải lại (đổi tab sheet) thì
   *  HTML quay về bản export cũ, phải phát lại các ô đã sửa. */
  const editsRef = useRef<Record<number, Record<string, string>>>({});
  /** Bản mới nhất cho listener message (đăng ký một lần). */
  const live = useRef({ sel, draft, saving });
  live.current = { sel, draft, saving };
  const lastFile = useRef(fileId);

  useEffect(() => {
    let alive = true;
    setPreview(null); setErr(null); setUsedId(accountId);
    // Đổi FILE mới về sheet đầu; tải lại cùng file thì đứng nguyên sheet đang xem.
    if (lastFile.current !== fileId) { lastFile.current = fileId; setSheetIdx(0); }
    // Nội dung sắp tải là bản mới nhất của Google → các ô đã sửa nằm sẵn trong đó.
    editsRef.current = {};
    setSel(null); setDraft(''); setFxMsg(null);

    (async () => {
      // Account đang chọn trước, rồi tới các account còn lại.
      const order = [
        ...accounts.filter((a) => a.id === accountId),
        ...accounts.filter((a) => a.id !== accountId),
      ];
      let firstErr: string | null = null;
      for (const acc of order) {
        if (!alive) return;
        setTryingEmail(acc.email ?? acc.id);
        try {
          const p = await gPreview(acc.id, fileId);
          if (!alive) return;
          setUsedId(acc.id);
          setPreview(p);
          setTryingEmail(null);
          return;
        } catch (e) {
          firstErr ??= (e as Error).message;
        }
      }
      if (!alive) return;
      setTryingEmail(null);
      setErr(
        (firstErr ?? 'Không đọc được file.') +
        (order.length > 1 ? `\n(Đã thử cả ${order.length} tài khoản đang đăng nhập.)` : ''),
      );
    })();

    return () => { alive = false; };
  }, [accountId, accounts, fileId, reloadKey]);

  const edit = preview?.kind === 'sheets' ? preview.edit : undefined;
  const usedAccount = accounts.find((a) => a.id === usedId);
  /** Sửa được ngay: Sheets gốc + tài khoản có quyền sửa file + đã có scope. */
  const canEdit = !!edit?.canEdit && usedAccount?.canEditSheets === true;
  const sheetName = preview?.kind === 'sheets' ? preview.sheets[sheetIdx]?.name ?? '' : '';

  const post = useCallback((msg: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage(msg, '*');
  }, []);

  /** Chọn một ô: tô trong khung, rồi hỏi Google nội dung GỐC của nó. */
  const selectCell = useCallback((a: string, shown: string) => {
    if (!edit) return;
    setSel({ a, orig: null }); setDraft(shown); setFxMsg(null);
    post({ type: 'sel', a });
    gSheetCell(usedId, edit.fileId, sheetName, a).then(
      ({ raw }) => {
        // Người dùng có thể đã bấm sang ô khác trong lúc chờ.
        if (live.current.sel?.a !== a) return;
        setSel({ a, orig: raw }); setDraft(raw);
      },
      (e) => {
        if (live.current.sel?.a !== a) return;
        setSel(null); post({ type: 'sel', a: '' });
        setFxMsg({ kind: 'err', text: (e as Error).message });
      },
    );
  }, [edit, usedId, sheetName, post]);

  // Khung báo ô được bấm.
  useEffect(() => {
    if (!canEdit) return;
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      const d = e.data as { src?: unknown; type?: unknown; a?: unknown; text?: unknown } | null;
      if (!d || d.src !== 'gp-sheet' || d.type !== 'cell') return;
      if (typeof d.a !== 'string' || !CELL_RE.test(d.a)) return;
      const cur = live.current;
      if (cur.saving) return;
      if (cur.sel && cur.sel.a === d.a) return;
      // Đang gõ dở ô khác: KHÔNG tự lưu (ghi ngoài ý muốn) và không lặng lẽ bỏ.
      if (cur.sel && cur.sel.orig !== null && cur.draft !== cur.sel.orig) {
        setFxMsg({ kind: 'warn', text: `${cur.sel.a} chưa lưu — Enter lưu hoặc Esc bỏ trước khi chọn ô khác` });
        return;
      }
      selectCell(d.a, typeof d.text === 'string' ? d.text : '');
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [canEdit, selectCell]);

  /** Khung vừa tải (lần đầu / đổi tab sheet): phát lại ô đã sửa + ô đang chọn. */
  const onFrameLoad = () => {
    if (!canEdit) return;
    for (const [a, text] of Object.entries(editsRef.current[sheetIdx] ?? {})) post({ type: 'set', a, text });
    if (sel) post({ type: 'sel', a: sel.a });
  };

  const cancelEdit = () => {
    setSel(null); setDraft(''); setFxMsg(null);
    post({ type: 'sel', a: '' });
  };

  const save = async () => {
    if (!edit || !sel || sel.orig === null || saving) return;
    if (draft === sel.orig) { setFxMsg({ kind: 'ok', text: 'Không có gì thay đổi.' }); return; }
    const { a } = sel;
    setSaving(true); setFxMsg(null);
    try {
      const { text } = await gSheetUpdate(usedId, edit.fileId, sheetName, a, draft);
      (editsRef.current[sheetIdx] ??= {})[a] = text;
      post({ type: 'set', a, text });
      setSel({ a, orig: draft });
      setFxMsg({ kind: 'ok', text: `✓ Đã lưu ${a} · công thức phụ thuộc: bấm ⟳ để tính lại` });
    } catch (e) {
      setFxMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  /** Có thay đổi chưa lưu (và đã biết nội dung gốc để so). */
  const dirty = !!sel && sel.orig !== null && draft !== sel.orig;

  // Nội dung gốc về tới là đưa con trỏ vào thanh công thức ngay — bấm ô rồi gõ
  // luôn, không phải bấm thêm lần nữa (tiêu điểm đang nằm trong khung bảng).
  const loadedCell = sel && sel.orig !== null ? sel.a : null;
  useEffect(() => {
    const el = inputRef.current;
    if (!loadedCell || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [loadedCell]);

  // Ô nhiều dòng: thanh tự cao lên theo nội dung (tối đa ~5 dòng), không có tay kéo.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, [draft, canEdit]);

  const changeSheet = (i: number) => {
    setSheetIdx(i); setSel(null); setDraft(''); setFxMsg(null);
  };

  // Esc đóng panel.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onClose]);

  const title = preview?.name ?? name;
  const usedAcc = accounts.find((a) => a.id === usedId);
  const usedByOther = preview && usedId !== accountId;
  const editUrl = webViewLink ? withAuthuser(webViewLink, usedAcc?.email) : undefined;

  return (
    /* `hidden` chứ không unmount: nội dung đã tải qua API (sheet vài MB, PDF)
       giữ nguyên, quay lại tab là thấy ngay chứ không tải lại. */
    <div className="g-viewer" hidden={!active}>
      <div className="ws-view" style={{ display: 'flex' }}>
        <div className="ws-toolbar">
          <div className="ws-title">
            <span className={`ws-dot ws-dot--${preview ? 'ready' : 'loading'}`} />
            <span className="ws-title-text" title={title}>{title}</span>
            <span className="small" style={{ color: 'var(--muted)', marginLeft: 8 }}>
              {canEdit ? 'xem qua API · bấm ô để sửa' : 'xem qua API · chỉ đọc'}{usedByOther ? ` · bằng ${usedAcc?.email ?? usedId}` : ''}
            </span>
          </div>
          {/* .ws-toolbar button mặc định là ô vuông 30px CHỈ vừa một icon — nút có chữ
              phải mang .gp-act (rộng theo nội dung), không thì chữ tràn ra đè lên nhau. */}
          <div className="ws-actions gp-actions">
            {edit?.canEdit && !canEdit && usedAccount && onGrantSheets && (
              <button className="gp-act gp-act--primary" onClick={() => onGrantSheets(usedAccount)}
                title={`${usedAccount.email ?? usedAccount.id} có quyền sửa file này nhưng DevBox chưa được cấp quyền Google Sheets — consent lại một lần là sửa ô được ngay ở đây`}>
                <span aria-hidden>🔓</span> Cấp quyền sửa Sheets
              </button>
            )}
            {onOpenWeb && editUrl && (
              <button className="gp-act" onClick={() => onOpenWeb(editUrl)} title="Mở editor thật của Google ngay trong app — cần phiên nhúng đã đăng nhập (nút Ⓖ)">
                <span aria-hidden>✏️</span> Sửa trong app
              </button>
            )}
            {editUrl && (
              <button className="gp-act" onClick={() => window.open(editUrl, '_blank')} title="Sửa bằng editor thật của Google trên browser ngoài">
                <span aria-hidden>↗</span> Mở browser
              </button>
            )}
            <span className="gp-act-sep" aria-hidden />
            {preview && (
              <button onClick={() => setReloadKey((k) => k + 1)} title="Tải lại nội dung mới nhất từ Google">⟳</button>
            )}
            <a className="gp-dl" href={gDownloadUrl(usedId, fileId)} download title="Tải về máy (Docs→.docx, Sheets→.xlsx, Slides→.pdf; file thường tải nguyên gốc) — tự lưu vào thư mục Downloads">⬇</a>
            <button onClick={onClose} title="Đóng (Esc)">✕</button>
          </div>
        </div>

        {usedByOther && (
          <div className="g-viewer-hint">
            Tài khoản đang chọn không đọc được file này — đang hiển thị bằng quyền của
            <b> {usedAcc?.email ?? usedId}</b>.
          </div>
        )}

        <div className="ws-canvas gp-canvas">
          {!preview && !err && (
            <div className="ws-overlay">
              <div className="ws-spinner" />
              <p>Đang tải nội dung {name}…{tryingEmail ? ` (thử ${tryingEmail})` : ''}</p>
            </div>
          )}
          {err && (
            <div className="ws-overlay">
              <div className="ws-overlay-ico">🔌</div>
              <h3>Không xem trước được</h3>
              <p className="ws-muted" style={{ whiteSpace: 'pre-wrap' }}>{err}</p>
              {editUrl && <button className="ws-retry" onClick={() => window.open(editUrl, '_blank')}>Mở trên browser</button>}
            </div>
          )}
          {preview?.kind === 'sheets' && (
            <div className="gp-sheets">
              {preview.sheets.length > 1 && (
                <div className="gp-sheettabs" role="tablist" aria-label="Sheets">
                  {preview.sheets.map((s, i) => (
                    <button key={`${i}-${s.name}`} role="tab" aria-selected={i === sheetIdx}
                      className={`gp-sheettab${i === sheetIdx ? ' on' : ''}`}
                      onClick={() => changeSheet(i)}>
                      {s.name}
                    </button>
                  ))}
                </div>
              )}
              {canEdit && (
                /* Thanh công thức kiểu bảng tính: [ô] ✕ ✓ fx [nội dung]. Nền trắng liền
                   với tab sheet đang chọn và với bảng bên dưới. ✕ ✓ đứng yên một chỗ
                   (mờ khi chưa có gì để lưu) — không nhảy bố cục khi bắt đầu gõ. */
                <div className={`gp-fx${sel ? ' is-editing' : ''}`}>
                  <span className="gp-fx-addr" title="Ô đang chọn">{sel?.a ?? ''}</span>
                  <button type="button" className="gp-fx-btn gp-fx-cancel" onClick={cancelEdit}
                    disabled={!sel || saving} title="Bỏ (Esc)" aria-label="Bỏ thay đổi">✕</button>
                  <button type="button" className="gp-fx-btn gp-fx-ok" onClick={() => void save()}
                    disabled={!dirty || saving} title="Lưu vào Google Sheets (Enter)" aria-label="Lưu ô">
                    {saving ? <span className="spinner" aria-hidden /> : '✓'}
                  </button>
                  <span className="gp-fx-glyph" aria-hidden>fx</span>
                  <textarea
                    ref={inputRef}
                    className="gp-fx-input"
                    rows={1}
                    spellCheck={false}
                    value={draft}
                    disabled={!sel || sel.orig === null || saving}
                    placeholder={sel ? (sel.orig === null ? 'Đang lấy nội dung ô…' : '') : 'Bấm một ô trong bảng để sửa'}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      // Chặn lan ra window: Esc ở đây là bỏ sửa, không phải đóng cả panel.
                      e.stopPropagation();
                      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { e.preventDefault(); void save(); }
                      else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
                    }}
                    title="Enter = lưu · Shift+Enter = xuống dòng trong ô · Esc = bỏ. Gõ như trong Sheets: =SUM(A1:A3) là công thức, để trống là xoá ô."
                  />
                  {fxMsg && fxMsg.kind !== 'err' ? (
                    <span className={`gp-fx-note gp-fx-note--${fxMsg.kind}`} title={fxMsg.text}>{fxMsg.text}</span>
                  ) : dirty ? (
                    <span className="gp-fx-note">Enter lưu · Esc bỏ</span>
                  ) : null}
                </div>
              )}
              {fxMsg?.kind === 'err' && <div className="gp-fx-err" role="alert">{fxMsg.text}</div>}
              <iframe
                ref={frameRef}
                className="gp-frame"
                // allow-scripts CHỈ khi sửa được, và không bao giờ kèm allow-same-origin.
                sandbox={canEdit ? 'allow-scripts' : ''}
                onLoad={onFrameLoad}
                srcDoc={(preview.sheets[sheetIdx]?.html ?? '') + (canEdit ? EDIT_SCRIPT : '')}
                title={`${title} — ${preview.sheets[sheetIdx]?.name ?? ''}`}
              />
            </div>
          )}
          {preview?.kind === 'html' && (
            <iframe className="gp-frame" sandbox="" srcDoc={preview.html} title={title} />
          )}
          {preview?.kind === 'iframe' && (
            <iframe className="gp-frame" src={preview.src} title={title} />
          )}
          {preview?.kind === 'img' && (
            <div className="gp-imgwrap"><img className="gp-img" src={preview.src} alt={title} /></div>
          )}
          {preview?.kind === 'none' && (
            <div className="ws-overlay">
              <div className="ws-overlay-ico">🗎</div>
              <h3>Chưa hỗ trợ xem trước loại file này</h3>
              <p className="ws-muted">{preview.mimeType}</p>
              <div style={{ display: 'flex', gap: 8 }}>
                {editUrl && <button className="ws-retry" onClick={() => window.open(editUrl, '_blank')}>Mở trên browser</button>}
                <a className="ws-retry" href={gDownloadUrl(usedId, fileId)} download style={{ textDecoration: 'none' }}>⬇ Tải về</a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
