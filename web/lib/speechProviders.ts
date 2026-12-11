// Nhà cung cấp STT / TTS — kiểu cấu hình + phần thuần (dùng chung client/server).
//
// Mỗi loại (STT, TTS) có MỘT nhà cung cấp mặc định có sẵn, không cần cấu hình:
//   · STT: Whisper chạy trên máy   · TTS: giọng đọc Google   (lib/speechServer.ts)
// cùng vài model chạy trên máy (LOCAL_STT_ENGINES / LOCAL_TTS_ENGINES ở lib/speech.ts).
// Ngoài ra người dùng tự thêm nhà cung cấp tích hợp QUA API bằng một bản cấu
// hình ĐỘNG hoàn toàn: endpoint, authentication, headers, body, response. Không
// có dòng code nào viết riêng cho hãng nào — mọi thứ là template + đường dẫn:
//
//   · ĐƯA INPUT VÀO: endpoint / headers / body viết bằng template có biến
//     {{tên}}. Biến có sẵn theo loại (PROVIDER_VARS) + biến tự đặt (`vars`, vd
//     model, voice). Body JSON được phân tích rồi mới thay biến nên giá trị tự
//     được escape đúng; {{x|number}} / {{x|bool}} để ra số / true-false; {{x|xml}} escape
//     & < > " ' cho body XML / SSML.
//   · ĐỌC OUTPUT RA: `response` nói kết quả nằm ở đâu — STT: chữ ở một đường dẫn
//     JSON (vd results[0].alternatives[0].transcript, segments[*].text), cả body,
//     hoặc URL tới file kết quả; TTS: body là file audio, hoặc base64 / URL (hay
//     tự nhận một trong hai) ở một đường dẫn JSON. Đường dẫn khai được nhiều
//     phương án ngăn bằng `|` (vd `data.url | data.link | audio`) — lấy cái đầu
//     tiên có giá trị, nên một cấu hình chịu được tên trường khác nhau.
//   · ĐỊNH DẠNG AUDIO (TTS): người dùng chọn (MP3, WAV…) hoặc để tự nhận — theo
//     đuôi file trong URL, rồi Content-Type, rồi mấy byte đầu của file. Chỉ là
//     khai báo để phát / lưu đúng, không chuyển đổi định dạng.
//   · Chỉ API đồng bộ (một lần gọi ra kết quả); kiểu job + hỏi lại chưa hỗ trợ.
//
// Thực thi (gọi HTTP) nằm ở lib/speechProviderServer.ts — phía server, nên không
// dính CORS và khoá API không nằm trong trang.

export type ProviderKind = 'stt' | 'tts';

export type ProviderAuth =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'header'; name: string; value: string }
  | { type: 'query'; name: string; value: string }
  | { type: 'basic'; username: string; password: string };

export interface KV { key: string; value: string }

export type ProviderBody =
  | { type: 'none' }
  /** Chuỗi JSON có biến {{…}}. */
  | { type: 'json'; template: string }
  /** multipart/form-data; trường có giá trị đúng bằng {{audio}} là FILE âm thanh. */
  | { type: 'form'; fields: KV[] }
  | { type: 'urlencoded'; fields: KV[] }
  /** Body là chính file âm thanh (chỉ STT). */
  | { type: 'binary' }
  /** Chuỗi thô có biến (text/plain, XML/SSML…) — tự đặt Content-Type ở Headers. */
  | { type: 'raw'; template: string };

export type ProviderResponse =
  /** STT: chữ nằm ở `path` trong JSON trả về. */
  | { type: 'json'; path: string }
  /** STT: cả body là chữ. */
  | { type: 'text' }
  /** TTS: body là file audio. `mime` để trống = tự nhận. */
  | { type: 'audio'; mime?: string }
  /** TTS: audio dạng base64 (hoặc data: URI) ở `path` trong JSON. */
  | { type: 'base64'; path: string; mime?: string }
  /**
   * `path` trong JSON là URL tải kết quả (có hãng trả link, vài giây sau mới có file).
   * TTS: URL file audio. STT: URL file chữ (.txt) hoặc JSON — khi là JSON thì
   * chữ nằm ở `textPath` trong file đó.
   */
  | { type: 'url'; path: string; mime?: string; textPath?: string }
  /** TTS: giá trị ở `path` là URL hay base64 thì tự nhận. */
  | { type: 'auto'; path: string; mime?: string };

export interface SpeechProvider {
  id: string;
  kind: ProviderKind;
  name: string;
  method: 'POST' | 'GET' | 'PUT';
  /** URL, có thể chứa biến (vd …?lang={{language}}). */
  endpoint: string;
  auth: ProviderAuth;
  headers: KV[];
  body: ProviderBody;
  response: ProviderResponse;
  /** Biến tự đặt dùng trong template: model, voice, speed… */
  vars: KV[];
  /** TTS: số ký tự tối đa mỗi lần gọi (văn bản dài hơn được cắt thành nhiều lần). */
  maxChars?: number;
  /** Hạn chờ một lần gọi (giây). */
  timeoutSec?: number;
  updatedAt?: string;
}

/** id của nhà cung cấp mặc định (có sẵn, không lưu trong file cấu hình). */
export const DEFAULT_PROVIDER = 'default';
export const DEFAULT_PROVIDER_NAME: Record<ProviderKind, string> = {
  stt: 'Mặc định — Whisper chạy trên máy',
  tts: 'Mặc định — giọng đọc Google',
};

