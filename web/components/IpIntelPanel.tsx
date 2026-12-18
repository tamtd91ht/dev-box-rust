'use client';

// Tab "🛡 Tra cứu IP" trong Tools — điều tra một (hay nhiều) địa chỉ IP lạ truy cập hệ thống.
//
// Luồng:
//   1. Dán một IP, danh sách IP, hoặc nguyên đoạn LOG (nginx/apache/auth.log/firewall…) vào ô nguồn.
//      App rút các IP (IP công khai lên trước, kèm số lần xuất hiện).
//   2. Bấm Tra → server thu thập THỤ ĐỘNG từ nhiều nguồn (lib/ipIntelServer.ts): rDNS, RDAP/WHOIS,
//      RIPEstat, ipapi.is, Shodan InternetDB, GreyNoise, Tor exit list, DNSBL, (+AbuseIPDB, VirusTotal
//      nếu có khoá). Không quét / kết nối tới IP đó.
//   3. Nếu ô nguồn là log → phân tích hành vi của IP NGAY TẠI TRÌNH DUYỆT (lib/ipIntel.ts analyzeLog):
//      mẫu tấn công, đăng nhập thất bại / THÀNH CÔNG, đường dẫn, user-agent.
//   4. Điểm rủi ro tính tại máy, từng tín hiệu giải thích được (scoreRisk) — không cần AI vẫn có kết luận.
//   5. 🤖 Phân tích AI: chọn Trợ lý AI (Claude Code CLI trên máy, không công cụ — /api/ai), hoặc một cấu
//      hình Claude API / OpenAI đã lưu ở menu tương ứng. AI chỉ nhận báo cáo + mẫu log đã che bí mật.
//      "↗ Hỏi tiếp trong Trợ lý" mở bảng chat với báo cáo đính kèm để hỏi thêm.
//   6. Lệnh chặn (UFW, iptables, nftables, nginx, Windows…) chỉ để COPY — app không chạy lệnh nào.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { renderMarkdown } from '@/lib/md';
import { AI_DEFAULT_MODEL, AI_MODELS } from '@/lib/aiChat';
import type { OpenAiProfiles } from '@/lib/openai';
import {
  AI_SYSTEM_PROMPT, IP_SOURCES, RISK_LABEL, analyzeLog, blockCommands, buildAiPrompt, buildReport, extractIps,
  pivotLinks, scoreRisk,
  type IpIntelConfigPublic, type IpKeyName, type IpLookup, type LogAnalysis, type RiskLevel, type RiskResult,
} from '@/lib/ipIntel';

const HISTORY_KEY = 'tools.ipintel.history';
const ENGINE_KEY = 'tools.ipintel.engine';
const MODEL_KEY = 'tools.ipintel.model';
const MAX_BATCH = 30;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface HistItem { ip: string; score: number; level: RiskLevel; org: string; country: string; at: string }

async function post<T>(path: string, body: Record<string, unknown>, timeoutMs = 45_000): Promise<T> {
  const r = await apiFetch(path, { method: 'POST', body: JSON.stringify(body), timeoutMs });
  const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; result?: T };
  if (!r.ok || d.ok === false) throw new Error(d.error || `HTTP ${r.status}`);
  // Vài route trả thẳng { ok, id } (vd /api/ai ask) thay vì bọc trong result.
  return (d.result ?? d) as T;
}

function loadHistory(): HistItem[] {
  try { return (JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as HistItem[]).slice(0, 40); } catch { return []; }
}

const LEVEL_CLASS: Record<RiskLevel, string> = { info: 'ipi-lv-info', low: 'ipi-lv-low', medium: 'ipi-lv-med', high: 'ipi-lv-high', critical: 'ipi-lv-crit' };

function CopyBtn({ text, label = '⧉', title }: { text: string; label?: string; title?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button className="ghost sm" title={title ?? 'Copy'} disabled={!text}
      onClick={async () => { try { await navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1200); } catch { /* */ } }}>
      {ok ? '✓' : label}
    </button>
  );
}

