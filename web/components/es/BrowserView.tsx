'use client';

// Data browser — NHIỀU TAB, mỗi tab một index và một phiên truy vấn riêng.
//
// Trước đây cả tab Dữ liệu chỉ có MỘT phiên: đổi index là mất sạch body query,
// kết quả và trang đang xem của index cũ. Giờ mỗi index mở ra một tab riêng
// (`+` để thêm), state của từng tab sống độc lập và giữ nguyên khi chuyển qua
// lại — so sánh hai index cạnh nhau không phải gõ lại query.
//
// Bố cục mỗi tab: chưa chọn index thì cây indices chiếm cột trái; chọn xong cây
// TỰ ẨN cho rộng chỗ đọc kết quả — đổi index bằng combobox trên đầu (gõ để lọc,
// Enter chọn), hoặc ☰ để mở lại cây.
//
// "Index" của một tab thực ra là ĐÍCH truy vấn kiểu `<target>` của ES: một index,
// một alias, wildcard `logs-*`, hoặc danh sách cách nhau dấu phẩy (TargetPicker,
// lib/esTarget). Thêm/bớt một index trong danh sách thì body query được giữ lại.
//
// Everything here is read-only: _search / _count / _mapping, all bounded
// server-side (size ≤200, from+size ≤10k, 15s timeout, scripting rejected).

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  listEsIndices,
  listEsAliases,
  esMapping,
  searchEs,
  countEs,
  prettyDoc,
  fmtBytes,
  fmtCount,
  deriveEsFieldNames,
  type EsIndexInfo,
  type EsAliasInfo,
  type EsSearchResult,
  type WireDoc,
} from '@/lib/es';
import { flattenEsMapping, type EsField } from '@/lib/esDsl';
import { normalizeTarget, resolveTarget, sameData, splitTarget, type ResolvedTarget } from '@/lib/esTarget';
import ExportModal, { type ExportMode } from './ExportModal';
import { dropExportDrafts, exportDraftKey, pruneExportDrafts } from '@/lib/exportDrafts';
import QueryEditor from './QueryEditor';
import AggsResult from './AggsResult';
import AggsExportModal from './AggsExportModal';
import QueryVarsModal from './QueryVarsModal';
import { loadQueryVars, saveQueryVars, resolveVars, hasRefs, describeStats, prettyResolved, type QueryVar, type VarStat } from '@/lib/esQueryVars';
import { useTabRefs, listTabRefs, tabQueryVars, tabAliasOf, tabVarNames } from '@/lib/tabVars';
import { publishTabs, unpublishTabs, MAX_TABS } from '@/lib/queryTabs';
import AiQueryButton, { sampleTexts } from '../AiQueryChat';
import { sampleValuesText } from '@/lib/mongoAi';
import { buildEsQuestion, onAiDraft, parseEsBody, type EsAiQuery } from '@/lib/queryAi';
import { readLocal, writeLocal } from '@/lib/localKeys';
import TabVarsButton from '../TabVarsButton';
import { usePresetSync } from '@/lib/presetSync';
import JsonViewer from './JsonViewer';
import { useSplit } from '@/lib/useSplit';
import Splitter from '../Splitter';
import ColSplit from '../ColSplit';

import SessionHistory from '../SessionHistory';
import { recordSession, short, type EsSession } from '@/lib/sessionHistory';
import ResultBox, { ExpandButton, FilterBar, FindButton, Hl, useResultExpand, useResultFilter } from '../ResultBox';

export interface BrowserViewProps {
  connectionId: string;
  /** Index pre-selected from the Overview jump (optional). */
  initialIndex?: string;
}

type IdxTab = 'docs' | 'mapping' | 'info';

const healthColor = (h: string) =>
  h === 'green' ? 'var(--ok)' : h === 'red' ? 'var(--err)' : 'var(--warn, #d5a021)';

/** Một tab dữ liệu — danh tính + index + body (để nhớ lại khi mở app và để tab khác gọi làm biến `{{@tên}}`).
 *  Kết quả, mapping… vẫn sống trong <BrowserSession>, không lưu. */
interface Tab {
  id: string;
  /** Index của tab; '' là tab mới chưa chọn index. */
  index: string;
  /** Body _search đang soạn (bản sao từ <BrowserSession>, cập nhật mỗi lần gõ). */
  body: string;
  /** Tên người dùng tự đặt (bấm đúp) — trống = theo index. Tên tab cũng là tên biến `@…`. */
  title?: string;
  /** Tab do Trợ lý AI mở với body điền sẵn (lib/queryAi.ts) → KHÔNG tự chạy _search lần đầu. Không lưu. */
  aiSeeded?: boolean;
}

const newTab = (index = '', body = ''): Tab => ({ id: `t_${Math.random().toString(36).slice(2, 9)}`, index, body });
const tabTitle = (t: Tab) => t.title || t.index || 'Tab mới';
/** Nhãn hiển thị trên tab: danh sách nhiều index thì gọn thành `đầu-tiên +2` (đủ cả danh sách ở tooltip). */
const tabLabel = (t: Tab) => {
  if (t.title) return t.title;
  const parts = splitTarget(t.index);
  return parts.length > 1 ? `${parts[0]} +${parts.length - 1}` : t.index || 'tab mới';
};
const storeKey = (connectionId: string) => `es.tabs.${connectionId}`;
const SAVE_DEBOUNCE_MS = 400;

/** Bộ tab đã lưu của kết nối (cùng định dạng với lib/queryTabs để sổ tab đọc chung được). */
function loadTabs(connectionId: string): { tabs: Tab[]; activeId: string } | null {
  try {
    const parsed = JSON.parse(readLocal(storeKey(connectionId)) ?? 'null') as { activeId?: unknown; tabs?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.tabs)) return null;
    const tabs: Tab[] = [];
    for (const raw of parsed.tabs.slice(0, MAX_TABS)) {
      const t = raw as { id?: unknown; title?: unknown; pinnedTitle?: unknown; state?: { index?: unknown; body?: unknown } };
      if (typeof t?.id !== 'string' || !t.state) continue;
      tabs.push({
        id: t.id,
        index: typeof t.state.index === 'string' ? t.state.index : '',
        body: typeof t.state.body === 'string' ? t.state.body : '',
        title: t.pinnedTitle && typeof t.title === 'string' ? t.title : undefined,
      });
    }
    if (!tabs.length) return null;
    const activeId = typeof parsed.activeId === 'string' && tabs.some((t) => t.id === parsed.activeId) ? parsed.activeId : tabs[0].id;
    return { tabs, activeId };
  } catch { return null; }
}

/** Cách xem aggregations (xem `aggsView` trong BrowserSession). */
type AggsView = 'table' | 'json';
const AGGS_VIEW_KEY = 'es.aggsView';
/** JSON aggregations, pretty-print nếu parse được — bị server cắt bớt thì để nguyên chuỗi thô. */
function prettyAggs(json: string): string {
  try { return JSON.stringify(JSON.parse(json), null, 2); } catch { return json; }
}

const toStored = (tabs: Tab[]) => tabs.map((t) => ({ id: t.id, title: tabTitle(t), pinnedTitle: !!t.title, state: { index: t.index, body: t.body } }));