/** Biến có sẵn cho template, theo loại. */
export const PROVIDER_VARS: Record<ProviderKind, { name: string; hint: string }[]> = {
  stt: [
    { name: 'audio', hint: 'file âm thanh WAV 16 kHz mono — chỉ dùng làm giá trị một trường của body "Form"' },
    { name: 'audio_base64', hint: 'cùng file đó, dạng base64' },
    { name: 'language', hint: 'mã ngôn ngữ đang chọn (vi, en…); rỗng khi chọn "Tự nhận diện"' },
    { name: 'filename', hint: 'audio.wav' },
    { name: 'mime', hint: 'audio/wav' },
    { name: 'seconds', hint: 'độ dài âm thanh (giây)' },
  ],
  tts: [
    { name: 'text', hint: 'đoạn chữ cần đọc của lần gọi này' },
    { name: 'language', hint: 'mã ngôn ngữ đọc (vi, en, zh-CN…)' },
  ],
};

export const PROVIDER_LIMITS = { maxProviders: 30, maxName: 60, maxTemplate: 20_000, maxRows: 40 };

// ── Template ─────────────────────────────────────────────────────────────────

const VAR_RE = /\{\{\s*([A-Za-z_][\w.-]*)\s*(?:\|\s*(number|bool|json|xml))?\s*\}\}/g;

const xmlEscape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Tên các biến một template dùng tới. */
export function templateVars(tpl: string): string[] {
  const out = new Set<string>();
  for (const m of tpl.matchAll(VAR_RE)) out.add(m[1]);
  return [...out];
}

/** Thay biến trong một chuỗi (biến lạ → chuỗi rỗng). {{x|xml}} escape ký tự đặc biệt của XML. */
export function fillString(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(VAR_RE, (_m, name: string, mod?: string) => (mod === 'xml' ? xmlEscape(vars[name] ?? '') : vars[name] ?? ''));
}

/** Một giá trị chuỗi trong JSON: nếu CẢ chuỗi là một biến có ép kiểu thì trả đúng kiểu đó. */
function fillJsonString(s: string, vars: Record<string, string>): unknown {
  const whole = /^\{\{\s*([A-Za-z_][\w.-]*)\s*\|\s*(number|bool|json)\s*\}\}$/.exec(s);
  if (!whole) return fillString(s, vars);
  const raw = vars[whole[1]] ?? '';
  if (whole[2] === 'number') { const n = Number(raw); return Number.isFinite(n) && raw.trim() !== '' ? n : null; }
  if (whole[2] === 'bool') return /^(1|true|yes|on)$/i.test(raw.trim());
  try { return JSON.parse(raw); } catch { return raw; }
}

function walk(v: unknown, vars: Record<string, string>): unknown {
  if (typeof v === 'string') return fillJsonString(v, vars);
  if (Array.isArray(v)) return v.map((x) => walk(x, vars));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [fillString(k, vars), walk(x, vars)]));
  }
  return v;
}

/**
 * Phân tích template JSON. Cho phép biến viết TRẦN, không ngoặc kép:
 * `"text": {{text}}` hiểu như `"text": "{{text}}"` (ra chuỗi, tự escape),
 * `"speed": {{speed|number}}` ra số. Ngoài chuỗi JSON, `{{` không thể là cú
 * pháp hợp lệ nên bọc ngoặc kép cho nó không làm sai template đúng nào.
 * Ném Error (thông báo cho người dùng) nếu vẫn không phải JSON hợp lệ.
 */
export function parseJsonTemplate(tpl: string): unknown {
  let out = '';
  let inStr = false;
  for (let i = 0; i < tpl.length; i++) {
    const ch = tpl[i];
    if (inStr) {
      out += ch;
      if (ch === '\\') { out += tpl[i + 1] ?? ''; i++; } else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '{' && tpl[i + 1] === '{') {
      const m = /^\{\{\s*[A-Za-z_][\w.-]*\s*(?:\|\s*(?:number|bool|json|xml)\s*)?\}\}/.exec(tpl.slice(i));
      if (m) { out += JSON.stringify(m[0]); i += m[0].length - 1; continue; }
    }
    out += ch;
  }
  try { return JSON.parse(out); } catch (e) {
    throw new Error(`Body JSON không hợp lệ: ${(e as Error).message}`);
  }
}

/**
 * Template JSON → chuỗi JSON đã thay biến. Phân tích TRƯỚC rồi mới thay nên
 * dấu nháy / xuống dòng trong giá trị (vd chữ cần đọc) không làm vỡ JSON.
 * Ném Error nếu template không phải JSON hợp lệ.
 */
export function fillJson(tpl: string, vars: Record<string, string>): string {
  return JSON.stringify(walk(parseJsonTemplate(tpl), vars));
}

// ── Đọc output theo đường dẫn ────────────────────────────────────────────────

/**
 * Lấy giá trị ở `path` trong một JSON. Cú pháp: a.b[0].c · ["khoá có dấu chấm"]
 * · [*] = mọi phần tử (kết quả được nối lại). Đường dẫn rỗng = cả object.
 * Trả undefined nếu không tới được.
 */
