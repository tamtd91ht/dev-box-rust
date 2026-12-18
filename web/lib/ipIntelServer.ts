// Tra cứu IP — phía server (app/api/ipintel/route.ts). Kiểu + chấm điểm ở lib/ipIntel.ts.
//
// AN TOÀN:
//   · Chỉ gọi tới DANH SÁCH HOST CỐ ĐỊNH bên dưới; IP người dùng nhập phải qua classifyIp (chuẩn hoá về
//     dạng số) trước khi ghép vào URL → không có đường SSRF / chèn path.
//   · IP không công khai (nội bộ, loopback, CGNAT…) KHÔNG gửi ra ngoài.
//   · Chỉ THỤ ĐỘNG: không kết nối / quét IP đang tra.
//   · Khoá API ở configs/ipintel.json (thư mục configs/ không lên git); không bao giờ trả về trang, mọi
//     thông báo lỗi đi qua scrub.
//   · Dữ liệu trả về từ nguồn ngoài bị cắt độ dài để trang và prompt AI không phình.

import { promises as fs } from 'fs';
import { Resolver } from 'node:dns/promises';
import { configPath } from './configDir';
import {
  classifyIp, reverseV4, IP_SOURCES,
  type AbuseIpdbData, type DnsblHit, type GreyNoiseData, type InternetDbData, type IpApiData, type IpIntelConfigInput,
  type IpIntelConfigPublic, type IpKeyName, type IpLookup, type IpSourceId, type RdapData, type RdapEntity, type RdnsData, type RipeData,
  type SourceStatus, type VirusTotalData,
} from './ipIntel';

const STORE = configPath('ipintel.json');
const TIMEOUT_MS = 9000;
const CACHE_MS = 30 * 60_000;
const TOR_TTL_MS = 60 * 60_000;
const UA = 'VHS-DevBox-IPIntel/1.0';

type KeyName = IpKeyName;
const KEY_NAMES: KeyName[] = ['abuseipdb', 'virustotal', 'greynoise', 'ipapi'];
interface Store { keys: Partial<Record<KeyName, string>>; disabled: IpSourceId[] }

async function readStore(): Promise<Store> {
  try {
    const d = JSON.parse(await fs.readFile(STORE, 'utf8')) as Partial<Store>;
    return {
      keys: typeof d.keys === 'object' && d.keys ? d.keys : {},
      disabled: Array.isArray(d.disabled) ? d.disabled.filter((x) => IP_SOURCES.some((s) => s.id === x)) : [],
    };
  } catch { return { keys: {}, disabled: [] }; }
}

const hint = (k?: string) => (!k ? '' : k.length <= 10 ? '••••' : `${k.slice(0, 4)}…${k.slice(-4)}`);

function publicOf(s: Store): IpIntelConfigPublic {
  const k = (n: KeyName) => ({ has: !!s.keys[n], hint: hint(s.keys[n]) });
  return { keys: { abuseipdb: k('abuseipdb'), virustotal: k('virustotal'), greynoise: k('greynoise'), ipapi: k('ipapi') }, disabled: s.disabled };
}

export async function configGet(): Promise<IpIntelConfigPublic> { return publicOf(await readStore()); }

export async function configSave(input: unknown): Promise<IpIntelConfigPublic> {
  const b = (input ?? {}) as IpIntelConfigInput;
  const s = await readStore();
  for (const n of KEY_NAMES) {
    const v = typeof b[n] === 'string' ? b[n]!.trim() : '';
    if (v) {
      if (!/^[\w.-]{8,200}$/.test(v)) throw new Error(`Khoá ${n} không hợp lệ.`);
      s.keys[n] = v;
    }
  }
  for (const n of Array.isArray(b.clear) ? b.clear : []) if (KEY_NAMES.includes(n)) delete s.keys[n];
  if (Array.isArray(b.disabled)) s.disabled = b.disabled.filter((x) => IP_SOURCES.some((y) => y.id === x));
  await fs.writeFile(STORE, JSON.stringify(s, null, 2), 'utf8');
  cache().clear();
  return publicOf(s);
}

// ── Tiện ích ─────────────────────────────────────────────────────────────────

const g = globalThis as typeof globalThis & {
  __ipIntelCache?: Map<string, { at: number; data: IpLookup }>;
  __ipIntelTor?: { at: number; set: Set<string> } | null;
};
const cache = () => (g.__ipIntelCache ??= new Map());

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