export default function BrowserView({ connectionId, initialIndex }: BrowserViewProps) {
  const [tabs, setTabs] = useState<Tab[]>(() => loadTabs(connectionId)?.tabs ?? [newTab(initialIndex ?? '')]);
  const [activeId, setActiveId] = useState<string>(() => loadTabs(connectionId)?.activeId ?? tabs[0].id);
  /** Tab đang đổi tên tại chỗ. */
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);

  // Nhớ bộ tab theo kết nối (ghi trễ như lib/queryTabs) + báo sổ tab để tab khác gọi được `{{@tên.field}}`.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSave = useRef<string | null>(null);
  const flushSave = useCallback(() => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    if (pendingSave.current !== null) { writeLocal(storeKey(connectionId), pendingSave.current); pendingSave.current = null; }
  }, [connectionId]);
  useEffect(() => {
    publishTabs('es', connectionId, toStored(tabs));
    pendingSave.current = JSON.stringify({ activeId, tabs: toStored(tabs) });
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
  }, [tabs, activeId, connectionId, flushSave]);
  useEffect(() => {
    const onHide = () => flushSave();
    window.addEventListener('pagehide', onHide);
    return () => { window.removeEventListener('pagehide', onHide); flushSave(); unpublishTabs('es', connectionId); };
  }, [connectionId, flushSave]);
  const setTabBody = useCallback((id: string, body: string) => {
    setTabs((list) => (list.some((t) => t.id === id && t.body !== body) ? list.map((t) => (t.id === id ? { ...t, body } : t)) : list));
  }, []);
  const commitRename = () => {
    if (!renaming) return;
    const name = renaming.draft.trim().slice(0, 40);
    setTabs((list) => list.map((t) => (t.id === renaming.id ? { ...t, title: name || undefined } : t)));
    setRenaming(null);
  };

  // Danh sách indices nạp MỘT LẦN cho cả cluster rồi chia cho mọi tab dùng —
  // mỗi tab tự gọi _cat/indices thì mở 5 tab là 5 lần gọi y hệt nhau.
  const [indices, setIndices] = useState<EsIndexInfo[]>([]);
  /** Alias của cluster — để gợi ý và giải alias ra index. Lỗi (quyền _cat/aliases) thì coi như không có, không chặn gì. */
  const [aliases, setAliases] = useState<EsAliasInfo[]>([]);
  const [idxLoading, setIdxLoading] = useState(false);
  const [idxError, setIdxError] = useState<string | null>(null);

  const loadIndices = useCallback(async () => {
    setIdxLoading(true); setIdxError(null);
    const al = listEsAliases(connectionId).catch(() => [] as EsAliasInfo[]);
    try { setIndices(await listEsIndices(connectionId)); }
    catch (e) { setIdxError((e as Error).message); }
    finally { setAliases(await al); setIdxLoading(false); }
  }, [connectionId]);

  useEffect(() => { void loadIndices(); }, [loadIndices]);

  /** `keepBody` = đích mới cùng dữ liệu với đích cũ (thêm/bớt index trong danh sách) — giữ body query đang gõ. */
  const setTabIndex = useCallback((id: string, index: string, keepBody = false) => {
    setTabs((list) => list.map((t) => (t.id === id ? { ...t, index, ...(t.index !== index && !keepBody ? { body: '' } : {}) } : t)));
  }, []);

  /** Tăng lên mỗi lần ghi một phiên — buộc SessionHistory đọc lại danh sách. */
  const [sessBump, setSessBump] = useState(0);
  /**
   * Body cần điền vào tab khi khôi phục một phiên. Mang `seq` để BrowserSession
   * phân biệt được hai lần khôi phục CÙNG một body (bấm lại cùng dòng) — so
   * sánh nội dung thì lần thứ hai không kích hoạt gì.
   */
  const [restore, setRestore] = useState<{ tabId: string; body: string; seq: number } | null>(null);
  const restoreSeq = useRef(0);

  const addTab = useCallback((index = '') => {
    if (tabs.length >= MAX_TABS) return;
    const t = newTab(index);
    setTabs((list) => [...list, t]);
    setActiveId(t.id);
  }, [tabs.length]);

  const closeTab = useCallback((id: string) => {
    // Đóng tab cuối cùng = làm mới nó (luôn còn một tab để làm việc). Đóng tab
    // đang xem thì nhảy sang tab kế bên phải, hết thì lấy tab cuối.
    const gone = tabs.findIndex((t) => t.id === id);
    if (gone < 0) return;
    dropExportDrafts(exportDraftKey('es', connectionId, id)); // đóng tab = quên cột xuất đã khai của nó
    if (tabs.length === 1) {
      const fresh = newTab();
      setTabs([fresh]);
      setActiveId(fresh.id);
      return;
    }
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    if (activeId === id) setActiveId((next[gone] ?? next[next.length - 1]).id);
  }, [tabs, activeId, connectionId]);

  // Trợ lý AI (hành động es_query) gửi bản nháp tới cụm này → mở TAB MỚI với body điền sẵn, KHÔNG chạy.
  const tabCount = tabs.length;
  useEffect(() => onAiDraft('es', connectionId, (d) => {
    if (tabCount >= MAX_TABS) {
      setIdxError(`Trợ lý muốn mở ${d.index} nhưng đã đủ ${MAX_TABS} tab — đóng bớt một tab rồi nhờ trợ lý mở lại.`);
      return;
    }
    const t: Tab = { ...newTab(d.index, d.query.body), aiSeeded: true };
    setTabs((list) => [...list, t]);
    setActiveId(t.id);
  }), [connectionId, tabCount]);

  // Dọn bản nháp xuất của tab đã không còn — chỉ lúc nạp bộ tab (mở app / đổi kết nối), không chạy theo mỗi lần sửa tab.
  const tabsAtLoad = useRef(tabs);
  useEffect(() => {
    pruneExportDrafts('es', connectionId, tabsAtLoad.current.map((t) => t.id));
  }, [connectionId]);

  /**
   * Khôi phục một phiên: mở index của nó ở tab đang đứng (nếu tab trống hoặc
   * đã đúng index) hoặc một tab mới, rồi ĐIỀN body — KHÔNG tự chạy _search.
   */
  const restoreSession = useCallback((raw: Record<string, unknown>) => {
    const st = raw as Partial<EsSession>;
    const index = typeof st.index === 'string' ? st.index : '';
    const body = typeof st.query === 'string' ? st.query : '';
    if (!index) return;
    const cur = tabs.find((t) => t.id === activeId);
    let target = cur?.id ?? '';
    if (cur && (!cur.index || cur.index === index)) setTabIndex(cur.id, index);
    else {
      const t = newTab(index);
      setTabs((list) => [...list, t]);
      setActiveId(t.id);
      target = t.id;
    }
    restoreSeq.current += 1;
    setRestore({ tabId: target, body, seq: restoreSeq.current });
  }, [tabs, activeId, setTabIndex]);

  // Jump from Overview: mở index đó ở tab đang đứng nếu tab còn trống, còn không
  // thì thêm tab mới — không đè lên phiên đang có kết quả.
  const jumpedRef = useRef('');
  useEffect(() => {
    if (!initialIndex || jumpedRef.current === initialIndex) return;
    jumpedRef.current = initialIndex;
    const cur = tabs.find((t) => t.id === activeId);
    if (cur && !cur.index) setTabIndex(cur.id, initialIndex);
    else addTab(initialIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialIndex]);

  /** Ô trên hàng tab nhận thanh điều khiển của tab đang xem (portal). */
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  // Biến truy vấn — dùng chung cho mọi tab (lib/esQueryVars).
  const [vars, setVars] = useState<QueryVar[]>(() => loadQueryVars());
  const [varsOpen, setVarsOpen] = useState(false);
  usePresetSync('es.queryvars', useCallback(() => setVars(loadQueryVars()), []));
  /** Yêu cầu chèn biến vào ô body của một tab (nút "Lưu & chèn vào body"). */
  const [varInsert, setVarInsert] = useState<{ tabId: string; name: string; field: string; seq: number } | null>(null);
  const activeIndex = tabs.find((t) => t.id === activeId)?.index ?? '';
  // Tab query đang mở (ở đây và ở MongoDB / PostgreSQL) cũng là biến: `{{@logs.userId}}` (lib/tabVars).
  const tabRefs = useTabRefs();
  const selfTab = tabAliasOf('es', connectionId, activeId, tabRefs);

  return (
    <div className="es-dtabs-wrap">
      <div className="es-dtabs" role="tablist">
        {tabs.map((t) => (
          <span key={t.id} className={`es-dtab${t.id === activeId ? ' on' : ''}`}>
            {renaming?.id === t.id ? (
              <input
                className="qtab-rename"
                autoFocus
                value={renaming.draft}
                placeholder={t.index || 'tên tab'}
                onChange={(e) => setRenaming({ id: t.id, draft: e.target.value })}
                onBlur={commitRename}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
                  else if (e.key === 'Escape') { e.preventDefault(); setRenaming(null); }
                  e.stopPropagation();
                }}
              />
            ) : (
              <button
                className="es-dtab-main"
                role="tab"
                aria-selected={t.id === activeId}
                title={`${t.index || 'Tab mới — chọn một index'}${tabRefs.find((r) => r.ns === 'es' && r.connectionId === connectionId && r.tabId === t.id)?.name
                  ? `\nDùng làm biến ở tab khác: {{${tabRefs.find((r) => r.ns === 'es' && r.connectionId === connectionId && r.tabId === t.id)!.name}.field}}` : ''}\n\nBấm đúp để đặt tên (tên tab = tên biến)`}
                onClick={() => setActiveId(t.id)}
                onDoubleClick={() => setRenaming({ id: t.id, draft: tabTitle(t) })}
              >
                {tabLabel(t)}
              </button>
            )}
            {renaming?.id !== t.id && (
              <button
                className="es-dtab-x es-dtab-edit"
                title={'Đặt tên tab — tên này cũng là tên biến khi dùng kết quả tab này ở tab khác.\nĐể trống = dùng lại tên index.'}
                onClick={() => setRenaming({ id: t.id, draft: tabTitle(t) })}
              >✎</button>
            )}
            <button
              className="es-dtab-x"
              title={tabs.length === 1 ? 'Xoá nội dung tab' : 'Đóng tab'}
              onClick={() => closeTab(t.id)}
            >✕</button>
          </span>
        ))}
        <button className="chip-btn es-dtab-add" title="Mở thêm một tab index khác"
          onClick={() => addTab()}>+</button>
        {/* Điều khiển của tab ĐANG XEM (☰ · chọn index · ⧉ · Documents/Mapping/Info)
            được portal vào đây — một hàng thay cho ba hàng xếp chồng trước kia. */}
        <span className="es-dtabs-slot" ref={setSlot} />
        <button className="chip-btn" onClick={() => setVarsOpen(true)}
          title={'Biến truy vấn: lấy giá trị từ query ở ES / Mongo / PG khác rồi dùng trong body, vd. {{q1.tenantId}}'}>
          𝑥 Biến{vars.length ? ` (${vars.length})` : ''}
        </button>
        <TabVarsButton
          refs={tabRefs}
          self={selfTab}
          hostLabel="body"
          insertBlocked={activeIndex ? null : 'Tab đang xem chưa chọn index — chọn index trước rồi mới chèn được'}
          onInsert={(name, field) => setVarInsert((p) => ({ tabId: activeId, name, field, seq: (p?.seq ?? 0) + 1 }))}
        />
        <SessionHistory
          scope="es"
          connectionId={connectionId}
          reloadKey={sessBump}
          onRestore={restoreSession}
          popover
        />
      </div>

      {idxError && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap' }}>{idxError}</pre>}

      {/* Mọi tab đều được mount, chỉ tab không active thì ẩn — nhờ vậy body
          query / kết quả / trang đang xem của tab cũ còn nguyên khi quay lại. */}
      {tabs.map((t) => (
        <div key={t.id} className="es-dtab-pane" hidden={t.id !== activeId}>
          <BrowserSession
            connectionId={connectionId}
            tabId={t.id}
            index={t.index}
            onPickIndex={(ix, keep) => setTabIndex(t.id, ix, keep)}
            indices={indices}
            aliases={aliases}
            idxLoading={idxLoading}
            onReloadIndices={loadIndices}
            onOpenInNewTab={addTab}
            restoreBody={restore && restore.tabId === t.id ? restore : null}
            onRecordSession={() => setSessBump((n) => n + 1)}
            toolbarSlot={t.id === activeId ? slot : null}
            vars={vars}
            tabRefs={tabRefs}
            initialBody={t.body}
            aiSeeded={!!t.aiSeeded}
            onBodyChange={setTabBody}
            insertVar={varInsert && varInsert.tabId === t.id ? varInsert : null}
          />
        </div>
      ))}

      {varsOpen && (
        <QueryVarsModal
          vars={vars}
          onClose={() => setVarsOpen(false)}
          onSave={(list) => { saveQueryVars(list); setVars(list); }}
          insertBlocked={activeIndex ? null : 'Tab đang xem chưa chọn index — chọn index trước rồi mới chèn được'}
          onInsert={(list, v) => {
            saveQueryVars(list); setVars(list); setVarsOpen(false);
            setVarInsert((p) => ({ tabId: activeId, name: v.name, field: v.field, seq: (p?.seq ?? 0) + 1 }));
          }}
        />
      )}
    </div>
  );
}