export function readPath(data: unknown, path: string): unknown {
  const tokens: (string | number | '*')[] = [];
  const re = /\[(\*|\d+|"[^"]*"|'[^']*')\]|([^.[\]]+)/g;
  for (const m of path.trim().matchAll(re)) {
    if (m[2] !== undefined) tokens.push(m[2]);
    else if (m[1] === '*') tokens.push('*');
    else if (/^\d+$/.test(m[1])) tokens.push(Number(m[1]));
    else tokens.push(m[1].slice(1, -1));
  }
  const step = (cur: unknown, i: number): unknown => {
    if (i >= tokens.length) return cur;
    const t = tokens[i];
    if (cur === null || cur === undefined) return undefined;
    if (t === '*') {
      if (!Array.isArray(cur)) return undefined;
      return cur.map((x) => step(x, i + 1)).filter((x) => x !== undefined);
    }
    if (typeof t === 'number') return Array.isArray(cur) ? step(cur[t], i + 1) : undefined;
    return typeof cur === 'object' ? step((cur as Record<string, unknown>)[t], i + 1) : undefined;
  };
  return step(data, 0);
}

/** Kết quả readPath → chữ (mảng thì nối bằng dấu cách). undefined nếu không có gì. */
export function pathToText(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    const parts = v.flat(Infinity).map((x) => pathToText(x)).filter((x): x is string => !!x);
    return parts.length ? parts.join(' ') : undefined;
  }
  return undefined;
}

/**
 * Tách khai báo nhiều đường dẫn: `data.url | data.link | audio`. Dấu `|` nằm
 * trong ["…"] / ['…'] không tính là dấu ngăn.
 */
