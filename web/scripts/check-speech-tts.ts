// Kiểm TTS: model đọc chạy trên máy (LOCAL_TTS_ENGINES ↔ scripts/tts-worker.cjs), lựa chọn nhà cung cấp đọc
// (ttsChoice), bộ lọc {{x|xml}} và các mẫu nhà cung cấp TTS.
// Chạy: npm run check:speech-tts            (không mạng, không model)
//       npm run check:speech-tts -- --run   (tải model thật ~67 MB vào data/models/ nếu chưa có, đọc thử một câu)

import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LOCAL_TTS_ENGINES, localTtsOf } from '../lib/speech';
import { DEFAULT_PROVIDER, PROVIDER_PRESETS, fillJson, fillString, normalizeProvider } from '../lib/speechProviders';
import { ttsChoice } from '../lib/useSpeechProviders';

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
  if (process.argv.includes('--run')) await runReal().catch((e) => ok('worker đọc thật', false, (e as Error).message));
  console.log(fail ? `\n${fail} lỗi` : '\nOK');
  process.exit(fail ? 1 : 0);
})();