class SourceError extends Error { constructor(msg: string, public state: 'error' | 'empty' | 'skipped' = 'error') { super(msg); } }

function scrub(text: string, keys: string[]): string {
  let out = text;
  for (const k of keys) if (k) out = out.split(k).join('***');
  return out.slice(0, 300);
}

async function getJson(url: string, headers: Record<string, string> = {}, notFoundEmpty = false): Promise<unknown> {
  const r = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json, application/rdap+json', ...headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'follow',
  });
  if (r.status === 404 && notFoundEmpty) throw new SourceError('Không có dữ liệu về IP này', 'empty');
  if (r.status === 429) throw new SourceError('Hết hạn mức (429) — thử lại sau hoặc thêm khoá API');
  if (r.status === 401 || r.status === 403) throw new SourceError(`Bị từ chối (${r.status}) — kiểm tra khoá API`);
  if (!r.ok) throw new SourceError(`HTTP ${r.status}`);
  const text = await r.text();
  if (text.length > 3_000_000) throw new SourceError('Phản hồi quá lớn');
  try { return JSON.parse(text); } catch { throw new SourceError('Phản hồi không phải JSON'); }
}

// ── Từng nguồn ───────────────────────────────────────────────────────────────

const resolver = () => { const r = new Resolver({ timeout: 4000, tries: 1 }); return r; };

async function rdns(ip: string): Promise<RdnsData> {
  const r = resolver();
  let ptr: string[] = [];
  try { ptr = (await r.reverse(ip)).slice(0, 5); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOTFOUND' || code === 'ENODATA') throw new SourceError('Không có bản ghi PTR', 'empty');
    throw new SourceError(`DNS: ${code ?? (e as Error).message}`);
  }
  let fcrdns: boolean | null = null;
  if (ptr[0]) {
    try {
      const fwd = ip.includes(':') ? await r.resolve6(ptr[0]) : await r.resolve4(ptr[0]);
      fcrdns = fwd.some((x) => classifyIp(x)?.ip === ip);
    } catch { fcrdns = false; }
  }
  return { ptr: ptr.map((x) => x.slice(0, 253)), fcrdns };
}

function vcard(e: Record<string, unknown>): { name: string; email: string[]; phone: string[]; address: string } {
  const out = { name: '', email: [] as string[], phone: [] as string[], address: '' };
  const v = arr<unknown>(arr<unknown>(e.vcardArray)[1]);
  for (const f of v) {
    const [k, params, , val] = f as [string, Record<string, unknown>, string, unknown];
    if (k === 'fn') out.name = str(val, 200);
    if (k === 'email') out.email.push(str(val, 200));
    if (k === 'tel') out.phone.push(str(val, 60));
    if (k === 'adr') out.address = str(params?.label, 300) || arr<string>(val).filter(Boolean).join(', ').slice(0, 300);
  }
  return out;
}

async function rdap(ip: string): Promise<RdapData> {
  const d = (await getJson(`https://rdap.org/ip/${ip}`, {}, true)) as Record<string, unknown>;
  const entities: RdapEntity[] = [];
  const abuse = new Set<string>();
  const walk = (list: unknown, depth: number) => {
    for (const raw of arr<Record<string, unknown>>(list)) {
      if (entities.length >= 12) return;
      const roles = arr<string>(raw.roles).map((x) => str(x, 40));
      const vc = vcard(raw);
      entities.push({ roles, handle: str(raw.handle, 80), ...vc });
      if (roles.includes('abuse')) vc.email.forEach((m) => abuse.add(m));
      if (depth < 2) walk(raw.entities, depth + 1);
    }
  };
  walk(d.entities, 0);
  const ev = arr<Record<string, unknown>>(d.events);
  const evt = (a: string) => str(ev.find((x) => x.eventAction === a)?.eventDate, 40);
  const cidrs = arr<Record<string, unknown>>(d.cidr0_cidrs).map((c) => `${str(c.v4prefix ?? c.v6prefix, 60)}/${num(c.length)}`).slice(0, 8);
  const remarks = arr<Record<string, unknown>>(d.remarks).flatMap((r) => arr<string>(r.description)).map((x) => str(x, 300)).slice(0, 8);
  const self = arr<Record<string, unknown>>(d.links).find((l) => l.rel === 'self');
  return {
    handle: str(d.handle, 80), name: str(d.name, 120), type: str(d.type, 60), country: str(d.country, 10),
    startAddress: str(d.startAddress, 60), endAddress: str(d.endAddress, 60), cidrs,
    parentHandle: str(d.parentHandle, 80), registered: evt('registration'), lastChanged: evt('last changed'),
    abuseEmails: [...abuse].slice(0, 5), entities, remarks,
    source: str(self?.href, 200).replace(/^https?:\/\/([^/]+).*/, '$1') || 'rdap.org',
  };
}

