'use client';

// Tab Office › Excel: mở / sửa / lưu file .xlsx và .csv bằng giao diện kiểu
// Microsoft Excel (Univer — components/sheet/UniverPane + ExcelRibbon).
//
// File này chỉ là PHẦN VỎ quanh bảng tính: cổng bật/tắt tool, màn hình chào
// (file gần đây, chọn file, tạo file mới), mở bằng Excel trên máy, và dò file
// bị chương trình khác sửa. Toàn bộ dữ liệu bảng tính, thay đổi chưa lưu và việc
// lưu nằm trong UniverPane.
//
// Trước đây còn một "lưới tự dựng" (bảng HTML + op log) chạy song song và là
// mặc định. Đã bỏ: hai giao diện giữ thay đổi chưa lưu ở hai nơi khác nhau, và
// lưới cũ vẽ sai khi có dòng/cột cố định. Univer vẽ bằng canvas, có sẵn freeze,
// lọc, sắp xếp, tìm/thay, công thức, undo/redo, file lớn.

import { useCallback, useEffect, useRef, useState } from 'react';
import FolderPicker from './FolderPicker';
import OfficeNewFileModal from './OfficeNewFileModal';
import UniverPane from './sheet/UniverPane';
import {
  createSheetFile,
  fetchSheetFlags,
  openSheetExternal,
  statSheetFile,
  type SheetFlags,
} from '@/lib/sheet';
import { confirmDialog } from '@/lib/dialog';

const RECENT_KEY = 'sheet.recent';
const RECENT_MAX = 10;
const OPENABLE = /\.(xlsx|csv)$/i;

function loadRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveRecent(list: string[]) {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
  } catch { /* quota/private mode — recents are a nicety */ }
}

const dirOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '');

/** File đang mở — chỉ phần vỏ cần biết; nội dung do UniverPane tự đọc. */
interface OpenFile { path: string; kind: 'xlsx' | 'csv'; mtimeMs: number; sizeBytes: number }

/**
 * Editor này là MỘT tài liệu. Mở nhiều file = mount nhiều instance (xem
 * OfficeWorkspace) — mọi state file nằm trong đây nên các tab hoàn toàn độc lập.
 */
export interface SheetWorkspaceProps {
  /** Mở sẵn file này lúc mount (tab được tạo từ "Mở bảng tính"); bỏ trống → hiện màn hình chào. */
  initialPath?: string;
  /** Báo tên file + số thay đổi chưa lưu lên dãy tab của Office. */
  onDocState?: (s: { path: string | null; dirtyCount: number }) => void;
  /** Tab này có đang được xem không — host truyền như nhau cho Word / Excel. Ribbon tự
   *  kiểm tra mình có đang hiện không trước khi nhận phím tắt, nên ở đây không cần. */
  active?: boolean;
}

