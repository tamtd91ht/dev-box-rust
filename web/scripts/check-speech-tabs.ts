// Kiểm tab con của menu Giọng nói (lib/speechTabs.ts) + kho Import file riêng từng tab (lib/speechBatchRun.ts).
// Chạy: npm run check:speech-tabs

import { speechTabs } from '../lib/speechTabs';
import { batchStore, dropBatchStore } from '../lib/speechBatchRun';

let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${extra}`}`);
  if (!cond) fail++;
};
const snap = () => speechTabs.getSnapshot();
const names = () => snap().tabs.map((t) => t.name).join(',');

// ── Mặc định: một tab mỗi loại, đang xem STT 1 ──
ok('mặc định STT 1, TTS 1, Import 1', names() === 'STT 1,TTS 1,Import 1', names());
ok('mặc định đang xem STT 1', snap().tabs.find((t) => t.id === snap().active)?.name === 'STT 1');

// ── Mở tab: số tự tăng theo loại, chèn ngay sau tab đang xem, thành tab đang xem ──
const tts2 = speechTabs.open('tts');
ok('mở TTS 2 ngay sau tab đang xem', names() === 'STT 1,TTS 2,TTS 1,Import 1', names());
ok('tab mới thành tab đang xem', snap().active === tts2);
const seeded = speechTabs.open('tts', 'xin chào');
ok('"→ Sang TTS": tab TTS 3 có chữ điền sẵn', snap().tabs.find((t) => t.id === seeded)?.seed === 'xin chào' && names().includes('TTS 3'));

// ── Đổi tên ──
speechTabs.rename(seeded, '  Đọc thông báo  ');
ok('đổi tên (cắt khoảng trắng)', snap().tabs.find((t) => t.id === seeded)?.name === 'Đọc thông báo');
speechTabs.rename(seeded, '   ');
ok('tên rỗng bị bỏ qua', snap().tabs.find((t) => t.id === seeded)?.name === 'Đọc thông báo');

// ── Đóng: tab đang xem → sang tab bên phải (hết thì bên trái); số không dùng lại ──
speechTabs.close(seeded);
ok('đóng tab đang xem → xem tab bên phải', snap().tabs.find((t) => t.id === snap().active)?.name === 'TTS 1', names());
const tts4 = speechTabs.open('tts');
ok('đóng rồi mở lại không dùng lại số (TTS 4)', snap().tabs.find((t) => t.id === tts4)?.name === 'TTS 4', names());

// ── Kho Import file riêng từng tab ──
const imp1 = snap().tabs.find((t) => t.name === 'Import 1')!.id;
const imp2 = speechTabs.open('batch');
const a = batchStore(imp1);
const b = batchStore(imp2);
ok('hai tab Import có hai kho khác nhau', a !== b);
ok('batchStore cùng id trả cùng kho', batchStore(imp1) === a);
a.setConcurrency(7);
ok('đổi "Song song" tab này không ảnh hưởng tab kia', a.getSnapshot().concurrency === 7 && b.getSnapshot().concurrency === 3,
  `${a.getSnapshot().concurrency} / ${b.getSnapshot().concurrency}`);
let notified = 0;
const off = b.subscribe(() => { notified++; });
a.setConcurrency(5);
ok('tab kia không bị báo thay đổi', notified === 0);
off();

// ── Đóng tab Import: bỏ kho (mở lại id đó ra kho mới, trống) ──
speechTabs.close(imp1);
ok('đóng tab Import → kho bị bỏ', batchStore(imp1) !== a && batchStore(imp1).getSnapshot().concurrency === 3);
dropBatchStore(imp1);

// ── Đóng hết ──
for (const t of [...snap().tabs]) speechTabs.close(t.id);
ok('đóng hết → không còn tab, không tab nào đang xem', snap().tabs.length === 0 && snap().active === null);
const s1 = speechTabs.open('stt');
ok('mở lại sau khi đóng hết', snap().active === s1 && names() === 'STT 2', names());

console.log(fail ? `\nTHẤT BẠI: ${fail} ca` : '\nOK');
process.exit(fail ? 1 : 0);