interface BrowserSessionProps {
  connectionId: string;
  /** Id tab — vào khoá model Monaco để hai tab không dùng chung nội dung. */
  tabId: string;
  /** Đích truy vấn của tab ('' = chưa chọn): một index, alias, wildcard hoặc danh sách cách nhau dấu phẩy. */
  index: string;
  onPickIndex: (name: string, keepBody: boolean) => void;
  indices: EsIndexInfo[];
  aliases: EsAliasInfo[];
  idxLoading: boolean;
  onReloadIndices: () => void;
  onOpenInNewTab: (index: string) => void;
  /** Body cần điền khi khôi phục phiên (null = không có gì để điền). */
  restoreBody: { body: string; seq: number } | null;
  /** Báo lên cha là vừa ghi một phiên, để danh sách đọc lại. */
  onRecordSession: () => void;
  /** Chỗ trên hàng tab để đặt thanh điều khiển (chỉ tab đang xem có; null = vẽ tại chỗ). */
  toolbarSlot: HTMLElement | null;
  /** Biến truy vấn dùng được trong body (`{{q1.field}}`). */
  vars: QueryVar[];
  /** Biến cần chèn vào ô body (null = không có). */
  insertVar: { name: string; field: string; seq: number } | null;
  /** Các tab query đang mở — dùng làm biến `{{@tên.field}}`. */
  tabRefs: ReturnType<typeof listTabRefs>;
  /** Body đã lưu của tab (mở app lại vẫn còn). */
  initialBody: string;
  /** Tab do Trợ lý AI mở với body điền sẵn — không tự chạy _search lần đầu. */
  aiSeeded: boolean;
  /** Báo body mới lên cha để lưu + cho tab khác gọi làm biến. */
  onBodyChange: (tabId: string, body: string) => void;
}

