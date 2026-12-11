// Kiểm TTS: model đọc chạy trên máy (LOCAL_TTS_ENGINES ↔ scripts/tts-worker.cjs), lựa chọn nhà cung cấp đọc
// (ttsChoice), bộ lọc {{x|xml}}, các mẫu nhà cung cấp TTS / STT và PCM thô → WAV (Gemini).
// Chạy: npm run check:speech-tts            (không mạng, không model)
//       npm run check:speech-tts -- --run   (tải model thật ~67 MB vào data/models/ nếu chưa có, đọc thử một câu)

import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LOCAL_TTS_ENGINES, localTtsOf } from '../lib/speech';
import { DEFAULT_PROVIDER, PROVIDER_PRESETS, fillJson, fillString, normalizeProvider } from '../lib/speechProviders';
import { ttsChoice } from '../lib/useSpeechProviders';
import { callStt, callTts, pcmRate } from '../lib/speechProviderServer';

let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${extra}`}`);
  if (!cond) fail++;
};

// ── Engine trên máy khai khớp worker ──
const worker = readFileSync(path.join(__dirname, 'tts-worker.cjs'), 'utf8');
for (const e of LOCAL_TTS_ENGINES) {
  ok(`${e.id}: worker có case '${e.id}'`, worker.includes(`case '${e.id}':`));
  ok(`${e.id}: id nhà cung cấp dạng local:…`, e.provider === `local:${e.id}` && localTtsOf(e.provider) === e);
  for (const f of e.files) {
    const name = typeof f === 'string' ? f : f.name;
    // Worker ghép đường dẫn bằng path.join từng đoạn — chỉ cần tên file cuối xuất hiện.
    ok(`${e.id}: worker dùng file ${name}`, worker.includes(`'${path.posix.basename(name)}'`));
  }
}
ok('localTtsOf(Google / lạ) = null', localTtsOf(DEFAULT_PROVIDER) === null && localTtsOf('xyz') === null && localTtsOf(null) === null);

// ── ttsChoice: Google / model trên máy / API ──
const api = normalizeProvider({ ...PROVIDER_PRESETS.find((p) => p.id === 'openai-tts')!.make(), id: 'p1' });
const st = (sel: string) => ({ list: [api], selected: { stt: DEFAULT_PROVIDER, tts: sel }, error: null });
const g = ttsChoice(st(DEFAULT_PROVIDER));
ok('Google: via rỗng, chữ rời máy', !g.via.provider && g.sendsText && !g.api && !g.local);
const l = ttsChoice(st('local:piper-vi'));
ok('Piper: via là id local + partChars, chữ không rời máy',
  l.local?.id === 'piper-vi' && l.via.provider === 'local:piper-vi' && l.via.partChars === l.local.partChars && !l.sendsText);
const a = ttsChoice(st('p1'));
ok('API: via là id cấu hình', a.api?.id === 'p1' && a.via.provider === 'p1' && a.sendsText);
ok('id API đã xoá → về Google', !ttsChoice(st('gone')).via.provider);

// ── {{x|xml}} ──
const vars = { text: `Tom & Jerry <"chạy"> 'nhanh'` };
ok('fillString |xml escape', fillString('<p>{{text|xml}}</p>', vars) === '<p>Tom &amp; Jerry &lt;&quot;chạy&quot;&gt; &apos;nhanh&apos;</p>',
  fillString('<p>{{text|xml}}</p>', vars));
ok('fillString không lọc giữ nguyên', fillString('{{text}}', vars) === vars.text);
ok('JSON template nhận |xml', JSON.parse(fillJson('{"t": {{text|xml}}}', vars)).t === 'Tom &amp; Jerry &lt;&quot;chạy&quot;&gt; &apos;nhanh&apos;');

