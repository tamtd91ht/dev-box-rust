// Kiểm "Làm giúp" của tab Ảnh từ đầu tới cuối, bằng ĐÚNG đường app đi:
//   trợ lý (Claude Code CLI, lib/aiChatServer) nhìn ảnh + đọc yêu cầu → kế hoạch
//   → runAutoStart (lib/imageServer) tự tìm vùng và chạy các công cụ ComfyUI
//   → trợ lý kiểm kết quả, chưa đạt thì sửa kế hoạch và chạy lại (tối đa 1 lần).
//
//   npm run check:image-auto
//   npm run check:image-auto -- --image=<file> --wish="bỏ cái cốc" --keep=<thư mục>
//   npm run check:image-auto -- --image=<cảnh> --ref=<ảnh người>[,<ảnh người 2>…] --wish="ghép người này vào"
//   --cloud: cho bước đổi tư thế dùng OpenAI (GỬI ảnh kèm ra ngoài — chỉ khi người dùng đồng ý)
//   npm run check:image-auto -- --plan='{"steps":[…]}'     (bỏ qua trợ lý, chỉ thử engine)
//   --plan-only: chỉ hỏi trợ lý lập kế hoạch rồi in ra (không bật engine — chạy được cả khi app đang dùng engine)
//   thêm --no-review để bỏ vòng kiểm lại; --leave để không tắt engine khi xong; --shared để chạy chung engine app đang dùng
//   (mặc định script DỪNG nếu engine của tiến trình khác đang chạy, và không bao giờ tắt engine đó).
//
// Cần: engine đã cài + gói model của các công cụ kế hoạch dùng, và `claude` CLI
// đã đăng nhập (trừ khi dùng --plan). Bật engine thật — đừng chạy khi máy bận.

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ask, poll } from '../lib/aiChatServer';
import type { AutoStep } from '../lib/image';
import { autoPlanQuestion, autoReviewQuestion, parseAutoPlan, parseAutoVerdict, type AutoPlan } from '../lib/imageAssist';
import { engineBusy, engineView, foreignEnginePid, isInstalled, stopEngine } from '../lib/imageEngine';
import { _readVersion, changedRegions, docOpen, runAutoStart, runPoll, versionImage } from '../lib/imageServer';

const arg = (k: string): string | undefined => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const flag = (k: string): boolean => process.argv.includes(`--${k}`);

/** Cảnh thử: mặt bàn gỗ có quả bóng đỏ, hộp xanh dương, tam giác vàng. */
async function makeScene(file: string): Promise<void> {
  const w = 960, h = 640;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cfd8dc"/><stop offset="1" stop-color="#b0bec5"/></linearGradient>
      <linearGradient id="wood" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8d6e63"/><stop offset="0.5" stop-color="#a1887f"/><stop offset="1" stop-color="#795548"/></linearGradient>
      <radialGradient id="ball" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#ff8a80"/><stop offset="0.5" stop-color="#e53935"/><stop offset="1" stop-color="#7f1010"/></radialGradient>
    </defs>
    <rect width="${w}" height="380" fill="url(#wall)"/>
    <rect y="380" width="${w}" height="260" fill="url(#wood)"/>
    ${Array.from({ length: 9 }, (_, i) => `<rect y="${392 + i * 28}" width="${w}" height="2" fill="#5d4037" opacity="0.35"/>`).join('')}
    <ellipse cx="290" cy="492" rx="88" ry="16" fill="#000" opacity="0.28"/>
    <circle cx="290" cy="410" r="82" fill="url(#ball)"/>
    <ellipse cx="610" cy="500" rx="110" ry="14" fill="#000" opacity="0.25"/>
    <rect x="520" y="330" width="170" height="170" rx="8" fill="#1e63c9"/>
    <rect x="520" y="330" width="170" height="26" rx="8" fill="#4f8ee6"/>
    <polygon points="820,360 890,500 750,500" fill="#f4c20d"/>
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(file);
}

type Att = { kind: 'image'; name: string; mediaType: string; data: string };

/** Ảnh đính kèm cho trợ lý — cùng cỡ (1024) và cùng đường (`versionImage`) với app. */
async function att(doc: string, v: number, name: string, grid = false, crop?: number[]): Promise<Att> {
  const img = await versionImage(doc, v, { max: 1024, grid, crop: crop?.join(',') });
  return { kind: 'image', name, mediaType: img.type, data: img.data.toString('base64') };
}

