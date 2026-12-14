// scripts/check-export-drafts.ts — kiểm bản nháp hộp xuất Excel theo tab (lib/exportDrafts).
//
// Rủi ro chính: xoá NHẦM bản nháp của tab khác / kết nối khác (người dùng mất cột đã khai mà không hiểu vì sao),
// hoặc không xoá khi đóng tab. Chạy: npx tsx scripts/check-export-drafts.ts

// localStorage giả cho Node — lib/localKeys đọc qua `window.localStorage`.
const mem = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
  },
};

import { dropExportDrafts, exportDraftKey, exportDraftSubKey, loadExportDraft, pruneExportDrafts, saveExportDraft } from '../lib/exportDrafts';

let failures = 0;
const check = (cond: boolean, m: string): void => {
  if (cond) console.log(`✓ ${m}`);
  else { failures += 1; console.error(`✗ ${m}`); }
};

const draft = (title: string) => ({
  title,
  columns: [{ header: 'Tenant', path: 'tenantId', format: 'auto' as const }],
  explodeOn: false,
  explodePath: '',
  joins: [],
});

const a = exportDraftKey('mongo', 'conn', 't_a');
const b = exportDraftKey('mongo', 'conn', 't_b');
// Kết nối có id chứa dấu chấm và là "tiền tố" của kết nối kia — ca dễ xoá nhầm nhất.
const other = exportDraftKey('mongo', 'conn.prod', 't_a');

saveExportDraft(a, 'db.orders', draft('A orders'));
saveExportDraft(a, 'db.users', draft('A users'));
saveExportDraft(b, 'db.orders', draft('B orders'));
saveExportDraft(other, 'db.orders', draft('other'));

check(loadExportDraft(a, 'db.orders')?.title === 'A orders', 'nạp lại đúng bản nháp của tab + nguồn');
check(loadExportDraft(a, 'db.users')?.title === 'A users', 'cùng tab, nguồn khác → bản nháp riêng');
check(loadExportDraft(b, 'db.orders')?.title === 'B orders', 'tab khác cùng nguồn → bản nháp riêng');
check(loadExportDraft(a, 'db.logs') === null, 'nguồn chưa từng xuất → null (mở trống)');

dropExportDrafts(a);
check(loadExportDraft(a, 'db.orders') === null && loadExportDraft(a, 'db.users') === null, 'đóng tab → mất mọi bản nháp của tab đó');
check(loadExportDraft(b, 'db.orders')?.title === 'B orders', 'đóng tab A không đụng tab B');

saveExportDraft(a, 'db.orders', draft('A again'));
pruneExportDrafts('mongo', 'conn', ['t_b']);
check(loadExportDraft(a, 'db.orders') === null, 'prune: tab không còn trong bộ tab → bị dọn');
check(loadExportDraft(b, 'db.orders')?.title === 'B orders', 'prune: tab còn → giữ');
check(loadExportDraft(other, 'db.orders')?.title === 'other', 'prune: không xoá nhầm kết nối có id "conn.prod"');

pruneExportDrafts('es', 'conn', []);
check(loadExportDraft(b, 'db.orders')?.title === 'B orders', 'prune của ns khác (es) không đụng mongo');

for (let i = 0; i < 12; i++) saveExportDraft(b, `db.t${i}`, draft(`t${i}`));
check(loadExportDraft(b, 'db.t11')?.title === 't11' && loadExportDraft(b, 'db.t0') === null, 'quá 8 nguồn / tab → bỏ nguồn cũ nhất');

// Khoá phụ (#agg — Xuất Excel kết quả aggregate) sống / chết theo tab gốc, tách khỏi bản nháp Find.
const bAgg = exportDraftSubKey(b, 'agg');
saveExportDraft(bAgg, 'db.orders', draft('B agg'));
check(loadExportDraft(bAgg, 'db.orders')?.title === 'B agg' && loadExportDraft(b, 'db.orders') === null, 'khoá phụ #agg tách bản nháp Find / Aggregate');
pruneExportDrafts('mongo', 'conn', ['t_b']);
check(loadExportDraft(bAgg, 'db.orders')?.title === 'B agg', 'prune: tab gốc còn → giữ khoá phụ');
pruneExportDrafts('mongo', 'conn', []);
check(loadExportDraft(bAgg, 'db.orders') === null, 'prune: tab gốc mất → dọn cả khoá phụ');
saveExportDraft(b, 'db.x', draft('bx'));
saveExportDraft(bAgg, 'db.x', draft('bagg'));
dropExportDrafts(b);
check(loadExportDraft(b, 'db.x') === null && loadExportDraft(bAgg, 'db.x') === null, 'đóng tab → xoá cả khoá phụ');

mem.set('devbox.export.drafts', '{hỏng');
check(loadExportDraft(b, 'db.t11') === null, 'JSON hỏng → coi như chưa có, không crash');

if (failures) { console.error(`\ncheck:export-drafts THẤT BẠI — ${failures} ca sai.`); process.exit(1); }
console.log('\ncheck:export-drafts OK.');