// ── Mẫu nhà cung cấp: đều qua normalizeProvider, TTS có biến {{text}} ──
for (const p of PROVIDER_PRESETS) {
  let n: ReturnType<typeof normalizeProvider> | null = null;
  let err = '';
  try { n = normalizeProvider(p.make()); } catch (e) { err = (e as Error).message; }
  ok(`mẫu ${p.id} hợp lệ`, !!n, err);
  if (n?.kind === 'tts') {
    const body = n.body.type === 'json' || n.body.type === 'raw' ? n.body.template : '';
    ok(`mẫu ${p.id} gửi {{text}}`, /\{\{\s*text\s*(\|[a-z]+)?\s*\}\}/.test(body));
  }
}
const azure = normalizeProvider(PROVIDER_PRESETS.find((p) => p.id === 'azure-tts')!.make());
ok('Azure SSML escape chữ', azure.body.type === 'raw'
  && fillString(azure.body.template, { text: 'A & B', voice: 'vi-VN-HoaiMyNeural', rate: '+0%' }).includes('A &amp; B'));
// Mẫu JSON điền bằng chính biến của nó ra JSON hợp lệ, {{x|number}} ra số.
for (const p of PROVIDER_PRESETS) {
  const n = p.make();
  if (n.kind !== 'tts' || n.body.type !== 'json') continue;
  const v = Object.fromEntries([...n.vars.map((x) => [x.key, x.value]), ['text', 'Xin "chào"'], ['language', 'vi']]);
  let out: unknown = null;
  try { out = JSON.parse(fillJson(n.body.template, v)); } catch { /* báo ở dưới */ }
  ok(`mẫu ${p.id} điền ra JSON`, !!out && !JSON.stringify(out).includes('{{') && !/"speed(ingRate)?":null/.test(JSON.stringify(out)),
    JSON.stringify(out));
}

// ── Mẫu STT: có gửi âm thanh; phản hồi giả lập đọc ra đúng chữ ──
for (const p of PROVIDER_PRESETS) {
  const n = p.make();
  if (n.kind !== 'stt') continue;
  const b = n.body;
  const sends = b.type === 'binary' || (b.type === 'form' && b.fields.some((f) => /\{\{\s*audio\s*\}\}/.test(f.value)))
    || (b.type === 'json' && b.template.includes('{{audio_base64}}'));
  ok(`mẫu ${p.id} gửi âm thanh`, sends);
}
const STT_FAKE: Record<string, unknown> = {
  'groq-stt': { text: 'xin chào' },
  'gemini-stt': { candidates: [{ content: { parts: [{ text: 'xin' }, { text: 'chào' }] } }] },
  'google-cloud-stt': { results: [{ alternatives: [{ transcript: 'xin' }] }, { alternatives: [{ transcript: 'chào' }] }] },
  'azure-stt': { RecognitionStatus: 'Success', DisplayText: 'xin chào' },
  'fpt-stt': { status: 0, hypotheses: [{ utterance: 'xin chào' }] },
  'deepgram-stt': { results: { channels: [{ alternatives: [{ transcript: 'xin chào' }] }] } },
  'elevenlabs-stt': { text: 'xin chào' },
  'speaches-stt': { text: 'xin chào' },
  'whisper-cpp-stt': { text: ' xin chào\n' },
};
async function checkStt(): Promise<void> {
  const realFetch = globalThis.fetch;
  try {
    for (const [id, reply] of Object.entries(STT_FAKE)) {
      const preset = PROVIDER_PRESETS.find((p) => p.id === id);
      if (!preset) { ok(`mẫu ${id} tồn tại`, false); continue; }
      const n = normalizeProvider(preset.make());
      let sent: { url: string; body: unknown } | null = null;
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        sent = { url: String(url), body: init.body };
        return new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;
      try {
        const r = await callStt(n, Buffer.alloc(16000 * 2), 'vi');
        const s = sent as { url: string; body: unknown } | null;
        ok(`mẫu ${id}: đọc ra chữ`, r.text === 'xin chào', JSON.stringify(r.text));
        ok(`mẫu ${id}: URL không còn {{…}}`, !!s && !s.url.includes('{{') && !s.url.includes('%7B%7B'), s?.url);
        if (typeof s?.body === 'string') ok(`mẫu ${id}: body có audio base64`, s.body.includes('UklGR'), s.body.slice(0, 120));
      } catch (e) { ok(`mẫu ${id}: callStt giả lập`, false, (e as Error).message); }
    }
  } finally { globalThis.fetch = realFetch; }
}