async function askAssistant(question: string, attachments: Att[]): Promise<string> {
  const { id } = await ask({ question, screen: 'Ảnh — trình chỉnh sửa ảnh', attachments });
  let text = '';
  for (;;) {
    await new Promise((r) => setTimeout(r, 600));
    const p = poll(id, text.length);
    text += p.text;
    if (p.error) throw new Error(`Trợ lý: ${p.error}`);
    if (p.done) return text;
  }
}

function vramPeak(): { stop: () => number | null } {
  let peak: number | null = null;
  const sample = () => execFile('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 5000 },
    (err, out) => { const n = err ? NaN : Number(String(out).trim().split(/\r?\n/)[0]); if (Number.isFinite(n)) peak = Math.max(peak ?? 0, n); });
  sample();
  const t = setInterval(sample, 1000);
  return { stop: () => { clearInterval(t); return peak; } };
}

/** Tiến trình ComfyUI (main.py --listen) đang chạy trên máy, chỉ tính bản dùng model của repo này. */
function otherEngines(): Promise<number[]> {
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*main.py --listen*' } | ForEach-Object { '' + $_.ProcessId + ' ' + $_.CommandLine }";
  const repo = path.resolve('data', 'comfyui').toLowerCase();
  return new Promise((resolve) => execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 20000 }, (err, out) => {
    if (err) return resolve([]);
    resolve(String(out).split(/\r?\n/).filter((l) => l.toLowerCase().includes(repo)).map((l) => Number(l.split(' ')[0])).filter((n) => n > 0));
  }));
}

