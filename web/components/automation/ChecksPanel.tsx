'use client';

// Tab "Lịch kiểm tra" của Automation: theo lịch đọc ES / PG / Mongo (CHỈ ĐỌC) → hàm phân tích có sẵn → luật nếu/thì →
// sự kiện infra.metric / infra.recovered (watchId chk:<id>) → quy tắc → kênh gửi. Lõi: lib/automation/checks.ts,
// checkState.ts; chạy: checkRunner.ts + /api/automation/checks.
//
// Soạn trên bản nháp như mọi tab khác (Lưu ở thanh trên mới có hiệu lực). "Thử chạy" chạy BẢN NHÁP, không tiến mốc,
// không phát gì; "Chạy ngay" chạy bản ĐÃ LƯU như một lần theo lịch (phát sự kiện thật).

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  CHECK_MAX_SOURCES,
  CHECK_TYPES,
  DEFAULT_CHECK,
  RULE_OPS,
  checkTypeDef,
  checkWatchId,
  ruleOpDef,
  scheduleText,
  validateCheck,
  type Check,
  type CheckRule,
  type CheckRunResult,
  type CheckSource,
  type RuleAction,
  type RuleCond,
  type RuleLeaf,
  type RuleOp,
  type RuleOperand,
} from '@/lib/automation/checks';
import { checkRunner } from '@/lib/automation/checkRunner';
import { openIncidents } from '@/lib/automation/checkState';
import { automation } from '@/lib/automation/runtime';
import { connLabel, listConnections, type ConnOption } from '@/lib/automation/connections';
import { newId } from '@/lib/automation/engine';
import type { AutomationConfig, WatchSeverity } from '@/lib/automation/types';
import { Empty, Field, ListInput, Num, Section, Toggle } from './parts';

const KIND_LABEL: Record<CheckSource['kind'], string> = { es: 'Elasticsearch', pg: 'PostgreSQL', mongo: 'MongoDB' };
const SEV_ICON: Record<WatchSeverity, string> = { critical: '🔴', warning: '🟠', info: '🔵' };
const DAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

const fmtTime = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString('vi-VN', { hour12: false }) : '—');
const fmtMs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

function newCheck(): Check {
  const def = checkTypeDef('login.ip-multi-tenant')!;
  return {
    ...DEFAULT_CHECK,
    id: newId('chk'),
    name: 'Lịch kiểm tra mới',
    enabled: false,
    type: def.type,
    params: Object.fromEntries(def.params.map((p) => [p.key, p.default])),
    sources: (def.sampleSources ?? []).map((s) => ({ ...s, connectionId: '' })),
    rules: structuredClone(def.sampleRules ?? []),
  };
}

// ── Kết nối theo loại nguồn ──────────────────────────────────────────────────

function useConnOptions(): Record<CheckSource['kind'], ConnOption[]> {
  const [opts, setOpts] = useState<Record<CheckSource['kind'], ConnOption[]>>({ es: [], pg: [], mongo: [] });
  useEffect(() => {
    let off = false;
    void Promise.all((['es', 'pg', 'mongo'] as const).map(async (k) => [k, await listConnections(k).catch(() => [])] as const)).then((list) => {
      if (!off) setOpts(Object.fromEntries(list) as Record<CheckSource['kind'], ConnOption[]>);
    });
    return () => {
      off = true;
    };
  }, []);
  return opts;
}

// ── Panel ────────────────────────────────────────────────────────────────────