async function ripestat(ip: string): Promise<RipeData> {
  const d = (await getJson(`https://stat.ripe.net/data/prefix-overview/data.json?resource=${encodeURIComponent(ip)}&sourceapp=vhs-devbox`)) as { data?: Record<string, unknown> };
  const x = d.data ?? {};
  const asns = arr<Record<string, unknown>>(x.asns).map((a) => ({ asn: num(a.asn), holder: str(a.holder, 200) })).slice(0, 5);
  const block = x.block as Record<string, unknown> | undefined;
  return { prefix: str(x.resource, 60), asns, announced: x.announced === true, block: str(block?.desc ?? block?.name, 200) };
}

async function ipapi(ip: string, key?: string): Promise<IpApiData> {
  const d = (await getJson(`https://api.ipapi.is/?q=${encodeURIComponent(ip)}${key ? `&key=${encodeURIComponent(key)}` : ''}`)) as Record<string, unknown>;
  if (d.error) throw new SourceError(str(d.error, 200));
  // Không khoá: bản rút gọn — company / asn là CHUỖI ("AS15169 Google LLC"), vị trí nằm phẳng, không có cờ.
  if (typeof d.company === 'string' || typeof d.asn === 'string') {
    const asn = /^AS(\d+)\s*(.*)$/.exec(str(d.asn, 200));
    return {
      detailed: false, rir: '', isBogon: d.is_bogon === true, isMobile: false, isCrawler: false, isDatacenter: false,
      isTor: false, isProxy: false, isVpn: false, isAbuser: false,
      company: { name: str(d.company, 200), domain: '', type: '', network: '', abuserScore: '' },
      asn: { asn: asn ? Number(asn[1]) : 0, org: asn?.[2] ?? '', descr: '', route: '', type: '', country: '', abuserScore: '', domain: '', created: '' },
      abuse: { name: '', email: '', phone: '' }, datacenter: '', vpnService: '',
      location: {
        country: str(d.country, 80), countryCode: '', state: str(d.region, 80), city: str(d.city, 80),
        lat: typeof d.lat === 'number' ? d.lat : null, lon: typeof d.lon === 'number' ? d.lon : null, timezone: str(d.timezone, 60), isEu: null,
      },
    };
  }
  const o = (k: string) => (d[k] && typeof d[k] === 'object' ? (d[k] as Record<string, unknown>) : {});
  const c = o('company'), a = o('asn'), ab = o('abuse'), l = o('location'), dc = o('datacenter'), vpn = o('vpn');
  return {
    detailed: true, rir: str(d.rir, 20), isBogon: d.is_bogon === true, isMobile: d.is_mobile === true,
    isCrawler: typeof d.is_crawler === 'string' ? str(d.is_crawler, 60) : d.is_crawler === true,
    isDatacenter: d.is_datacenter === true, isTor: d.is_tor === true, isProxy: d.is_proxy === true, isVpn: d.is_vpn === true,
    isAbuser: d.is_abuser === true,
    company: { name: str(c.name, 200), domain: str(c.domain, 120), type: str(c.type, 40), network: str(c.network, 80), abuserScore: str(c.abuser_score, 40) },
    asn: {
      asn: num(a.asn), org: str(a.org, 200), descr: str(a.descr, 200), route: str(a.route, 60), type: str(a.type, 40),
      country: str(a.country, 10), abuserScore: str(a.abuser_score, 40), domain: str(a.domain, 120), created: str(a.created, 40),
    },
    abuse: { name: str(ab.name, 200), email: str(ab.email, 200), phone: str(ab.phone, 60) },
    datacenter: str(dc.datacenter, 120), vpnService: str(vpn.service, 120),
    location: {
      country: str(l.country, 80), countryCode: str(l.country_code, 4), state: str(l.state, 80), city: str(l.city, 80),
      lat: typeof l.latitude === 'number' ? l.latitude : null, lon: typeof l.longitude === 'number' ? l.longitude : null,
      timezone: str(l.timezone, 60), isEu: typeof l.is_eu_member === 'boolean' ? l.is_eu_member : null,
    },
  };
}