export function splitPaths(spec: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (const ch of spec) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '|') { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/**
 * Thử lần lượt từng đường dẫn, trả giá trị (dạng chữ) đầu tiên không rỗng +
 * đường dẫn khớp. Không có cái nào khác rỗng nhưng có trường tồn tại mà rỗng
 * (vd STT trả "" khi im lặng) thì trả cái rỗng đó; không tới được đâu = undefined.
 */
export function readFirst(data: unknown, spec: string): { value: string; path: string } | undefined {
  let empty: { value: string; path: string } | undefined;
  for (const path of splitPaths(spec)) {
    const v = pathToText(readPath(data, path));
    if (v === undefined) continue;
    if (v.trim() !== '') return { value: v, path };
    empty ??= { value: v, path };
  }
  return empty;
}

// ── Định dạng audio ──────────────────────────────────────────────────────────

/** Định dạng người dùng chọn được cho audio TTS. */
export const AUDIO_FORMATS: { mime: string; ext: string; label: string }[] = [
  { mime: 'audio/mpeg', ext: 'mp3', label: 'MP3' },
  { mime: 'audio/wav', ext: 'wav', label: 'WAV' },
  { mime: 'audio/ogg', ext: 'ogg', label: 'OGG / Opus' },
  { mime: 'audio/mp4', ext: 'm4a', label: 'M4A (mp4)' },
  { mime: 'audio/aac', ext: 'aac', label: 'AAC' },
  { mime: 'audio/flac', ext: 'flac', label: 'FLAC' },
  { mime: 'audio/webm', ext: 'webm', label: 'WebM' },
  // Không phải file: PCM 16-bit mono thô — server bọc thành WAV (lib/speechProviderServer.ts pcmRate).
  { mime: 'audio/l16;rate=24000', ext: 'wav', label: 'PCM 16-bit thô 24 kHz (đổi sang WAV)' },
];

const EXT_MIME: Record<string, string> = {
  mp3: 'audio/mpeg', mpga: 'audio/mpeg', wav: 'audio/wav', wave: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', webm: 'audio/webm',
};

/** Đuôi file trong một URL / tên file → mime audio; undefined nếu không nhận ra. */
export function mimeFromExt(urlOrName: string): string | undefined {
  let p: string;
  try { p = new URL(urlOrName).pathname; } catch { p = urlOrName.split(/[?#]/)[0]; }
  const m = /\.([a-z0-9]{2,5})$/i.exec(p);
  return m ? EXT_MIME[m[1].toLowerCase()] : undefined;
}

/** Mime → đuôi file để lưu. */
export function extOfMime(mime: string): string {
  const m = mime.split(';')[0].trim().toLowerCase();
  const hit = AUDIO_FORMATS.find((f) => f.mime === m);
  if (hit) return hit.ext;
  if (/wav/.test(m)) return 'wav';
  if (/ogg|opus/.test(m)) return 'ogg';
  if (/mp4|m4a/.test(m)) return 'm4a';
  if (/aac/.test(m)) return 'aac';
  if (/flac/.test(m)) return 'flac';
  if (/webm/.test(m)) return 'webm';
  return 'mp3';
}

/** Nhận dạng định dạng audio qua mấy byte đầu; undefined nếu không chắc. */
export function sniffAudio(b: Uint8Array): string | undefined {
  const at = (i: number, s: string) => [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
  if (b.length < 12) return undefined;
  if (at(0, 'RIFF') && at(8, 'WAVE')) return 'audio/wav';
  if (at(0, 'OggS')) return 'audio/ogg';
  if (at(0, 'fLaC')) return 'audio/flac';
  if (at(4, 'ftyp')) return 'audio/mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  if (at(0, 'ID3')) return 'audio/mpeg';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac'; // ADTS
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return 'audio/mpeg';
  return undefined;
}

// ── Kiểm cấu hình + mẫu điền sẵn ─────────────────────────────────────────────

const cleanKV = (rows: unknown): KV[] => (Array.isArray(rows) ? rows : [])
  .slice(0, PROVIDER_LIMITS.maxRows)
  .map((r) => ({ key: String((r as KV)?.key ?? '').trim(), value: String((r as KV)?.value ?? '') }))
  .filter((r) => r.key);

const str = (v: unknown, max = PROVIDER_LIMITS.maxTemplate) => String(v ?? '').slice(0, max);

/**
 * Endpoint gõ thiếu scheme (vd `10.0.0.5:8080/tts`, `localhost:9000/v1`) → thêm
 * `http://` — địa chỉ IP:port nội bộ thường không có TLS.
 */
export function withScheme(endpoint: string): string {
  const e = endpoint.trim();
  if (!e || /^[a-z][a-z0-9+.-]*:\/\//i.test(e)) return e;
  return `http://${e}`;
}

/** Chuẩn hoá + kiểm một bản cấu hình từ client. Ném Error (thông báo cho người dùng). */
export function normalizeProvider(input: unknown): SpeechProvider {
  const p = (input ?? {}) as Partial<SpeechProvider>;
  const kind: ProviderKind = p.kind === 'tts' ? 'tts' : 'stt';
  const name = str(p.name, PROVIDER_LIMITS.maxName).replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('Thiếu tên nhà cung cấp.');
  const endpoint = withScheme(str(p.endpoint, 2000));
  if (!/^https?:\/\/\S+$/i.test(endpoint)) throw new Error('Endpoint phải là URL http:// hoặc https://… (vd http://10.0.0.5:8080/tts; có thể chứa biến {{…}}).');
  const method = p.method === 'GET' || p.method === 'PUT' ? p.method : 'POST';

  const a = (p.auth ?? { type: 'none' }) as ProviderAuth;
  let auth: ProviderAuth = { type: 'none' };
  if (a.type === 'bearer') auth = { type: 'bearer', token: str(a.token, 4000).trim() };
  else if (a.type === 'header') auth = { type: 'header', name: str(a.name, 200).trim(), value: str(a.value, 4000) };
  else if (a.type === 'query') auth = { type: 'query', name: str(a.name, 200).trim(), value: str(a.value, 4000) };
  else if (a.type === 'basic') auth = { type: 'basic', username: str(a.username, 400), password: str(a.password, 4000) };
  if ((auth.type === 'header' || auth.type === 'query') && !auth.name) throw new Error('Authentication: thiếu tên header / tham số.');

  const b = (p.body ?? { type: 'none' }) as ProviderBody;
  let body: ProviderBody = { type: 'none' };
  if (b.type === 'json') {
    body = { type: 'json', template: str(b.template) };
    parseJsonTemplate(body.template);
  } else if (b.type === 'form') body = { type: 'form', fields: cleanKV(b.fields) };
  else if (b.type === 'urlencoded') body = { type: 'urlencoded', fields: cleanKV(b.fields) };
  else if (b.type === 'raw') body = { type: 'raw', template: str(b.template) };
  else if (b.type === 'binary') {
    if (kind !== 'stt') throw new Error('Body "File âm thanh" chỉ dùng cho STT.');
    body = { type: 'binary' };
  }
  if (method === 'GET' && body.type !== 'none') throw new Error('Method GET không gửi body — chọn POST hoặc đặt Body là "Không có".');

  const r = (p.response ?? {}) as ProviderResponse;
  const pathOf = (v: unknown) => splitPaths(str(v, 600)).join(' | ');
  const mime = str((r as { mime?: string }).mime, 80).trim().toLowerCase() || undefined;
  let response: ProviderResponse;
  if (kind === 'stt') {
    if (r.type === 'text') response = { type: 'text' };
    else if (r.type === 'url') {
      const path = pathOf(r.path);
      if (!path) throw new Error('Response: thiếu đường dẫn tới URL file kết quả (vd data.url).');
      const textPath = pathOf(r.textPath);
      response = { type: 'url', path, ...(textPath ? { textPath } : {}) };
    } else {
      response = { type: 'json', path: pathOf((r as { path?: string }).path) };
      if (!response.path) throw new Error('Response: thiếu đường dẫn tới chữ nhận dạng (vd text).');
    }
  } else if (r.type === 'base64' || r.type === 'url' || r.type === 'auto') {
    const path = pathOf(r.path);
    if (!path) {
      const what = r.type === 'url' ? 'URL audio' : r.type === 'base64' ? 'audio base64' : 'URL / base64 audio';
      throw new Error(`Response: thiếu đường dẫn tới ${what} (vd data.url).`);
    }
    response = { type: r.type, path, mime };
  } else response = { type: 'audio', mime };

  const maxChars = Math.min(20_000, Math.max(100, Math.round(Number(p.maxChars) || 2000)));
  const timeoutSec = Math.min(600, Math.max(5, Math.round(Number(p.timeoutSec) || (kind === 'stt' ? 180 : 60))));
  return {
    id: str(p.id, 80), kind, name, method, endpoint, auth, headers: cleanKV(p.headers), body, response,
    vars: cleanKV(p.vars), ...(kind === 'tts' ? { maxChars } : {}), timeoutSec,
  };
}

/** Bản cấu hình trống để bắt đầu. */
export function blankProvider(kind: ProviderKind): SpeechProvider {
  return {
    id: '', kind, name: '', method: 'POST', endpoint: '', auth: { type: 'bearer', token: '' }, headers: [],
    body: kind === 'stt' ? { type: 'form', fields: [{ key: 'file', value: '{{audio}}' }] } : { type: 'json', template: '{\n  "text": "{{text}}"\n}' },
    response: kind === 'stt' ? { type: 'json', path: 'text' } : { type: 'audio' },
    vars: [], ...(kind === 'tts' ? { maxChars: 2000 } : {}), timeoutSec: kind === 'stt' ? 180 : 60,
  };
}

/** Mẫu điền sẵn cho các API theo chuẩn OpenAI (OpenAI, Groq, máy chủ tự dựng tương thích…). */
export const PROVIDER_PRESETS: { id: string; label: string; make: () => SpeechProvider }[] = [
  {
    id: 'openai-stt',
    label: 'STT kiểu OpenAI (/v1/audio/transcriptions)',
    make: () => ({
      ...blankProvider('stt'),
      name: 'OpenAI-compatible STT',
      endpoint: 'https://api.openai.com/v1/audio/transcriptions',
      body: { type: 'form', fields: [
        { key: 'file', value: '{{audio}}' },
        { key: 'model', value: '{{model}}' },
        { key: 'language', value: '{{language}}' },
        { key: 'response_format', value: 'json' },
      ] },
      response: { type: 'json', path: 'text' },
      vars: [{ key: 'model', value: 'whisper-1' }],
    }),
  },
  // ── Mẫu STT (2026-12). Âm thanh gửi đi là WAV 16 kHz mono, NGUYÊN file một lần (không cắt) — để ý giới hạn độ dài
  //    của từng hãng ghi ở nhãn. Hãng bắt buộc mã ngôn ngữ thì dùng biến `lang` riêng ({{language}} rỗng khi
  //    "Tự nhận diện"). Khoá API người dùng tự dán.
  {
    id: 'groq-stt',
    label: 'Groq — Whisper large-v3 turbo (rất nhanh, có gói miễn phí, ≤ 25 MB ≈ 13 phút)',
    make: () => ({
      ...blankProvider('stt'),
      name: 'Groq Whisper',
      // Khoá lấy ở console.groq.com/keys.
      endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
      body: { type: 'form', fields: [
        { key: 'file', value: '{{audio}}' },
        { key: 'model', value: '{{model}}' },
        { key: 'language', value: '{{language}}' },
        { key: 'response_format', value: 'json' },
        { key: 'temperature', value: '0' },
      ] },
      response: { type: 'json', path: 'text' },
      vars: [{ key: 'model', value: 'whisper-large-v3-turbo' }], // hoặc whisper-large-v3 (chính xác hơn, chậm hơn)
    }),
  },
  {
    id: 'gemini-stt',
    label: 'Google Gemini — chép lời bằng model đa phương thức (khoá AI Studio, ≤ ~10 phút / lần)',
    make: () => ({
      ...blankProvider('stt'),
      name: 'Gemini STT',
      // Khoá ở aistudio.google.com/apikey. Audio gửi kèm trong request (giới hạn 20 MB → WAV 16 kHz ~10 phút).
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{{model}}:generateContent',
      auth: { type: 'header', name: 'x-goog-api-key', value: '' },
      body: { type: 'json', template: JSON.stringify({
        contents: [{ parts: [
          { text: '{{prompt}}' },
          { inline_data: { mime_type: 'audio/wav', data: '{{audio_base64}}' } },
        ] }],
        generationConfig: { temperature: 0 },
      }, null, 2) },
      response: { type: 'json', path: 'candidates[0].content.parts[*].text' },
      vars: [
        { key: 'model', value: 'gemini-2.5-flash' },
        { key: 'prompt', value: 'Chép lại nguyên văn lời nói trong đoạn âm thanh, đúng ngôn ngữ gốc, có dấu câu. Chỉ trả về phần chữ, không thêm lời bình.' },
      ],
      timeoutSec: 300,
    }),
  },
  {
    id: 'google-cloud-stt',
    label: 'Google Cloud Speech-to-Text v1 — vi-VN (đồng bộ: ≤ 1 phút / lần)',
    make: () => ({
      ...blankProvider('stt'),
      name: 'Google Cloud STT',
      endpoint: 'https://speech.googleapis.com/v1/speech:recognize',
      auth: { type: 'query', name: 'key', value: '' },
      body: { type: 'json', template: JSON.stringify({
        config: { encoding: 'LINEAR16', sampleRateHertz: 16000, languageCode: '{{lang}}', enableAutomaticPunctuation: true, model: '{{model}}' },
        audio: { content: '{{audio_base64}}' },
      }, null, 2) },
      // Mỗi đoạn nhận dạng một phần tử results[] — nối lại.
      response: { type: 'json', path: 'results[*].alternatives[0].transcript' },
      vars: [{ key: 'lang', value: 'vi-VN' }, { key: 'model', value: 'default' }], // model: default / latest_long / latest_short
    }),
  },
  {
    id: 'azure-stt',
    label: 'Azure Speech — REST âm thanh ngắn, vi-VN (≤ 60 giây / lần)',
    make: () => ({
      ...blankProvider('stt'),
      name: 'Azure Speech STT',
      endpoint: 'https://{{region}}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language={{lang}}&format=simple',
      auth: { type: 'header', name: 'Ocp-Apim-Subscription-Key', value: '' },
      headers: [{ key: 'Content-Type', value: 'audio/wav; codecs=audio/pcm; samplerate=16000' }],
      body: { type: 'binary' },
      response: { type: 'json', path: 'DisplayText' },
      vars: [{ key: 'region', value: 'southeastasia' }, { key: 'lang', value: 'vi-VN' }],
    }),
  },
  {
    id: 'fpt-stt',
    label: 'FPT.AI Speech-to-Text — tiếng Việt',
    make: () => ({
      ...blankProvider('stt'),
      name: 'FPT.AI STT',
      // Khoá ở console.fpt.ai. Body là chính file âm thanh.
      endpoint: 'https://api.fpt.ai/hmi/asr/general',
      auth: { type: 'header', name: 'api-key', value: '' },
      body: { type: 'binary' },
      response: { type: 'json', path: 'hypotheses[0].utterance' },
    }),
  },
  {
    id: 'deepgram-stt',
    label: 'Deepgram Nova-2 — có tiếng Việt, nhanh (có tín dụng dùng thử)',
    make: () => ({
      ...blankProvider('stt'),
      name: 'Deepgram STT',
      endpoint: 'https://api.deepgram.com/v1/listen?model={{model}}&language={{lang}}&smart_format=true&punctuate=true',
      // Deepgram dùng "Token <khoá>" chứ không phải Bearer.
      auth: { type: 'header', name: 'Authorization', value: 'Token ' },
      body: { type: 'binary' },
      response: { type: 'json', path: 'results.channels[0].alternatives[0].transcript' },
      vars: [{ key: 'model', value: 'nova-2' }, { key: 'lang', value: 'vi' }],
    }),
  },
  {
    id: 'elevenlabs-stt',
    label: 'ElevenLabs Scribe — 99 ngôn ngữ gồm tiếng Việt',
    make: () => ({
      ...blankProvider('stt'),
      name: 'ElevenLabs Scribe',
      endpoint: 'https://api.elevenlabs.io/v1/speech-to-text',
      auth: { type: 'header', name: 'xi-api-key', value: '' },
      body: { type: 'form', fields: [
        { key: 'file', value: '{{audio}}' },
        { key: 'model_id', value: '{{model}}' },
        { key: 'language_code', value: '{{language}}' },
        { key: 'tag_audio_events', value: 'false' },
      ] },
      response: { type: 'json', path: 'text' },
      vars: [{ key: 'model', value: 'scribe_v1' }],
    }),
  },
  // ── Máy chủ STT mã nguồn mở TỰ DỰNG (app không chạy chúng — người dùng tự dựng rồi chọn mẫu).
  {
    id: 'speaches-stt',
    label: 'speaches (faster-whisper-server) tự dựng — Whisper chạy GPU/CPU, kiểu OpenAI',
    make: () => ({
      ...blankProvider('stt'),
      name: 'speaches (faster-whisper)',
      // github.com/speaches-ai/speaches:
      //   docker run -d -p 8000:8000 ghcr.io/speaches-ai/speaches:latest-cpu   (GPU: latest-cuda)
      // Tải model một lần: curl -X POST http://localhost:8000/v1/models/Systran/faster-whisper-large-v3
      endpoint: 'http://localhost:8000/v1/audio/transcriptions',
      auth: { type: 'none' },
      body: { type: 'form', fields: [
        { key: 'file', value: '{{audio}}' },
        { key: 'model', value: '{{model}}' },
        { key: 'language', value: '{{language}}' },
        { key: 'response_format', value: 'json' },
      ] },
      response: { type: 'json', path: 'text' },
      vars: [{ key: 'model', value: 'Systran/faster-whisper-large-v3' }],
      timeoutSec: 600,
    }),
  },
  {
    id: 'whisper-cpp-stt',
    label: 'whisper.cpp server tự dựng — Whisper C++ (nhẹ, chạy tốt trên CPU)',
    make: () => ({
      ...blankProvider('stt'),
      name: 'whisper.cpp',
      // github.com/ggml-org/whisper.cpp: whisper-server -m models/ggml-large-v3-turbo.bin --host 0.0.0.0 --port 8080
      endpoint: 'http://localhost:8080/inference',
      auth: { type: 'none' },
      body: { type: 'form', fields: [
        { key: 'file', value: '{{audio}}' },
        { key: 'language', value: '{{language}}' },
        { key: 'temperature', value: '0' },
        { key: 'response_format', value: 'json' },
      ] },
      response: { type: 'json', path: 'text' },
      timeoutSec: 600,
    }),
  },
  {
    id: 'openai-tts',
    label: 'TTS kiểu OpenAI (/v1/audio/speech)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'OpenAI-compatible TTS',
      endpoint: 'https://api.openai.com/v1/audio/speech',
      body: { type: 'json', template: '{\n  "model": "{{model}}",\n  "input": "{{text}}",\n  "voice": "{{voice}}",\n  "response_format": "mp3"\n}' },
      response: { type: 'audio', mime: 'audio/mpeg' },
      vars: [{ key: 'model', value: 'tts-1' }, { key: 'voice', value: 'alloy' }],
      maxChars: 4000,
    }),
  },
  {
    id: 'json-link-tts',
    label: 'TTS trả JSON chứa link / base64 audio (vd OMI AI)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'OMI AI TTS',
      endpoint: 'https://your-tts-host/text-to-speech/v1',
      auth: { type: 'header', name: 'apikey', value: '' },
      body: { type: 'json', template: JSON.stringify({
        config: { speed: '{{speed|number}}', speech_emotion: '{{emotion}}' },
        model_id: '{{model}}',
        text: '{{text}}',
        voice_id: '{{voice}}',
      }, null, 2) },
      response: { type: 'auto', path: 'data.url | data.link | url' },
      vars: [
        { key: 'model', value: 'tts-standard' },
        { key: 'voice', value: 'northern_female_ngocanh' },
        { key: 'speed', value: '1.0' },
        { key: 'emotion', value: 'neutral' },
      ],
    }),
  },
  // ── Mẫu TTS có giọng TIẾNG VIỆT tốt (2026-12). Chỉ điền sẵn cấu hình — khoá API người dùng tự dán. ─────────────────
  {
    id: 'fpt-tts',
    label: 'FPT.AI TTS v5 — giọng Việt (Bắc / Nam), trả link audio',
    make: () => ({
      ...blankProvider('tts'),
      name: 'FPT.AI TTS',
      endpoint: 'https://api.fpt.ai/hmi/tts/v5',
      // Khoá lấy ở console.fpt.ai. Body là chữ thuần; giọng + tốc độ đi qua header.
      auth: { type: 'header', name: 'api_key', value: '' },
      headers: [{ key: 'voice', value: '{{voice}}' }, { key: 'speed', value: '{{speed}}' }],
      body: { type: 'raw', template: '{{text}}' },
      // Trả { async: "<link mp3>" } — file có sau vài giây (tự thử lại khi tải).
      response: { type: 'url', path: 'async', mime: 'audio/mpeg' },
      vars: [
        { key: 'voice', value: 'banmai' }, // banmai / thuminh / leminh / myan (Bắc) · lannhi / linhsan (Nam)…
        { key: 'speed', value: '0' }, // -3 … 3
      ],
      maxChars: 4500,
    }),
  },
  {
    id: 'google-cloud-tts',
    label: 'Google Cloud Text-to-Speech — vi-VN Neural2 / Chirp 3 HD',
    make: () => ({
      ...blankProvider('tts'),
      name: 'Google Cloud TTS',
      endpoint: 'https://texttospeech.googleapis.com/v1/text:synthesize',
      auth: { type: 'query', name: 'key', value: '' },
      body: { type: 'json', template: JSON.stringify({
        input: { text: '{{text}}' },
        voice: { languageCode: 'vi-VN', name: '{{voice}}' },
        audioConfig: { audioEncoding: 'MP3', speakingRate: '{{speed|number}}' },
      }, null, 2) },
      response: { type: 'base64', path: 'audioContent', mime: 'audio/mpeg' },
      vars: [
        { key: 'voice', value: 'vi-VN-Neural2-A' }, // Neural2-A nữ · Neural2-D nam · vi-VN-Chirp3-HD-… tự nhiên hơn
        { key: 'speed', value: '1.0' },
      ],
      // Giới hạn 5000 BYTE / lượt — chữ Việt có dấu ~1,5 byte / ký tự.
      maxChars: 2500,
    }),
  },
  {
    id: 'azure-tts',
    label: 'Azure Speech — vi-VN HoaiMy / NamMinh (Neural)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'Azure Speech TTS',
      endpoint: 'https://{{region}}.tts.speech.microsoft.com/cognitiveservices/v1',
      auth: { type: 'header', name: 'Ocp-Apim-Subscription-Key', value: '' },
      headers: [
        { key: 'Content-Type', value: 'application/ssml+xml' },
        { key: 'X-Microsoft-OutputFormat', value: 'audio-24khz-48kbitrate-mono-mp3' },
        { key: 'User-Agent', value: 'vhs-devbox' },
      ],
      // {{text|xml}}: chữ có & < > không làm vỡ SSML.
      body: { type: 'raw', template: '<speak version="1.0" xml:lang="vi-VN"><voice name="{{voice}}"><prosody rate="{{rate}}">{{text|xml}}</prosody></voice></speak>' },
      response: { type: 'audio', mime: 'audio/mpeg' },
      vars: [
        { key: 'region', value: 'southeastasia' }, // vùng của tài nguyên Speech trên Azure
        { key: 'voice', value: 'vi-VN-HoaiMyNeural' }, // hoặc vi-VN-NamMinhNeural
        { key: 'rate', value: '+0%' },
      ],
      maxChars: 3000,
    }),
  },
  {
    id: 'elevenlabs-tts',
    label: 'ElevenLabs — đa ngôn ngữ gồm tiếng Việt (Flash v2.5)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'ElevenLabs TTS',
      endpoint: 'https://api.elevenlabs.io/v1/text-to-speech/{{voice}}?output_format=mp3_44100_128',
      auth: { type: 'header', name: 'xi-api-key', value: '' },
      body: { type: 'json', template: '{\n  "text": "{{text}}",\n  "model_id": "{{model}}",\n  "language_code": "{{language}}"\n}' },
      response: { type: 'audio', mime: 'audio/mpeg' },
      vars: [
        { key: 'voice', value: '' }, // voice_id — chép từ Voice Library / My Voices
        { key: 'model', value: 'eleven_flash_v2_5' },
      ],
      maxChars: 3000,
    }),
  },
  {
    id: 'vieneu-tts',
    label: 'VieNeu-TTS tự dựng (mã nguồn mở, Docker — kiểu OpenAI)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'VieNeu-TTS',
      // `docker compose -f docker/docker-compose.yml --profile api-cpu up` (hoặc api-gpu) trong repo pnnbao97/VieNeu-TTS.
      // Bản v4 trả phí: endpoint https://api.vieneu.io/api/v1/audio/speech + khoá ở Bearer.
      endpoint: 'http://localhost:8000/v1/audio/speech',
      auth: { type: 'none' },
      body: { type: 'json', template: '{\n  "model": "{{model}}",\n  "input": "{{text}}",\n  "voice": "{{voice}}",\n  "response_format": "wav"\n}' },
      response: { type: 'audio', mime: 'audio/wav' },
      vars: [{ key: 'model', value: 'vieneu-v3-turbo' }, { key: 'voice', value: 'Mai Anh' }],
      maxChars: 1000,
      timeoutSec: 180,
    }),
  },
  {
    id: 'gemini-tts',
    label: 'Google Gemini TTS — đa ngôn ngữ gồm tiếng Việt (khoá AI Studio, có gói miễn phí)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'Gemini TTS',
      // Khoá lấy ở aistudio.google.com/apikey. Giọng: Kore, Puck, Charon, Aoede, Leda, Zephyr… (30 giọng, tự nói theo
      // ngôn ngữ của chữ). Có thể ra lệnh phong cách ngay trong chữ: "Đọc chậm rãi, ấm áp: …".
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{{model}}:generateContent',
      auth: { type: 'header', name: 'x-goog-api-key', value: '' },
      body: { type: 'json', template: JSON.stringify({
        contents: [{ parts: [{ text: '{{text}}' }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: '{{voice}}' } } },
        },
      }, null, 2) },
      // Trả PCM 16-bit 24 kHz thô (inlineData.mimeType = audio/L16;codec=pcm;rate=24000) → server bọc thành WAV.
      response: { type: 'base64', path: 'candidates[0].content.parts[0].inlineData.data', mime: 'audio/l16;rate=24000' },
      vars: [
        { key: 'model', value: 'gemini-2.5-flash-preview-tts' }, // hoặc gemini-2.5-pro-preview-tts
        { key: 'voice', value: 'Kore' },
      ],
      maxChars: 2000,
      timeoutSec: 120,
    }),
  },
  // ── Máy chủ TTS mã nguồn mở TỰ DỰNG, đều nói chuẩn OpenAI /v1/audio/speech. App không chạy chúng — người dùng tự
  //    `docker run` rồi chọn mẫu. Endpoint là cổng mặc định của từng dự án.
  {
    id: 'openai-edge-tts',
    label: 'openai-edge-tts tự dựng — giọng Microsoft Edge (vi-VN HoaiMy / NamMinh)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'Edge TTS (openai-edge-tts)',
      // github.com/travisvn/openai-edge-tts:
      //   docker run -d -p 5050:5050 -e API_KEY=devbox travisvn/openai-edge-tts:latest
      // `voice` nhận thẳng tên giọng Edge (xem `edge-tts --list-voices`), hoặc alloy / echo… (tự đổi sang giọng Edge).
      endpoint: 'http://localhost:5050/v1/audio/speech',
      auth: { type: 'bearer', token: 'devbox' },
      body: { type: 'json', template: '{\n  "model": "tts-1",\n  "input": "{{text}}",\n  "voice": "{{voice}}",\n  "response_format": "mp3",\n  "speed": {{speed|number}}\n}' },
      response: { type: 'audio', mime: 'audio/mpeg' },
      vars: [
        { key: 'voice', value: 'vi-VN-HoaiMyNeural' }, // hoặc vi-VN-NamMinhNeural · en-US-AvaMultilingualNeural…
        { key: 'speed', value: '1.0' }, // 0.25 … 4.0
      ],
      maxChars: 3000,
    }),
  },
  {
    id: 'kokoro-fastapi',
    label: 'Kokoro-FastAPI tự dựng — Kokoro 82M (Anh / Nhật / Trung…, CHƯA có tiếng Việt)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'Kokoro TTS',
      // github.com/remsky/Kokoro-FastAPI:
      //   docker run -d -p 8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu:latest   (GPU: kokoro-fastapi-gpu)
      // Danh sách giọng: GET http://localhost:8880/v1/audio/voices. Ghép giọng: "af_bella+af_sky".
      endpoint: 'http://localhost:8880/v1/audio/speech',
      auth: { type: 'none' },
      body: { type: 'json', template: '{\n  "model": "kokoro",\n  "input": "{{text}}",\n  "voice": "{{voice}}",\n  "response_format": "mp3",\n  "speed": {{speed|number}}\n}' },
      response: { type: 'audio', mime: 'audio/mpeg' },
      vars: [
        { key: 'voice', value: 'af_heart' }, // a* Anh-Mỹ · b* Anh-Anh · j* Nhật · z* Trung · f* Pháp…
        { key: 'speed', value: '1.0' },
      ],
      maxChars: 2000,
      timeoutSec: 120,
    }),
  },
  {
    id: 'openedai-speech',
    label: 'openedai-speech tự dựng — Piper (tts-1) / Coqui XTTS v2 (tts-1-hd)',
    make: () => ({
      ...blankProvider('tts'),
      name: 'openedai-speech',
      // github.com/matatonic/openedai-speech: `docker compose up` (bản chỉ Piper: docker-compose.min.yml).
      // `voice` là tên trong config/voice_to_speaker.yaml — thêm giọng Piper tiếng Việt (vi_VN-vais1000-medium) ở đó.
      endpoint: 'http://localhost:8000/v1/audio/speech',
      auth: { type: 'none' },
      body: { type: 'json', template: '{\n  "model": "{{model}}",\n  "input": "{{text}}",\n  "voice": "{{voice}}",\n  "response_format": "mp3",\n  "speed": {{speed|number}}\n}' },
      response: { type: 'audio', mime: 'audio/mpeg' },
      vars: [
        { key: 'model', value: 'tts-1' }, // tts-1 = Piper (nhanh, CPU) · tts-1-hd = XTTS v2 (cần GPU, không có tiếng Việt)
        { key: 'voice', value: 'alloy' },
        { key: 'speed', value: '1.0' },
      ],
      maxChars: 2000,
      timeoutSec: 180,
    }),
  },
];