export default function ChecksPanel({ config, onChange }: { config: AutomationConfig; onChange: (c: AutomationConfig) => void }) {
  const snap = useSyncExternalStore(checkRunner.subscribe, checkRunner.getSnapshot, checkRunner.getSnapshot);
  const checks = config.checks ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  const [msg, setMsg] = useState<string>('');
  const conns = useConnOptions();

  const setChecks = (next: Check[]) => onChange({ ...config, checks: next });
  const patch = (id: string, p: Partial<Check>) => setChecks(checks.map((c) => (c.id === id ? { ...c, ...p } : c)));
  const current = checks.find((c) => c.id === editing) ?? null;

  const runNow = async (id: string) => {
    // "Chạy ngay" chạy bản ĐÃ LƯU — bản nháp chưa lưu dùng "Thử chạy" trong trình soạn.
    const live = automation.current.checks?.find((c) => c.id === id);
    if (!live) {
      setMsg('Lịch kiểm tra này chưa được lưu — bấm Lưu trước, hoặc dùng "Thử chạy" trong trình soạn.');
      return;
    }
    setMsg('');
    const res = await checkRunner.run(live, 'manual');
    if (res) setMsg(res.status === 'ok' ? `"${live.name}": ${res.factCount} dữ kiện, ${res.events.length} sự kiện theo luật.` : `"${live.name}" lỗi: ${res.error}`);
  };

  return (
    <div className="auto-logpanel panel">
      <Section
        title={`Lịch kiểm tra · ${checks.length}`}
        extra={
          <button
            type="button"
            className="sm"
            onClick={() => {
              const c = newCheck();
              setChecks([...checks, c]);
              setEditing(c.id);
            }}
          >
            ＋ Lịch kiểm tra
          </button>
        }
        blurb={
          <>
            Theo lịch, chạy truy vấn <b>chỉ đọc</b> trên Elasticsearch / PostgreSQL / MongoDB, đưa kết quả qua một hàm
            phân tích có sẵn rồi áp <b>luật nếu / thì</b> lên từng dữ kiện. Sự kiện đi vào quy tắc như cảnh báo watch
            (trigger <i>Vượt ngưỡng</i> / <i>Đã hồi phục</i>, <code>watchId</code> = <code>chk:&lt;id&gt;</code>) — nhắm riêng
            một lịch bằng điều kiện <code>checkId</code>. Chỉ cửa sổ đang chạy watch mới chạy lịch.
          </>
        }
      >
        <div className="auto-switches">
          <Toggle
            checked={!!config.checksEnabled}
            onChange={(v) => onChange({ ...config, checksEnabled: v })}
            label="Chạy lịch kiểm tra"
            hint={config.checksEnabled ? (snap.leader ? 'cửa sổ này đang chạy lịch' : 'cửa sổ khác đang chạy lịch (hoặc chưa có lịch nào bật)') : 'tắt — không truy vấn nền nào'}
            tone="risk"
          />
        </div>
        {msg ? <div className="auto-wfilter-count">{msg}</div> : null}

        {!checks.length ? (
          <Empty icon="🗓" text="Chưa có lịch kiểm tra nào. Ví dụ: mỗi giờ quét log đăng nhập, báo IP đăng nhập vào nhiều tenant." />
        ) : (
          <div className="auto-rpt-wrap">
            <table className="auto-rpt">
              <thead>
                <tr>
                  <th>Tên</th>
                  <th>Phân tích</th>
                  <th>Lịch</th>
                  <th>Lần chạy gần nhất</th>
                  <th>Lần tới</th>
                  <th className="n" title="state: sự cố đang mở">Đang mở</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {checks.map((c) => {
                  const rt = snap.state[c.id];
                  const last = rt?.runs[rt.runs.length - 1];
                  const busy = snap.running.includes(c.id);
                  const problems = validateCheck(c);
                  return (
                    <tr key={c.id} className={editing === c.id ? 'on' : ''}>
                      <td>
                        <label>
                          <input type="checkbox" checked={c.enabled} onChange={(e) => patch(c.id, { enabled: e.target.checked })} />{' '}
                          <b>{c.name || '(chưa đặt tên)'}</b>
                        </label>
                        {problems.length ? <div className="auto-hint" style={{ color: 'var(--warn)' }}>⚠ {problems[0]}</div> : null}
                      </td>
                      <td className="dim">{checkTypeDef(c.type)?.label ?? c.type} · {c.mode === 'event' ? 'sự kiện' : 'trạng thái'}</td>
                      <td className="dim">{scheduleText(c.schedule)}</td>
                      <td>
                        {busy ? (
                          'đang chạy…'
                        ) : last ? (
                          <span title={last.error ?? (last.titles ?? []).join('\n')}>
                            {last.status === 'ok' ? '✓' : '✗'} {fmtTime(last.at)} · {last.status === 'ok' ? `${last.eventCount} sự kiện` : (last.error ?? '').slice(0, 60)}
                          </span>
                        ) : (
                          <span className="dim">chưa chạy</span>
                        )}
                        {rt && rt.failStreak > 1 ? <span style={{ color: 'var(--err)' }}> · lỗi {rt.failStreak} lần liên tiếp</span> : null}
                      </td>
                      <td className="dim">{c.enabled && config.checksEnabled ? fmtTime(rt?.nextDueAt) : '—'}</td>
                      <td className="n">{rt ? openIncidents(c, rt) || '—' : '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button type="button" className="ghost sm" onClick={() => setEditing(editing === c.id ? null : c.id)}>
                          {editing === c.id ? 'Đóng' : 'Sửa'}
                        </button>
                        <button type="button" className="ghost sm" disabled={busy} onClick={() => void runNow(c.id)} title="Chạy bản đã lưu ngay bây giờ, như một lần theo lịch (phát sự kiện thật)">
                          Chạy ngay
                        </button>
                        {armedDelete === c.id ? (
                          <>
                            <button
                              type="button"
                              className="sm"
                              style={{ background: 'var(--err)', borderColor: 'var(--err)', color: '#fff' }}
                              onClick={() => {
                                setChecks(checks.filter((x) => x.id !== c.id));
                                setArmedDelete(null);
                                if (editing === c.id) setEditing(null);
                              }}
                            >
                              Xoá thật
                            </button>
                            <button type="button" className="ghost sm" onClick={() => setArmedDelete(null)}>
                              Huỷ
                            </button>
                          </>
                        ) : (
                          <button type="button" className="ghost sm" onClick={() => setArmedDelete(c.id)}>
                            Xoá
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {current ? <CheckEditor key={current.id} check={current} conns={conns} onChange={(c) => setChecks(checks.map((x) => (x.id === c.id ? c : x)))} /> : null}
    </div>
  );
}

// ── Trình soạn ───────────────────────────────────────────────────────────────

function CheckEditor({ check: c, conns, onChange }: { check: Check; conns: Record<CheckSource['kind'], ConnOption[]>; onChange: (c: Check) => void }) {
  const def = checkTypeDef(c.type);
  const set = (p: Partial<Check>) => onChange({ ...c, ...p });
  const [result, setResult] = useState<CheckRunResult | null>(null);
  const [testing, setTesting] = useState(false);
  const snap = useSyncExternalStore(checkRunner.subscribe, checkRunner.getSnapshot, checkRunner.getSnapshot);
  const rt = snap.state[c.id];
  const problems = validateCheck(c);
  const factFields = useMemo(() => [...new Set([...(def?.facts.map((f) => f.key) ?? []), ...(result?.factFields ?? [])])], [def, result]);

  const setSource = (i: number, p: Partial<CheckSource>) => set({ sources: c.sources.map((s, j) => (j === i ? { ...s, ...p } : s)) });

  const test = async () => {
    setTesting(true);
    try {
      setResult(await checkRunner.test(c));
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <Section title={`Sửa: ${c.name || '(chưa đặt tên)'}`} blurb={<>Mã: <code>{checkWatchId(c.id)}</code> — dùng trong điều kiện quy tắc (<code>watchId</code>), hoặc lọc theo <code>checkId</code> = <code>{c.id}</code>.</>}>
        <div className="auto-grid">
          <Field label="Tên">
            <input value={c.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Tags" hint="nối bằng dấu phẩy">
            <ListInput value={c.tags} onChange={(v) => set({ tags: v })} />
          </Field>
          <Field label="Ghi chú" wide>
            <input value={c.note} onChange={(e) => set({ note: e.target.value })} placeholder="ai phụ trách, xử lý thế nào…" />
          </Field>
        </div>
      </Section>

      <Section title={`Nguồn đọc · ${c.sources.length}/${CHECK_MAX_SOURCES}`} blurb={<>Chạy lần lượt; nguồn sau dùng được <code>{'{{tênNguồnTrước.field}}'}</code>. Biến: <code>{'{{window.from}}'}</code> <code>{'{{window.to}}'}</code> (ISO), <code>{'{{window.fromMs}}'}</code>, <code>{'{{window.fromSec}}'}</code>, <code>{'{{param.<khoá>}}'}</code>. Vượt 50.000 dòng là lần chạy LỖI — gom nhóm ngay trong DB.</>}>
        {c.sources.map((s, i) => (
          <div key={i} className="auto-action" style={{ marginBottom: 8 }}>
            <div className="auto-grid">
              <Field label="Tên nguồn" hint="chữ, số, _">
                <input value={s.name} onChange={(e) => setSource(i, { name: e.target.value.replace(/[^\w]/g, '') })} />
              </Field>
              <Field label="Loại">
                <select
                  value={s.kind}
                  onChange={(e) => {
                    const kind = e.target.value as CheckSource['kind'];
                    setSource(i, { kind, connectionId: '', ...(kind === 'es' ? { esMode: 'hits' } : {}), ...(kind === 'mongo' ? { mongoOp: 'find' } : {}) });
                  }}
                >
                  {(['es', 'pg', 'mongo'] as const).map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Kết nối">
                <select value={s.connectionId} onChange={(e) => setSource(i, { connectionId: e.target.value })}>
                  <option value="">— chọn —</option>
                  {conns[s.kind].map((o) => (
                    <option key={o.id} value={o.id}>
                      {connLabel(o)}
                    </option>
                  ))}
                </select>
              </Field>
              {s.kind === 'es' ? (
                <>
                  <Field label="Index" hint="index / alias, a,b*">
                    <input value={s.index ?? ''} onChange={(e) => setSource(i, { index: e.target.value })} />
                  </Field>
                  <Field label="Chế độ" tip="Quét document: mọi hit trong cửa sổ (scroll). Aggregation: mỗi bucket của aggregation ĐẦU TIÊN là một dòng — composite tự lật trang.">
                    <select value={s.esMode ?? 'hits'} onChange={(e) => setSource(i, { esMode: e.target.value as 'hits' | 'aggs' })}>
                      <option value="hits">Quét document</option>
                      <option value="aggs">Aggregation (bucket = dòng)</option>
                    </select>
                  </Field>
                </>
              ) : (
                <Field label="Database">
                  <input value={s.db ?? ''} onChange={(e) => setSource(i, { db: e.target.value })} />
                </Field>
              )}
              {s.kind === 'mongo' ? (
                <>
                  <Field label="Collection">
                    <input value={s.coll ?? ''} onChange={(e) => setSource(i, { coll: e.target.value })} />
                  </Field>
                  <Field label="Thao tác">
                    <select value={s.mongoOp ?? 'find'} onChange={(e) => setSource(i, { mongoOp: e.target.value as 'find' | 'aggregate' })}>
                      <option value="find">find (filter) — tối đa 20.000 dòng</option>
                      <option value="aggregate">aggregate (pipeline)</option>
                    </select>
                  </Field>
                </>
              ) : null}
              <Field label={s.kind === 'pg' ? 'SQL (một câu SELECT / WITH)' : s.kind === 'es' ? 'Body _search (JSON)' : s.mongoOp === 'aggregate' ? 'Pipeline (JSON mảng)' : 'Filter (JSON)'} wide>
                <textarea rows={6} spellCheck={false} value={s.query} onChange={(e) => setSource(i, { query: e.target.value })} style={{ fontFamily: 'var(--mono, monospace)' }} />
              </Field>
            </div>
            <button type="button" className="ghost sm" onClick={() => set({ sources: c.sources.filter((_, j) => j !== i) })}>
              Bỏ nguồn này
            </button>
          </div>
        ))}
        {c.sources.length < CHECK_MAX_SOURCES ? (
          <button type="button" className="ghost sm" onClick={() => set({ sources: [...c.sources, { name: `src${c.sources.length + 1}`, kind: 'es', connectionId: '', index: '', esMode: 'hits', query: '{\n  "query": { "range": { "@timestamp": { "gte": "{{window.from}}", "lt": "{{window.to}}" } } }\n}' }] })}>
            ＋ Nguồn
          </button>
        ) : null}
      </Section>

      <Section title="Phân tích" blurb={def?.description}>
        <div className="auto-grid">
          <Field label="Hàm phân tích" tip="Hàm nằm trong mã nguồn DevBox (được review) — nhận dữ liệu đã đọc, trả dữ kiện. Không tự đọc DB.">
            <select
              value={c.type}
              onChange={(e) => {
                const nd = checkTypeDef(e.target.value)!;
                set({ type: nd.type, params: Object.fromEntries(nd.params.map((p) => [p.key, c.params[p.key] ?? p.default])) });
              }}
            >
              {CHECK_TYPES.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}
                </option>
              ))}
            </select>
          </Field>
          {def?.params.map((p) => (
            <Field key={p.key} label={`${p.label}${p.required ? ' *' : ''}`} hint={p.hint ?? `{{param.${p.key}}}`}>
              {p.kind === 'number' ? (
                <Num value={Number(c.params[p.key] ?? p.default)} onChange={(v) => set({ params: { ...c.params, [p.key]: v } })} />
              ) : p.kind === 'boolean' ? (
                <input type="checkbox" checked={!!c.params[p.key]} onChange={(e) => set({ params: { ...c.params, [p.key]: e.target.checked } })} />
              ) : p.kind === 'string[]' ? (
                <ListInput value={Array.isArray(c.params[p.key]) ? (c.params[p.key] as string[]) : []} onChange={(v) => set({ params: { ...c.params, [p.key]: v } })} />
              ) : p.kind === 'source' ? (
                <select value={String(c.params[p.key] ?? '')} onChange={(e) => set({ params: { ...c.params, [p.key]: e.target.value } })}>
                  <option value="">(nguồn đầu tiên)</option>
                  {c.sources.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input value={String(c.params[p.key] ?? '')} onChange={(e) => set({ params: { ...c.params, [p.key]: e.target.value } })} list={p.kind === 'field' ? `chk-fields-${c.id}` : undefined} />
              )}
            </Field>
          ))}
        </div>
      </Section>

      <RulesEditor check={c} fields={factFields} onChange={set} />
      <datalist id={`chk-fields-${c.id}`}>
        {factFields.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>

      <Section title="Lịch & cách báo">
        <div className="auto-grid">
          <Field label="Lịch">
            <select
              value={c.schedule.kind}
              onChange={(e) => set({ schedule: e.target.value === 'daily' ? { kind: 'daily', at: '08:00', days: [] } : { kind: 'every', everySec: 3600 } })}
            >
              <option value="every">Mỗi N phút</option>
              <option value="daily">Giờ cố định trong ngày</option>
            </select>
          </Field>
          {c.schedule.kind === 'every' ? (
            <Field label="Mỗi (phút)" hint="tối thiểu 1">
              <Num value={Math.round((c.schedule.everySec ?? 3600) / 60)} min={1} onChange={(v) => set({ schedule: { kind: 'every', everySec: Math.max(1, v) * 60 } })} />
            </Field>
          ) : (
            <>
              <Field label="Lúc" hint="giờ máy này">
                <input type="time" value={c.schedule.at ?? '08:00'} onChange={(e) => set({ schedule: { ...c.schedule, at: e.target.value } })} />
              </Field>
              <Field label="Ngày" hint="không chọn = mọi ngày">
                <div className="auto-checks">
                  {DAYS.map((d, i) => {
                    const on = (c.schedule.days ?? []).includes(i);
                    return (
                      <button
                        key={d}
                        type="button"
                        className={`auto-chip${on ? ' on' : ''}`}
                        onClick={() => set({ schedule: { ...c.schedule, days: on ? (c.schedule.days ?? []).filter((x) => x !== i) : [...(c.schedule.days ?? []), i] } })}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </Field>
            </>
          )}
          <Field label="Cửa sổ quét" tip="Từ lần trước: quét nối tiếp từ mốc lần chạy thành công trước — không hở, không chồng; lần lỗi không tiến mốc nên lần sau quét lại. Trượt: luôn quét N phút gần nhất.">
            <select value={c.window.mode} onChange={(e) => set({ window: { ...c.window, mode: e.target.value as Check['window']['mode'] } })}>
              <option value="since-last">Từ lần chạy trước</option>
              <option value="sliding">Trượt N phút gần nhất</option>
            </select>
          </Field>
          {c.window.mode === 'sliding' ? (
            <Field label="N (phút)">
              <Num value={Math.round(c.window.slidingSec / 60)} min={1} onChange={(v) => set({ window: { ...c.window, slidingSec: Math.max(1, v) * 60 } })} />
            </Field>
          ) : (
            <Field label="Chạy bù tối đa (giờ)" hint="lỡ nhịp lâu thì chỉ quét chừng này">
              <Num value={Math.round(c.window.maxCatchupSec / 3600)} min={1} onChange={(v) => set({ window: { ...c.window, maxCatchupSec: Math.max(1, v) * 3600 } })} />
            </Field>
          )}
          <Field label="Chờ dữ liệu trễ (giây)" hint="lùi mốc cuối của cửa sổ">
            <Num value={c.window.lagSec} onChange={(v) => set({ window: { ...c.window, lagSec: v } })} />
          </Field>
          <Field label="Cách báo" tip="Sự kiện: mỗi key báo một lần trong khoảng chống trùng (vd IP lạ). Trạng thái: còn vi phạm là còn báo (nhắc lại theo cooldown của quy tắc), hết vi phạm thì báo hồi phục (vd hàng đợi tồn).">
            <select value={c.mode} onChange={(e) => set({ mode: e.target.value as Check['mode'] })}>
              <option value="event">Sự kiện (chống trùng theo key)</option>
              <option value="state">Trạng thái (vi phạm → hồi phục)</option>
            </select>
          </Field>
          {c.mode === 'event' ? (
            <Field label="Không báo lại cùng key trong (giờ)" hint="0 = báo mỗi lần">
              <Num value={Math.round(c.dedupSec / 3600)} onChange={(v) => set({ dedupSec: v * 3600 })} />
            </Field>
          ) : (
            <>
              <Field label="Gộp">
                <select value={c.groupBy} onChange={(e) => set({ groupBy: e.target.value as Check['groupBy'] })}>
                  <option value="check">Một sự cố cho cả lịch</option>
                  <option value="key">Mỗi key một sự cố (tối đa 50)</option>
                </select>
              </Field>
              <Field label="Hồi phục sau (lần chạy sạch)">
                <Num value={c.recoverRuns} min={1} onChange={(v) => set({ recoverRuns: Math.max(1, v) })} />
              </Field>
              <Field label="Báo hồi phục">
                <input type="checkbox" checked={c.notifyRecovery} onChange={(e) => set({ notifyRecovery: e.target.checked })} />
              </Field>
            </>
          )}
          <Field label="Báo lỗi chạy sau (lần liên tiếp)" hint="0 = tắt">
            <Num value={c.failAlertAfter} onChange={(v) => set({ failAlertAfter: v })} />
          </Field>
        </div>
      </Section>

      <Section
        title="Thử chạy"
        extra={
          <button type="button" className="sm" disabled={testing || problems.length > 0} onClick={() => void test()} title={problems[0] ?? 'Chạy bản nháp trên dữ liệu thật — không tiến mốc, không phát sự kiện'}>
            {testing ? 'đang chạy…' : 'Thử chạy'}
          </button>
        }
        blurb="Chạy BẢN NHÁP này trên dữ liệu thật với cửa sổ của lần chạy kế tiếp — không tiến mốc, không phát sự kiện. Dùng để soát luật trước khi bật."
      >
        {problems.length ? (
          <div className="auto-logwarn">
            {problems.slice(0, 6).map((p) => (
              <div key={p}>⚠ {p}</div>
            ))}
          </div>
        ) : null}
        {result ? <RunResultView result={result} /> : null}
        {rt?.runs.length ? (
          <>
            <div className="auto-hint" style={{ marginTop: 8 }}>
              Lịch sử chạy thật ({rt.runs.length} lần gần nhất)
            </div>
            <div className="auto-rpt-wrap">
              <table className="auto-rpt">
                <thead>
                  <tr>
                    <th>Lúc</th>
                    <th>Cửa sổ</th>
                    <th className="n">Dòng</th>
                    <th className="n">Dữ kiện</th>
                    <th className="n">Sự kiện</th>
                    <th className="n">Đã phát</th>
                    <th>Kết quả</th>
                  </tr>
                </thead>
                <tbody>
                  {[...rt.runs].reverse().map((r) => (
                    <tr key={r.at}>
                      <td>
                        {fmtTime(r.at)} {r.trigger === 'manual' ? <span className="dim">(tay)</span> : null}
                      </td>
                      <td className="dim">
                        {fmtTime(r.window.from)} → {fmtTime(r.window.to)}
                      </td>
                      <td className="n">{r.rows.toLocaleString()}</td>
                      <td className="n">{r.factCount.toLocaleString()}</td>
                      <td className="n">{r.eventCount}</td>
                      <td className="n">{r.emitted}</td>
                      <td title={(r.titles ?? []).join('\n')}>{r.status === 'ok' ? `✓ ${fmtMs(r.tookMs)}` : <span style={{ color: 'var(--err)' }}>✗ {r.error}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" className="ghost sm" onClick={() => void checkRunner.resetCheck(c.id)} title="Quên mốc quét và danh sách key đã báo — lần chạy sau quét lại từ đầu cửa sổ mặc định">
              Quên mốc quét
            </button>
          </>
        ) : null}
      </Section>
    </>
  );
}

function RunResultView({ result: r }: { result: CheckRunResult }) {
  return (
    <div>
      <div className="auto-wfilter-count">
        {r.status === 'ok' ? '✓' : '✗'} cửa sổ {fmtTime(r.window.from)} → {fmtTime(r.window.to)} · {fmtMs(r.tookMs)} ·{' '}
        {r.sources.map((s) => `${s.name}: ${s.error ? `lỗi` : `${s.rows.toLocaleString()} dòng`} (${fmtMs(s.tookMs)})`).join(' · ')}
      </div>
      {r.error ? <div className="auto-logwarn">{r.error}</div> : null}
      {r.status === 'ok' ? (
        <>
          <div className="auto-hint">
            {r.factCount.toLocaleString()} dữ kiện · <b>{r.events.length}</b> sự kiện theo luật
            {r.factFields.length ? <> · field: {r.factFields.slice(0, 30).join(', ')}</> : null}
          </div>
          {r.facts.length ? (
            <div className="auto-rpt-wrap">
              <table className="auto-rpt">
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Luật</th>
                    <th>Kết quả</th>
                    <th>Dữ kiện</th>
                  </tr>
                </thead>
                <tbody>
                  {r.facts.slice(0, 200).map((f, i) => (
                    <tr key={`${f.key}-${i}`}>
                      <td>{f.key}</td>
                      <td className="dim">{f.rule < 0 ? 'ngược lại' : `luật ${f.rule + 1}`}</td>
                      <td>{f.action === 'event' ? `${SEV_ICON[f.severity ?? 'warning']} ${f.title}` : <span className="dim">bỏ qua</span>}</td>
                      <td className="dim" style={{ maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={JSON.stringify(f.fact, null, 2)}>
                        {JSON.stringify(f.fact)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon="🔍" text="Không có dữ kiện nào trong cửa sổ này." />
          )}
        </>
      ) : null}
    </div>
  );
}

// ── Luật ─────────────────────────────────────────────────────────────────────

/** Luật soạn được bằng form: một nhóm all/any gồm các điều kiện lá. Còn lại (lồng nhóm, KHÔNG) → sửa JSON. */
function flatGroup(c: RuleCond): { mode: 'all' | 'any'; leaves: RuleLeaf[] } | null {
  if ('all' in c || 'any' in c) {
    const list = 'all' in c ? c.all : c.any;
    if (list.every((x) => 'field' in x)) return { mode: 'all' in c ? 'all' : 'any', leaves: list as RuleLeaf[] };
    return null;
  }
  if ('field' in c) return { mode: 'all', leaves: [c] };
  return null;
}

const operandText = (o: RuleOperand | undefined): string => (!o ? '' : 'param' in o ? o.param : 'ref' in o ? o.ref : Array.isArray(o.value) ? o.value.join(', ') : String(o.value ?? ''));
const operandKind = (o: RuleOperand | undefined): 'value' | 'param' | 'ref' => (o && 'param' in o ? 'param' : o && 'ref' in o ? 'ref' : 'value');
function makeOperand(kind: 'value' | 'param' | 'ref', text: string): RuleOperand {
  if (kind === 'param') return { param: text.trim() };
  if (kind === 'ref') return { ref: text.trim() };
  const t = text.trim();
  return { value: t !== '' && Number.isFinite(Number(t)) ? Number(t) : text };
}

function OperandInput({ value, onChange, fields, params, listId }: { value: RuleOperand | undefined; onChange: (o: RuleOperand) => void; fields: string[]; params: string[]; listId: string }) {
  const kind = operandKind(value);
  return (
    <span style={{ display: 'inline-flex', gap: 4 }}>
      <select value={kind} onChange={(e) => onChange(makeOperand(e.target.value as 'value' | 'param' | 'ref', operandText(value)))} style={{ width: 'auto' }}>
        <option value="value">giá trị</option>
        <option value="param">tham số</option>
        <option value="ref">field</option>
      </select>
      {kind === 'param' ? (
        <select value={operandText(value)} onChange={(e) => onChange(makeOperand('param', e.target.value))}>
          <option value="">—</option>
          {params.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      ) : (
        <input value={operandText(value)} onChange={(e) => onChange(makeOperand(kind, e.target.value))} list={kind === 'ref' ? listId : undefined} placeholder={kind === 'ref' ? fields[0] ?? 'field' : 'giá trị (danh sách: a, b)'} />
      )}
    </span>
  );
}

function RulesEditor({ check: c, fields, onChange }: { check: Check; fields: string[]; onChange: (p: Partial<Check>) => void }) {
  const params = checkTypeDef(c.type)?.params.map((p) => p.key) ?? [];
  const setRule = (i: number, r: CheckRule) => onChange({ rules: c.rules.map((x, j) => (j === i ? r : x)) });
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= c.rules.length) return;
    const next = [...c.rules];
    [next[i], next[j]] = [next[j], next[i]];
    onChange({ rules: next });
  };

  return (
    <Section title={`Luật · ${c.rules.length}`} blurb={<>Xét từ trên xuống, <b>khớp luật đầu tiên thì dừng</b>; không luật nào khớp → <i>Ngược lại</i>. Đặt luật “bỏ qua” (ngoại lệ) lên trên. Tiêu đề dùng <code>{'{{field}}'}</code> của dữ kiện.</>}>
      {c.rules.map((r, i) => {
        const g = flatGroup(r.when);
        return (
          <div key={r.id} className="auto-action" style={{ marginBottom: 8 }}>
            <div className="auto-switches">
              <b>Luật {i + 1}</b>
              <input value={r.label ?? ''} placeholder="ghi chú (vd IP nội bộ — bỏ qua)" onChange={(e) => setRule(i, { ...r, label: e.target.value })} style={{ flex: 1 }} />
              <button type="button" className="ghost sm" disabled={i === 0} onClick={() => move(i, -1)} title="Lên">
                ↑
              </button>
              <button type="button" className="ghost sm" disabled={i === c.rules.length - 1} onClick={() => move(i, 1)} title="Xuống">
                ↓
              </button>
              <button type="button" className="ghost sm" onClick={() => onChange({ rules: c.rules.filter((_, j) => j !== i) })}>
                Bỏ
              </button>
            </div>
            {g ? (
              <>
                <div className="auto-switches">
                  <span className="auto-hint">Nếu</span>
                  <select value={g.mode} onChange={(e) => setRule(i, { ...r, when: e.target.value === 'any' ? { any: g.leaves } : { all: g.leaves } })} style={{ width: 'auto' }}>
                    <option value="all">TẤT CẢ điều kiện</option>
                    <option value="any">MỘT TRONG các điều kiện</option>
                  </select>
                  {!g.leaves.length ? <span className="auto-hint">(không điều kiện = luôn khớp)</span> : null}
                </div>
                {g.leaves.map((leaf, k) => {
                  const setLeaf = (p: Partial<RuleLeaf>) => {
                    const leaves = g.leaves.map((x, m) => (m === k ? { ...x, ...p } : x));
                    setRule(i, { ...r, when: g.mode === 'any' ? { any: leaves } : { all: leaves } });
                  };
                  const od = ruleOpDef(leaf.op);
                  return (
                    <div key={k} className="auto-switches">
                      <input value={leaf.field} list={`chk-fields-${c.id}`} placeholder="field" onChange={(e) => setLeaf({ field: e.target.value })} style={{ width: 160 }} />
                      <select value={leaf.op} onChange={(e) => setLeaf({ op: e.target.value as RuleOp })} style={{ width: 'auto' }}>
                        {RULE_OPS.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      {od && od.arity >= 1 ? <OperandInput value={leaf.right} fields={fields} params={params} listId={`chk-fields-${c.id}`} onChange={(o) => setLeaf({ right: o })} /> : null}
                      {od && od.arity === 2 ? (
                        <>
                          <span className="auto-hint">đến</span>
                          <OperandInput value={leaf.right2} fields={fields} params={params} listId={`chk-fields-${c.id}`} onChange={(o) => setLeaf({ right2: o })} />
                        </>
                      ) : null}
                      <button
                        type="button"
                        className="ghost sm"
                        onClick={() => {
                          const leaves = g.leaves.filter((_, m) => m !== k);
                          setRule(i, { ...r, when: g.mode === 'any' ? { any: leaves } : { all: leaves } });
                        }}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="ghost sm"
                  onClick={() => {
                    const leaves = [...g.leaves, { field: fields[0] ?? '', op: 'gte' as RuleOp, right: { value: 1 } }];
                    setRule(i, { ...r, when: g.mode === 'any' ? { any: leaves } : { all: leaves } });
                  }}
                >
                  ＋ Điều kiện
                </button>
              </>
            ) : (
              <JsonCond value={r.when} onChange={(when) => setRule(i, { ...r, when })} />
            )}
            <ActionInput label="Thì" value={r.then} onChange={(then) => setRule(i, { ...r, then })} />
          </div>
        );
      })}
      <button type="button" className="ghost sm" onClick={() => onChange({ rules: [...c.rules, { id: newId('r'), when: { all: [] }, then: { action: 'event', severity: 'warning', title: '{{key}}' } }] })}>
        ＋ Luật
      </button>
      <div className="auto-action" style={{ marginTop: 8 }}>
        <ActionInput label="Ngược lại" value={c.otherwise} onChange={(otherwise) => onChange({ otherwise })} />
      </div>
    </Section>
  );
}

function JsonCond({ value, onChange }: { value: RuleCond; onChange: (c: RuleCond) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [err, setErr] = useState('');
  return (
    <Field label="Điều kiện (JSON — nhóm lồng nhau / KHÔNG)" wide>
      <textarea
        rows={6}
        spellCheck={false}
        value={text}
        style={{ fontFamily: 'var(--mono, monospace)' }}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value) as RuleCond);
            setErr('');
          } catch (x) {
            setErr((x as Error).message);
          }
        }}
      />
      {err ? <span className="auto-hint" style={{ color: 'var(--err)' }}>{err}</span> : null}
    </Field>
  );
}

function ActionInput({ label, value, onChange }: { label: string; value: RuleAction; onChange: (a: RuleAction) => void }) {
  return (
    <div className="auto-switches">
      <span className="auto-hint">{label}</span>
      <select
        value={value.action}
        onChange={(e) => onChange(e.target.value === 'event' ? { action: 'event', severity: 'warning', title: '{{key}}' } : { action: 'ignore' })}
        style={{ width: 'auto' }}
      >
        <option value="ignore">bỏ qua</option>
        <option value="event">phát sự kiện</option>
      </select>
      {value.action === 'event' ? (
        <>
          <select value={value.severity} onChange={(e) => onChange({ ...value, severity: e.target.value as WatchSeverity })} style={{ width: 'auto' }}>
            <option value="critical">🔴 Nghiêm trọng</option>
            <option value="warning">🟠 Cảnh báo</option>
            <option value="info">🔵 Thông tin</option>
          </select>
          <input value={value.title} onChange={(e) => onChange({ ...value, title: e.target.value })} placeholder="tiêu đề, vd IP {{ip}} vào {{tenants}} tenant" style={{ flex: 1 }} />
        </>
      ) : null}
    </div>
  );
}