async function main(): Promise<void> {
  if (!isInstalled()) throw new Error('Engine chưa cài — chạy `npm run image:setup` trước.');

  // Engine của app (hoặc tiến trình khác) đang chạy: đừng dùng chung, đừng tắt nó.
  const foreign = foreignEnginePid();
  const shared = process.argv.includes('--shared');
  if (foreign && !shared && !flag('plan-only')) {
    throw new Error(`Engine (pid ${foreign}) đang chạy cho app / tiến trình khác — đo lúc này sẽ tranh GPU / RAM và làm chậm cả hai. Chờ engine tự tắt (rảnh 10 phút) rồi chạy lại, hoặc thêm --shared để chạy chung (khi xong sẽ KHÔNG tắt engine).`);
  }
  // File run chỉ nhớ engine bật SAU CÙNG: hai engine cùng chạy (vd app + phiên khác) thì file chỉ
  // chỉ một cái. Đo 2026-12-21: lượt đo bật engine thứ hai cạnh một engine không có trong file → RAM
  // còn 0,6 GB, mỗi bước vẽ 60–80 s thay vì ~1 s. Quét tiến trình ComfyUI của repo này (Windows).
  if (!shared && !flag('plan-only') && process.platform === 'win32') {
    const others = await otherEngines();
    if (others.length) throw new Error(`Đang có engine ảnh khác chạy (pid ${others.join(', ')}) — đo lúc này sẽ tranh GPU / RAM. Chờ nó tắt rồi chạy lại, hoặc thêm --shared.`);
  }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'devbox-auto-'));
  const keep = arg('keep');
  let src = arg('image');
  if (!src) { src = path.join(tmp, 'scene.png'); await makeScene(src); }
  const wish = arg('wish') ?? 'bỏ quả bóng đỏ đi';
  const doc = await docOpen(src);
  const v0 = doc.versions[0];
  // --ref=a.jpg,b.jpg → nhiều ảnh kèm (tối đa 3, như giao diện).
  const refPaths = (arg('ref') ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 3);
  const refs: { doc: string; v: number }[] = [];
  for (const rp of refPaths) refs.push({ doc: (await docOpen(rp)).id, v: 0 });
  const view = engineView();
  console.log(`Ảnh ${v0.w}×${v0.h}${refs.length ? ` + ${refs.length} ảnh kèm` : ''} · thiết bị ${view.device}${view.gpu ? ` (${view.gpu.name})` : ''}`);
  console.log(`Yêu cầu: "${wish}"`);
  const refAtt = await Promise.all(refs.map((r, i) => att(r.doc, 0, refs.length > 1 ? `anh-kem-${i + 1}.jpg` : 'anh-kem.jpg', true)));

  let plan: AutoPlan;
  const given = arg('plan');
  if (given) {
    plan = parseAutoPlan(given);
  } else {
    const ready: Record<string, boolean> = { ...Object.fromEntries(view.tools.map((t) => [t.id, t.ready])), cloud: process.argv.includes('--cloud') };
    const t0 = Date.now();
    const answer = await askAssistant(autoPlanQuestion(wish, v0.w, v0.h, ready, refs.length),
      [await att(doc.id, 0, 'anh-dang-sua.jpg'), await att(doc.id, 0, 'anh-luoi.jpg', true), ...refAtt]);
    console.log(`\nTrợ lý lập kế hoạch sau ${((Date.now() - t0) / 1000).toFixed(1)}s:\n${answer.trim()}\n`);
    plan = parseAutoPlan(answer);
  }
  if (flag('plan-only')) { console.log(JSON.stringify(plan)); await fs.rm(tmp, { recursive: true, force: true }); process.exit(0); }
  if (plan.steps.length === 0) { console.log(`Trợ lý không lập được kế hoạch: ${plan.why}`); await fs.rm(tmp, { recursive: true, force: true }); process.exit(2); }

  /** Chạy một kế hoạch từ ảnh gốc; trả phiên bản cuối (null = hỏng). */
  let lastNote: string | null = null;
  const runPlan = async (steps: AutoStep[], round: number): Promise<number | null> => {
    const t0 = Date.now();
    const vram = vramPeak();
    const { id } = await runAutoStart({ doc: doc.id, v: 0, steps, refs, cloud: process.argv.includes('--cloud') });
    let last = '';
    let job = runPoll(id);
    for (;;) {
      job = runPoll(id);
      const line = `${job.status} · ${job.stage}`;
      if (line !== last) { console.log(`  ${line}`); last = line; }
      if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const peak = vram.stop();
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (job.status !== 'done' || job.versions.length === 0) {
      console.log(`\n✗ ${job.status}: ${job.error ?? job.note ?? 'không có phiên bản nào'}`);
      console.log(engineView().log.slice(-12).map((l) => `    | ${l}`).join('\n'));
      return null;
    }
    for (const ver of job.versions) {
      console.log(`  → v${ver.v} "${ver.label}" ${ver.w}×${ver.h}`);
      if (keep) { await fs.mkdir(keep, { recursive: true }); await fs.writeFile(path.join(keep, `auto-r${round}-v${ver.v}.png`), await _readVersion(doc.id, ver.v)); }
    }
    console.log(`  ${job.versions.length} phiên bản trong ${secs}s${peak !== null ? ` · đỉnh VRAM ${peak} MB` : ''}${job.note ? ` · ${job.note}` : ''}`);
    lastNote = job.note ?? null;
    return job.versions[job.versions.length - 1].v;
  };

  let failed = false;
  let final = await runPlan(plan.steps, 1);
  if (final === null) failed = true;
  else if (!given && !flag('no-review')) {
    const t0 = Date.now();
    // Như app: thêm ảnh cận cảnh trước / sau của vùng đổi nhiều nhất (độ phân giải gốc).
    const regs = (await changedRegions(doc.id, 0, final)).slice(0, 2);
    const close: Att[] = [];
    for (const [i, c] of regs.entries()) close.push(await att(doc.id, 0, `truoc-can-${i + 1}.jpg`, false, c), await att(doc.id, final, `sau-can-${i + 1}.jpg`, false, c));
    const answer = await askAssistant(autoReviewQuestion(wish, plan.steps, refs.length, lastNote, regs.length),
      [await att(doc.id, 0, 'truoc.jpg'), await att(doc.id, final, 'sau.jpg'), await att(doc.id, final, 'sau-luoi.jpg', true), ...close, ...refAtt]);
    const verdict = parseAutoVerdict(answer);
    console.log(`\nTrợ lý kiểm sau ${((Date.now() - t0) / 1000).toFixed(1)}s: ${verdict.ok ? 'ĐẠT' : 'CHƯA ĐẠT'}${verdict.score !== null ? ` (${verdict.score}/10)` : ''} — ${verdict.review}`);
    if (!verdict.ok && verdict.steps.length) {
      console.log(`Chạy lại với kế hoạch đã sửa:\n${JSON.stringify(verdict.steps)}\n`);
      const again = await runPlan(verdict.steps, 2);
      if (again === null) failed = true; else final = again;
    }
  }
  if (keep && final !== null) {
    await fs.copyFile(src, path.join(keep, `auto-v0${path.extname(src)}`));
    await fs.writeFile(path.join(keep, 'final.png'), await _readVersion(doc.id, final));
  }
  console.log(failed ? '\n✗ Hỏng.' : '\n✓ Xong.');
  // App có thể đã dùng chung engine này trong lúc đo (nó dùng lại engine đang chạy): còn việc của
  // app thì để engine chạy — app tự tắt khi rảnh.
  if (!flag('leave') && !foreign) {
    if (await engineBusy()) console.log('Engine đang có việc của app / tiến trình khác — KHÔNG tắt (app tự tắt khi rảnh).');
    else await stopEngine();
  }
  await fs.rm(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