export default function SheetWorkspace({ initialPath, onDocState }: SheetWorkspaceProps = {}) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [flags, setFlags] = useState<SheetFlags | null>(null);
  const [file, setFile] = useState<OpenFile | null>(null);
  /** Tăng để buộc UniverPane đọc lại file từ đĩa (Tải lại) dù mtime không đổi. */
  const [reloadTick, setReloadTick] = useState(0);
  const [dirty, setDirty] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** File trên đĩa đổi trong lúc đang có thay đổi chưa lưu → hỏi người dùng thay vì tự nạp. */
  const [extChanged, setExtChanged] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = useCallback((m: string) => {
    setNotice(m);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 5000);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  useEffect(() => {
    setRecent(loadRecent());
    fetchSheetFlags()
      .then((f) => { setFlags(f); setEnabled(true); })
      .catch((e) => {
        if ((e as Error & { status?: number }).status === 403) setEnabled(false);
        else { setEnabled(true); setErr((e as Error).message); }
      });
  }, []);

  const allowWrite = flags?.allowWrite === true;

  const remember = useCallback((p: string) => {
    const list = [p, ...loadRecent().filter((x) => x !== p)].slice(0, RECENT_MAX);
    saveRecent(list);
    setRecent(list);
  }, []);

  const forget = useCallback((p: string) => {
    const list = loadRecent().filter((x) => x !== p);
    saveRecent(list);
    setRecent(list);
  }, []);

  /** Hỏi trước khi bỏ thay đổi chưa lưu. `what` = việc sắp làm, vd "mở file khác". */
  const confirmDiscard = useCallback(async (what: string) => (
    dirty === 0 || confirmDialog(`Đang có ${dirty} thay đổi chưa lưu — ${what} sẽ mất hết. Tiếp tục?`)
  ), [dirty]);

  const openPath = useCallback(async (p: string) => {
    if (!OPENABLE.test(p)) { setErr(`Chỉ mở được file .xlsx hoặc .csv: ${p}`); return; }
    setBusy(true); setErr(null);
    try {
      const st = await statSheetFile(p);
      setFile({ path: p, kind: /\.csv$/i.test(p) ? 'csv' : 'xlsx', mtimeMs: st.mtimeMs, sizeBytes: st.sizeBytes });
      setDirty(0); setExtChanged(false); setPickerOpen(false);
      remember(p);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [remember]);

  /** Mở file từ menu File / danh sách gần đây khi đang có file mở. */
  const switchTo = useCallback(async (p: string) => {
    if (file && p === file.path) return;
    if (!(await confirmDiscard('mở file khác'))) return;
    await openPath(p);
  }, [file, confirmDiscard, openPath]);

  // Tab được tạo kèm đường dẫn → mở luôn. Đợi `enabled` để không gọi API khi
  // tool đang tắt; ref chặn mở lại nếu người dùng đã đóng file đó trong cùng tab.
  const seededRef = useRef(false);
  useEffect(() => {
    if (!initialPath || seededRef.current || enabled !== true) return;
    seededRef.current = true;
    void openPath(initialPath);
  }, [initialPath, enabled, openPath]);

  // Dãy tab của Office cần tên file + số thay đổi để hiện dấu ●.
  useEffect(() => {
    onDocState?.({ path: file?.path ?? null, dirtyCount: dirty });
  }, [file?.path, dirty, onDocState]);

  const doCreate = useCallback(async (dir: string, name: string) => {
    setBusy(true); setErr(null);
    try {
      const res = await createSheetFile(dir, name);
      setFile({ path: res.path, kind: res.kind, mtimeMs: res.mtimeMs, sizeBytes: res.sizeBytes });
      setDirty(0); setExtChanged(false); setCreateOpen(false);
      remember(res.path);
      flash(`Đã tạo file mới: ${res.path}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [remember, flash]);

  const openCreate = useCallback(async () => {
    if (!(await confirmDiscard('tạo file mới'))) return;
    setErr(null); setCreateOpen(true);
  }, [confirmDiscard]);

  const reload = useCallback(async () => {
    if (!file) return;
    if (!(await confirmDiscard('tải lại'))) return;
    try {
      const st = await statSheetFile(file.path);
      setFile({ ...file, mtimeMs: st.mtimeMs, sizeBytes: st.sizeBytes });
    } catch (e) {
      setErr((e as Error).message);
      return;
    }
    setExtChanged(false);
    setDirty(0);
    setReloadTick((t) => t + 1);
  }, [file, confirmDiscard]);

  const closeFile = useCallback(async () => {
    if (!(await confirmDiscard('đóng file'))) return;
    setFile(null); setDirty(0); setExtChanged(false); setErr(null);
  }, [confirmDiscard]);

  const openExternally = useCallback(async () => {
    if (!file) return;
    if (dirty > 0 && !(await confirmDialog(
      `Có ${dirty} thay đổi chưa lưu trong app — Excel sẽ mở bản trên đĩa, KHÔNG có các thay đổi này.\n\nBấm OK để vẫn mở (nên Lưu trước), Hủy để quay lại.`,
    ))) return;
    try {
      await openSheetExternal(file.path);
      flash('Đã mở bằng ứng dụng mặc định. Sửa xong, Lưu bên đó rồi quay lại đây — app tự nạp lại.');
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [file, dirty, flash]);

  // ── File bị chương trình khác sửa (vd mở bằng Excel thật rồi Lưu) ──────────
  // Dò bằng sự kiện focus / hiện cửa sổ chứ không bằng timer: không tốn nhịp poll
  // nào lúc đang làm việc. Chưa có thay đổi trong app → nạp lại ngay (đổi mtime
  // là UniverPane tự đọc lại); có thay đổi → hiện thanh báo để người dùng chọn.
  const live = useRef({ file, dirty, busy });
  live.current = { file, dirty, busy };
  useEffect(() => {
    if (!file?.path) return;
    const path = file.path;
    const check = async () => {
      const cur = live.current;
      if (!cur.file || cur.file.path !== path || cur.busy) return;
      try {
        const st = await statSheetFile(path);
        if (Math.abs(st.mtimeMs - cur.file.mtimeMs) <= 1) return;
        if (live.current.dirty > 0) { setExtChanged(true); return; }
        setFile((f) => (f && f.path === path ? { ...f, mtimeMs: st.mtimeMs, sizeBytes: st.sizeBytes } : f));
        setExtChanged(false);
        flash('File vừa được chương trình khác sửa — đã nạp lại bản mới.');
      } catch { /* file bị xoá/đổi tên/đang bị khoá: bỏ qua, lần focus sau thử lại */ }
    };
    const onVis = () => { if (document.visibilityState === 'visible') void check(); };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [file?.path, flash]);

  const modals = (
    <>
      {pickerOpen && (
        <FolderPicker
          title="Chọn file .xlsx / .csv"
          fileExts={['xlsx', 'csv']}
          initial={file ? dirOf(file.path) : recent[0] ? dirOf(recent[0]) : undefined}
          onPickFile={(p) => void (file ? switchTo(p) : openPath(p))}
          onPick={() => {}}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {createOpen && (
        <OfficeNewFileModal
          title="＋ Tạo bảng tính mới"
          exts={['xlsx', 'csv']}
          initialDir={file ? dirOf(file.path) : recent[0] ? dirOf(recent[0]) : undefined}
          busy={busy}
          err={err}
          onCreate={(dir, name) => void doCreate(dir, name)}
          onClose={() => { setCreateOpen(false); setErr(null); }}
        />
      )}
    </>
  );

  // ── Cổng / đang tải ────────────────────────────────────────────────────────

  if (enabled === false) {
    return (
      <div className="panel" style={{ margin: 'auto', width: 'min(560px, 94%)' }}>
        <div className="office-hero">
          <div className="office-hero-ico" aria-hidden>▦</div>
          <div className="office-hero-title">Office tab đang tắt</div>
          <p className="office-hero-sub">
            Đặt <code>OFFICE_TOOL_ENABLED=true</code> trong <code>.env.local</code> rồi khởi động lại dev server để bật.
            Muốn LƯU (ghi đè file) thì đặt thêm <code>OFFICE_ALLOW_WRITE=true</code> — chỉ dùng local.
          </p>
        </div>
      </div>
    );
  }
  if (enabled === null) {
    return <div className="panel" style={{ margin: 'auto' }}><span className="spinner" /> Đang tải…</div>;
  }

  // ── Màn hình chào: chọn file / tạo mới / gần đây ───────────────────────────

  if (!file) {
    return (
      <div className="panel office-hero-panel" style={{ margin: 'auto', width: 'min(680px, 94%)' }}>
        <div className="office-hero">
          <div className="office-hero-ico xl" aria-hidden>X</div>
          <div className="office-hero-title">Excel</div>
          <p className="office-hero-sub">
            Mở file <code>.xlsx</code> hoặc <code>.csv</code> trên máy bằng giao diện như Microsoft Excel:
            ribbon Home / Insert / Data / View, thanh công thức, tab sheet, cố định dòng tiêu đề, lọc, sắp xếp,
            tìm &amp; thay (Ctrl+F / Ctrl+H), hoàn tác. Lưu bằng Ctrl+S.
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button className="office-cta" onClick={() => setPickerOpen(true)} disabled={busy}>
              {busy ? <span className="spinner" aria-hidden /> : '📂'} Mở file…
            </button>
            <button
              className="office-cta ghost"
              onClick={openCreate}
              disabled={busy || !allowWrite}
              title={!allowWrite ? 'Tạo file cần quyền ghi — đặt OFFICE_ALLOW_WRITE=true trong .env.local' : 'Tạo file .xlsx / .csv trống rồi mở ngay'}
            >
              ＋ Bảng tính mới
            </button>
          </div>
          {err && !createOpen && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap', maxWidth: '100%' }}>{err}</pre>}
        </div>
        {recent.length > 0 && (
          <div className="office-recent-wrap">
            <div className="group-title" style={{ margin: '0 4px 6px' }}>Mở gần đây</div>
            <div className="office-recent">
              {recent.map((p) => {
                const base = p.split(/[\\/]/).pop() ?? p;
                return (
                  <div key={p} className="office-recent-item">
                    <button className="office-recent-row" onClick={() => void openPath(p)} title={p}>
                      <span className="picker-ico" aria-hidden>{p.toLowerCase().endsWith('.csv') ? '📄' : '📊'}</span>
                      <span className="office-recent-name">
                        <span className="office-recent-base">{base}</span>
                        <span className="office-recent-dir">{dirOf(p)}</span>
                      </span>
                      <span className="picker-into" aria-hidden>›</span>
                    </button>
                    <button className="ghost sm office-recent-x" onClick={() => forget(p)} title="Bỏ khỏi danh sách gần đây" aria-label={`Bỏ ${base} khỏi danh sách gần đây`}>✕</button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {modals}
      </div>
    );
  }

  // ── Bảng tính ──────────────────────────────────────────────────────────────

  return (
    <div className="panel sheet-panel xl-mode">
      {extChanged && (
        <div className="sheet-extbar" role="alert">
          File đã bị chương trình khác sửa trên đĩa{dirty > 0 ? `, trong khi bạn có ${dirty} thay đổi chưa lưu — lưu từ app sẽ bị từ chối cho tới khi tải lại` : ''}.
          <button className="sm" onClick={() => void reload()}>↻ Tải lại bản mới</button>
        </div>
      )}
      {notice && <div className="xl-notice" role="status">{notice}<button type="button" onClick={() => setNotice(null)} aria-label="Đóng">✕</button></div>}
      {err && <div className="xl-notice err" role="alert">{err}<button type="button" onClick={() => setErr(null)} aria-label="Đóng">✕</button></div>}
      <UniverPane
        key={`${file.path}#${reloadTick}`}
        path={file.path}
        version={file.mtimeMs}
        sizeBytes={file.sizeBytes}
        allowWrite={allowWrite}
        recent={recent}
        onOpenExternal={() => void openExternally()}
        onOpenFile={() => setPickerOpen(true)}
        onOpenPath={(p) => void switchTo(p)}
        onNew={() => void openCreate()}
        onClose={() => void closeFile()}
        onReload={() => void reload()}
        onDirty={setDirty}
        onSaved={(r) => {
          // Cập nhật mtime/dung lượng để lần focus kế không tưởng file bị sửa ngoài app.
          setFile((f) => (f ? { ...f, mtimeMs: r.mtimeMs, sizeBytes: r.sizeBytes } : f));
          setExtChanged(false);
        }}
      />
      {modals}
    </div>
  );
}