async function internetdb(ip: string): Promise<InternetDbData> {
  const d = (await getJson(`https://internetdb.shodan.io/${ip}`, {}, true)) as Record<string, unknown>;
  return {
    ports: arr<number>(d.ports).map(num).slice(0, 100),
    hostnames: arr<string>(d.hostnames).map((x) => str(x, 200)).slice(0, 30),
    tags: arr<string>(d.tags).map((x) => str(x, 40)).slice(0, 20),
    vulns: arr<string>(d.vulns).map((x) => str(x, 30)).slice(0, 200),
    cpes: arr<string>(d.cpes).map((x) => str(x, 120)).slice(0, 30),
  };
}

async function greynoise(ip: string, key?: string): Promise<GreyNoiseData> {
  const d = (await getJson(`https://api.greynoise.io/v3/community/${ip}`, key ? { key } : {}, true)) as Record<string, unknown>;
  return {
    noise: d.noise === true, riot: d.riot === true, classification: str(d.classification, 40), name: str(d.name, 120),
    lastSeen: str(d.last_seen, 40), link: str(d.link, 200), message: str(d.message, 200),
  };
}

async function torList(): Promise<Set<string>> {
  const t = g.__ipIntelTor;
  if (t && Date.now() - t.at < TOR_TTL_MS) return t.set;
  // Thử lại một lần: torproject.org đôi khi rớt kết nối giữa chừng.
  const get = () => fetch('https://check.torproject.org/torbulkexitlist', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const r = await get().catch(async () => { await new Promise((ok) => setTimeout(ok, 800)); return get(); });
  if (!r.ok) throw new SourceError(`HTTP ${r.status}`);
  const set = new Set<string>();
  for (const line of (await r.text()).split(/\r?\n/)) {
    const c = classifyIp(line);
    if (c) set.add(c.ip);
  }
  if (!set.size) throw new SourceError('Danh sách rỗng');
  g.__ipIntelTor = { at: Date.now(), set };
  return set;
}

const DNSBLS: { list: string; zone: string; meaning: (code: string) => string }[] = [
  {
    list: 'Spamhaus ZEN', zone: 'zen.spamhaus.org',
    meaning: (c) => (c === '127.0.0.2' ? 'SBL — nguồn spam' : c === '127.0.0.3' ? 'CSS — spam snowshoe'
      : /^127\.0\.0\.[4-7]$/.test(c) ? 'XBL — máy bị nhiễm / bị chiếm (botnet, proxy mở)'
        : c === '127.0.0.9' ? 'DROP — dải bị chiếm / tội phạm' : /^127\.0\.0\.1[01]$/.test(c) ? 'PBL — IP động, không được gửi mail trực tiếp' : ''),
  },
  { list: 'SpamCop', zone: 'bl.spamcop.net', meaning: () => 'gửi spam gần đây' },
  {
    list: 'DroneBL', zone: 'dnsbl.dronebl.org',
    meaning: (c) => ({ '127.0.0.3': 'IRC drone', '127.0.0.6': 'botnet / DDoS drone', '127.0.0.7': 'DDoS drone', '127.0.0.8': 'SOCKS proxy', '127.0.0.9': 'HTTP proxy', '127.0.0.10': 'ProxyChain', '127.0.0.13': 'dò SSH/brute force', '127.0.0.14': 'proxy mở', '127.0.0.15': 'máy bị chiếm / webserver nhiễm', '127.0.0.17': 'botnet', '127.0.0.19': 'proxy dân dụng' } as Record<string, string>)[c] ?? '',
  },
];

async function dnsbl(ip: string): Promise<DnsblHit[]> {
  if (ip.includes(':')) throw new SourceError('Chỉ hỗ trợ IPv4', 'skipped');
  const r = resolver();
  const rev = reverseV4(ip);
  return Promise.all(DNSBLS.map(async (b): Promise<DnsblHit> => {
    try {
      const codes = (await r.resolve4(`${rev}.${b.zone}`)).slice(0, 5);
      // Spamhaus trả 127.255.255.x khi truy vấn qua DNS công cộng (8.8.8.8, 1.1.1.1…) / vượt hạn mức → không phải "bị liệt kê".
      if (codes.some((c) => c.startsWith('127.255.255.'))) {
        return { list: b.list, zone: b.zone, listed: null, codes, meaning: 'resolver công cộng / hạn mức bị từ chối' };
      }
      return { list: b.list, zone: b.zone, listed: true, codes, meaning: [...new Set(codes.map(b.meaning).filter(Boolean))].join('; ') };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return { list: b.list, zone: b.zone, listed: false, codes: [], meaning: '' };
      return { list: b.list, zone: b.zone, listed: null, codes: [], meaning: `lỗi DNS ${code ?? ''}`.trim() };
    }
  }));
}

const ABUSE_CATS: Record<number, string> = {
  1: 'DNS Compromise', 2: 'DNS Poisoning', 3: 'Fraud Orders', 4: 'DDoS', 5: 'FTP Brute-Force', 6: 'Ping of Death',
  7: 'Phishing', 8: 'Fraud VoIP', 9: 'Open Proxy', 10: 'Web Spam', 11: 'Email Spam', 12: 'Blog Spam', 13: 'VPN IP',
  14: 'Port Scan', 15: 'Hacking', 16: 'SQL Injection', 17: 'Spoofing', 18: 'Brute-Force', 19: 'Bad Web Bot',
  20: 'Exploited Host', 21: 'Web App Attack', 22: 'SSH', 23: 'IoT Targeted',
};

async function abuseipdb(ip: string, key: string): Promise<AbuseIpdbData> {
  const d = (await getJson(`https://api.abuseipdb.com/api/v2/check?ipAddress=${encodeURIComponent(ip)}&maxAgeInDays=90&verbose`, { Key: key })) as { data?: Record<string, unknown> };
  const x = d.data ?? {};
  const reports = arr<Record<string, unknown>>(x.reports);
  const cats = new Map<string, number>();
  for (const r of reports) for (const c of arr<number>(r.categories)) {
    const n = ABUSE_CATS[num(c)] ?? `#${c}`;
    cats.set(n, (cats.get(n) ?? 0) + 1);
  }
  return {
    score: num(x.abuseConfidenceScore), totalReports: num(x.totalReports), distinctUsers: num(x.numDistinctUsers),
    lastReportedAt: str(x.lastReportedAt, 40), usageType: str(x.usageType, 80), isp: str(x.isp, 200), domain: str(x.domain, 120),
    isTor: x.isTor === true, isWhitelisted: typeof x.isWhitelisted === 'boolean' ? x.isWhitelisted : null, countryCode: str(x.countryCode, 4),
    hostnames: arr<string>(x.hostnames).map((h) => str(h, 200)).slice(0, 10),
    categories: [...cats.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })).slice(0, 12),
    reports: reports.slice(0, 15).map((r) => ({
      at: str(r.reportedAt, 40), country: str(r.reporterCountryCode, 4), comment: str(r.comment, 300),
      categories: arr<number>(r.categories).map((c) => ABUSE_CATS[num(c)] ?? `#${c}`),
    })),
  };
}

