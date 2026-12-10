# Xuất Excel: cột "Σ Thống kê từ nguồn khác" (đếm / tổng hợp), bàn giao

Trạng thái: **ĐÃ LÀM cả 3 đợt** (2026-12-10). Người dùng đã chốt mục 6: làm cả 3 đợt; khoá dạng list thì **tính lại**
(trung bình = tổng ÷ số giá trị gộp, đếm giá trị khác nhau cộng dồn ≈); nút đặt **cả hai chỗ** (bảng cột + khung "Lấy
thêm cột từ nơi khác"). Code: `lib/exportStats.ts` (truy vấn + gắn vào dòng), `components/export/StatsEditor.tsx`
(thẻ cấu hình), `components/export/FilterList.tsx` (ô điều kiện dùng chung), nối dây ở `JoinEditor.tsx` /
`ExportDialog.tsx` / `ColumnMapper.tsx`; kiểm bằng `npm run check:export-stats`. **Chưa bấm thử trong app thật, chưa
chạy trên database thật** — xem entry trong `CHANGELOG.md`. Phần dưới là thiết kế gốc, giữ để đối chiếu.

## 0. Ngữ cảnh cuộc trò chuyện (để agent mới không phải hỏi lại)

- Người dùng nói tiếng Việt, trả lời họ bằng tiếng Việt. Repo: `dev-box-rust/` (Tauri 2 + Next trong `web/`), nhánh
  `main`, commit thẳng lên `main` rồi push (quy ước của repo), message `feat(export): …` kết thúc bằng dòng
  `Co-Authored-By` theo hướng dẫn của harness. Chỉ commit khi người dùng bảo.
- Nguyên văn yêu cầu: *"ngoài ra cả es và mongo việc nối biến mới chỉ hỗ trợ field trong search chứ chưa hỗ trợ
  count và aggregate, tôi muốn hỗ trợ cả 2 loại này"*. Khi được hỏi ý nghĩa, họ giải thích: *"ví dụ tôi đang xuất
  data theo tenant, nhưng tôi muốn biết tenant này có tổng bao nhiêu cuộc gọi, thì rõ ràng ở đây nối bảng phải là
  kết quả phép count chứ không phải kết quả phép search nữa, tương tự với aggregate"*. Tức là: **chỉ số theo từng
  dòng của file**, KHÔNG phải "dùng bucket aggs làm dòng".
- Sau đó họ yêu cầu: *"đứng ở góc độ người dùng để đưa ra giải pháp sao cho ui ux thuận lợi, tối ưu nhất … đóng vai
  người dùng cần xuất 1 bảng excel có map data từ nhiều nguồn khác nhau"*. Mục 2 là đề xuất đã gửi họ. Họ chưa trả
  lời đồng ý / sửa, mà bảo viết file này để tối làm ở máy khác. **Việc đầu tiên: hỏi họ chốt mục 2 và mục 6.**
- Các tính năng xuất Excel vừa làm trong cùng phiên (đã push, đọc `web/CHANGELOG.md` mục `[Unreleased]`): hộp xuất
  nhớ cột theo tab query (`lib/exportDrafts.ts`), sửa lọc true/false báo "thiếu giá trị" sai (`filterValue`), thanh
  thu gọn / mở rộng từng phép nối (`joinSummary` trong `JoinEditor.tsx`).

## 1. Bài toán

Đang xuất danh sách tenant (Mongo `tenants`) và muốn thêm cột "tổng số cuộc gọi" của từng tenant (ES `calls`).
Phép nối hiện tại (`lib/exportJoin.ts`, "Lấy thêm cột từ nơi khác") chỉ **kéo các dòng khớp về** rồi ghép giá trị
field vào ô, tức là kết quả của một phép search. Người dùng cần kết quả của phép **count / aggregate** theo từng dòng
của file.

Ví dụ báo cáo đích (mỗi dòng một tenant):

| Tenant | Gói cước | Số cuộc gọi tháng này | Cuộc gọi lỗi | Tổng phút gọi | Lần gọi gần nhất | Số agent đang hoạt động |
|---|---|---|---|---|---|---|
| Mongo `tenants` | PG `plans` (tra, đã có) | ES `calls` · đếm | ES `calls` · đếm, `status=failed` | ES `calls` · tổng `duration` | ES `calls` · lớn nhất `created_at` | Mongo `users` · đếm, `active=true` |

Những chỗ vướng với UI hiện tại:
1. Không đếm hay cộng được. Kéo dòng về còn vướng trần (`MAX_DOCS_PER_BATCH` 20.000/lô; biến thì `SCAN_MAX` 200.000).
2. Người dùng phải hiểu "phép nối", alias, `~alias.field`, trong khi họ chỉ nghĩ "thêm cột Số cuộc gọi".
3. Cùng nguồn khác điều kiện (tổng cuộc gọi, cuộc gọi lỗi) phải khai hai phép nối, lặp kết nối, index, khoá.
4. Khoảng thời gian ("tháng này") phải tự gõ ngày, tháng sau lại sửa.
5. Không biết kết quả đúng không cho tới khi mở file (khoá sai kiểu thì cả cột ra 0).

## 2. Thiết kế UX đã đề xuất (người dùng đồng ý hướng, chưa chốt chi tiết)

1. **Bắt đầu từ cột.** Nút thêm cột trong bảng cột (`components/export/ColumnMapper.tsx`) có thêm lựa chọn
   **"Σ Thống kê từ nguồn khác"**. Thẻ cấu hình đọc như một câu:
   > **Đếm** [số dòng ▾] trong [calls · ES ▾] có [tenant_id ▾] = [_id ▾] của dòng này
   > chỉ tính [＋ điều kiện: status = failed] · thời gian [created_at ▾] [Tháng này ▾]
   > → cột **"Số cuộc gọi lỗi (tháng này)"** (tên tự đặt, sửa được)
   - Phép tính: Đếm số dòng · Tổng · Trung bình · Nhỏ nhất · Lớn nhất · Đếm giá trị khác nhau. Field ngày thì
     "Nhỏ nhất / Lớn nhất" hiện là "Sớm nhất / Gần nhất".
   - Gợi ý field kèm kiểu; "Tổng / Trung bình" chỉ gợi ý field số.
2. **Một nguồn, nhiều chỉ số.** Nút "＋ Thêm chỉ số cùng nguồn" (không khai lại kết nối / index / khoá). Mỗi chỉ số
   có điều kiện riêng. Mọi chỉ số của một nguồn tính trong **một lần gọi** mỗi lô khoá (xem mục 4).
3. **Khoảng thời gian bấm nhanh**, tính lúc xuất: Tất cả · Hôm nay · 7 ngày · 30 ngày · Tháng này · Tháng trước ·
   Tuỳ chọn. Lưu "Tháng này" chứ không lưu ngày cố định (cấu hình đã lưu dùng lại hằng tháng).
4. **Xem trước** giá trị thật của 5 dòng đầu ("VIHAT → 1.250 · ABC → 0"). Cả 5 ra 0 thì gợi ý kiểm khoá
   (ObjectId ↔ chuỗi), giống cơ chế "dòng mẫu khớp" (`JoinCheck`) đang có.
5. **Chỉ số là cột bình thường** trong bảng cột (đổi tên, kéo thứ tự, định dạng) với huy hiệu **Σ** để mở lại thẻ.
   Định dạng mặc định: đếm là số nguyên có phân cách nghìn; trung bình 2 chữ số thập phân; ngày theo định dạng ngày.
   Không có dòng khớp: đếm ra **0**, chỉ số khác để trống.
6. **Nguồn** là bảng / index / collection bất kỳ, biến đã khai (𝑥 Biến), hoặc tab query đang mở (`@tab`, đếm trên
   đúng tập tab đó lọc). Tính trên database, có tiến độ "Đang đếm calls cho 1.200 tenant — lô 3/12".
7. **Nói rõ giới hạn tại chỗ**: ES "đếm giá trị khác nhau" là gần đúng (`cardinality`, ký hiệu ≈); biến Mongo dạng
   pipeline chỉ tính trên ≤ 500 dòng pipeline trả về.
8. (Làm sau nếu cần) **Tách theo giá trị**: "Số cuộc gọi theo trạng thái" tự sinh cột `success` / `failed` / `busy`…

Chia đợt đề xuất: **Đợt 1** mục 1, 2, 5, 6, 7 (Mongo · ES · PG, cả biến / tab). **Đợt 2** mục 3, 4. **Đợt 3** mục 8.
Hỏi người dùng chốt cách chia đợt trước khi bắt đầu.

## 3. Code hiện có liên quan (đọc trước)

| Chỗ | Vai trò |
|---|---|
| `web/lib/exportJoin.ts` | Mô hình `JoinDraft` / `JoinFilter`, kiểm tra `joinProblem`, dịch điều kiện `mongoCond` / `esCond` / `pgCond` / `matchFilter` (lọc phía client cho biến), lấy dữ liệu theo lô `fetchMongo` / `fetchEs` / `fetchPg` (`BATCH_KEYS` = 200 khoá/lô, `CONCURRENCY` = 3), chuẩn hoá khoá `norm` / `keysOf` (ObjectId, UUID không phân biệt hoa thường; `keyType` auto hỏi mọi dạng), `enrichRows` gắn `row['~alias']` = mảng document. `filterValue` (giá trị thật của ô true/false). |
| `web/lib/esQueryVars.ts` | Biến truy vấn: `QueryVar`, `resolveVars` (thay `{{…}}`), `fetchVarRows` (chạy query của biến, trả nguyên dòng: `scanEs` scroll, `scanMongo` find theo `_id` keyset hoặc pipeline qua `aggregateMongo` trần 500 dòng, `scanPg`). |
| `web/lib/tabVars.ts` | Tab query đang mở thành biến ảo `@tên_tab` (`toVar`): Mongo find dùng `filter`, aggregate dùng `pipeline`; ES bỏ size/from/sort khỏi body. |
| `web/components/export/JoinEditor.tsx` | UI phép nối: `JoinRow` (nguồn, khoá, điều kiện lọc, sắp xếp, "+ Thêm cột"), chế độ 🔗 tra cột (`lookupFor`, `LookupMode`), thanh thu gọn `joinSummary`. |
| `web/components/export/ExportDialog.tsx` | Hộp xuất dùng chung: gọi `enrichRows`, thử khớp mẫu (`joinChecks`), 🔗 `applyLookup`, lưu cấu hình (`lib/mongoExportConfigs.ts`) + bản nhớ theo tab (`lib/exportDrafts.ts`). |
| `web/components/export/ColumnMapper.tsx` | Bảng cột (`ColumnDraft`, field code `~alias.field`, định dạng, phân cách). Hàng nút dưới bảng (~dòng 318): "+ Thêm cột" (`addColumn`), "ƒ Thêm cột tính toán" (`addComputed`); nút "Σ Thống kê từ nguồn khác" đặt cạnh hai nút này. |
| `web/lib/mongo.ts` `findMongo` / `aggregateMongo` · `web/lib/es.ts` `searchEs` / `scrollStartEs` · `web/lib/pg.ts` `queryPg` | Client gọi API; `aggregateMongo` trả tối đa 500 dòng (`capped`). |
| `web/scripts/check-es-query-vars.ts` | Script kiểm có sẵn cho phép nối từ biến (giả lập backend). Thêm ca mới vào đây hoặc tạo `check-export-stats.ts`. |

## 4. Gợi ý cài đặt (chưa thử, chỉnh khi làm)

**Mô hình dữ liệu**: mở rộng `JoinDraft` thay vì tạo cấu trúc mới, để tái dùng nguồn / khoá / điều kiện / UI chọn
kết nối:
```ts
type StatOp = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'distinct';
// ĐỪNG đặt tên JoinStat: lib/exportJoin.ts đã có `export interface JoinStat` (thống kê lượt nối mà enrichRows trả về).
interface JoinMetric { id: string; op: StatOp; field: string; filters: JoinFilter[]; /** tên ngắn trong field code */ name: string }
interface JoinDraft { ...; mode?: 'rows' | 'stats'; metrics?: JoinMetric[]; timeField?: string; timeRange?: TimePreset | { from: string; to: string } }
```
Field code của cột: `~alias.$count`, `~alias.$sum_duration`… (tiền tố `$` để không đụng field thật). Mặc định
`mode` thiếu = `'rows'`, nên cấu hình cũ (đã lưu theo tên + bản nhớ theo tab) chạy như cũ.

**Tính theo lô khoá** (giữ `BATCH_KEYS`, `pool`, `norm`), mỗi lô một truy vấn, trả `Map<khoá chuẩn hoá, {chỉ số → giá trị}>`:
- **ES**: `size: 0`, `query` = điều kiện chung (khoá ∈ lô + filters + thời gian),
  `aggs.k = terms { field: targetField, size: lô.length, include: lô }` với sub-aggs mỗi chỉ số; chỉ số có điều kiện
  riêng bọc `filter` agg. `count` không điều kiện riêng là `doc_count`. `distinct` là `cardinality` (gần đúng). Field
  khoá text phải dùng `.keyword` cho terms.
- **Mongo**: `aggregateMongo` với `[$match(khoá $in + filters), $group { _id: "$targetField", c0: {$sum: {$cond: [điều kiện, 1, 0]}}, s1: {$sum: {$cond: [điều kiện, "$duration", 0]}} … }]`. Output ≤ số khoá của lô (200) < 500, an toàn với trần. `distinct` là `$addToSet` rồi `$size`. Khoá kiểu auto: `$in` gồm mọi dạng (như `fetchMongo`), `_id` của group thì `norm` lại phía client.
- **PG**: `SELECT key::text, COUNT(*) FILTER (WHERE …), SUM(col) FILTER (WHERE …) … WHERE key IN (…) GROUP BY 1`.
- **Nguồn là biến / tab**: KHÔNG gọi `fetchVarRows` (kéo hết dòng về). Lấy query đã thay biến (`resolveVars`), rồi
  ES: bọc `bool.filter: [query của biến, khoá ∈ lô]`; Mongo find: `$and: [filter của biến, khoá]`; PG: bọc SQL của
  biến làm subquery `SELECT … FROM (sql) __v WHERE …`. Mongo **pipeline**: không ghép `$group` an toàn được, nên
  tính phía client trên ≤ 500 dòng (báo rõ giới hạn trên UI).

**Gắn vào dòng**: `row['~alias'] = { $count: 12, $sum_duration: 3400 }` (một OBJECT, không phải mảng document như
chế độ `rows`). Cột `~alias.$count` đọc qua `collectByPath` (`lib/mongoReport.ts`) nên object chạy được không phải
sửa phần dựng file; hàm của cột tính toán dùng `alias.$count`. Dòng không khớp: `$count` = 0, chỉ số khác
`null`. Một dòng có nhiều khoá (field list) thì cộng dồn count / sum; min / max lấy min / max; avg và distinct
không cộng được, nên tính lại hoặc báo "không hỗ trợ khoá dạng list" (chốt với người dùng).

**Thời gian**: preset được dịch thành khoảng ngày ngay lúc xuất (theo giờ máy), thành thêm một điều kiện
`gte` / `lt` trên `timeField` (ES `range`, Mongo `{$gte: {$date}}`, PG `>= '…'`).

**Chỗ phải nối dây trong `ExportDialog.tsx`** (đã kiểm số dòng ngày 2026-12-10, có thể lệch):
- `fetchPlan` (~dòng 150): `need[alias]` = field cấp 1 của bên nối cần kéo về. Phép nối `mode: 'stats'` không kéo
  document nên bỏ qua `need`; nhưng `sourceField` vẫn phải nằm trong `paths` (đã có sẵn qua `usedJoins`).
- Ba chỗ gọi `enrichRows`: dòng mẫu cho khung hàm (~dòng 187), thử khớp mẫu `joinChecks` (~dòng 286–302), xuất thật
  (~dòng 370). Cách gọn nhất: cho `enrichRows` tự rẽ nhánh theo `j.mode` (một hàm `enrichStats` riêng), ba chỗ gọi
  không phải đổi.
- `JoinCheck` (`total` / `matched` / `noKey` / `unmatched`) dùng lại được cho "xem trước": khớp = khoá có kết quả.

**API client** (đã kiểm chữ ký): `aggregateMongo(connectionId, db, coll, pipeline: string)` → `{ docs, capped, tookMs }`
(trần 500 dòng); `searchEs(connectionId, index, { body, size: 0 })` → `{ aggs, total, … }` (`aggs` = `aggregations`
thô); `queryPg(connectionId, db, sql)` → `{ rows, … }`. Dữ liệu trả về đi qua `parseRows` (`components/export/exportRun.ts`)
để đổi EJSON.

## 5. Quy ước repo phải theo

- Đọc `CLAUDE.md` (gốc) và `web/CLAUDE.md`. Kiểm bản production bằng `NEXT_DIST_DIR=.next-verify npx next build`
  (sao lưu và khôi phục `tsconfig.json`, xoá `.next-verify`), không build thẳng vào `.next`.
- Không dùng `prompt` / `confirm` / `alert`.
- Mỗi tính năng một entry `web/CHANGELOG.md` (tiếng Việt, ghi rõ phần chưa kiểm). Commit `feat(export): …`.
- Cấu hình cũ phải chạy y nguyên (`mode` thiếu = `'rows'`).
- Người dùng muốn được hỏi lại khi chưa rõ, và báo rõ phần chưa kiểm trong app thật.

## 6. Việc cần hỏi người dùng trước khi code

1. Chốt cách chia đợt (mục 2).
2. Khoá dạng list (một dòng có nhiều khoá) với avg / distinct: tính lại hay không hỗ trợ.
3. Vị trí nút: chỉ trong menu thêm cột của bảng cột, hay cả trong khung "Lấy thêm cột từ nơi khác".
