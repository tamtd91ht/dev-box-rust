'use client';

// Màn XÁC NHẬN (đếm chính xác, đích, dòng bị bỏ) và màn TIẾN ĐỘ / KẾT QUẢ của Gửi webhook.

import { useState } from 'react';
import { idText, type HookEnv, type HookPlan, type HookRequest, type HookResult } from '@/lib/webhookRun';

export const nf = (n: number) => n.toLocaleString('en-US');

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} phút ${s % 60 ? `${s % 60} giây` : ''}`.trim() : `${Math.floor(m / 60)} giờ ${m % 60} phút`;
}

const pretty = (s: string) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } };

export function RequestView({ req }: { req: HookRequest }) {
  return (
    <div className="wh-req">
      <div className="wh-req-line"><b>{req.method}</b> <span>{req.url || '(chưa có URL)'}</span></div>
      {req.headers.length > 0 && (
        <div className="wh-req-heads">{req.headers.map((h, i) => <div key={i}><b>{h.key}:</b> {h.value}</div>)}</div>
      )}
      {req.body ? <pre>{pretty(req.body)}</pre> : <span className="xhint">Không có body</span>}
    </div>
  );
}

export function ConfirmView({ env, plan, capped, counted, fetched, sentBefore, skipSent, onSkipSent, tested, onTest, agreed, onAgree }: {
  env: HookEnv;
  plan: HookPlan;
  capped: boolean;
  /** Số dòng query đếm được (null = không đếm được). */
  counted: number | null;
  /** Số bản ghi tải về được. */
  fetched: number;
  /** Số dòng đã gửi thành công trước đó tới cùng URL. */
  sentBefore: number;
  skipSent: boolean;
  onSkipSent: (v: boolean) => void;
  /** Gửi thử với đúng cấu hình này: true = đã thành công, chuỗi = lỗi của lần thử gần nhất, undefined = chưa thử. */
  tested: true | string | undefined;
  /** Quay lại màn cấu hình để gửi thử. */
  onTest: () => void;
  /** Ô tick bắt buộc trước khi gửi hàng loạt. */
  agreed: boolean;
  onAgree: (v: boolean) => void;
}) {
  const o = env.c.cfg.options;
  const hosts = Object.entries(plan.hosts).sort((a, b) => b[1] - a[1]);
  const missing = Object.entries(plan.missing).sort((a, b) => b[1] - a[1]);
  const reasons = new Map<string, number[]>();
  for (const s of plan.skipped) reasons.set(s.reason, [...(reasons.get(s.reason) ?? []), s.row + 1]);
  const lost = counted !== null && !capped && counted > fetched ? counted - fetched : 0;
  return (
    <div className="wh-confirm">
      <div className="wh-stats">
        <div><b>{nf(plan.rows)}</b><span>dòng sẽ gửi</span></div>
        <div><b>{nf(plan.requests)}</b><span>request</span></div>
        <div><b>{nf(plan.batches.length)}</b><span>batch</span></div>
        <div className={plan.skipped.length ? 'warn' : ''}><b>{nf(plan.skipped.length)}</b><span>dòng bỏ qua</span></div>
      </div>
      <table className="export-confirm-tbl"><tbody>
        <tr><td>Đích</td><td className="mono">{hosts.slice(0, 5).map(([h, n]) => <div key={h}>{h}{hosts.length > 1 ? ` — ${nf(n)} dòng` : ''}</div>)}{hosts.length > 5 && <div>… và {nf(hosts.length - 5)} đích khác</div>}</td></tr>
        <tr><td>Cách gửi</td><td>{env.c.wrapper ? `gộp tối đa ${nf(o.batchSize)} dòng / request` : `mỗi dòng 1 request, ${nf(o.batchSize)} request / batch, ${o.concurrency} cái cùng lúc`} · nghỉ {duration(o.sleepMs)} giữa các batch</td></tr>
        {plan.batches.length > 1 && <tr><td>Thời gian</td><td>ít nhất {duration((plan.batches.length - 1) * o.sleepMs)} (riêng thời gian nghỉ)</td></tr>}
      </tbody></table>

      {tested !== true && plan.requests > 0 && (
        <div className="wh-note warn wh-untested">
          <span>⚠ {tested === undefined
            ? <><b>Cấu hình này chưa gửi thử lần nào.</b> Nên gửi thử 1 dòng xem bên nhận có nhận đúng không, rồi hãy gửi {nf(plan.requests)} request.</>
            : <><b>Lần gửi thử gần nhất bị lỗi</b> ({tested}). Gửi tiếp thì nhiều khả năng các dòng khác cũng lỗi như vậy.</>}</span>
          <button className="ghost sm" onClick={onTest}>← Quay lại gửi thử</button>
        </div>
      )}
      {sentBefore > 0 && (
        <label className="xchk wh-note warn">
          <input type="checkbox" checked={skipSent} onChange={(e) => onSkipSent(e.target.checked)} />
          <span>Bỏ qua <b>{nf(sentBefore)}</b> dòng đã gửi thành công tới URL này từ lúc mở app</span>
        </label>
      )}
      {capped && <div className="wh-note warn">⚠ Kết quả vượt trần {nf(fetched)} bản ghi mỗi lần — phần còn lại chưa được tải. Thu hẹp query rồi gửi tiếp.</div>}
      {lost > 0 && <div className="wh-note warn">⚠ Query đếm được {nf(counted!)} bản ghi nhưng chỉ tải được {nf(fetched)}: {nf(lost)} bản ghi sẽ KHÔNG được gửi (dữ liệu vừa đổi, hoặc bản ghi quá lớn bị cắt).</div>}
      {missing.length > 0 && (
        <div className="wh-note warn">⚠ Vẫn gửi nhưng có biến trống: {missing.slice(0, 6).map(([m, n]) => <span key={m}><code>{`{{${m}}}`}</code> {nf(n)} dòng · </span>)}
          muốn bỏ các dòng này thì chọn “Bỏ qua dòng” ở tab Gửi &amp; batch.</div>
      )}
      {reasons.size > 0 && (
        <details className="wh-note" open={plan.rows === 0}>
          <summary>{nf(plan.skipped.length)} dòng bị bỏ qua — xem lý do</summary>
          {[...reasons].slice(0, 20).map(([r, rows]) => (
            <div key={r}>• {r} <span className="xhint">— {nf(rows.length)} dòng (#{rows.slice(0, 5).join(', #')}{rows.length > 5 ? '…' : ''})</span></div>
          ))}
          {reasons.size > 20 && <div className="xhint">… và {nf(reasons.size - 20)} lý do khác (đủ trong nhật ký CSV)</div>}
        </details>
      )}
      {plan.rows > 1 && (
        <label className={`xchk wh-note wh-agree${agreed ? ' ok' : ''}`}>
          <input type="checkbox" checked={agreed} onChange={(e) => onAgree(e.target.checked)} />
          <span>Tôi đã kiểm tra và xác nhận gửi <b>{nf(plan.rows)} dòng</b> ({nf(plan.requests)} request) tới <b>{hosts.length === 1 ? hosts[0][0] : `${nf(hosts.length)} đích ở trên`}</b>. Đã gửi thì không thu hồi được.</span>
        </label>
      )}
    </div>
  );
}

const SHOWN = 300;

export function ProgressView({ env, plan, results, running, paused, stopping, startedAt, endedAt }: {
  env: HookEnv;
  plan: HookPlan;
  results: HookResult[];
  running: boolean;
  paused: string | null;
  stopping: boolean;
  startedAt: number;
  endedAt: number | null;
}) {
  const [onlyFail, setOnlyFail] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const fails = results.filter((r) => !r.ok);
  const pct = plan.requests ? (results.length / plan.requests) * 100 : 0;
  const elapsed = (endedAt ?? Date.now()) - startedAt;
  const list = (onlyFail ? fails : results).slice(-SHOWN).reverse();
  return (
    <div className="wh-run">
      <div className="wh-bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <i className="ok" style={{ width: `${plan.requests ? ((results.length - fails.length) / plan.requests) * 100 : 0}%` }} />
        <i className="err" style={{ width: `${plan.requests ? (fails.length / plan.requests) * 100 : 0}%` }} />
      </div>
      <div className="xrow">
        <b>{nf(results.length)} / {nf(plan.requests)} request</b>
        <span className="badge ok">✓ {nf(results.length - fails.length)}</span>
        <span className={`badge${fails.length ? ' err' : ''}`}>✕ {nf(fails.length)}</span>
        <span className="xhint">batch {nf(results.length ? results[results.length - 1].batch : 0)}/{nf(plan.batches.length)} · {duration(elapsed)}</span>
        <span style={{ flex: 1 }} />
        <label className="xchk"><input type="checkbox" checked={onlyFail} onChange={(e) => setOnlyFail(e.target.checked)} /> Chỉ xem lỗi</label>
      </div>
      {running && paused && <div className="wh-note warn">⏸ Đang tạm dừng: {paused}</div>}
      {running && stopping && <div className="wh-note">Đang dừng — chờ các request đã gửi trả lời để biết chắc kết quả…</div>}
      {!running && (
        <div className={`wh-note ${fails.length || results.length < plan.requests ? 'warn' : 'ok'}`}>
          {results.length < plan.requests
            ? `Đã dừng: còn ${nf(plan.requests - results.length)} request chưa gửi.`
            : fails.length ? `Gửi xong, có ${nf(fails.length)} request lỗi.` : 'Gửi xong, tất cả thành công.'}
        </div>
      )}
      <div className="wh-log">
        {list.length === 0 && <p className="empty">{onlyFail ? 'Chưa có request lỗi.' : 'Chưa có kết quả.'}</p>}
        {list.map((r) => (
          <div key={r.no} className={`wh-log-item${r.ok ? '' : ' fail'}`}>
            <button type="button" className="wh-log-row" aria-expanded={open === r.no} onClick={() => setOpen(open === r.no ? null : r.no)}>
              <span className={`badge ${r.ok ? 'ok' : 'err'}`}>{r.status ?? 'lỗi'}</span>
              <span className="wh-log-id">#{r.rows[0] + 1}{r.rows.length > 1 ? ` +${r.rows.length - 1} dòng` : ''} {idText(env.rows[r.rows[0]])}</span>
              <span className="wh-log-msg">{r.error ?? r.response}</span>
              <span className="xhint">{r.attempts > 1 ? `${r.attempts} lần · ` : ''}{r.timeMs}ms</span>
            </button>
            {open === r.no && (
              <div className="wh-log-more">
                <RequestView req={r.request} />
                <span className="xhint">Response {r.status ?? ''}{r.error ? ` — ${r.error}` : ''}</span>
                <pre>{r.response ? pretty(r.response) : '(trống)'}</pre>
              </div>
            )}
          </div>
        ))}
        {(onlyFail ? fails : results).length > SHOWN && <p className="xhint">Hiện {SHOWN} request gần nhất; đủ tất cả trong nhật ký CSV.</p>}
      </div>
    </div>
  );
}