async function virustotal(ip: string, key: string): Promise<VirusTotalData> {
  const d = (await getJson(`https://www.virustotal.com/api/v3/ip_addresses/${encodeURIComponent(ip)}`, { 'x-apikey': key }, true)) as { data?: { attributes?: Record<string, unknown> } };
  const a = d.data?.attributes ?? {};
  const st = (a.last_analysis_stats ?? {}) as Record<string, unknown>;
  const votes = (a.total_votes ?? {}) as Record<string, unknown>;
  const res = (a.last_analysis_results ?? {}) as Record<string, Record<string, unknown>>;
  const flagged = Object.entries(res)
    .filter(([, v]) => v.category === 'malicious' || v.category === 'suspicious')
    .map(([engine, v]) => ({ engine: str(engine, 60), category: str(v.category, 20), result: str(v.result, 60) }))
    .slice(0, 30);
  const ts = num(a.last_analysis_date);
  return {
    malicious: num(st.malicious), suspicious: num(st.suspicious), harmless: num(st.harmless), undetected: num(st.undetected),
    reputation: num(a.reputation), votesMalicious: num(votes.malicious), votesHarmless: num(votes.harmless),
    asOwner: str(a.as_owner, 200), asn: a.asn ? num(a.asn) : null, country: str(a.country, 4), network: str(a.network, 60),
    tags: arr<string>(a.tags).map((t) => str(t, 40)).slice(0, 20), flaggedBy: flagged,
    lastAnalysis: ts ? new Date(ts * 1000).toISOString() : '',
  };
}