/** Một phiên truy vấn: index + body + kết quả + mapping của riêng một tab. */
function BrowserSession({
  connectionId, tabId, index: selected, onPickIndex,
  indices, aliases, idxLoading, onReloadIndices, onOpenInNewTab,
  restoreBody, onRecordSession, toolbarSlot, vars, insertVar, tabRefs, initialBody, aiSeeded, onBodyChange,
}: BrowserSessionProps) {
  /** Tiền tố khoá model Monaco cho mọi khung JSON của phiên này. Gồm cả index
   *  vì đổi index là nội dung khác hẳn, đừng dùng lại model cũ.
   *
   *  Lọc ký tự lạ: chuỗi này đi vào uri của model, mà tên index Elasticsearch
   *  cho phép nhiều ký tự (kể cả `:` `?` `#`) sẽ làm hỏng uri. Chỉ cần DUY NHẤT
   *  chứ không cần đọc được, nên thay hết bằng '_'. */
  const paneKey = `${connectionId}/${tabId}/${(selected || '_').replace(/[^\w.-]/g, '_')}`;
  // Kéo thanh giữa hai cột để nới ô đang cần đọc — chỉ trong phiên này.
  const tree = useSplit({ varName: '--es-tree', min: 160, max: 520, gap: 12 });
  const [treeFilter, setTreeFilter] = useState('');
  /** Cây indices tự ẩn khi đã chọn index — mở lại bằng nút ☰. */
  const [showTree, setShowTree] = useState(true);

  const [idxTab, setIdxTab] = useState<IdxTab>('docs');
  /** NGUYÊN body _search (JSON) — trống = match_all, size mặc định 50. */
  const [body, setBody] = useState(initialBody);
  useEffect(() => { onBodyChange(tabId, body); }, [tabId, body, onBodyChange]);

  const [result, setResult] = useState<EsSearchResult | null>(null);
  const [countInfo, setCountInfo] = useState<string | null>(null);
  const [mapping, setMapping] = useState<WireDoc | null>(null);
  /** Field trải từ mapping — nuôi autocomplete tên field trong ô body. */
  const [fields, setFields] = useState<EsField[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState<ExportMode | false>(false);
  // Cách xem aggregations: bảng đọc nhanh (mặc định, như cũ) hay nguyên JSON response của ES (+ nút copy).
  // Nhớ chung mọi tab / lần mở app — đây là thói quen đọc của người dùng, không phải trạng thái của một query.
  const [aggsView, setAggsViewState] = useState<AggsView>(() => (readLocal(AGGS_VIEW_KEY) === 'json' ? 'json' : 'table'));
  const setAggsView = useCallback((v: AggsView) => { setAggsViewState(v); writeLocal(AGGS_VIEW_KEY, v); }, []);
  const [aggsCopied, setAggsCopied] = useState(false);
  // Chỉ pretty-print khi đang xem JSON — aggs lớn mà parse lại mỗi lần render là giật.
  const aggsPretty = useMemo(
    () => (aggsView === 'json' && result?.aggs ? prettyAggs(result.aggs.json) : ''),
    [aggsView, result?.aggs],
  );
  /** Hộp thoại xuất aggs đang mở — `only` = bấm ⬇ trên một card (chỉ chọn sẵn agg đó). */
  const [aggsExport, setAggsExport] = useState<{ only?: string } | null>(null);
  /** Menu của nút ⬇ Export khi kết quả có CẢ document lẫn aggregations. */
  const [exportMenu, setExportMenu] = useState(false);
  useEffect(() => {
    if (!exportMenu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'mousedown' && (e.target as Element).closest?.('.es-con-export')) return;
      setExportMenu(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [exportMenu]);
  const rx = useResultExpand();
  const flt = useResultFilter(result?.docs, (d) => d.json);
  const [notice, setNotice] = useState<string | null>(aiSeeded ? '✨ Trợ lý đã điền sẵn body — xem lại rồi bấm ▶ Search để chạy.' : null);
  /** Body đã thay biến của lần chạy gần nhất + body gốc sinh ra nó. Prev/Next và Export dùng lại bản này. */
  const [resolved, setResolved] = useState<{ from: string; text: string; stats: VarStat[] } | null>(null);
  const [varNote, setVarNote] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const resolvedPretty = useMemo(() => (showResolved && resolved ? prettyResolved(resolved.text) : ''), [showResolved, resolved]);
  const selfTab = tabAliasOf('es', connectionId, tabId, tabRefs);
  const varNames = useMemo(
    () => [
      ...vars.map((v) => ({ name: v.name, detail: v.field ? `${v.name}.${v.field}` : v.object || v.kind })),
      ...tabVarNames(tabRefs, selfTab),
    ],
    [vars, tabRefs, selfTab],
  );
  // Chèn biến: đang ở Mapping/Info thì về Documents để ô body hiện ra nhận chèn. `insertDone` giữ seq đã chèn
  // để ô body mount lại (đổi qua lại Documents) không chèn lần nữa.
  const insertDone = useRef(0);
  useEffect(() => { if (insertVar && insertVar.seq > insertDone.current) setIdxTab('docs'); }, [insertVar]);

  /**
   * Body thật sự gửi đi: không có `{{…}}` thì nguyên văn; có thì chạy các biến rồi thay. `reuse` = lật trang —
   * dùng lại kết quả biến của lần Search trước (nếu body chưa đổi) để các trang khớp nhau.
   */
  const bodyToSend = useCallback(async (reuse = false): Promise<string> => {
    if (!hasRefs(body)) { setResolved(null); return body; }
    if (reuse && resolved?.from === body) return resolved.text;
    try {
      const refs = listTabRefs();
      const r = await resolveVars(body, [...vars, ...tabQueryVars(refs)], { onProgress: setVarNote, self: tabAliasOf('es', connectionId, tabId, refs) });
      setResolved({ from: body, text: r.text, stats: r.stats });
      return r.text;
    } finally {
      setVarNote(null);
    }
  }, [body, vars, resolved, connectionId, tabId]);

  /** Nút 👁: chạy biến (dùng lại kết quả nếu body chưa đổi, `fresh` = chạy lại) rồi mở hộp xem — CHƯA search. */
  const previewVars = useCallback(async (fresh = false) => {
    setBusy(true); setError(null);
    try {
      await bodyToSend(!fresh);
      setShowResolved(true);
    } catch (e) { setError((e as Error).message); setShowResolved(false); }
    finally { setBusy(false); }
  }, [bodyToSend]);

  /**
   * Điền body từ một phiên vừa khôi phục. Theo `seq` chứ không theo nội dung:
   * bấm lại đúng dòng cũ vẫn phải điền lại (người dùng có thể đã sửa ô body).
   * Chỉ ĐIỀN, không chạy — xem lib/sessionHistory.
   */
  const restoredSeq = useRef(0);
  useEffect(() => {
    if (!restoreBody || restoreBody.seq === restoredSeq.current) return;
    restoredSeq.current = restoreBody.seq;
    setBody(restoreBody.body);
    setResult(null); setCountInfo(null); setError(null);
  }, [restoreBody]);

  /** `over.from` chỉ dùng cho phân trang Prev/Next — nó đè lên from trong body. */
  const runSearch = useCallback(async (over?: { from?: number }) => {
    if (!selected) return;
    setBusy(true); setError(null); setCountInfo(null);
    try {
      const sent = await bodyToSend(over?.from !== undefined);
      const r = await searchEs(connectionId, selected, { body: sent, from: over?.from });
      setResult(r);
      // Ghi phiên: index + body, KHÔNG ghi hits trả về.
      const state: EsSession = { subView: 'browser', index: selected, query: body };
      recordSession('es', {
        label: `${selected}${body.trim() ? ` · ${short(body)}` : ' · match_all'}`,
        connectionId,
        state: state as unknown as Record<string, unknown>,
      });
      onRecordSession();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }, [connectionId, selected, body, bodyToSend, onRecordSession]);

  const runCount = useCallback(async () => {
    if (!selected) return;
    setBusy(true); setError(null);
    try {
      const r = await countEs(connectionId, selected, '', await bodyToSend());
      setCountInfo(`${fmtCount(r.count)} document${r.count === 1 ? '' : 's'} · ${r.tookMs}ms`);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }, [connectionId, selected, bodyToSend]);

  const loadMapping = useCallback(async () => {
    if (!selected) return;
    setBusy(true); setError(null);
    try {
      const m = await esMapping(connectionId, selected);
      setMapping(m);
      setFields(flattenEsMapping(m.json));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }, [connectionId, selected]);

  /**
   * Đổi đích truy vấn. Nhận cả `a, b`, alias, `logs-*` (đã chuẩn hoá ở đây). Đích mới cùng dữ liệu với đích
   * cũ (thêm/bớt một index trong danh sách, alias ↔ index của nó) thì GIỮ body; khác hẳn thì làm mới như trước.
   */
  const selectIndex = useCallback((raw: string) => {
    const name = normalizeTarget(raw);
    if (!name) return;
    const keep = name === selected || sameData(selected, name, indices, aliases);
    onPickIndex(name, keep);
    setShowTree(false); // nhường chỗ cho kết quả — mở lại bằng ☰
    setIdxTab('docs');
    if (!keep) setBody('');
    setResult(null); setCountInfo(null); setMapping(null); setFields([]); setError(null); setResolved(null);
  }, [onPickIndex, selected, indices, aliases]);

  // Mapping nạp ngầm ngay khi chọn index (không chặn UI, lỗi thì im lặng) — cần
  // sớm vì nó là nguồn gợi ý tên field cho ô body, không chỉ cho tab Mapping.
  useEffect(() => {
    if (!selected) return;
    let alive = true;
    esMapping(connectionId, selected)
      .then((m) => { if (alive) { setMapping(m); setFields(flattenEsMapping(m.json)); } })
      .catch(() => { /* tab Mapping vẫn có nút tải lại */ });
    return () => { alive = false; };
  }, [connectionId, selected]);

  // Auto-run match_all on selection.
  const lastAuto = useRef('');
  useEffect(() => {
    if (!selected) return;
    const key = `${connectionId}/${selected}`;
    if (lastAuto.current === key) return;
    lastAuto.current = key;
    // Body có biến `{{…}}` thì KHÔNG tự chạy: nó kéo theo query sang tab / kết nối khác mà người dùng chưa bấm gì.
    if (hasRefs(body)) return;
    // Tab trợ lý vừa điền sẵn cũng KHÔNG tự chạy: người dùng phải thấy body trước khi nó chạm vào cụm.
    if (aiSeeded && body === initialBody) return;
    void runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, connectionId]);

  const target = useMemo(() => resolveTarget(selected, indices, aliases), [selected, indices, aliases]);
  const selectedInfo = target.single ? target.indices[0] ?? null : null;
  // Ô lọc nhận cả danh sách `a, b, lo` — lọc theo phần đang gõ (sau dấu phẩy cuối).
  const treeNeedle = treeFilter.slice(treeFilter.lastIndexOf(',') + 1).trim().toLowerCase();
  const filteredIndices = useMemo(
    () => indices.filter((i) => !treeNeedle || i.name.toLowerCase().includes(treeNeedle)),
    [indices, treeNeedle],
  );
  const filteredAliases = useMemo(
    () => aliases.filter((a) => !treeNeedle || a.alias.toLowerCase().includes(treeNeedle)),
    [aliases, treeNeedle],
  );
  /** Bấm một dòng ở cây: thường = mở; Shift = thêm vào danh sách của tab; Ctrl/⌘ = mở ở tab mới. */
  const pickFromTree = (name: string, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    if (e.ctrlKey || e.metaKey) onOpenInNewTab(name);
    else if (e.shiftKey && selected) selectIndex(`${selected},${name}`);
    else selectIndex(name);
  };
  const treeTip = '\n\nShift+click: thêm vào danh sách đang truy vấn · Ctrl+click (hoặc chuột giữa): mở ở tab mới';
  const treeVisible = showTree || !selected;

  return (
    <div className={`es-browser${treeVisible ? '' : ' es-browser-solo'}`} ref={tree.ref} style={tree.style}>
      {/* ── Indices list (ẩn khi đã chọn index) ──────────────────────── */}
      {treeVisible && (
        <div className="es-tree">
          <div className="status-line" style={{ justifyContent: 'space-between' }}>
            <strong>Indices</strong>
            <button className="chip-btn" onClick={onReloadIndices} disabled={idxLoading}>↻</button>
          </div>
          <input
            className="input"
            value={treeFilter}
            onChange={(e) => setTreeFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              const t = treeFilter.trim();
              if (!t) return;
              e.preventDefault();
              // Gõ một phần tên và chỉ còn đúng một dòng khớp → mở dòng đó; còn lại mở nguyên chữ đã gõ
              // (danh sách `a,b`, wildcard, alias/index chưa có trong danh sách).
              const plain = !t.includes(',') && !t.includes('*');
              const only = filteredAliases.length + filteredIndices.length === 1
                ? (filteredAliases[0]?.alias ?? filteredIndices[0]?.name) : null;
              const name = plain && only ? only : t;
              if (e.ctrlKey || e.metaKey) onOpenInNewTab(normalizeTarget(name));
              else selectIndex(name);
            }}
            placeholder="lọc… · Enter mở a, b / alias / logs-*"
            title={'Gõ để lọc danh sách.\nEnter: mở đúng chữ đã gõ — một index, một alias, wildcard (logs-*) hoặc nhiều index cách nhau dấu phẩy.\nCtrl+Enter: mở ở tab mới.'}
            style={{ margin: '6px 0' }}
          />
          {idxLoading && indices.length === 0 && <p className="empty"><span className="spinner" /> Đang tải…</p>}
          {filteredAliases.length > 0 && (
            <>
              <div className="es-tree-sec">Alias <span>{filteredAliases.length}</span></div>
              <ul className="es-idx-list">
                {filteredAliases.map((a) => (
                  <li key={`a:${a.alias}`}>
                    <button
                      className={`es-idx-item${selected === a.alias ? ' active' : ''}`}
                      onClick={(e) => pickFromTree(a.alias, e)}
                      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onOpenInNewTab(a.alias); } }}
                      title={`Alias → ${a.indices.length} index:\n${a.indices.slice(0, 30).join('\n')}${a.indices.length > 30 ? '\n…' : ''}${treeTip}`}
                    >
                      <span className="es-kind-alias">⤳</span>{' '}
                      {a.alias}
                      <span className="es-idx-count">{a.indices.length}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="es-tree-sec">Index <span>{filteredIndices.length}</span></div>
            </>
          )}
          <ul className="es-idx-list">
            {filteredIndices.map((ix) => (
              <li key={ix.name}>
                <button
                  className={`es-idx-item${selected === ix.name ? ' active' : ''}${!target.single && target.indices.some((i) => i.name === ix.name) ? ' inset' : ''}`}
                  onClick={(e) => pickFromTree(ix.name, e)}
                  onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onOpenInNewTab(ix.name); } }}
                  title={`${fmtCount(ix.docsCount)} docs · ${fmtBytes(ix.sizeBytes)}${treeTip}`}
                >
                  <span style={{ color: healthColor(ix.health) }}>●</span>{' '}
                  {ix.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Query + results ──────────────────────────────────────────── */}
      <div className="es-main">
        {!selected ? (
          <p className="empty" style={{ margin: 'auto', textAlign: 'center' }}>
            Chọn một index hoặc alias ở danh sách bên trái để truy vấn.<br />
            <span className="es-hint">Muốn truy vấn nhiều index một lượt: gõ <code>idx_a, idx_b</code> hoặc <code>logs-*</code> vào ô lọc rồi Enter,
              hoặc Shift+click để thêm index vào danh sách.</span>
          </p>
        ) : (
          <>
            {(() => {
              const bar = (
                <div className="es-sess-bar">
                  <button
                    className="chip-btn"
                    title={treeVisible ? 'Ẩn danh sách indices' : 'Hiện danh sách indices'}
                    onClick={() => setShowTree((v) => !v)}
                  >☰</button>
                  <TargetPicker indices={indices} aliases={aliases} value={selected} onPick={selectIndex} />
                  {!target.single && indices.length > 0 && <TargetSummary target={target} onClick={() => setIdxTab('info')} />}
                  <button className="chip-btn" title="Mở đích truy vấn này ở một tab mới để so sánh"
                    onClick={() => onOpenInNewTab(selected)}>⧉</button>
                  <div className="es-subnav es-subnav-sm">
                    <button className={idxTab === 'docs' ? 'on' : ''} onClick={() => setIdxTab('docs')}>Documents</button>
                    <button className={idxTab === 'mapping' ? 'on' : ''} onClick={() => { setIdxTab('mapping'); if (!mapping) void loadMapping(); }}>Mapping</button>
                    <button className={idxTab === 'info' ? 'on' : ''} onClick={() => setIdxTab('info')}>Info</button>
                  </div>
                </div>
              );
              return toolbarSlot ? createPortal(bar, toolbarSlot) : bar;
            })()}

            {error && <pre className="code" style={{ color: 'var(--err)', whiteSpace: 'pre-wrap' }}>{error}</pre>}
            {notice && <div className="badge" style={{ color: 'var(--ok)' }}>{notice}</div>}

            {idxTab === 'docs' && (
              <ColSplit storageKey="devbox-es-query-split">
                <div className="es-querybar">
                  <AiQueryButton<EsAiQuery>
                    key={selected}
                    stack="es"
                    connId={connectionId}
                    target={selected}
                    title={`Elasticsearch · ${selected}`}
                    screen="Elastic › Dữ liệu — gợi ý query"
                    placeholder="Mô tả điều cần tìm — vd: log lỗi 1 giờ qua của service payment, đếm theo status"
                    examples={['Document trong 24 giờ qua, mới nhất trước', 'Đếm số document theo một field trạng thái', 'Tìm document có chứa một từ khoá trong field nội dung']}
                    texts={sampleTexts('field', '20 document đầu')}
                    after="Body được điền vào ô, bạn bấm ▶ Search để chạy."
                    applyLabel="Dùng body này"
                    buildQuestion={async (ask, samples) => {
                      let sampleText = '';
                      if (samples) {
                        try { sampleText = sampleValuesText((await searchEs(connectionId, selected, { body: '{"size":20}' })).docs); }
                        catch { /* không lấy được mẫu → vẫn gợi ý được bằng mapping */ }
                      }
                      return buildEsQuestion(ask, { index: selected, fields, samples: sampleText, current: body });
                    }}
                    parse={(o) => { const q = parseEsBody(o); return { code: q.body, note: q.note, payload: q }; }}
                    apply={(q) => { const prev = body; setBody(q.body); return { what: 'body _search', undo: () => setBody(prev) }; }}
                  />
                  <QueryEditor
                    mode="body"
                    fill
                    value={body}
                    onChange={setBody}
                    onRun={() => void runSearch()}
                    fields={fields}
                    varNames={varNames}
                    insertVar={insertVar && insertVar.seq > insertDone.current ? insertVar : null}
                    onInsertDone={(seq) => { insertDone.current = seq; }}
                    timeScope={`es:${connectionId}`}
                    label={`Body _search — như Kibana Dev Tools (trống = match_all)${fields.length ? ` · ${fields.length} field từ mapping` : ''}`}
                    placeholder='{ "query": { "term": { "field": "value" } }, "aggs": { … }, "sort": [{ "createdAt": "desc" }], "size": 50 }'
                  />
                  <div className="status-line cs-sticky" style={{ gap: 8 }}>
                    <button className="sm" disabled={busy} onClick={() => void runSearch()}>
                      {busy ? <span className="spinner" aria-hidden /> : '▶'} Search
                    </button>
                    <button className="ghost sm" disabled={busy} onClick={() => void runCount()}>Count</button>
                    {hasRefs(body) && (
                      <button className="ghost sm" disabled={busy} onClick={() => void previewVars()}
                        title="Chạy các biến rồi xem body _search sẽ gửi đi sau khi thay giá trị — chưa search">
                        👁 Xem body thay biến
                      </button>
                    )}
                    {countInfo && <span className="badge">{countInfo}</span>}
                    {varNote && <span className="badge"><span className="spinner" aria-hidden /> {varNote}</span>}
                    <span className="es-hint" style={{ marginLeft: 'auto' }}>size ≤ 200 · size 0 = chỉ lấy aggs · script bị chặn</span>
                  </div>
                  {resolved && resolved.from === body && (
                    <div className="xhint" style={{ padding: '2px 4px' }}>
                      𝑥 {describeStats(resolved.stats)}{' '}
                      <button className="chip-btn" onClick={() => setShowResolved(true)}>👁 Xem body đã thay biến</button>
                    </div>
                  )}
                  {showResolved && resolved && resolved.from === body && (
                    <div className="modal-backdrop" onClick={() => setShowResolved(false)}>
                      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(900px, 96vw)', maxHeight: '90vh', gap: 10 }}>
                        <div className="status-line">
                          <h3 style={{ margin: 0, flex: 1 }}>👁 Body _search sau khi thay biến — {selected}</h3>
                          <button className="ghost sm" onClick={() => setShowResolved(false)}>✕</button>
                        </div>
                        <ul className="xhint" style={{ margin: 0, paddingLeft: 18 }}>
                          {resolved.stats.map((s) => (
                            <li key={`${s.name}.${s.path}`}>
                              <code>{`{{${s.name}.${s.path}}}`}</code> → <b>{s.count.toLocaleString('en-US')}</b> giá trị
                              {' '}(quét {s.scanned.toLocaleString('en-US')} dòng, {s.tookMs}ms)
                            </li>
                          ))}
                        </ul>
                        <JsonViewer value={resolvedPretty} path={`es-resolved:/${paneKey}.json`} maxHeight={Math.round(window.innerHeight * 0.6)} />
                        <div className="status-line" style={{ gap: 8 }}>
                          <span className="xhint">Mảng giá trị gom một dòng cho dễ nhìn cấu trúc · Ctrl+F để tìm</span>
                          <span style={{ marginLeft: 'auto' }} />
                          <button className="ghost sm" disabled={busy} title="Chạy lại các biến để lấy giá trị mới nhất"
                            onClick={() => void previewVars(true)}>↻ Chạy lại biến</button>
                          <button className="ghost sm" title="Copy body đã thay (JSON hợp lệ — dán thẳng vào Kibana / Console được)"
                            onClick={() => void navigator.clipboard?.writeText(resolvedPretty)}>⧉ Copy</button>
                          <button className="sm" disabled={busy} onClick={() => { setShowResolved(false); void runSearch(); }}>▶ Search</button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="es-resultpane">
                {!result && <p className="xhint">Kết quả sẽ hiện ở đây sau khi chạy.</p>}
                {result && (
                  <ResultBox expanded={rx.expanded} onFind={() => flt.setOpen(true)}>
                    <div className="status-line" style={{ justifyContent: 'space-between' }}>
                      <span className="badge">
                        {fmtCount(result.total)}{result.totalRelation === 'gte' ? '+' : ''} khớp · hiển thị {result.docs.length} · from {result.from} · {result.tookMs}ms
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <FindButton flt={flt} />
                        <ExpandButton expanded={rx.expanded} onToggle={rx.toggle} />
                        {/* Xuất .xlsx — MỘT nút cho cả hai thứ: chỉ có document / chỉ có aggs (size=0) thì bấm là mở
                            thẳng hộp thoại tương ứng; có cả hai thì mở menu chọn. */}
                        {(() => {
                          const canDocs = result.docs.length > 0;
                          const canAggs = !!result.aggs;
                          const stale = hasRefs(body) && resolved?.from !== body;
                          const staleMsg = 'Body có biến đã sửa sau lần chạy trước — bấm Search lại để thay biến rồi xuất';
                          if (canDocs && canAggs) {
                            return (
                              <div className="es-con-export" style={{ position: 'relative' }}>
                                <button className="chip-btn" disabled={busy} aria-haspopup="menu" aria-expanded={exportMenu}
                                  title="Xuất document khớp query HOẶC kết quả aggregations ra .xlsx"
                                  onClick={() => setExportMenu((v) => !v)}>⬇ Export ▾</button>
                                {exportMenu && (
                                  <div className="es-menu-pop" role="menu" style={{ minWidth: 270 }}>
                                    <button className="es-menu-item" role="menuitem" disabled={stale} title={stale ? staleMsg : undefined}
                                      onClick={() => { setExportMenu(false); setExportOpen('excel'); }}>
                                      📄 Kết quả query
                                      <small>{stale ? 'biến đã sửa — Search lại trước' : `${fmtCount(result.total)}${result.totalRelation === 'gte' ? '+' : ''} document khớp · chọn cột`}</small>
                                    </button>
                                    <button className="es-menu-item" role="menuitem"
                                      onClick={() => { setExportMenu(false); setAggsExport({}); }}>
                                      Σ Aggregations
                                      <small>chọn agg, độ sâu agg con · gộp ô theo nhóm cha</small>
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          }
                          if (canAggs) {
                            return (
                              <button className="chip-btn" disabled={busy}
                                title="Xuất kết quả aggregations ra .xlsx — chọn agg, độ sâu agg con, cột, kiểu gộp ô trong hộp thoại"
                                onClick={() => setAggsExport({})}>⬇ Export aggs</button>
                            );
                          }
                          return (
                            <button className="chip-btn" disabled={busy || !canDocs || stale}
                              title={!canDocs
                                ? 'Không có document nào để xuất'
                                : stale ? staleMsg : 'Xuất TOÀN BỘ kết quả khớp query ra .xlsx (chọn cột trong hộp thoại)'}
                              onClick={() => setExportOpen('excel')}>⬇ Export</button>
                          );
                        })()}
                        {result.docs.length > 0 && (
                          <button className="chip-btn" disabled={busy || (hasRefs(body) && resolved?.from !== body)}
                            title={hasRefs(body) && resolved?.from !== body
                              ? 'Body có biến đã sửa sau lần chạy trước — bấm Search lại rồi gửi'
                              : 'Gửi (lại) webhook cho toàn bộ kết quả khớp query: map biến vào URL / params / header / body, chia batch'}
                            onClick={() => setExportOpen('webhook')}>📡 Gửi webhook</button>
                        )}
                        <button className="chip-btn" disabled={busy || result.size === 0 || result.from === 0}
                          onClick={() => void runSearch({ from: Math.max(0, result.from - result.size) })}>← Prev</button>
                        <button className="chip-btn" disabled={busy || result.size === 0 || result.from + result.docs.length >= Math.min(result.total, 10000 - result.size)}
                          onClick={() => void runSearch({ from: result.from + result.size })}>Next →</button>
                      </div>
                    </div>
                    <FilterBar flt={flt} />
                    <div className="es-results">
                      {result.aggs && (
                        <>
                          <div className="status-line" style={{ gap: 8 }}>
                            <strong style={{ fontSize: 12.5 }}>Σ Aggregations</strong>
                            <div className="mongo-subnav es-aggs-view" role="tablist" aria-label="Cách xem aggregations">
                              <button role="tab" aria-selected={aggsView === 'table'} className={aggsView === 'table' ? 'on' : ''}
                                title="Bảng đọc nhanh: key · doc_count · metric con" onClick={() => setAggsView('table')}>▦ Bảng</button>
                              <button role="tab" aria-selected={aggsView === 'json'} className={aggsView === 'json' ? 'on' : ''}
                                title="Nguyên JSON aggregations ES trả về — Ctrl+F để tìm, có nút Copy" onClick={() => setAggsView('json')}>{'{ }'} JSON response</button>
                            </div>
                            <span style={{ flex: 1 }} />
                            {aggsView === 'json' && (
                              <button className="chip-btn" title="Copy JSON aggregations vào clipboard"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(aggsPretty).then(() => {
                                    setAggsCopied(true);
                                    setTimeout(() => setAggsCopied(false), 1500);
                                  });
                                }}>{aggsCopied ? '✓ Đã copy' : '⧉ Copy'}</button>
                            )}
                          </div>
                          {aggsView === 'json' ? (
                            <>
                              {result.aggs.truncated && (
                                <span className="badge" style={{ color: 'var(--err)' }}>kết quả aggs quá dài — đã bị cắt bớt (bản copy cũng thiếu)</span>
                              )}
                              <JsonViewer value={aggsPretty} path={`es-aggs:/${paneKey}.json`}
                                maxHeight={Math.round(window.innerHeight * 0.6)} />
                            </>
                          ) : (
                            <AggsResult json={result.aggs.json} truncated={result.aggs.truncated}
                              onExport={(name) => setAggsExport({ only: name })} />
                          )}
                        </>
                      )}
                      {result.docs.length === 0 && (
                        <p className="empty">{result.size === 0 ? 'size = 0 — chỉ lấy aggregations, không lấy document.' : 'Không có document nào khớp.'}</p>
                      )}
                      {flt.needle && flt.rows.length === 0 && result.docs.length > 0 && <p className="empty">Không có document nào khớp ô tìm.</p>}
                      {flt.rows.map(({ item: d, index: i }) => (
                        <DocCard
                          key={`${result.from}-${i}`}
                          json={d.json}
                          truncated={d.truncated}
                          index={result.from + i}
                          // Khoá model Monaco: phải riêng theo TAB nữa (paneKey),
                          // không thì hai tab mở cùng một index sẽ dùng chung model.
                          docKey={`${paneKey}/${result.from + i}`}
                        />
                      ))}
                    </div>
                  </ResultBox>
                )}
                </div>
              </ColSplit>
            )}

            {idxTab === 'mapping' && (
              mapping
                ? (
                  <>
                    <div className="status-line" style={{ gap: 8 }}>
                      {mapping.truncated && <span className="badge" style={{ color: 'var(--err)' }}>truncated</span>}
                      <span className="es-hint">Ctrl+F để tìm field trong mapping</span>
                      <button className="chip-btn" style={{ marginLeft: 'auto' }} title="Copy mapping"
                        onClick={() => void navigator.clipboard?.writeText(mapping.json)}>⧉</button>
                    </div>
                    <JsonViewer value={mapping.json} path={`es-mapping:/${paneKey}.json`} maxHeight={620} />
                  </>
                )
                : <p className="empty">{busy ? 'Đang tải mapping…' : 'Chưa tải được mapping.'}</p>
            )}

            {idxTab === 'info' && (
              !target.single ? <TargetInfo target={target} /> : selectedInfo ? (
                <table className="es-table">
                  <tbody>
                    <tr><td>Health</td><td style={{ textAlign: 'left' }}>{selectedInfo.health}</td></tr>
                    <tr><td>Status</td><td style={{ textAlign: 'left' }}>{selectedInfo.status}</td></tr>
                    <tr><td>Documents</td><td style={{ textAlign: 'left' }}>{fmtCount(selectedInfo.docsCount)}</td></tr>
                    <tr><td>Store size</td><td style={{ textAlign: 'left' }}>{fmtBytes(selectedInfo.sizeBytes)}</td></tr>
                    <tr><td>Shards</td><td style={{ textAlign: 'left' }}>{selectedInfo.primaries} primary × {selectedInfo.replicas} replica</td></tr>
                  </tbody>
                </table>
              ) : <p className="empty">Không có thông tin index (tải lại danh sách).</p>
            )}
          </>
        )}
      </div>
      {treeVisible && <Splitter {...tree.grip} />}

      {aggsExport && selected && result?.aggs && (
        <AggsExportModal
          target={selected}
          connectionId={connectionId}
          only={aggsExport.only}
          // Bản đang hiển thị còn nguyên thì xuất đúng cái đang nhìn; bị cắt bớt thì chạy lại lấy bản đầy đủ.
          aggs={result.aggs.truncated ? null : parseAggs(result.aggs.json)}
          loadFull={async () => {
            const r = await searchEs(connectionId, selected, { body: resolved?.from === body ? resolved.text : body, aggsFull: true });
            const a = r.aggs ? parseAggs(r.aggs.json) : null;
            if (!a) throw new Error('Query không trả về aggregations');
            return a;
          }}
          onClose={() => setAggsExport(null)}
          onDone={(rows, filename) => {
            setAggsExport(null);
            setNotice(`Đã xuất ${rows.toLocaleString('en-US')} dòng aggs → ${filename}`);
            setTimeout(() => setNotice(null), 5000);
          }}
        />
      )}
      {exportOpen && selected && result && (
        <ExportModal
          mode={exportOpen}
          connectionId={connectionId}
          selfVar={selfTab}
          // Mỗi tab query nhớ cột xuất riêng (theo index) tới khi đóng tab.
          draftKey={exportDraftKey('es', connectionId, tabId)}
          index={selected}
          // Truyền BODY nguyên bản chứ không phải query rời: tab này cho gõ cả
          // sort/_source/size kiểu Dev Tools, tách lấy mỗi `query` sẽ xuất ra
          // một tập kết quả KHÁC với cái người dùng đang nhìn.
          body={resolved?.from === body ? resolved.text : body}
          queryText={body}
          querySummary={body.trim() ? (resolved?.from === body ? 'body _search đang gõ (đã thay biến)' : 'body _search đang gõ') : 'match_all'}
          // Gợi ý field: mapping (đầy đủ) + tên field có thật trong kết quả.
          fieldSuggestions={[
            ...fields.map((f) => ({ value: f.path, hint: f.type })),
            ...[...new Set(['_id', ...deriveEsFieldNames(result.docs)])].filter((p) => !fields.some((f) => f.path === p)),
          ]}
          defaultTitle={selected}
          onClose={() => setExportOpen(false)}
          onDone={(rows, filename) => {
            setExportOpen(false);
            setNotice(`Đã xuất ${rows.toLocaleString('en-US')} dòng → ${filename}`);
            setTimeout(() => setNotice(null), 5000);
          }}
        />
      )}
    </div>
  );
}

function parseAggs(json: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Ô đích truy vấn (hiện khi cây indices đang ẩn). Nhận đúng cú pháp `<target>` của ES:
 * một index, một alias, wildcard `logs-*`, hoặc nhiều thứ đó cách nhau dấu phẩy.
 *
 * Gợi ý luôn áp cho PHẦN ĐANG GÕ (sau dấu phẩy cuối), nên gõ `idx_a, idx_` vẫn được
 * gợi ý cho tên thứ hai. Bàn phím:
 *   ↑/↓  chạy trong danh sách (dòng sáng là dòng Enter sẽ dùng)
 *   Enter       dòng gợi ý → điền vào phần đang gõ rồi mở; dòng "Mở …" → mở nguyên chữ đã gõ
 *   Tab         thêm dòng gợi ý vào danh sách, gõ tiếp tên khác (chọn nhiều index bằng bàn phím)
 *   Ctrl+Enter  mở đúng chữ đã gõ, bỏ qua gợi ý
 *   Esc         trả về đích cũ
 * Chuột: bấm dòng = mở; Shift+click hoặc nút ＋ cuối dòng = thêm vào danh sách.
 */
type PickRow =
  | { kind: 'raw' }
  | { kind: 'alias'; name: string; a: EsAliasInfo }
  | { kind: 'index'; name: string; ix: EsIndexInfo };

const showTarget = (t: string) => splitTarget(t).join(', ');

function TargetPicker({ indices, aliases, value, onPick }: {
  indices: EsIndexInfo[];
  aliases: EsAliasInfo[];
  value: string;
  onPick: (target: string) => void;
}) {
  const shown = showTarget(value);
  const [text, setText] = useState(shown);
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { setText(shown); }, [shown]);

  const untouched = text === shown;
  const cut = text.lastIndexOf(',') + 1;
  /** Phần đã gõ xong (trước dấu phẩy cuối). Chưa sửa gì thì "thêm" là nối vào đích hiện tại. */
  const head = untouched ? '' : text.slice(0, cut);
  const token = untouched ? '' : text.slice(cut).trim();
  const needle = token.toLowerCase();
  const typed = normalizeTarget(text);

  const rows = useMemo<PickRow[]>(() => {
    const used = new Set(splitTarget(head));
    const sug: PickRow[] = [
      ...aliases
        .filter((a) => !used.has(a.alias) && (!needle || a.alias.toLowerCase().includes(needle)))
        .map((a) => ({ kind: 'alias' as const, name: a.alias, a })),
      ...indices
        .filter((i) => !used.has(i.name) && (!needle || i.name.toLowerCase().includes(needle)))
        .map((ix) => ({ kind: 'index' as const, name: ix.name, ix })),
    ].slice(0, 60);
    if (untouched || !typed) return sug;
    const exact = sug.some((r) => r.kind !== 'raw' && r.name === token);
    // Dòng "Mở nguyên chữ đã gõ": cần khi đích là danh sách / wildcard / tên không có trong gợi ý.
    const needRaw = typed.includes(',') || typed.includes('*') || !exact;
    if (!needRaw) return sug;
    // Đứng đầu khi phần đang gõ đã "xong" (trống, wildcard, trùng tên) — Enter là mở luôn;
    // còn đang gõ dở thì gợi ý lên trước, dòng mở nguyên văn xuống cuối.
    const rawFirst = !token || token.includes('*') || exact || sug.length === 0;
    return rawFirst ? [{ kind: 'raw' }, ...sug] : [...sug, { kind: 'raw' }];
  }, [aliases, indices, head, needle, token, typed, untouched]);

  // Gõ tiếp là danh sách đổi → về dòng đầu.
  useEffect(() => { setCur(0); }, [text]);
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('.on')?.scrollIntoView({ block: 'nearest' });
  }, [cur, open]);

  const rawInfo = useMemo(() => (typed ? resolveTarget(typed, indices, aliases) : null), [typed, indices, aliases]);
  /** Đích ĐANG query (không phải chữ đang gõ) — cho thẻ rê chuột: ô hẹp tới đâu cũng đọc được đủ tên. */
  const current = useMemo(() => (value ? resolveTarget(value, indices, aliases) : null), [value, indices, aliases]);
  const [hover, setHover] = useState(false);

  const commit = (target: string) => {
    const t = normalizeTarget(target);
    if (!t) return;
    onPick(t);
    setOpen(false);
    inputRef.current?.blur();
  };
  /** Điền tên vào phần đang gõ (thay phần gõ dở). */
  const complete = (name: string) => `${head}${name}`;
  /** Thêm vào danh sách rồi để con trỏ ở cuối, gõ tiếp tên khác. */
  const add = (name: string) => {
    const base = untouched ? value : head;
    const next = `${showTarget(normalizeTarget(`${base},${name}`))}, `;
    setText(next);
    setOpen(true);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) { el.focus(); el.setSelectionRange(next.length, next.length); }
    });
  };
  const pickRow = (r: PickRow | undefined) => {
    if (!r) { commit(text); return; }
    commit(r.kind === 'raw' ? text : complete(r.name));
  };

  return (
    <div className="es-ixpick" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <input
        ref={inputRef}
        className="input mono"
        value={text}
        onFocus={(e) => { setOpen(true); setCur(0); e.target.select(); }}
        onBlur={() => { setOpen(false); setText(shown); }}
        onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setCur((c) => (rows.length ? (c + 1) % rows.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            setCur((c) => (rows.length ? (c - 1 + rows.length) % rows.length : 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) commit(text);
            else pickRow(rows[cur]);
          } else if (e.key === 'Tab' && !e.shiftKey && open) {
            const r = rows[cur];
            if (r && r.kind !== 'raw') { e.preventDefault(); add(r.name); }
          } else if (e.key === 'Escape') {
            (e.target as HTMLInputElement).blur();
          }
        }}
        placeholder="index, alias, logs-* hoặc a, b, c"
        aria-label="Đích truy vấn"
      />
      {/* Rê chuột (chưa bấm vào ô): đủ tên từng đích + mỗi đích là gì — thay cho tooltip chữ của trình duyệt. */}
      {hover && !open && current && current.parts.length > 0 && (
        <div className="es-ixpick-full" role="tooltip">
          <div className="es-ixpick-full-head">
            Đang truy vấn {current.parts.length > 1 ? `${current.parts.length} đích` : 'đích'} — {describeTarget(current)}
          </div>
          {current.parts.map((part) => (
            <div key={part.name} className="es-ixpick-full-row">
              <span className={part.kind === 'alias' ? 'es-kind-alias' : undefined} aria-hidden>
                {part.kind === 'alias' ? '⤳' : part.kind === 'wildcard' ? '✱' : part.kind === 'index' ? '●' : '⚠'}
              </span>
              <code>{part.name}</code>
              <span className="es-ixpick-meta">
                {part.kind === 'alias' ? `alias · ${part.indices.length} index`
                  : part.kind === 'wildcard' ? `mẫu · ${part.indices.length} index`
                    : part.kind === 'index' ? 'index' : 'không thấy trong cụm'}
              </span>
            </div>
          ))}
          <div className="es-ixpick-full-foot">Bấm vào ô để đổi: một index, alias, <code>logs-*</code>, hoặc nhiều đích cách nhau dấu phẩy.</div>
        </div>
      )}
      {open && (
        <div className="es-ixpick-menu" ref={menuRef}>
          {rows.length === 0 && <div className="es-ixpick-empty">Không có index / alias nào khớp</div>}
          {rows.map((r, i) => {
            const on = i === cur ? 'on' : undefined;
            if (r.kind === 'raw') {
              return (
                <button key="__raw" className={`es-ixpick-raw ${on ?? ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setCur(i)}
                  onClick={() => commit(text)}>
                  <span>↵</span>
                  <span className="es-ixpick-name">Mở <b>{showTarget(typed)}</b></span>
                  <span className="es-ixpick-meta">{rawInfo ? describeTarget(rawInfo) : ''}</span>
                </button>
              );
            }
            return (
              <button key={`${r.kind}:${r.name}`} className={on}
                onMouseDown={(e) => e.preventDefault()} // giữ focus ở ô nhập
                onMouseEnter={() => setCur(i)}
                onClick={(e) => { if (e.shiftKey) add(r.name); else commit(complete(r.name)); }}
                title={r.kind === 'alias'
                  ? `Alias → ${r.a.indices.length} index:\n${r.a.indices.slice(0, 30).join('\n')}${r.a.indices.length > 30 ? '\n…' : ''}`
                  : `${fmtCount(r.ix.docsCount)} docs · ${fmtBytes(r.ix.sizeBytes)}`}
              >
                {r.kind === 'alias'
                  ? <span className="es-kind-alias">⤳</span>
                  : <span style={{ color: healthColor(r.ix.health) }}>●</span>}
                <span className="es-ixpick-name">{r.name}</span>
                <span className="es-ixpick-meta">
                  {r.kind === 'alias' ? `alias · ${r.a.indices.length} index` : fmtCount(r.ix.docsCount)}
                </span>
                <span className="es-ixpick-add" title="Thêm vào danh sách (Tab / Shift+click)"
                  onClick={(e) => { e.stopPropagation(); add(r.name); }}>＋</span>
              </button>
            );
          })}
          <div className="es-ixpick-foot">
            <span><kbd>Enter</kbd> mở</span>
            <span><kbd>Tab</kbd> / <kbd>＋</kbd> thêm vào danh sách</span>
            <span><kbd>Ctrl+Enter</kbd> mở đúng chữ đã gõ</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** `alias → 5 index · 1.2M docs`, `3 index · 450K docs`, kèm cảnh báo phần không thấy. */
function describeTarget(t: ResolvedTarget): string {
  const docs = t.indices.reduce((n, i) => n + i.docsCount, 0);
  const lead = t.parts.length === 1 && t.parts[0].kind === 'alias' ? 'alias → ' : '';
  const unknown = t.parts.filter((p) => p.kind === 'unknown' || (p.kind === 'wildcard' && !p.indices.length)).length;
  return `${lead}${t.indices.length} index · ${fmtCount(docs)} docs${unknown ? ` · ⚠ ${unknown} không thấy` : ''}`;
}

/** Chip cạnh ô đích khi đích không phải một index đơn: tóm tắt, bấm để xem chi tiết ở tab Info. */
function TargetSummary({ target, onClick }: { target: ResolvedTarget; onClick: () => void }) {
  const warn = target.parts.some((p) => p.kind === 'unknown' || (p.kind === 'wildcard' && !p.indices.length));
  const names = target.indices.map((i) => i.name);
  return (
    <button className={`chip-btn es-target-sum${warn ? ' warn' : ''}`} onClick={onClick}
      title={`${names.slice(0, 30).join('\n')}${names.length > 30 ? `\n… +${names.length - 30}` : ''}\n\nBấm để xem từng index ở tab Info`}>
      {describeTarget(target)}
    </button>
  );
}

const KIND_LABEL: Record<string, string> = { index: 'index', alias: 'alias', wildcard: 'wildcard', unknown: 'không thấy' };

/** Tab Info khi đích là alias / wildcard / danh sách: các phần đã gõ và bảng từng index cụ thể. */
function TargetInfo({ target }: { target: ResolvedTarget }) {
  const docs = target.indices.reduce((n, i) => n + i.docsCount, 0);
  const bytes = target.indices.reduce((n, i) => n + i.sizeBytes, 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflow: 'auto' }}>
      <div className="es-target-parts">
        {target.parts.map((p) => (
          <span key={p.name} className={`badge es-part-${p.kind}`}
            title={p.kind === 'unknown'
              ? 'Không có trong danh sách index/alias đã tải — có thể là index hệ thống, vừa tạo (bấm ↻ ở danh sách) hoặc gõ sai tên. ES sẽ báo lỗi nếu không tồn tại.'
              : undefined}>
            <b>{p.name}</b> · {KIND_LABEL[p.kind]}{p.kind === 'alias' || p.kind === 'wildcard' ? ` → ${p.indices.length}` : ''}
          </span>
        ))}
      </div>
      {target.indices.length > 0 ? (
        <table className="es-table">
          <thead>
            <tr><th style={{ textAlign: 'left' }}>Index</th><th>Health</th><th>Documents</th><th>Store size</th><th>Shards</th></tr>
          </thead>
          <tbody>
            {target.indices.map((i) => (
              <tr key={i.name}>
                <td style={{ textAlign: 'left' }} className="mono">{i.name}</td>
                <td><span style={{ color: healthColor(i.health) }}>●</span> {i.health}</td>
                <td>{fmtCount(i.docsCount)}</td>
                <td>{fmtBytes(i.sizeBytes)}</td>
                <td>{i.primaries}p × {i.replicas}r</td>
              </tr>
            ))}
            <tr style={{ fontWeight: 600 }}>
              <td style={{ textAlign: 'left' }}>Tổng {target.indices.length} index</td>
              <td />
              <td>{fmtCount(docs)}</td>
              <td>{fmtBytes(bytes)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      ) : <p className="empty">Không giải được ra index nào từ danh sách đã tải (bấm ↻ ở danh sách indices để tải lại).</p>}
    </div>
  );
}

/** One document rendered as collapsible pretty JSON with a copy button.
 *
 *  Phần mở ra dùng <JsonViewer> (Monaco read-only) chứ không phải <pre>: có tô
 *  màu JSON và Ctrl+F tìm trong CẢ document, kể cả phần đang cuộn khuất. Editor
 *  chỉ được dựng khi thẻ đã mở, nên một trang 200 document không tạo 200 editor.
 *
 *  memo + chỉ format khi MỞ: trước đây mỗi lần phiên re-render (busy, đếm, gõ…) cả 200 thẻ đều chạy lại prettyDoc
 *  (parse + stringify cả document) và gọt khoảng trắng trên NGUYÊN chuỗi JSON chỉ để lấy 160 ký tự xem trước —
 *  document lớn là chiếm luồng chính, ô nhập trông như bị khoá. */
const DocCard = memo(function DocCard({ json, truncated, index, docKey }: {
  json: string; truncated: boolean; index: number;
  /** Khoá duy nhất cho model Monaco của thẻ này. */
  docKey: string;
}) {
  const [open, setOpen] = useState(false);
  const pretty = useMemo(() => (open ? prettyDoc(json) : ''), [open, json]);
  // Gọt khoảng trắng trên một đoạn đầu đủ dài thay vì cả chuỗi (gom khoảng trắng chỉ làm chuỗi NGẮN đi).
  const oneLine = useMemo(() => json.slice(0, 400).replace(/\s+/g, ' '), [json]);
  return (
    <div className="es-doc">
      <div className="es-doc-head" onClick={() => setOpen((v) => !v)}>
        <span className="es-tree-caret">{open ? '▾' : '▸'}</span>
        <span className="es-doc-idx">#{index + 1}</span>
        {!open && <code className="es-doc-preview">{oneLine.length > 160 || json.length > 400 ? `${oneLine.slice(0, 160)}…` : oneLine}</code>}
        {truncated && <span className="badge" style={{ color: 'var(--err)' }}>truncated</span>}
        <button
          className="chip-btn"
          title="Copy JSON"
          onClick={(e) => { e.stopPropagation(); void navigator.clipboard?.writeText(pretty || prettyDoc(json)); }}
        >⧉</button>
      </div>
      {open && (
        <JsonViewer
          value={pretty}
          path={`es-doc:/${docKey}.json`}
          maxHeight={460}
        />
      )}
    </div>
  );
});
