'use client';

// GỬI WEBHOOK từ kết quả truy vấn (Mongo / ES / PostgreSQL) — ca chính: hệ thống khách bị miss webhook, lọc ra các dòng thiếu rồi
// gửi lại. Nhận CÙNG props với ExportDialog (đếm / tải dữ liệu / nối bảng do từng loại lo), chỉ khác đích đến.
//
// BA MÀN: khai cấu hình (trái: request · phải: danh sách biến + xem trước bằng dữ liệu thật) → xác nhận (đã tải hết và
// dựng thử MỌI dòng nên con số là chính xác) → tiến độ (tạm dừng / dừng / gửi lại dòng lỗi / nhật ký CSV).
// Cú pháp biến: lib/webhookTemplate. Dựng + gửi: lib/webhookRun. Lưu cấu hình: lib/webhookConfigs.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './webhook.css';
import { explodeRows, collectByPath, MAX_EXPORT_ROWS } from '@/lib/mongoReport';
import { enrichRows, isStatsJoin, joinProblem, withJoinParents, isJoinPath, type JoinCheck, type JoinDraft } from '@/lib/exportJoin';
import { runCellFns } from '@/lib/cellFn';
import { loadQueryVars } from '@/lib/esQueryVars';
import { tabQueryVars } from '@/lib/tabVars';
import { looksLikeCurl, parseCurl } from '@/lib/curlParse';
import { downloadBlob } from '@/lib/saveFile';
import { asText, plainJson, SPECIALS } from '@/lib/webhookTemplate';
import {
  bodyless, buildRequest, canGroup, compileConfig, destinationOf, planRun, testKey, refsOf, resultsCsv, rowIdentity, runPlan, sendOne, sendViaProxy, topFields, RunControl,
  type BuiltRequest, type Compiled, type HookEnv, type HookPlan, type HookResult,
} from '@/lib/webhookRun';
import {
  emptyConfig, loadHookDraft, loadHooks, removeHook, restoreHook, saveHook, saveHookDraft,
  type HookBodyType, type HookConfig, type HookOptions, type SavedHook,
} from '@/lib/webhookConfigs';
import type { ExportDialogProps } from '../ExportDialog';
import JoinEditor from '../JoinEditor';
import SuggestInput, { type SuggestOption } from '../../SuggestInput';
import KvEditor from './KvEditor';
import VarInput, { VarTargetContext, type VarTarget } from './VarInput';
import { ConfirmView, ProgressView, RequestView, nf } from './RunView';

type Row = Record<string, unknown>;
type Tab = 'body' | 'params' | 'headers' | 'joins' | 'send';

const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE', 'GET'];
const BODY_TYPES: { value: HookBodyType; label: string }[] = [
  { value: 'json', label: 'JSON' }, { value: 'fields', label: 'JSON dạng bảng' }, { value: 'form', label: 'Form urlencoded' },
  { value: 'raw', label: 'Text / XML' }, { value: 'none', label: 'Không có' },
];
const SAMPLE = 10;

/** Dòng đã gửi thành công từ lúc mở app, theo đích (sống qua lần đóng / mở hộp) — để không gửi trùng. */
const sentOk = new Map<string, Set<string>>();
/** Kết quả gửi thử theo cấu hình (testKey), từ lúc mở app: true = đã có request thành công, chuỗi = lỗi lần thử gần nhất. */
const testedCfg = new Map<string, true | string>();

/** Đường dẫn field của một bản ghi mẫu, tới 4 tầng; đi xuyên list object như collectByPath. */
function fieldPaths(v: unknown, prefix = '', depth = 0, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) { v.slice(0, 3).forEach((x) => { if (x && typeof x === 'object') fieldPaths(x, prefix, depth, out); }); return out; }
  if (!v || typeof v !== 'object' || depth > 3) return out;
  for (const [k, x] of Object.entries(v)) {
    if (k.startsWith('$') || (!prefix && k.startsWith('~'))) continue;
    const p = prefix ? `${prefix}.${k}` : k;
    out.add(p);
    fieldPaths(plainJson(x), p, depth + 1, out);
  }
  return out;
}