function KV({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  if (v === '' || v === null || v === undefined) return null;
  return (
    <div className="ipi-kv">
      <span className="ipi-k">{k}</span>
      <span className={`ipi-v${mono ? ' mono' : ''}`}>{v}</span>
    </div>
  );
}

function Card({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="ipi-card">
      <div className="tools-pane-head">{title}<span style={{ flex: 1 }} />{right}</div>
      <div className="ipi-card-body">{children}</div>
    </section>
  );
}

const flag = (b: boolean | string | null | undefined, label: string) =>
  b ? <span key={label} className="badge warn">{label}{typeof b === 'string' ? `: ${b}` : ''}</span> : null;

// ── Panel ────────────────────────────────────────────────────────────────────

export default function IpIntelPanel() {
  const [input, setInput] = useState('');
  const [force, setForce] = useState(false);
  const [results, setResults] = useState<Record<string, IpLookup>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<HistItem[]>([]);
  const [showCfg, setShowCfg] = useState(false);
  const stopBatch = useRef(false);

  useEffect(() => { setHistory(loadHistory()); }, []);

  const extracted = useMemo(() => extractIps(input), [input]);
  /** Ô nguồn có nhiều hơn danh sách IP → coi là log để phân tích hành vi. */
  const isLog = useMemo(() => {
    const rest = input.replace(/\[?[0-9a-fA-F:.]{3,}\]?/g, '').replace(/[\s,;]+/g, '');
    return rest.length > 20;
  }, [input]);

  // Danh sách IP đổi → mặc định chọn sẵn các IP công khai.
  useEffect(() => {
    setChecked(new Set(extracted.filter((x) => x.cls.public).slice(0, MAX_BATCH).map((x) => x.ip)));
  }, [extracted]);

  const remember = useCallback((d: IpLookup, r: RiskResult) => {
    setHistory((h) => {
      const item: HistItem = {
        ip: d.ip, score: r.score, level: r.level, at: d.at,
        org: d.ipapi?.company.name || d.ripe?.asns[0]?.holder || d.rdap?.name || d.cls.scope,
        country: d.ipapi?.location.countryCode || d.rdap?.country || '',
      };
      const next = [item, ...h.filter((x) => x.ip !== d.ip)].slice(0, 40);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* */ }
      return next;
    });
  }, []);

  const lookupOne = useCallback(async (ip: string, f = force) => {
    setBusy((b) => new Set(b).add(ip));
    setErrors((e) => { const n = { ...e }; delete n[ip]; return n; });
    try {
      const d = await post<IpLookup>('/api/ipintel', { action: 'lookup', ip, force: f });
      setResults((r) => ({ ...r, [d.ip]: d }));
      remember(d, scoreRisk(d, isLog ? analyzeLog(input, d.ip) : null));
      return d;
    } catch (e) {
      setErrors((x) => ({ ...x, [ip]: (e as Error).message }));
      return null;
    } finally {
      setBusy((b) => { const n = new Set(b); n.delete(ip); return n; });
    }
  }, [force, remember, isLog, input]);

  const runLookup = async () => {
    const list = extracted.length === 1 ? [extracted[0].ip] : [...checked].slice(0, MAX_BATCH);
    if (!list.length) return;
    if (list.length === 1) setSelected(list[0]);
    stopBatch.current = false;
    // Hai IP một lúc: nguồn miễn phí có hạn mức theo phút (GreyNoise, VirusTotal 4/phút).
    const queue = [...list];
    const worker = async () => {
      while (queue.length && !stopBatch.current) {
        const ip = queue.shift()!;
        await lookupOne(ip);
        if (queue.length) await sleep(400);
      }
    };
    await Promise.all([worker(), worker()]);
  };

  const sel = selected ? results[selected] : null;
  /** Điểm của từng dòng bảng — tính một lần mỗi khi kết quả / log đổi (log dài thì analyzeLog không rẻ). */
  const rowRisk = useMemo(() => {
    const m: Record<string, RiskResult> = {};
    if (extracted.length > 1) for (const x of extracted) {
      const d = results[x.ip];
      if (d) m[x.ip] = scoreRisk(d, isLog ? analyzeLog(input, x.ip) : null);
    }
    return m;
  }, [extracted, results, isLog, input]);
  const anyBusy = busy.size > 0;

  return (
    <div className="ipi-wrap">
      <div className="ipi-top">
        <div className="ipi-src">
          <textarea
            className="input mono ipi-input"
            placeholder={'Dán 1 IP (vd 185.220.101.4), danh sách IP, hoặc nguyên đoạn log (nginx / apache / auth.log / firewall…)\n→ app rút IP, tra cứu nhiều nguồn và phân tích hành vi của IP trong log.'}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || !input.includes('\n'))) { e.preventDefault(); void runLookup(); } }}
            spellCheck={false}
          />
          <div className="ipi-actions">
            <button className="sm" onClick={() => void runLookup()} disabled={anyBusy || !extracted.length || (extracted.length > 1 && !checked.size)}
              title="Tra cứu thụ động — không quét hay kết nối tới IP">
              {anyBusy ? <span className="spinner" aria-hidden /> : '🔍'} Tra{extracted.length > 1 ? ` ${checked.size} IP` : ''}
            </button>
            {anyBusy && extracted.length > 1 && <button className="ghost sm" onClick={() => { stopBatch.current = true; }}>■ Dừng</button>}
            <label className="rp-flag" title="Bỏ qua kết quả lưu tạm 30 phút, tra lại từ đầu">
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /><span>Bỏ cache</span>
            </label>
            <span className="small ipi-muted">
              {extracted.length ? `${extracted.length} IP${isLog ? ' · có log → phân tích hành vi' : ''}` : 'Chưa có IP'}
            </span>
            <span style={{ flex: 1 }} />
            <button className={`chip-btn${showCfg ? ' on' : ''}`} onClick={() => setShowCfg((v) => !v)} title="Khoá API, bật/tắt nguồn">⚙ Nguồn</button>
          </div>
        </div>
        {showCfg && <ConfigBox />}
      </div>

      {extracted.length > 1 && (
        <div className="ipi-batch">
          <table className="ipi-table">
            <thead>
              <tr>
                <th><input type="checkbox" checked={checked.size > 0 && checked.size >= Math.min(MAX_BATCH, extracted.filter((x) => x.cls.public).length)}
                  onChange={(e) => setChecked(e.target.checked ? new Set(extracted.filter((x) => x.cls.public).slice(0, MAX_BATCH).map((x) => x.ip)) : new Set())} /></th>
                <th>IP</th><th>Số lần</th><th>Phạm vi</th><th>Rủi ro</th><th>Tổ chức / ASN</th><th>Quốc gia</th><th>Loại</th>
              </tr>
            </thead>
            <tbody>
              {extracted.map((x) => {
                const d = results[x.ip];
                const r = rowRisk[x.ip] ?? null;
                return (
                  <tr key={x.ip} className={selected === x.ip ? 'on' : ''} onClick={() => (d ? setSelected(x.ip) : undefined)}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={checked.has(x.ip)}
                        onChange={(e) => setChecked((c) => { const n = new Set(c); if (e.target.checked) n.add(x.ip); else n.delete(x.ip); return n; })} />
                    </td>
                    <td className="mono">{x.ip}</td>
                    <td>{x.count}</td>
                    <td>{x.cls.public ? 'Công khai' : <span className="ipi-muted">{x.cls.scope}</span>}</td>
                    <td>
                      {busy.has(x.ip) ? <span className="spinner" aria-hidden />
                        : errors[x.ip] ? <span className="ipi-err" title={errors[x.ip]}>lỗi</span>
                          : r ? <span className={`ipi-lv ${LEVEL_CLASS[r.level]}`}>{r.score} · {r.label}</span>
                            : <button className="ghost sm" onClick={(e) => { e.stopPropagation(); setSelected(x.ip); void lookupOne(x.ip); }}>Tra</button>}
                    </td>
                    <td>{d ? (d.ipapi?.company.name || d.ripe?.asns[0]?.holder || '—') : ''}</td>
                    <td>{d?.ipapi?.location.countryCode || d?.rdap?.country || ''}</td>
                    <td>{r?.infra.join(', ')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {selected && errors[selected] && !sel && <pre className="code ipi-err">{errors[selected]}</pre>}
      {selected && busy.has(selected) && !sel && <div className="ipi-muted small"><span className="spinner" aria-hidden /> Đang tra {selected}…</div>}

      {sel ? (
        <IpDetail key={sel.ip} d={sel} log={isLog ? input : ''} busy={busy.has(sel.ip)} onRefresh={() => void lookupOne(sel.ip, true)} />
      ) : !extracted.length && history.length > 0 ? (
        <Card title="🕘 Đã tra gần đây" right={<button className="ghost sm" onClick={() => { setHistory([]); localStorage.removeItem(HISTORY_KEY); }}>Xoá</button>}>
          <table className="ipi-table">
            <tbody>
              {history.map((h) => (
                <tr key={h.ip} onClick={() => setInput(h.ip)} style={{ cursor: 'pointer' }}>
                  <td className="mono">{h.ip}</td>
                  <td><span className={`ipi-lv ${LEVEL_CLASS[h.level]}`}>{h.score} · {RISK_LABEL[h.level]}</span></td>
                  <td>{h.org}</td><td>{h.country}</td>
                  <td className="ipi-muted">{new Date(h.at).toLocaleString('vi-VN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : !extracted.length ? <Intro /> : null}
    </div>
  );
}

function Intro() {
  return (
    <div className="ipi-intro">
      <b>Điều tra IP lạ — thu thập thụ động, không chạm vào IP đó</b>
      <ul>
        <li><b>Danh tính</b>: chủ sở hữu dải mạng (RDAP/WHOIS), ASN/BGP, nhà mạng, vị trí ước lượng, reverse DNS + kiểm tra FCrDNS.</li>
        <li><b>Loại hạ tầng</b>: datacenter/cloud, VPN, proxy, Tor exit, mạng di động, crawler hợp lệ (Googlebot…).</li>
        <li><b>Uy tín</b>: GreyNoise (quét đại trà?), DNSBL (botnet/spam), Shodan InternetDB (cổng mở, CVE — máy bị chiếm?), AbuseIPDB &amp; VirusTotal (thêm khoá ở ⚙ Nguồn).</li>
        <li><b>Hành vi</b>: dán log vào ô trên — app tìm SQLi, path traversal, RCE, dò .env/.git, brute-force và <b>đăng nhập thành công</b> của IP đó (phân tích ngay trên máy).</li>
        <li><b>Đánh giá</b>: điểm rủi ro giải thích từng tín hiệu; 🤖 AI (Trợ lý / Claude API / OpenAI) tổng hợp, đánh giá và lập kế hoạch xử lý.</li>
        <li><b>Xử lý</b>: lệnh chặn sẵn cho UFW / iptables / nftables / firewalld / nginx / Windows, email abuse để báo cáo.</li>
      </ul>
      <span className="small ipi-muted">IP nội bộ (10.x, 192.168.x, 172.16–31.x, CGNAT, loopback…) không được gửi ra nguồn ngoài. IP công khai sẽ được gửi tới các nguồn trên để tra.</span>
    </div>
  );
}

// ── Chi tiết một IP ──────────────────────────────────────────────────────────

function IpDetail({ d, log, busy, onRefresh }: { d: IpLookup; log: string; busy: boolean; onRefresh: () => void }) {
  const la = useMemo<LogAnalysis | null>(() => (log ? analyzeLog(log, d.ip) : null), [log, d.ip]);
  const risk = useMemo(() => scoreRisk(d, la), [d, la]);
  const report = useMemo(() => buildReport(d, risk, la), [d, risk, la]);
  const cidr = d.rdap?.cidrs[0] || d.ripe?.prefix || '';
  const cmds = useMemo(() => blockCommands(d.ip, d.cls.version, cidr || undefined), [d.ip, d.cls.version, cidr]);
  const [cmdIdx, setCmdIdx] = useState(0);
  const p = d.ipapi;
  const abuse = [...new Set([...(d.rdap?.abuseEmails ?? []), ...(p?.abuse.email ? [p.abuse.email] : [])])];
  const abuseMail = abuse.length
    ? `To: ${abuse.join(', ')}\nSubject: Abuse report: ${d.ip}\n\nHello,\n\nWe observed malicious activity from ${d.ip} against our systems.\n\n${la?.lines ? `Time range (server time): ${la.firstSeen} – ${la.lastSeen}\nEvents: ${la.lines}\nActivity: ${la.findings.map((f) => `${f.label} (${f.count})`).join(', ') || 'unauthorized access attempts'}\n\nSample log lines:\n${la.samples.slice(0, 5).join('\n')}\n` : '[Describe activity, time range with timezone, and log excerpts]\n'}\nPlease investigate and take appropriate action.\n\nRegards`
    : '';

  return (
    <div className="ipi-detail">
      <div className="ipi-col">
        <section className={`ipi-verdict ${LEVEL_CLASS[risk.level]}`}>
          <div className="ipi-score">
            <span className="ipi-score-n">{risk.score}</span><span className="ipi-score-of">/100</span>
          </div>
          <div className="ipi-verdict-main">
            <div className="ipi-verdict-title">
              <span className="mono">{d.ip}</span>
              <span className={`ipi-lv ${LEVEL_CLASS[risk.level]}`}>{risk.label}</span>
              <span className="small ipi-muted">độ tin cậy {risk.confidence}</span>
            </div>
            <div className="ipi-tags">
              <span className="badge">IPv{d.cls.version}</span>
              {!d.cls.public && <span className="badge warn">{d.cls.scope}</span>}
              {risk.infra.map((x) => <span key={x} className="badge info">{x}</span>)}
              {d.tor?.exit && <span className="badge warn">Tor exit</span>}
              {la?.authSuccess.length ? <span className="badge ipi-badge-crit">Đăng nhập THÀNH CÔNG ×{la.authSuccess.length}</span> : null}
            </div>
            <div className="small ipi-muted">
              Tra lúc {new Date(d.at).toLocaleString('vi-VN')}{d.fromCache ? ' (cache)' : ''}
            </div>
          </div>
          <div className="ipi-verdict-btns">
            <button className="ghost sm" onClick={onRefresh} disabled={busy} title="Tra lại, bỏ cache">{busy ? <span className="spinner" aria-hidden /> : '↻'}</button>
            <CopyBtn text={report} label="⧉ Báo cáo" title="Copy báo cáo Markdown" />
            <CopyBtn text={JSON.stringify(d, null, 2)} label="⧉ JSON" title="Copy dữ liệu thô" />
          </div>
        </section>

        {!d.cls.public && (
          <div className="ipi-note">
            ⚠ Đây là IP <b>{d.cls.scope}</b>. Nếu hệ thống ghi nhận IP này xâm nhập thì nguồn nằm <b>trong mạng</b>: một máy nội bộ
            bị chiếm, người dùng VPN, hoặc reverse proxy / load balancer / NAT làm mất IP thật (kiểm tra <code>X-Forwarded-For</code>,
            <code> real_ip</code>, PROXY protocol). Truy vết bằng bảng DHCP/ARP, log VPN, log của proxy.
          </div>
        )}

        <Card title="📌 Tín hiệu rủi ro">
          {risk.signals.length ? (
            <ul className="ipi-signals">
              {risk.signals.map((s, i) => (
                <li key={i}>
                  <span className={`ipi-pts ${s.points > 0 ? 'up' : s.points < 0 ? 'down' : ''}`}>{s.points > 0 ? `+${s.points}` : s.points}</span>
                  <span className="ipi-src-tag">{s.source}</span> {s.text}
                </li>
              ))}
            </ul>
          ) : <span className="ipi-muted small">Không có tín hiệu bất thường từ các nguồn đã tra.</span>}
        </Card>

        <Card title="🪪 Danh tính & sở hữu">
          <KV k="Reverse DNS" mono v={d.rdns ? (d.rdns.ptr.length ? <>{d.rdns.ptr.join(', ')} {d.rdns.fcrdns === false ? <span className="badge warn">FCrDNS không khớp</span> : d.rdns.fcrdns ? <span className="badge noauth">FCrDNS ✓</span> : null}</> : '(không có PTR)') : ''} />
          <KV k="Tổ chức" v={p ? `${p.company.name}${p.company.domain ? ` · ${p.company.domain}` : ''}${p.company.type ? ` · ${p.company.type}` : ''}` : ''} />
          <KV k="ASN" v={d.ripe?.asns.length ? d.ripe.asns.map((a) => `AS${a.asn} ${a.holder}`).join('; ') : p ? `AS${p.asn.asn} ${p.asn.org}` : ''} />
          <KV k="Prefix BGP" mono v={d.ripe ? `${d.ripe.prefix}${d.ripe.announced ? '' : ' (không quảng bá)'}` : p?.asn.route} />
          <KV k="Điểm lạm dụng" v={p && (p.asn.abuserScore || p.company.abuserScore) ? `ASN ${p.asn.abuserScore || '—'} · công ty ${p.company.abuserScore || '—'}` : ''} />
          <KV k="Vị trí" v={p ? `${[p.location.city, p.location.state, p.location.country].filter(Boolean).join(', ')}${p.location.timezone ? ` · ${p.location.timezone}` : ''} (ước lượng)` : ''} />
          {p && !p.detailed && <div className="small ipi-muted">Cờ datacenter / VPN / proxy cần khoá ipapi.is (miễn phí) — thêm ở ⚙ Nguồn.</div>}
          {p?.detailed && <div className="ipi-tags">{[flag(p.isDatacenter && (p.datacenter || true), 'Datacenter'), flag(p.isVpn && (p.vpnService || true), 'VPN'), flag(p.isProxy, 'Proxy'), flag(p.isTor, 'Tor'), flag(p.isMobile, 'Mobile'), flag(p.isCrawler, 'Crawler'), flag(p.isAbuser, 'Abuser')]}</div>}
          {d.rdap && (
            <>
              <KV k="Dải mạng" mono v={`${d.rdap.startAddress} – ${d.rdap.endAddress}${d.rdap.cidrs.length ? ` (${d.rdap.cidrs.join(', ')})` : ''}`} />
              <KV k="Tên mạng" v={`${d.rdap.name} · ${d.rdap.handle}${d.rdap.country ? ` · ${d.rdap.country}` : ''} · ${d.rdap.source}`} />
              <KV k="Đăng ký" v={[d.rdap.registered && `tạo ${d.rdap.registered.slice(0, 10)}`, d.rdap.lastChanged && `sửa ${d.rdap.lastChanged.slice(0, 10)}`].filter(Boolean).join(' · ')} />
              {d.rdap.entities.slice(0, 5).map((e, i) => (
                <KV key={i} k={e.roles.join('/') || 'entity'} v={`${e.name}${e.email.length ? ` <${e.email.join(', ')}>` : ''}`} />
              ))}
            </>
          )}
          <KV k="Email abuse" mono v={abuse.join(', ')} />
        </Card>

        <Card title="🧭 Uy tín & phơi nhiễm">
          {d.abuseipdb && (
            <>
              <KV k="AbuseIPDB" v={<><b>{d.abuseipdb.score}%</b> · {d.abuseipdb.totalReports} báo cáo / {d.abuseipdb.distinctUsers} nguồn · lần cuối {d.abuseipdb.lastReportedAt ? new Date(d.abuseipdb.lastReportedAt).toLocaleString('vi-VN') : '—'} · {d.abuseipdb.usageType}</>} />
              {d.abuseipdb.categories.length > 0 && <KV k="Bị báo vì" v={d.abuseipdb.categories.map((c) => `${c.name} ×${c.count}`).join(', ')} />}
            </>
          )}
          {d.virustotal && <KV k="VirusTotal" v={<><b>{d.virustotal.malicious}</b> độc hại · {d.virustotal.suspicious} nghi ngờ · {d.virustotal.harmless} sạch · uy tín {d.virustotal.reputation}{d.virustotal.flaggedBy.length ? ` · ${d.virustotal.flaggedBy.slice(0, 6).map((f) => f.engine).join(', ')}` : ''}</>} />}
          {d.greynoise && <KV k="GreyNoise" v={`${d.greynoise.noise ? 'Đang quét đại trà' : 'Không thấy quét đại trà'}${d.greynoise.riot ? ' · dịch vụ lành tính (RIOT)' : ''}${d.greynoise.classification ? ` · ${d.greynoise.classification}` : ''}${d.greynoise.name && d.greynoise.name !== 'unknown' ? ` · ${d.greynoise.name}` : ''}${d.greynoise.lastSeen ? ` · thấy ${d.greynoise.lastSeen}` : ''}`} />}
          {d.tor && <KV k="Tor exit" v={d.tor.exit ? 'CÓ' : 'Không'} />}
          {d.dnsbl && <KV k="DNSBL" v={d.dnsbl.map((x) => `${x.list}: ${x.listed === null ? `? (${x.meaning})` : x.listed ? `CÓ${x.meaning ? ` — ${x.meaning}` : ''}` : 'sạch'}`).join(' · ')} />}
          {d.internetdb && (
            <>
              <KV k="Cổng mở" mono v={d.internetdb.ports.join(', ') || '—'} />
              {d.internetdb.tags.length > 0 && <KV k="Tag Shodan" v={d.internetdb.tags.join(', ')} />}
              {d.internetdb.hostnames.length > 0 && <KV k="Hostname" mono v={d.internetdb.hostnames.slice(0, 6).join(', ')} />}
              {d.internetdb.vulns.length > 0 && <KV k={`CVE (${d.internetdb.vulns.length})`} mono v={d.internetdb.vulns.slice(0, 15).join(', ')} />}
            </>
          )}
          {d.abuseipdb && d.abuseipdb.reports.length > 0 && (
            <details className="ipi-details">
              <summary>Báo cáo AbuseIPDB gần nhất ({d.abuseipdb.reports.length}) — chữ do người khác viết</summary>
              <ul>{d.abuseipdb.reports.map((r, i) => <li key={i}><span className="ipi-muted">{r.at.slice(0, 16)} {r.country}</span> [{r.categories.join(', ')}] {r.comment}</li>)}</ul>
            </details>
          )}
        </Card>

        {la && (
          <Card title={`📜 Hành vi trong log (${la.lines} dòng)`}>
            {!la.lines ? <span className="ipi-muted small">Không có dòng log nào chứa IP này.</span> : (
              <>
                <KV k="Khoảng thời gian" v={`${la.firstSeen || '?'} → ${la.lastSeen || '?'}${la.truncated ? ' (đã cắt)' : ''}`} />
                <KV k="Method" v={la.methods.map(([k, n]) => `${k} ${n}`).join(' · ')} />
                <KV k="Status" v={la.statuses.map(([k, n]) => `${k} ×${n}`).join(' · ')} />
                <KV k="Đăng nhập" v={`thất bại ${la.authFailed} · thành công ${la.authSuccess.length}`} />
                {la.users.length > 0 && <KV k="Tài khoản bị thử" mono v={la.users.map(([k, n]) => `${k}×${n}`).join(', ')} />}
                {la.findings.map((f) => (
                  <details key={f.id} className="ipi-details">
                    <summary><span className={`ipi-sev s${f.severity}`}>{'●'.repeat(f.severity)}</span> {f.label} — {f.count} dòng</summary>
                    <pre className="code">{f.samples.join('\n')}</pre>
                  </details>
                ))}
                {la.authSuccess.length > 0 && (
                  <details className="ipi-details" open>
                    <summary><span className="ipi-sev s3">●●●</span> Đăng nhập THÀNH CÔNG — kiểm tra ngay</summary>
                    <pre className="code">{la.authSuccess.join('\n')}</pre>
                  </details>
                )}
                {la.paths.length > 0 && (
                  <details className="ipi-details">
                    <summary>Đường dẫn &amp; user-agent</summary>
                    <pre className="code">{[...la.paths.map(([k, n]) => `${String(n).padStart(5)}  ${k}`), '', ...la.agents.map(([k, n]) => `${String(n).padStart(5)}  ${k}`)].join('\n')}</pre>
                  </details>
                )}
              </>
            )}
          </Card>
        )}

        <Card title="🧱 Chặn & báo cáo" right={<span className="tools-pane-hint">chỉ để copy — app không chạy lệnh</span>}>
          <div className="ipi-tags">
            {cmds.map((c, i) => <button key={c.label} className={`chip-btn${cmdIdx === i ? ' on' : ''}`} onClick={() => setCmdIdx(i)}>{c.label}</button>)}
          </div>
          <div className="ipi-cmd">
            <pre className="code">{cmds[cmdIdx]?.cmd}</pre>
            <CopyBtn text={cmds[cmdIdx]?.cmd ?? ''} />
          </div>
          {cmds[cmdIdx]?.note && <div className="small ipi-muted">{cmds[cmdIdx].note}</div>}
          {abuseMail && (
            <details className="ipi-details">
              <summary>Mẫu email báo lạm dụng gửi {abuse[0]}</summary>
              <pre className="code">{abuseMail}</pre>
              <CopyBtn text={abuseMail} label="⧉ Copy email" />
            </details>
          )}
          <div className="ipi-links">
            {pivotLinks(d).map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener">{l.label} ↗</a>)}
          </div>
        </Card>

        <Card title="🔌 Nguồn">
          <div className="ipi-sources">
            {d.sources.map((s) => (
              <span key={s.id} className={`ipi-srcst st-${s.state}`} title={`${IP_SOURCES.find((x) => x.id === s.id)?.hint ?? ''}${s.note ? `\n${s.note}` : ''}`}>
                {s.state === 'ok' ? '✓' : s.state === 'empty' ? '∅' : s.state === 'skipped' ? '–' : '✕'} {s.label}
                {s.note && s.state !== 'ok' ? <span className="ipi-muted"> · {s.note}</span> : null}
              </span>
            ))}
          </div>
        </Card>
      </div>

      <div className="ipi-col">
        <AiBox d={d} risk={risk} la={la} report={report} />
      </div>
    </div>
  );
}

// ── Phân tích AI ─────────────────────────────────────────────────────────────

type Engine = string; // 'assistant' | 'claude:<profileId>' | 'openai:<profileId>'

function AiBox({ d, risk, la, report }: { d: IpLookup; risk: RiskResult; la: LogAnalysis | null; report: string }) {
  const [engine, setEngine] = useState<Engine>('assistant');
  const [model, setModel] = useState(AI_DEFAULT_MODEL);
  const [profiles, setProfiles] = useState<{ claude: OpenAiProfiles | null; openai: OpenAiProfiles | null }>({ claude: null, openai: null });
  const [context, setContext] = useState('');
  const [text, setText] = useState('');
  const [state, setState] = useState<{ running: boolean; error: string | null; model: string | null; ms: number | null }>({ running: false, error: null, model: null, ms: null });
  const job = useRef<{ path: string; id: string } | null>(null);

  useEffect(() => {
    try {
      const e = localStorage.getItem(ENGINE_KEY); if (e) setEngine(e);
      const m = localStorage.getItem(MODEL_KEY); if (m && AI_MODELS.some((x) => x.id === m)) setModel(m);
    } catch { /* */ }
    post<OpenAiProfiles>('/api/claude', { action: 'profiles.list' }).then((claude) => setProfiles((p) => ({ ...p, claude }))).catch(() => {});
    post<OpenAiProfiles>('/api/openai', { action: 'profiles.list' }).then((openai) => setProfiles((p) => ({ ...p, openai }))).catch(() => {});
  }, []);
  // Rời IP / đóng tab khi AI còn chạy → dừng job.
  useEffect(() => () => { const j = job.current; if (j) void post(j.path, { action: 'stop', id: j.id }).catch(() => {}); }, []);

  const pickEngine = (e: Engine) => { setEngine(e); try { localStorage.setItem(ENGINE_KEY, e); } catch { /* */ } };
  const pickModel = (m: string) => { setModel(m); try { localStorage.setItem(MODEL_KEY, m); } catch { /* */ } };

  const data = useMemo(() => buildAiPrompt(d, risk, la, context), [d, risk, la, context]);

  const run = async () => {
    setText('');
    setState({ running: true, error: null, model: null, ms: null });
    try {
      let path: string, id: string;
      if (engine === 'assistant') {
        path = '/api/ai';
        ({ id } = await post<{ id: string }>(path, {
          action: 'ask', model, screen: 'Tools › Tra cứu IP',
          question: `${AI_SYSTEM_PROMPT}\n\nDữ liệu điều tra IP ${d.ip} ở file đính kèm ip-${d.ip.replace(/:/g, '_')}.md. Hãy đánh giá theo đúng định dạng trên.`,
          attachments: [{ kind: 'text', name: `ip-${d.ip.replace(/:/g, '_')}.md`, data }],
        }));
      } else {
        const [prov, profileId] = engine.split(':');
        path = prov === 'openai' ? '/api/openai' : '/api/claude';
        ({ id } = await post<{ id: string }>(path, { action: 'start', request: { profileId, system: AI_SYSTEM_PROMPT, prompt: data, format: 'text' } }));
      }
      job.current = { path, id };
      let from = 0;
      for (;;) {
        await sleep(350);
        if (job.current?.id !== id) return;
        const p = await post<{ text: string; next: number; done: boolean; error: string | null; model: string | null; durationMs: number; notice?: string | null }>(path, { action: 'poll', id, from });
        from = p.next;
        if (p.text) setText((t) => t + p.text);
        if (p.done) {
          setState({ running: false, error: p.error ? `${p.error}` : p.notice ?? null, model: p.model, ms: p.durationMs });
          job.current = null;
          return;
        }
      }
    } catch (e) {
      setState({ running: false, error: (e as Error).message, model: null, ms: null });
      job.current = null;
    }
  };

  const stop = () => {
    const j = job.current;
    if (j) void post(j.path, { action: 'stop', id: j.id }).catch(() => {});
  };

  const handoff = () => {
    const name = `ip-${d.ip.replace(/:/g, '_')}.md`;
    const files = [{ name, data: text ? `${data}\n\n### Đánh giá AI trước đó\n${text}` : data }];
    window.dispatchEvent(new CustomEvent('devbox:ai-compose', {
      detail: { text: `Phân tích tiếp IP ${d.ip} (báo cáo đính kèm ${name}). Câu hỏi của tôi: `, files },
    }));
  };

  const claudeP = profiles.claude?.profiles.filter((x) => x.hasKey) ?? [];
  const openaiP = profiles.openai?.profiles.filter((x) => x.hasKey) ?? [];

  return (
    <section className="ipi-card ipi-ai">
      <div className="tools-pane-head">
        🤖 Phân tích & đánh giá bằng AI
        <span style={{ flex: 1 }} />
        {text && <CopyBtn text={text} label="⧉ Chép" />}
      </div>
      <div className="ipi-card-body">
        <div className="ipi-ai-row">
          <select className="input" value={engine} onChange={(e) => pickEngine(e.target.value)} title="AI dùng để phân tích">
            <option value="assistant">Trợ lý AI (Claude Code trên máy)</option>
            {claudeP.length > 0 && <optgroup label="Claude API">{claudeP.map((x) => <option key={x.id} value={`claude:${x.id}`}>{x.name}{x.defaultModel ? ` · ${x.defaultModel}` : ''}</option>)}</optgroup>}
            {openaiP.length > 0 && <optgroup label="OpenAI">{openaiP.map((x) => <option key={x.id} value={`openai:${x.id}`}>{x.name}{x.defaultModel ? ` · ${x.defaultModel}` : ''}</option>)}</optgroup>}
          </select>
          {engine === 'assistant' && (
            <select className="input" value={model} onChange={(e) => pickModel(e.target.value)} style={{ maxWidth: 130 }}>
              {AI_MODELS.map((m) => <option key={m.id} value={m.id} title={m.hint}>{m.label}</option>)}
            </select>
          )}
          {state.running
            ? <button className="ghost sm" onClick={stop}>■ Dừng</button>
            : <button className="sm" onClick={() => void run()}>🤖 Phân tích</button>}
          <button className="ghost sm" onClick={handoff} title="Mở bảng Trợ lý AI, đính kèm báo cáo để hỏi thêm">↗ Hỏi tiếp trong Trợ lý</button>
        </div>
        <input className="input" value={context} onChange={(e) => setContext(e.target.value)}
          placeholder="Bối cảnh (tuỳ chọn): vd 'IP gọi vào API đăng nhập của app X lúc 2h sáng', 'server chỉ mở cho VN'…" />
        <div className="small ipi-muted">
          AI nhận: báo cáo trên + dữ liệu thô từ các nguồn{la?.lines ? ` + ${la.samples.length} dòng log mẫu (đã che token/mật khẩu)` : ''} ≈ {Math.round(data.length / 1000)}K ký tự.
          {engine !== 'assistant' && ' Gửi qua cấu hình API đã lưu — tính phí theo token.'}
          {claudeP.length + openaiP.length === 0 && ' Muốn dùng Claude API / OpenAI: thêm khoá ở menu ClaudeAI / OpenAI.'}
        </div>
        {state.error && <pre className="code ipi-err">{state.error}</pre>}
        {(text || state.running) && (
          <div className="md-preview ipi-ai-out" dangerouslySetInnerHTML={{ __html: renderMarkdown(text || '…') }} />
        )}
        {state.running && <div className="small ipi-muted"><span className="spinner" aria-hidden /> Đang phân tích…</div>}
        {!state.running && state.model && <div className="small ipi-muted">{state.model}{state.ms ? ` · ${(state.ms / 1000).toFixed(1)}s` : ''}</div>}
        {!text && !state.running && (
          <details className="ipi-details">
            <summary>Xem báo cáo sẽ gửi cho AI</summary>
            <pre className="code">{report}</pre>
          </details>
        )}
      </div>
    </section>
  );
}

// ── ⚙ Nguồn: khoá API + bật/tắt ──────────────────────────────────────────────

function ConfigBox() {
  const [cfg, setCfg] = useState<IpIntelConfigPublic | null>(null);
  const EMPTY = { abuseipdb: '', virustotal: '', greynoise: '', ipapi: '' };
  const [keys, setKeys] = useState(EMPTY);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { post<IpIntelConfigPublic>('/api/ipintel', { action: 'config.get' }).then(setCfg).catch((e) => setMsg({ ok: false, text: (e as Error).message })); }, []);

  const save = async (extra: Record<string, unknown> = {}) => {
    try {
      const r = await post<IpIntelConfigPublic>('/api/ipintel', { action: 'config.save', config: { ...keys, ...extra } });
      setCfg(r); setKeys(EMPTY);
      setMsg({ ok: true, text: 'Đã lưu (configs/ipintel.json — không lên git). Cache tra cứu đã xoá.' });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  if (!cfg) return <div className="ipi-cfg small ipi-muted">{msg?.text ?? 'Đang tải…'}</div>;

  const toggle = (id: string, on: boolean) => {
    const disabled = on ? cfg.disabled.filter((x) => x !== id) : [...cfg.disabled, id];
    void save({ disabled });
  };
  const KEY_INFO: { id: IpKeyName; label: string; url: string }[] = [
    { id: 'abuseipdb', label: 'AbuseIPDB', url: 'https://www.abuseipdb.com/account/api' },
    { id: 'virustotal', label: 'VirusTotal', url: 'https://www.virustotal.com/gui/my-apikey' },
    { id: 'ipapi', label: 'ipapi.is (nên có)', url: 'https://ipapi.is/developers.html' },
    { id: 'greynoise', label: 'GreyNoise (tuỳ chọn)', url: 'https://viz.greynoise.io/account/api-key' },
  ];

  return (
    <div className="ipi-cfg">
      <div className="ipi-cfg-sources">
        {IP_SOURCES.map((s) => (
          <label key={s.id} className="rp-flag" title={s.hint}>
            <input type="checkbox" checked={!cfg.disabled.includes(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} />
            <span>{s.label}</span>
          </label>
        ))}
      </div>
      <div className="ipi-cfg-keys">
        {KEY_INFO.map((k) => (
          <div key={k.id} className="ipi-kv">
            <span className="ipi-k">{k.label}</span>
            <input className="input mono" type="password" autoComplete="off" value={keys[k.id]}
              placeholder={cfg.keys[k.id].has ? `đã có khoá ${cfg.keys[k.id].hint} — nhập để thay` : 'dán khoá API'}
              onChange={(e) => setKeys((x) => ({ ...x, [k.id]: e.target.value }))} />
            {cfg.keys[k.id].has && <button className="ghost sm" onClick={() => void save({ clear: [k.id] })}>Xoá</button>}
            <a className="small" href={k.url} target="_blank" rel="noreferrer noopener">lấy khoá ↗</a>
          </div>
        ))}
        <div><button className="sm" onClick={() => void save()} disabled={!Object.values(keys).some(Boolean)}>💾 Lưu khoá</button></div>
      </div>
      {msg && <div className="small" style={{ color: msg.ok ? 'var(--ok)' : 'var(--err)' }}>{msg.text}</div>}
      <div className="small ipi-muted">Khoá chỉ nằm trên máy (server của app), không bao giờ gửi về trình duyệt. IP công khai được gửi tới các nguồn đang bật để tra.</div>
    </div>
  );
}