// ── PCM thô (Gemini) → WAV ──
async function checkPcm(): Promise<void> {
  ok('pcmRate', pcmRate('audio/l16;rate=24000') === 24000 && pcmRate('audio/L16;codec=pcm;rate=16000') === 16000
    && pcmRate('audio/pcm') === 24000 && pcmRate('audio/mpeg') === null);
  const gem = normalizeProvider({ ...PROVIDER_PRESETS.find((p) => p.id === 'gemini-tts')!.make(), auth: { type: 'header', name: 'x-goog-api-key', value: 'k' } });
  const pcm = Buffer.alloc(4800 * 2, 1);
  let sent: { url: string; body: string } | null = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent = { url: String(url), body: String(init.body) };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] } }] }),
      { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const r = await callTts(gem, 'Xin chào', 'vi');
    const wav = Buffer.from(r.chunks[0], 'base64');
    ok('Gemini: PCM bọc thành WAV 24 kHz', r.mime === 'audio/wav' && wav.toString('ascii', 0, 4) === 'RIFF'
      && wav.readUInt32LE(24) === 24000 && wav.length === 44 + pcm.length, `${r.mime} ${wav.length}`);
    const s = sent as { url: string; body: string } | null;
    ok('Gemini: gọi đúng model + giọng', !!s && s.url.includes('/models/gemini-2.5-flash-preview-tts:generateContent')
      && JSON.parse(s.body).generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName === 'Kore', s?.url);
  } catch (e) { ok('Gemini: callTts giả lập', false, (e as Error).message); } finally { globalThis.fetch = realFetch; }
}

// ── --run: đọc thật bằng worker ──
async function runReal(): Promise<void> {
  const e = LOCAL_TTS_ENGINES[0];
  const web = path.join(__dirname, '..');
  const child = fork(path.join(__dirname, 'tts-worker.cjs'), [], { cwd: web, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const t0 = Date.now();
  const wav = await new Promise<Buffer>((resolve, reject) => {
    child.on('message', (raw) => {
      const m = raw as { type: string; wav?: Uint8Array; error?: string; loadPct?: number | null };
      if (m.type === 'status') process.stdout.write(`\r  tải model ${m.loadPct ?? '…'}%   `);
      else if (m.type === 'done') resolve(Buffer.from(m.wav!));
      else if (m.type === 'error') reject(new Error(m.error));
    });
    child.send({
      type: 'run', id: 'chk', engine: e.id, text: 'Xin chào, hôm nay là ngày 11 tháng 12 năm 2026.',
      modelDir: path.join(web, 'data', 'models'), repo: e.repo, files: e.files,
    });
  }).finally(() => child.disconnect());
  const sr = wav.readUInt32LE(24);
  const seconds = (wav.length - 44) / 2 / sr;
  console.log(`\n  ${Date.now() - t0} ms, ${seconds.toFixed(2)} s âm thanh, ${sr} Hz`);
  ok('worker trả WAV có tiếng (> 1 s)', wav.toString('ascii', 0, 4) === 'RIFF' && seconds > 1);
}

(async () => {
  await checkPcm();
  await checkStt();
  if (process.argv.includes('--run')) await runReal().catch((e) => ok('worker đọc thật', false, (e as Error).message));
  console.log(fail ? `\n${fail} lỗi` : '\nOK');
  process.exit(fail ? 1 : 0);
})();