/** Tính trước các biểu thức {{= …}} trong worker. */
async function evalExprs(exprs: string[], rows: Row[], aliases: string[]): Promise<Map<string, unknown[]>> {
  if (!exprs.length || !rows.length) return new Map();
  const r = await runCellFns({
    cols: exprs.map((code, id) => ({ id, label: code, code, onEmpty: true, values: new Array<unknown>(rows.length).fill(null) })),
    rows, aliases, perRow: true,
  });
  if (!r.ok) throw new Error(r.error.replace(/^Cột "/, 'Biểu thức "').replace('Hàm của cột', 'Biểu thức'));
  return new Map(r.out.map((o) => [exprs[o.id], o.values]));
}

export default function WebhookDialog(props: ExportDialogProps) {
  const { target, querySummary, fieldSuggestions, extra, blocked, queryText, selfVar, countRows, fetchRows, onClose } = props;

  // ── Cấu hình ─────────────────────────────────────────────────────────────
  const [cfg, setCfg] = useState<HookConfig>(() => loadHookDraft(target) ?? emptyConfig());
  const patch = useCallback((p: Partial<HookConfig>) => setCfg((c) => ({ ...c, ...p })), []);
  const opt = (p: Partial<HookOptions>) => setCfg((c) => ({ ...c, options: { ...c.options, ...p } }));
  const setJoins = useCallback<React.Dispatch<React.SetStateAction<JoinDraft[]>>>(
    (a) => setCfg((c) => ({ ...c, joins: typeof a === 'function' ? a(c.joins) : a })), []);
  const [tab, setTab] = useState<Tab>('body');
  /** Tab có ô nhập xem gần nhất — chèn biến từ tab "Nối dữ liệu" thì quay về đó cho thấy kết quả. */
  const inputTab = useRef<Tab>('body');
  if (tab !== 'joins') inputTab.current = tab;
  const [note, setNote] = useState<string | null>(null);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  useEffect(() => {
    const t = setTimeout(() => saveHookDraft(target, cfg), 400);
    return () => clearTimeout(t);
  }, [target, cfg]);
  useEffect(() => () => saveHookDraft(target, cfgRef.current), [target]);

  // Cấu hình đã lưu: của đúng nguồn này lên trước.
  const [saved, setSaved] = useState<SavedHook[]>(() => loadHooks());
  const [savedId, setSavedId] = useState('');
  const [name, setName] = useState('');
  const [undo, setUndo] = useState<SavedHook | null>(null);
  const cur = saved.find((s) => s.id === savedId);
  const dirty = !!cur && JSON.stringify(cur.config) !== JSON.stringify(cfg);
  const mine = saved.filter((s) => s.target === target);
  const others = saved.filter((s) => s.target !== target);

  // ── Dữ liệu mẫu ──────────────────────────────────────────────────────────
  const [vars] = useState(() => [...loadQueryVars(), ...tabQueryVars()].filter((v) => v.name !== selfVar));
  const [base, setBase] = useState<Row[] | null>(null);
  const [sample, setSample] = useState<Row[]>([]);
  const [sampleErr, setSampleErr] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, JoinCheck>>({});
  const [reload, setReload] = useState(0);
  const [at, setAt] = useState(0);
  const fetchRef = useRef(fetchRows);
  fetchRef.current = fetchRows;
  useEffect(() => {
    let alive = true;
    setBase(null);
    setSampleErr(null);
    fetchRef.current({ paths: [], all: true, max: SAMPLE, onProgress: () => {} })
      .then((r) => { if (alive) setBase(r.rows.slice(0, SAMPLE)); })
      .catch((e: Error) => { if (alive) { setBase([]); setSampleErr(e.message); } });
    return () => { alive = false; };
  }, [reload]);

  const aliases = useMemo(() => cfg.joins.map((j) => j.alias), [cfg.joins]);
  const goodJoins = useMemo(() => withJoinParents(cfg.joins, cfg.joins).filter((j) => !joinProblem(j, cfg.joins)), [cfg.joins]);
  const joinKey = JSON.stringify(goodJoins);
  const explode = cfg.explode.trim();
  useEffect(() => {
    if (!base) return;
    if (!goodJoins.length) {
      setChecks({});
      setSample(explode ? explodeRows(base, explode, SAMPLE).rows : base);
      return;
    }
    let alive = true;
    const t = setTimeout(async () => {
      // Mỗi phép nối chạy riêng: một phép nối hỏng không làm mất xem trước của phần còn lại.
      const rows = base.map((r) => ({ ...r }));
      const next: Record<string, JoinCheck> = {};
      for (const j of goodJoins) {
        const blank = { loading: false, total: rows.length, matched: 0, noKey: 0, unmatched: [] as string[] };
        const keys = rows.map((r) => asText(plainJson(collectByPath(r, j.sourceField.trim()))));
        try {
          const [st] = await enrichRows(rows, [j], { [j.alias]: null }, { vars });
          next[j.id] = {
            ...blank, matched: st.matched, noKey: keys.filter((k) => !k).length,
            unmatched: [...new Set(rows.flatMap((r, i) => (keys[i] && r[`~${j.alias}`] === undefined ? [keys[i].slice(0, 40)] : [])))].slice(0, 3),
          };
        } catch (e) { next[j.id] = { ...blank, error: (e as Error).message }; }
        if (!alive) return;
      }
      setChecks(next);
      setSample(explode ? explodeRows(rows, explode, SAMPLE).rows : rows);
    }, 600);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, joinKey, explode]);
  const idx = Math.min(at, Math.max(0, sample.length - 1));

  // ── Biến gợi ý ───────────────────────────────────────────────────────────
  const [joinFields, setJoinFields] = useState<Record<string, SuggestOption[]>>({});
  const onTargetFields = useCallback((id: string, f: SuggestOption[]) => setJoinFields((m) => (m[id] === f ? m : { ...m, [id]: f })), []);
  const ownFields = useMemo<SuggestOption[]>(() => {
    const m = new Map<string, SuggestOption>();
    for (const r of base ?? []) for (const p of fieldPaths(r)) if (!m.has(p)) m.set(p, { value: p });
    // Field có thật trong dữ liệu lên trước, field khai ở mapping / lấy mẫu theo sau.
    for (const f of fieldSuggestions) { const o = typeof f === 'string' ? { value: f } : f; m.set(o.value, o); }
    return [...m.values()];
  }, [base, fieldSuggestions]);
  const varOptions = useMemo<SuggestOption[]>(() => [
    ...ownFields,
    ...cfg.joins.filter((j) => !isStatsJoin(j)).flatMap((j) => (joinFields[j.id] ?? []).map((f) => ({ value: `~${j.alias}.${f.value}`, hint: f.hint }))),
  ], [ownFields, cfg.joins, joinFields]);
  const joinSrc = useMemo(() => varOptions, [varOptions]);

  const focusTarget = useRef<VarTarget | null>(null);
  const insertVar = useCallback((path: string) => {
    if (focusTarget.current) { focusTarget.current.insert(`{{${path}}}`); return; }
    void navigator.clipboard?.writeText(`{{${path}}}`);
    setNote(`Đã copy {{${path}}} — bấm vào một ô trước rồi chọn biến thì sẽ chèn thẳng vào ô đó.`);
  }, []);
  const [varQ, setVarQ] = useState('');
  const palette = useMemo(() => {
    const q = varQ.trim().toLowerCase();
    return [...varOptions, ...SPECIALS].filter((o) => !q || o.value.toLowerCase().includes(q)).slice(0, 300);
  }, [varOptions, varQ]);

  // ── Kiểm cấu hình + xem trước ────────────────────────────────────────────
  const compiled = useMemo<{ c: Compiled | null; error: string | null }>(() => {
    try {
      const c = compileConfig(cfg);
      const refs = refsOf(c, aliases);
      for (const a of Object.keys(refs.joins)) {
        const j = cfg.joins.find((x) => x.alias === a);
        if (!j) throw new Error(`Biến ~${a}.… trỏ vào phép nối chưa khai — thêm ở tab "Nối dữ liệu"`);
      }
      const used = cfg.joins.filter((j) => j.alias in refs.joins);
      for (const j of withJoinParents(used, cfg.joins)) { const p = joinProblem(j, cfg.joins); if (p) throw new Error(`Nối "${j.alias}": ${p}`); }
      return { c, error: null };
    } catch (e) { return { c: null, error: (e as Error).message }; }
  }, [cfg, aliases]);

  const [preview, setPreview] = useState<{ req: BuiltRequest | null; error: string | null }>({ req: null, error: null });
  const envOfSample = useCallback(async (c: Compiled): Promise<HookEnv> => (
    { c, rows: sample, exprs: await evalExprs(refsOf(c, aliases).exprs, sample, aliases) }), [sample, aliases]);
  useEffect(() => {
    const { c } = compiled;
    if (!c || !sample.length) { setPreview({ req: null, error: null }); return; }
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const env = await envOfSample(c);
        // Gộp: chỉ các dòng cùng đích với dòng đang xem — đúng như lúc gửi thật (planRun tách theo đích).
        const dest = c.wrapper ? destinationOf(env, idx) : '';
        const rows = c.wrapper
          ? sample.map((_r, i) => i).slice(idx, idx + Math.max(1, c.cfg.options.batchSize)).filter((i) => destinationOf(env, i) === dest)
          : [idx];
        const req = buildRequest(env, rows);
        if (alive) setPreview({ req, error: null });
      } catch (e) { if (alive) setPreview({ req: null, error: (e as Error).message }); }
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [compiled, sample, idx, envOfSample]);

  // ── Đã gửi thành công (chống gửi trùng) ──────────────────────────────────
  const sentKey = (c: Compiled) => `${target}|${c.cfg.method} ${c.url.source}`;
  const markSent = (env: HookEnv, r: HookResult) => {
    if (!r.ok) return;
    testedCfg.set(testKey(target, env.c.cfg), true);
    const k = sentKey(env.c);
    const set = sentOk.get(k) ?? new Set<string>();
    sentOk.set(k, set);
    for (const i of r.rows) set.add(rowIdentity(env.rows[i], env.c.cfg.explode));
  };

  // ── Gửi thử một dòng ─────────────────────────────────────────────────────
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<HookResult | null>(null);
  useEffect(() => setTest(null), [cfg]); // cấu hình đổi thì kết quả gửi thử cũ không còn đúng
  const sendTest = async () => {
    if (!compiled.c || testing) return;
    setTesting(true);
    setTest(null);
    try {
      const env = await envOfSample(compiled.c);
      const req = buildRequest(env, [idx]);
      if (req.missingInUrl) throw new Error('URL thiếu dữ liệu ở dòng này');
      const r = await sendOne(req, { ...compiled.c.cfg.options, retries: 0 }, sendViaProxy, async () => true);
      const result: HookResult = { ...r, no: 1, rows: [idx], batch: 1 };
      if (!result.ok) testedCfg.set(testKey(target, env.c.cfg), result.error ?? `HTTP ${result.status}`);
      markSent(env, result);
      setTest(result);
    } catch (e) { setPreview((p) => ({ ...p, error: (e as Error).message })); }
    finally { setTesting(false); }
  };

  // ── Chuẩn bị → xác nhận → chạy ───────────────────────────────────────────
  const [view, setView] = useState<'edit' | 'confirm' | 'run'>('edit');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState<{ env: HookEnv; plan: HookPlan; capped: boolean; counted: number | null; fetched: number; sentBefore: number; resend?: boolean } | null>(null);
  /** Tick xác nhận gửi hàng loạt — gắn với đúng kế hoạch đang xem: kế hoạch đổi (dựng lại, bật / tắt bỏ qua) là phải tick lại. */
  const [agreedPlan, setAgreedPlan] = useState<HookPlan | null>(null);
  const mayStart = !!ready && ready.plan.requests > 0 && (ready.plan.rows <= 1 || agreedPlan === ready.plan);
  const [skipSent, setSkipSent] = useState(true);

  const makePlan = (env: HookEnv, skip: boolean, only?: number[]) => {
    const done = sentOk.get(sentKey(env.c));
    return planRun(env, {
      only,
      skip: skip && done ? (i) => (done.has(rowIdentity(env.rows[i], env.c.cfg.explode)) ? 'Đã gửi thành công trước đó' : null) : undefined,
      onProgress: (n) => setBusy(`Đang dựng thử request… ${nf(n)} dòng`),
    });
  };

  const prepare = async () => {
    const { c } = compiled;
    if (!c) return;
    setError(null);
    setBusy('Đang tải dữ liệu…');
    try {
      const refs = refsOf(c, aliases);
      const joins = withJoinParents(cfg.joins.filter((j) => j.alias in refs.joins), cfg.joins);
      const paths = [...new Set([
        '_id',
        ...topFields([...refs.paths, ...joins.map((j) => j.sourceField).filter((p) => !isJoinPath(p.trim())), ...(explode ? [explode] : [])]),
      ])];
      // Kết quả không có _id (aggregate bỏ _id) thì danh tính của dòng là cả dòng → phải tải đủ field.
      const all = refs.all || !!base?.some((r) => r._id === undefined || r._id === null);
      const [got, counted] = await Promise.all([
        fetchRows({ paths, all, max: MAX_EXPORT_ROWS, onProgress: (n) => setBusy(`Đang tải dữ liệu… ${nf(n)} dòng`) }),
        countRows().catch(() => null),
      ]);
      // Phép nối cha chỉ để lấy khoá: không cần field nào ngoài khoá.
      const need = Object.fromEntries(joins.map((j) => [j.alias, j.alias in refs.joins ? refs.joins[j.alias] : []]));
      if (joins.length) {
        const st = await enrichRows(got.rows, joins, need, { onProgress: setBusy, vars });
        const cutJoin = st.find((s) => s.truncated);
        if (cutJoin) throw new Error(`Nối "${cutJoin.alias}": một khoá khớp quá nhiều bản ghi nên bị cắt — thêm điều kiện lọc cho phép nối để không gửi thiếu dữ liệu.`);
      }
      const ex = explode ? explodeRows(got.rows, explode, MAX_EXPORT_ROWS) : { rows: got.rows, capped: false };
      setBusy('Đang dựng thử request…');
      const env: HookEnv = { c, rows: ex.rows, exprs: await evalExprs(refs.exprs, ex.rows, aliases) };
      const done = sentOk.get(sentKey(c));
      const sentBefore = done ? env.rows.filter((r) => done.has(rowIdentity(r, c.cfg.explode))).length : 0;
      setSkipSent(true);
      setReady({ env, plan: await makePlan(env, true), capped: got.capped || ex.capped, counted, fetched: got.rows.length, sentBefore });
      setView('confirm');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  };

  const toggleSkip = async (v: boolean) => {
    if (!ready) return;
    setSkipSent(v);
    setBusy('Đang dựng thử request…');
    try { setReady({ ...ready, plan: await makePlan(ready.env, v) }); } finally { setBusy(null); }
  };

  const control = useRef<RunControl | null>(null);
  const [run, setRun] = useState<{ env: HookEnv; plan: HookPlan; results: HookResult[]; startedAt: number; endedAt: number | null } | null>(null);
  const [, tick] = useState(0);
  const running = !!run && run.endedAt === null;
  // Nhịp vẽ lại cố định thay vì vẽ theo từng kết quả — hàng nghìn request vẫn nhẹ.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => tick((n) => n + 1), 300);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => () => control.current?.stop(), []); // hộp bị gỡ → không gửi thêm

  const start = async (env: HookEnv, plan: HookPlan) => {
    const state = { env, plan, results: [] as HookResult[], startedAt: Date.now(), endedAt: null as number | null };
    const ctl = new RunControl();
    control.current = ctl;
    setError(null);
    setRun(state);
    setView('run');
    try {
      await runPlan(env, plan, { send: sendViaProxy, control: ctl, onResult: (r) => { state.results.push(r); markSent(env, r); } });
    } catch (e) { setError((e as Error).message); }
    setRun({ ...state, endedAt: Date.now() });
  };

  const failedRows = run ? run.results.filter((r) => !r.ok).flatMap((r) => r.rows) : [];
  const resendFailed = async () => {
    if (!run) return;
    // Cũng là gửi hàng loạt → qua lại màn xác nhận, không gửi thẳng.
    setReady({ env: run.env, plan: await planRun(run.env, { only: failedRows }), capped: false, counted: null, fetched: run.env.rows.length, sentBefore: 0, resend: true });
    setView('confirm');
  };
  const downloadLog = () => {
    if (!run) return;
    const stamp = new Date(run.startedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadBlob(new Blob([resultsCsv(run.env, run.plan, run.results)], { type: 'text/csv;charset=utf-8' }), `webhook-${target.replace(/[^\w.-]+/g, '_')}-${stamp}.csv`);
  };

  // ── Tiện ích nhập ────────────────────────────────────────────────────────
  const onPasteUrl = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text');
    if (!looksLikeCurl(text)) return;
    e.preventDefault();
    const p = parseCurl(text);
    const ct = p.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? '';
    let isJson = false;
    try { JSON.parse(p.body); isJson = true; } catch { /* không phải JSON */ }
    const form = !isJson && !!p.body && (p.bodyType === 'form' || /urlencoded/i.test(ct) || (!ct && /^[^\s=&]+=/.test(p.body)));
    patch({
      method: METHODS.includes(p.method) ? p.method : 'POST', url: p.url, params: [], headers: p.headers,
      ...(isJson ? { bodyType: 'json' as const, json: JSON.stringify(JSON.parse(p.body), null, 2) }
        : form ? { bodyType: 'form' as const, form: [...new URLSearchParams(p.body)].map(([key, value]) => ({ key, value })) }
          : p.body ? { bodyType: 'raw' as const, raw: p.body } : { bodyType: 'none' as const }),
    });
    setTab('body');
    setNote('Đã tách lệnh curl vào URL, headers và body — giờ thay các giá trị mẫu bằng biến.');
  };
  const jsonFromSample = () => {
    const row = sample[idx];
    if (!row) return;
    const lines = Object.keys(row).filter((k) => !k.startsWith('~')).map((k) => `  ${JSON.stringify(k)}: {{${k}}}`);
    patch({ json: `{\n${lines.join(',\n')}\n}` });
  };

  const usedPaths = useMemo(() => (compiled.c ? refsOf(compiled.c, aliases).paths : []), [compiled, aliases]);
  const count = (l: { key: string; on?: boolean }[]) => l.filter((r) => r.key.trim() && r.on !== false).length;
  const noBody = bodyless(cfg.method);
  const groupable = canGroup(cfg);
  const o = cfg.options;
  const num = (k: 'batchSize' | 'sleepMs' | 'concurrency' | 'timeoutSec' | 'retries' | 'retryDelayMs' | 'stopAfterFails' | 'limit', label: string, min: number, max: number, title: string) => (
    <label className="mongo-field" title={title}>
      <span>{label}</span>
      <input className="input" type="number" min={min} max={max} value={o[k]}
        onChange={(e) => opt({ [k]: Math.min(max, Math.max(min, Math.floor(Number(e.target.value) || 0))) })} />
    </label>
  );

  // Lớp phủ nằm trong `.workspace` của màn (như ExportDialog): menu khác vẫn bấm được trong lúc đang gửi.
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const host = useMemo(() => (anchor?.closest('.workspace') as HTMLElement | null) ?? null, [anchor]);
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!overlay || !host) return;
    const prev = host.style.overflowY;
    const place = () => { overlay.style.top = `${host.scrollTop}px`; overlay.style.height = `${host.clientHeight}px`; overlay.style.bottom = 'auto'; };
    place();
    host.style.overflowY = 'hidden';
    const ro = new ResizeObserver(place);
    ro.observe(host);
    return () => { ro.disconnect(); host.style.overflowY = prev; };
  }, [overlay, host]);
  if (!anchor) return <span ref={setAnchor} hidden />;

  const editView = (
    <div className="wh-main">
      <div className="wh-left">
        <div className="xrow">
          <select className="input" style={{ flex: '1 1 200px', width: 'auto' }} value={savedId} aria-label="Cấu hình đã lưu"
            onChange={(e) => {
              const s = saved.find((x) => x.id === e.target.value);
              setSavedId(s?.id ?? '');
              if (!s) return;
              setCfg(s.config);
              setName(s.name);
              setNote(s.target !== target ? `Cấu hình này của "${s.target}" — kiểm lại tên field cho khớp "${target}".` : null);
            }}>
            <option value="">{saved.length ? 'Mở cấu hình đã lưu…' : 'Chưa có cấu hình đã lưu'}</option>
            {mine.length > 0 && <optgroup label={target}>{mine.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
            {others.length > 0 && <optgroup label="Nguồn khác">{others.map((s) => <option key={s.id} value={s.id}>{s.name} — {s.target}</option>)}</optgroup>}
          </select>
          {dirty && <span className="badge warn">đã sửa</span>}
          <input className="input" style={{ flex: '1 1 150px', width: 'auto' }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Tên để lưu…" aria-label="Tên cấu hình" />
          <button className="ghost sm" disabled={!name.trim()} title="Lưu trên máy này (kể cả token trong header)"
            onClick={() => { const r = saveHook(name.trim(), target, cfg); setSaved(r.list); setSavedId(r.id); setNote(`Đã lưu "${name.trim()}".`); }}>
            💾 {cur && cur.name === name.trim() && cur.target === target ? 'Cập nhật' : 'Lưu'}
          </button>
          {cur && <button className="chip-btn" title={`Xoá cấu hình "${cur.name}"`} onClick={() => { setSaved(removeHook(cur.id)); setUndo(cur); setSavedId(''); }}>🗑</button>}
        </div>
        {undo && (
          <div className="xcfg-undo">Đã xoá “{undo.name}”.
            <button className="ghost sm" onClick={() => { setSaved(restoreHook(undo)); setSavedId(undo.id); setUndo(null); }}>↶ Hoàn tác</button>
          </div>
        )}
        {note && <span className="xhint">{note}</span>}

        <div className="mongo-field">
          <span>URL webhook — dán cả lệnh <code>curl</code> vào đây cũng được</span>
          <div className="wh-url">
            <select className="input" value={cfg.method} aria-label="Method" onChange={(e) => patch({ method: e.target.value })}>
              {METHODS.map((m) => <option key={m}>{m}</option>)}
            </select>
            <VarInput value={cfg.url} onChange={(url) => patch({ url })} options={varOptions} onPaste={onPasteUrl} label="URL webhook"
              placeholder="https://khach-hang.com/webhook  hoặc  {{~tenant.webhook_url}}" />
          </div>
        </div>

        <div className="wh-tabs" role="tablist">
          {([
            ['body', 'Body', ''], ['params', 'Params', count(cfg.params) || ''], ['headers', 'Headers', count(cfg.headers) || ''],
            ['joins', 'Nối dữ liệu', cfg.joins.length || ''], ['send', 'Gửi & batch', ''],
          ] as [Tab, string, number | string][]).map(([k, label, n]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}{n !== '' && <small>{n}</small>}</button>
          ))}
        </div>

        {/* Các tab có ô nhập chỉ ẩn chứ không gỡ: chèn biến từ tab khác vẫn vào đúng ô vừa sửa, đúng vị trí con trỏ. */}
        <div className="wh-pane" hidden={tab !== 'body'}>{noBody ? <span className="xhint">{cfg.method} không có body — đưa dữ liệu vào Params hoặc URL.</span> : (
          <>
            <div className="xrow">
              {BODY_TYPES.map((b) => (
                <button key={b.value} type="button" className={`chip-btn${cfg.bodyType === b.value ? ' on' : ''}`} aria-pressed={cfg.bodyType === b.value}
                  onClick={() => patch({ bodyType: b.value })}>{b.label}</button>
              ))}
              <span style={{ flex: 1 }} />
              {cfg.bodyType === 'json' && (
                <>
                  <button className="chip-btn" disabled={!sample.length} title="Tạo body gồm mọi field của dòng mẫu (thay nội dung đang có)" onClick={jsonFromSample}>✨ Tạo từ các field</button>
                  <button className="chip-btn" title="Gửi nguyên bản ghi" onClick={() => patch({ json: '{{$row}}' })}>Cả bản ghi</button>
                </>
              )}
            </div>
            {cfg.bodyType === 'json' && (
              <>
                <VarInput multiline rows={13} value={cfg.json} onChange={(json) => patch({ json })} options={varOptions} label="Body JSON"
                  placeholder={'{\n  "phoneNumber": {{phone_number}},\n  "customer": "{{~tenant.name}}",\n  "sentAt": "{{created_at | iso}}"\n}'} />
                <span className="xhint"><code>{'"a": {{x}}'}</code> giữ đúng kiểu gốc (số, chuỗi, list, null) · <code>{'"a": "{{x}}"'}</code> luôn là chuỗi</span>
              </>
            )}
            {cfg.bodyType === 'fields' && (
              <>
                <KvEditor rows={cfg.fields} onChange={(fields) => patch({ fields })} options={varOptions} keyHint="phoneNumber" valueHint="{{phone_number}}" />
                <span className="xhint">Ô chỉ có một biến thì giữ đúng kiểu gốc; chữ gõ thẳng là chuỗi. Tên <code>a.b</code> tạo object lồng nhau.</span>
              </>
            )}
            {cfg.bodyType === 'form' && <KvEditor rows={cfg.form} onChange={(form) => patch({ form })} options={varOptions} keyHint="phone" valueHint="{{phone_number}}" />}
            {cfg.bodyType === 'raw' && <VarInput multiline rows={12} value={cfg.raw} onChange={(raw) => patch({ raw })} options={varOptions} label="Body text" placeholder={'<phone>{{phone_number}}</phone>'} />}
          </>
        )}</div>
        <div className="wh-pane" hidden={tab !== 'params'}><KvEditor rows={cfg.params} onChange={(params) => patch({ params })} options={varOptions} keyHint="tên param" valueHint="{{call_id}}" /></div>
        <div className="wh-pane" hidden={tab !== 'headers'}>
            <KvEditor rows={cfg.headers} onChange={(headers) => patch({ headers })} options={varOptions} keyHint="Authorization" valueHint="Bearer {{~tenant.api_key}}" />
            <span className="xhint">Content-Type tự đặt theo kiểu body nếu không khai. Ký body: <code>{'{{$body | hmac "secret"}}'}</code></span>
        </div>
        {/* Giữ mounted (chỉ ẩn): khung nối là nơi nạp danh sách field cho gợi ý `~alias.field`. */}
        <div hidden={tab !== 'joins'}>
          <JoinEditor hook joins={cfg.joins} setJoins={setJoins} srcSuggestions={joinSrc} onTargetFields={onTargetFields} onAddColumn={(p) => { insertVar(p); if (focusTarget.current) setTab(inputTab.current); }}
            columnPaths={usedPaths} vars={vars} queryText={queryText} checks={checks} />
        </div>
        {tab === 'send' && (
          <>
            <div className="wh-modes">
              <label className={cfg.group && groupable ? '' : 'on'}>
                <span><input type="radio" name="wh-mode" checked={!cfg.group || !groupable} onChange={() => patch({ group: false })} /> <b>Mỗi dòng một request</b></span>
                <small>Giống webhook gốc. Lỗi dòng nào biết dòng đó.</small>
              </label>
              <label className={groupable ? (cfg.group ? 'on' : '') : 'off'}>
                <span><input type="radio" name="wh-mode" checked={cfg.group && groupable} disabled={!groupable} onChange={() => patch({ group: true })} /> <b>Gộp cả batch vào một request</b></span>
                <small>{groupable ? 'Body là list. Dòng khác URL / header tự tách request riêng.' : 'Chỉ dùng được với body JSON.'}</small>
              </label>
            </div>
            {cfg.group && groupable && (
              <div className="mongo-field">
                <span>Khung bọc — <code>{'{{$items}}'}</code> là list, mỗi phần tử là body đã khai của một dòng</span>
                <VarInput value={cfg.wrapper} onChange={(wrapper) => patch({ wrapper })} options={varOptions} label="Khung bọc" placeholder={'{"total": {{$count}}, "data": {{$items}}}'} />
              </div>
            )}
            <div className="wh-opts">
              {num('batchSize', 'Batch size (dòng / batch)', 1, 5000, 'Số dòng gửi trong mỗi batch')}
              {num('sleepMs', 'Nghỉ giữa các batch (ms)', 0, 3_600_000, '1000 = 1 giây')}
              {num('concurrency', 'Gửi cùng lúc', 1, 5, 'Số request chạy song song trong một batch. 1 = tuần tự, giữ đúng thứ tự dòng')}
              {num('timeoutSec', 'Timeout (giây)', 1, 600, 'Chờ bên nhận trả lời tối đa bao lâu')}
              {num('retries', 'Số lần thử lại', 0, 10, 'Thử lại khi lỗi kết nối, HTTP 429 hoặc 5xx; mỗi lần chờ lâu gấp đôi')}
              {num('retryDelayMs', 'Chờ trước khi thử lại (ms)', 0, 600_000, 'Lần sau gấp đôi lần trước; bên nhận trả Retry-After thì chờ theo đó')}
              {num('stopAfterFails', 'Tạm dừng sau N lỗi liên tiếp', 0, 1000, '0 = không tự dừng')}
              {num('limit', 'Chỉ gửi N dòng đầu', 0, MAX_EXPORT_ROWS, '0 = gửi tất cả')}
              <label className="mongo-field"><span>Khi biến không có dữ liệu</span>
                <select className="input" value={o.onMissing} onChange={(e) => opt({ onMissing: e.target.value as HookOptions['onMissing'] })}>
                  <option value="send">Vẫn gửi (null / trống)</option>
                  <option value="skip">Bỏ qua dòng</option>
                </select>
              </label>
              <label className="mongo-field"><span>Thành công khi response chứa</span>
                <input className="input mono" value={o.okContains} onChange={(e) => opt({ okContains: e.target.value })} placeholder={'mã 2xx là đủ'} title={'Dùng khi bên nhận luôn trả HTTP 200, vd. "success":true'} />
              </label>
              <div className="mongo-field"><span>Không gửi trùng theo khoá</span>
                <VarInput value={o.dedupe} onChange={(dedupe) => opt({ dedupe })} options={varOptions} label="Khoá chống trùng" placeholder="{{call_id}}" />
              </div>
              {props.allowExplode && (
                <div className="mongo-field"><span>Tách list thành nhiều dòng</span>
                  <SuggestInput className="input mono" value={cfg.explode} onChange={(v) => patch({ explode: v })} options={ownFields} placeholder="vd. items" title="Mỗi phần tử của field list này thành một dòng riêng" />
                </div>
              )}
              <label className="xchk wide"><input type="checkbox" checked={o.retryTimeout} onChange={(e) => opt({ retryTimeout: e.target.checked })} />
                Thử lại cả khi hết timeout (bên nhận có thể đã xử lý rồi, sẽ nhận trùng)</label>
            </div>
            {extra}
          </>
        )}
      </div>

      <div className="wh-right">
        <div className="wh-box wh-vars">
          <div className="wh-box-head"><span style={{ flex: 1 }}>Biến — bấm để chèn</span>
            <input className="input" style={{ width: 150, padding: '3px 8px', fontSize: 12 }} value={varQ} onChange={(e) => setVarQ(e.target.value)} placeholder="Tìm…" aria-label="Tìm biến" /></div>
          <div className="wh-scroll">
            {palette.map((v) => {
              const val = sample[idx] && !v.value.startsWith('$') ? asText(plainJson(collectByPath(sample[idx], v.value))) : '';
              return (
                // mousedown + preventDefault: giữ focus ở ô đang sửa.
                <button type="button" key={v.value} className="wh-var-item" title={val ? `${v.value} = ${val.slice(0, 300)}` : v.value}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => insertVar(v.value)}>
                  <span>{v.value}</span><span>{val.slice(0, 80) || v.hint || '—'}</span>
                </button>
              );
            })}
            {!palette.length && <p className="xhint">{base ? 'Không có biến nào khớp.' : 'Đang tải dữ liệu mẫu…'}</p>}
          </div>
        </div>
        <div className="wh-box wh-preview">
          <div className="wh-box-head">
            <span style={{ flex: 1 }}>Xem trước {sample.length > 0 && `dòng ${idx + 1}/${sample.length}${cfg.group && groupable ? ' trở đi' : ''}`}</span>
            <button className="chip-btn" disabled={idx === 0} title="Dòng trước" onClick={() => { setAt(idx - 1); setTest(null); }}>←</button>
            <button className="chip-btn" disabled={idx >= sample.length - 1} title="Dòng sau" onClick={() => { setAt(idx + 1); setTest(null); }}>→</button>
            <button className="chip-btn" disabled={!base} title="Tải lại dữ liệu mẫu" onClick={() => setReload((n) => n + 1)}>↻</button>
          </div>
          <div className="wh-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {test && (
              <div className={`wh-note ${test.ok ? 'ok' : 'warn'}`}>
                <b>{test.ok ? '✓ Gửi thử thành công' : '✕ Gửi thử lỗi'}</b> — {test.error ?? `HTTP ${test.status}`} · {test.timeMs}ms
                {test.response && <div className="mono" style={{ overflowWrap: 'anywhere', maxHeight: 120, overflow: 'auto' }}>{test.response.slice(0, 1000)}</div>}
              </div>
            )}
            {sampleErr && <span className="xerr">Không tải được dữ liệu mẫu: {sampleErr}</span>}
            {!base && <span className="xhint"><span className="spinner" aria-hidden /> Đang tải dữ liệu mẫu…</span>}
            {base && !sampleErr && !sample.length && <span className="xhint">Query không ra dòng nào.</span>}
            {preview.error && <span className="xerr">⚠ {preview.error}</span>}
            {preview.req && preview.req.missing.length > 0 && (
              <div className="wh-note warn">Dòng này không có dữ liệu cho: {preview.req.missing.map((m) => {
                const a = m.split(/[.|]/)[0].trim();
                return <span key={m}><code>{`{{${m}}}`}</code>{aliases.includes(a) ? <> (viết <code>{`{{~${m}}}`}</code>?)</> : null} </span>;
              })}</div>
            )}
            {preview.req && <RequestView req={preview.req} />}
            {!preview.req && compiled.error && <span className="xhint">{compiled.error}</span>}
          </div>
        </div>
      </div>
    </div>
  );

  const canSend = !!compiled.c && !blocked && !busy && !!base && sample.length > 0;
  return (
    <>
      <span ref={setAnchor} hidden />
      {createPortal(
        <VarTargetContext.Provider value={focusTarget}>
          <div className={`modal-backdrop${host ? ' pane-backdrop' : ''}`} ref={setOverlay}>
            <div className="modal wh-modal" role="dialog" aria-label="Gửi webhook">
              <div className="status-line">
                <h3 style={{ margin: 0, flex: 1, minWidth: 0 }}>📡 {view === 'edit' ? 'Gửi webhook' : view === 'confirm' ? 'Xác nhận gửi webhook' : running ? 'Đang gửi webhook' : 'Kết quả gửi webhook'} — {target}</h3>
                <button className="ghost sm" onClick={onClose} disabled={running || !!busy} title={running ? 'Dừng gửi trước rồi mới đóng' : 'Đóng'}>✕</button>
              </div>
              {view === 'edit' && editView}
              {view === 'confirm' && ready && <ConfirmView {...ready} skipSent={skipSent} onSkipSent={(v) => void toggleSkip(v)}
                tested={testedCfg.get(testKey(target, ready.env.c.cfg))} onTest={() => setView('edit')}
                agreed={agreedPlan === ready.plan} onAgree={(v) => setAgreedPlan(v ? ready.plan : null)} />}
              {view === 'run' && run && (
                <ProgressView env={run.env} plan={run.plan} results={run.results} running={running} paused={control.current?.paused ?? null}
                  stopping={!!control.current?.stopped} startedAt={run.startedAt} endedAt={run.endedAt} />
              )}

              <div className="wh-foot">
                <span className="wh-foot-msg">
                  {busy ? <span className="badge"><span className="spinner" aria-hidden /> {busy}</span>
                    : error ? <span className="xerr">{error}</span>
                      : view === 'edit' ? (compiled.error ? <span className="xerr">{compiled.error}</span> : <span className="xhint">Gửi <b>toàn bộ</b> kết quả khớp <code>{querySummary || 'toàn bộ'}</code>, không chỉ trang đang xem. Có bước xác nhận.{props.scopeNote && <b className="wh-scope"> ⚠ {props.scopeNote}</b>}</span>)
                        : null}
                </span>
                {view === 'edit' && (
                  <>
                    <button className="ghost sm" onClick={onClose} disabled={!!busy}>Đóng</button>
                    <button className="ghost sm" disabled={!canSend || !preview.req || testing} onClick={() => void sendTest()} title={`Gửi THẬT một request với dòng ${idx + 1} đang xem trước`}>
                      {testing ? <span className="spinner" aria-hidden /> : '▷'} Gửi thử dòng {idx + 1}</button>
                    <button className="sm" disabled={!canSend} onClick={() => void prepare()} title="Tải toàn bộ dữ liệu, dựng thử rồi hỏi xác nhận — chưa gửi gì">Tiếp tục →</button>
                  </>
                )}
                {view === 'confirm' && ready && (
                  <>
                    <button className="ghost sm" disabled={!!busy} onClick={() => setView(ready.resend ? 'run' : 'edit')}>{ready.resend ? '← Kết quả' : '← Sửa cấu hình'}</button>
                    <button className="sm" disabled={!!busy || !mayStart} title={mayStart || !ready.plan.requests ? undefined : 'Tick ô xác nhận ở trên trước đã'} onClick={() => void start(ready.env, ready.plan)}>📡 Gửi {nf(ready.plan.requests)} request</button>
                  </>
                )}
                {view === 'run' && run && (running ? (
                  <>
                    {control.current?.paused
                      ? <button className="sm" onClick={() => { control.current?.resume(); tick((n) => n + 1); }}>▶ Tiếp tục</button>
                      : <button className="ghost sm" disabled={control.current?.stopped} onClick={() => { control.current?.pause('bạn bấm tạm dừng'); tick((n) => n + 1); }}>⏸ Tạm dừng</button>}
                    <button className="ghost sm" disabled={control.current?.stopped} onClick={() => { control.current?.stop(); tick((n) => n + 1); }}>⏹ Dừng hẳn</button>
                  </>
                ) : (
                  <>
                    <button className="ghost sm" onClick={downloadLog}>⬇ Nhật ký CSV</button>
                    <button className="ghost sm" onClick={() => { setReady(null); setView('edit'); }}>← Sửa cấu hình</button>
                    {failedRows.length > 0 && <button className="sm" onClick={() => void resendFailed()}>↻ Gửi lại {nf(failedRows.length)} dòng lỗi</button>}
                    <button className={failedRows.length ? 'ghost sm' : 'sm'} onClick={onClose}>Đóng</button>
                  </>
                ))}
              </div>
            </div>
          </div>
        </VarTargetContext.Provider>,
        host ?? document.body,
      )}
    </>
  );
}