// ── Tra cứu ──────────────────────────────────────────────────────────────────

export async function lookup(rawIp: unknown, force: unknown): Promise<IpLookup> {
  const cls = classifyIp(typeof rawIp === 'string' ? rawIp.slice(0, 100) : '');
  if (!cls) throw new Error('Không phải địa chỉ IPv4 / IPv6 hợp lệ.');
  const ip = cls.ip;
  const hit = cache().get(ip);
  if (hit && force !== true && Date.now() - hit.at < CACHE_MS) return { ...hit.data, fromCache: true };

  const s = await readStore();
  const keys = KEY_NAMES.map((n) => s.keys[n] ?? '');
  const out: IpLookup = { ip, cls, at: new Date().toISOString(), fromCache: false, sources: [] };

  const run = async <T>(id: IpSourceId, fn: () => Promise<T>, put: (v: T) => void, isEmpty?: (v: T) => boolean) => {
    const label = IP_SOURCES.find((x) => x.id === id)?.label ?? id;
    if (!cls.public) { out.sources.push({ id, label, state: 'skipped', note: 'IP nội bộ / đặc biệt — không gửi ra ngoài' }); return; }
    if (s.disabled.includes(id)) { out.sources.push({ id, label, state: 'skipped', note: 'Đã tắt trong ⚙ Nguồn' }); return; }
    const t0 = Date.now();
    try {
      const v = await fn();
      put(v);
      out.sources.push({ id, label, state: isEmpty?.(v) ? 'empty' : 'ok', ms: Date.now() - t0 });
    } catch (e) {
      const se = e instanceof SourceError ? e : null;
      const msg = se ? se.message : (e as Error).name === 'TimeoutError' ? `Quá ${TIMEOUT_MS / 1000}s không phản hồi` : (e as Error).message;
      out.sources.push({ id, label, state: se?.state ?? 'error', note: scrub(msg, keys), ms: Date.now() - t0 });
    }
  };
  const needKey = (id: IpSourceId, k?: string) => {
    if (k || !cls.public) return false; // IP nội bộ: để run() ghi "không gửi ra ngoài".
    out.sources.push({ id, label: IP_SOURCES.find((x) => x.id === id)!.label, state: 'skipped', note: 'Chưa có khoá API — thêm ở ⚙ Nguồn' });
    return true;
  };

  await Promise.all([
    run('rdns', () => rdns(ip), (v) => { out.rdns = v; }, (v) => !v.ptr.length),
    run('rdap', () => rdap(ip), (v) => { out.rdap = v; }),
    run('ripestat', () => ripestat(ip), (v) => { out.ripe = v; }, (v) => !v.asns.length),
    run('ipapi', () => ipapi(ip, s.keys.ipapi), (v) => { out.ipapi = v; }),
    run('internetdb', () => internetdb(ip), (v) => { out.internetdb = v; }),
    run('greynoise', () => greynoise(ip, s.keys.greynoise), (v) => { out.greynoise = v; }),
    run('tor', async () => { const set = await torList(); return { exit: set.has(ip), listSize: set.size }; }, (v) => { out.tor = v; }),
    run('dnsbl', () => dnsbl(ip), (v) => { out.dnsbl = v; }),
    needKey('abuseipdb', s.keys.abuseipdb) ? null : run('abuseipdb', () => abuseipdb(ip, s.keys.abuseipdb ?? ''), (v) => { out.abuseipdb = v; }),
    needKey('virustotal', s.keys.virustotal) ? null : run('virustotal', () => virustotal(ip, s.keys.virustotal ?? ''), (v) => { out.virustotal = v; }),
  ]);
  const order = IP_SOURCES.map((x) => x.id);
  out.sources.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  if (cls.public) {
    cache().set(ip, { at: Date.now(), data: out });
    if (cache().size > 300) cache().delete(cache().keys().next().value as string);
  }
  return out;
}
