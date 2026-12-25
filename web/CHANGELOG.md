# Changelog

All notable changes to VHS DevBox are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Tab Google: sửa ô Google Sheets ngay trong bản xem trước** — trước đây liên kết xong chỉ XEM được, sửa phải mở
  editor của Google. Nay bấm một ô trong bảng → thanh sửa phía trên nạp nội dung GỐC của ô (công thức ra công thức) →
  Enter để lưu (Shift+Enter xuống dòng, Esc bỏ). Gõ như trong Sheets: `=SUM(A1:A3)` thành công thức, để trống là xoá ô.
  - Xin thêm scope **`spreadsheets`** (`lib/googleAuth.ts`). **Đổi mô hình an toàn:** token nay ghi được mọi Google
    Sheets mà tài khoản có quyền sửa, không còn giới hạn "chỉ file DevBox tạo" như `drive.file`. Code chỉ có một đường
    ghi: `lib/googleSheets.ts`, mỗi lệnh đúng MỘT ô (action `sheetCell` / `sheetUpdate` của `/api/google`); không
    có xoá, không ghi vùng.
  - Tài khoản đã liên kết từ trước thiếu scope này → thanh công cụ của bản xem trước hiện **"🔓 Cấp quyền sửa Sheets"**
    (consent lại, giữ nguyên accountId). Cần bật **Google Sheets API** trong project Google Cloud và thêm scope vào
    OAuth consent screen — thiếu thì lỗi nói rõ phải làm gì.
  - Chỉ Google Sheets gốc và chỉ khi tài khoản có quyền Editor trên file (`capabilities.canEdit`); `.xlsx` trên Drive
    vẫn chỉ xem. Đang gõ dở một ô mà bấm ô khác thì không tự lưu, cũng không lặng lẽ bỏ. Ô có công thức phụ thuộc ô
    vừa sửa không tự tính lại trong bản xem trước — nút **⟳** mới để tải lại.
  - Bảng vẫn nằm trong iframe sandbox; khi sửa được thì thêm `allow-scripts` (không `allow-same-origin`) cho một
    script báo ô được bấm. `lib/xlsxHtml.ts` gắn `data-a` cho từng ô và lọc giá trị căn lề / cỡ chữ lấy từ file.
  - Thanh sửa ô làm lại theo kiểu thanh công thức của bảng tính: `[ô] ✕ ✓ fx [nội dung]`, nền trắng liền với bảng,
    nút phẳng thay cho nút gradient của app; bấm ô là con trỏ vào thanh luôn; ô nhiều dòng thì thanh tự cao lên. Mới xem
    bằng bản mô phỏng tĩnh (4 trạng thái), chưa xem trong app thật.
  - **Nút "🔗 Liên kết lại" luôn có** trên chip tài khoản đang chọn (trước chỉ hiện khi liên kết đã chết): xin lại
    toàn bộ quyền bất cứ lúc nào. Tài khoản thiếu quyền sửa Sheets có thêm dòng nhắc kèm nút ngay dưới thanh công cụ.
  - **"✏️ Sửa trong app" gặp trang "Rất tiếc, không thể mở tệp tại thời điểm này"**: Google trả trang này khi link kèm
    `authuser=<email>` mà khung nhúng chưa đăng nhập đúng email đó. `GoogleDocViewer` nay nhận ra trang (theo câu chữ
    vi/en), tự thử lại một lần không kèm `authuser` và hiện lời giải thích kèm hướng dẫn bấm Ⓖ. Chưa kiểm trong app thật.
  - **Chưa kiểm trong app thật và chưa ghi thử lên Google** (token trên máy chưa có scope mới, phải consent lại). Đã
    kiểm: `tsc`, và HTML sinh ra có đúng địa chỉ ô (ô gộp, cột AB, tên sheet có ký tự lạ).
- **Xuất Excel: GỘP Ô THEO NHÓM (khoá `mergeBy`)** — hộp xuất dùng chung (MongoDB · PostgreSQL · ES documents). Dành cho
  dữ liệu phẳng mà mỗi dòng là một phần tử con của đối tượng cha lặp lại (vd. mỗi dòng một cặp tenant – provider).
  - Dưới bảng cột có **"⊞ Gộp ô theo"**: chọn một hay nhiều cột làm khoá nhóm (kể cả cột nối `~b.x`). Có khoá thì hiện
    hàng **"Cột gộp theo nhóm"** để tick từng cột (cột khoá tự được tick) và ô **"Gom các dòng cùng khoá lại liền nhau"**.
  - Quy tắc: chỉ các dòng LIỀN NHAU cùng khoá mới chung nhóm; khoá so bằng giá trị gốc; hai nhóm khác nhau trùng giá trị
    (cùng Agency) không gộp sang nhau; khoá rỗng không gộp; nhóm một dòng không tạo vùng gộp; ô gộp lấy dòng đầu, căn
    giữa dọc. **STT đếm và gộp theo nhóm.** Cột gộp có Σ thì **cộng một lần mỗi nhóm**.
  - "Gom" không sắp a-b-c: nhóm xếp theo lần xuất hiện đầu tiên của khoá, thứ tự trong nhóm giữ nguyên.
  - Cảnh báo kèm thông báo kết quả: cột gộp có giá trị lệch trong nhóm (tên cột + số nhóm), và khoá nằm ở nhiều đoạn
    rời nhau khi không bật gom. File có ô gộp không bật auto-filter.
  - Lưu theo cấu hình / bản nháp / lịch sử (`mergeBy`, `mergeGather`, `columns[].merge`); cấu hình cũ không có các khoá
    này cho ra file y như trước. Không chọn khoá mà đang tách dòng thì vẫn gộp theo bản ghi cha như cũ (ô gộp giờ căn
    giữa dọc thay vì căn trên).
  - **Trợ lý "✨ Gợi ý cấu hình" sinh được** `mergeBy` / `mergeGather` / `merge` từng cột (vd. "gộp theo tenant"); cột gộp
    mà thiếu khoá thì báo lỗi, không tự đoán; khoá `~x.…` chỉ nhận phép nối đã khai.
  - So với bản đề xuất gốc: bỏ `sttByGroup` và `repeatInsteadOfMerge` (để trống khoá = lặp giá trị), cho phép gộp + Σ.
  - Kiểm trong `npm run check:export-ai` (đọc lại file .xlsx). **Chưa kiểm trong app thật, chưa gọi model thật.**
- **Xuất Excel: tách dòng theo list + GỘP Ô các cột của bản ghi cha** (MongoDB find / aggregate · ES documents — nơi có
  "Tách list thành nhiều dòng"). Vd. kết quả aggregate `{tenant_id, total, providers: [{provider, count}]}`: bật tách
  dòng theo `providers`, khai cột `tenant_id`, `total`, `providers.provider`, `providers.count` → mỗi provider một dòng,
  ô `tenant_id` / `total` gộp theo tenant như bảng phân cấp.
  - Tuỳ chọn mới **"Gộp ô các cột của bản ghi cha"** hiện khi bật tách dòng (mặc định bật, nhớ chung). Cột không thuộc
    field list mà mọi dòng con có cùng giá trị thì gộp (cột tính toán phụ thuộc dòng con tự không gộp); **STT đánh
    theo bản ghi**, dải màu xen kẽ theo bản ghi, **dòng tổng chỉ cộng cột cha một lần mỗi bản ghi**.
  - Có gộp ô thì file không bật auto-filter (Excel lọc sai trên ô gộp); tắt tuỳ chọn = lặp giá trị mỗi dòng như cũ.
  - `explodeRows` trả thêm `groups`; `buildReportXlsx` nhận `meta.merge`. Kiểm trong `npm run check:export-ai` (đọc
    lại file: vùng gộp, STT, tổng). **Chưa kiểm trong app thật.** PostgreSQL không có tách dòng nên chưa có.
- **✨ Gợi ý cấu hình xuất** — mô tả bằng lời, trợ lý khai cấu hình của hộp xuất. Có ở hộp xuất Excel (MongoDB ·
  PostgreSQL · ES documents) và hộp "Σ Xuất aggregations"; cùng khung chat với gợi ý query (nhiều lượt, lịch sử, chọn
  model — `components/AiQueryChat` thêm prop `wording`). Lõi ở `lib/exportAi.ts`.
  - **Làm được**: chọn / đặt tên cột, cột STT, định dạng, đổi thời gian theo pattern + múi giờ, bảng đổi giá trị, hàm
    ƒ, cột tính toán, dòng tổng (và cột nào cộng), tiêu đề; riêng aggregations thêm gộp ô / lặp giá trị, bật / tắt cột.
    **Không làm**: nối bảng (chỉ dùng được `~tên_ngắn.field` của phép nối bạn ĐÃ khai), và không viết query.
  - **Chỉ điền, không xuất**: bấm "Dùng cấu hình này" mới áp vào hộp xuất, có "↶ Hoàn tác"; bạn xem lại rồi tự bấm
    Xuất. Hộp xuất Excel: trợ lý trả về toàn bộ danh sách cột (thiết lập nó không biết — phân cách, wrap, thêm trái /
    phải — được giữ theo field). Aggregations: chỉ áp phần thay đổi.
  - **Dữ liệu gửi đi**: mặc định chỉ tên field / tên cột, kiểu và cấu hình đang có. Bật "Gửi kèm giá trị mẫu" mới gửi
    thêm vài giá trị của 5 dòng đầu (xuất Excel) hoặc 3 dòng đầu mỗi bảng (aggregations).
  - **An toàn**: cấu hình model viết là dữ liệu không tin được — mọi trường qua `parseReportSuggestion` /
    `parseAggsSuggestion`. HÀM do model viết sẽ chạy trên máy với dữ liệu thật mà bộ chạy hàm không phải hộp cát, nên
    `checkAiFn` từ chối mọi thứ ra mạng / ra phạm vi toàn cục / dựng mã từ chuỗi (`fetch`, `this`, `constructor`,
    `Function`, `eval`, `get(…)`, truy cập `x[biểu thức]`, template string…). Hàm bạn tự gõ tay không bị giới hạn này.
  - Kiểm: `npm run check:export-ai` (parse hợp lệ / bị từ chối, 20+ cách lách bị chặn, hàm qua kiểm chạy đúng), tsc,
    build. **Chưa kiểm trong app thật và chưa gọi model thật** — chất lượng cấu hình trợ lý viết là phần cần bấm thử.
- **Xuất aggregations: thu gọn khung hàm + nút thêm cột tính toán ở đầu danh sách.** Khung hàm ƒ (của cột thường và
  cột tính toán) có nút **▲ Thu gọn** ở đầu và **✓ Xong, thu gọn** ở cuối — hàm vẫn giữ, chữ đang gõ được ghi lại lúc
  đóng; bấm ƒ ở cột để mở lại. Nút **＋ Thêm cột tính toán** giờ có cả ở đầu danh sách cột, thêm cột tiếp theo không
  phải cuộn xuống. **Chưa kiểm trong app thật.**
- **Dòng tổng: mặc định cộng mọi cột dạng số + nút "Chọn cột cộng" mở rộng ngay dưới tuỳ chọn** (hộp xuất
  aggregations và hộp xuất Excel Mongo · PG · ES documents). Tick "Σ Thêm dòng tổng ở cuối bảng" là chạy luôn với mặc
  định; bấm **▸ Chọn cột cộng** để mở danh sách cột dạng nút bật / tắt, có "↺ mặc định".
  - Xuất aggregations: mặc định giờ là **mọi cột dạng số trừ cột nhóm** (trước chỉ cột chỉ số / doc_count — cột nối
    dạng số chưa được cộng). Cột không phải số hiện mờ, không bấm được.
  - Xuất Excel: cột thêm SAU khi đã bật dòng tổng cũng theo mặc định (được cộng) — trước đây cột mới bị bỏ sót.
  - Nút Σ ở từng dòng cột vẫn còn và đồng bộ với bảng chọn. Kiểm: tsc, `check:es-aggs-join`, build. **Chưa kiểm
    trong app thật.**
- **Xuất Excel (MongoDB · PostgreSQL · ES documents): tuỳ chọn "Σ Thêm dòng tổng ở cuối bảng".** Cùng ý và cùng định
  dạng với dòng tổng của hộp xuất aggregations (đậm, chữ đỏ, nền xám, kẻ đậm trên dưới, nhãn "Tổng cộng" gộp các ô
  trước cột tổng đầu tiên; nằm ngoài vùng auto-filter).
  - Tick ô dưới bảng cột → **mọi cột dữ liệu** được chọn cộng (trừ STT); bỏ / thêm từng cột bằng nút **Σ** hiện ở mỗi
    dòng cột. Cột **không phải dạng số** (có ô là chữ / ngày) tự bị bỏ qua lúc xuất; ô rỗng không tính.
  - Tổng tính trên giá trị GHI VÀO FILE (sau đổi giá trị, hàm ƒ, định dạng) — cột tính toán cũng cộng được.
  - Lựa chọn nằm ngay trong cột (`sum`) nên đi theo cấu hình đã lưu, bản nháp và lịch sử xuất.
- **Xuất aggregations: cột tính toán.** Mục "Cột" có nút **＋ Thêm cột tính toán**: đặt tên, chọn vị trí ("sau cột…" /
  cuối bảng), viết hàm từ các cột khác bằng `[Tên cột]`, vd. `[Đơn giá] * [Số lượng]`. Khung hàm có mẫu `A * B`,
  `A + B`, `A / B`, `Math.round`, `%`. Cột tính toán chạy cùng bộ máy với hàm ƒ, cộng được ở dòng tổng (mặc định có),
  tắt / đổi tên / xoá như cột thường. Cấp của nó = cấp sâu nhất của các cột hàm nhắc tới → gộp ô và cộng tổng đúng.
  (Hộp xuất Excel của Mongo / PG đã có sẵn "cột tính toán" từ trước.)
- **Nút thu gọn / mở rộng phần "Nối bảng"** ở hộp xuất aggregations và hộp xuất Excel: thu lại còn một dòng (số phép
  nối, bao nhiêu đã nối, cảnh báo nếu có), khai báo và kết quả giữ nguyên; trạng thái được nhớ. Bấm 🔗 ở một cột thì
  phần nối tự mở ra.
  - Kiểm: `npm run check:es-aggs-join` (tổng + đọc lại file .xlsx của cả hai kiểu xuất, cột tính toán), tsc, build.
    **Chưa kiểm trong app thật.**
- **Xuất aggregations (Elasticsearch): tuỳ chọn "Σ Thêm dòng tổng ở cuối bảng".** Bật thì mỗi bảng có thêm MỘT dòng
  cuối cộng các cột dạng số.
  - **Chọn cột**: nút **Σ** ở từng cột (mục "Cột"). Mặc định cộng cột chỉ số / doc_count, không cộng cột nhóm và cột
    nối; bấm Σ để thêm / bỏ. Cột **không phải dạng số** (có ô nào là chữ, hoặc đã đổi sang thời gian) thì nút Σ khoá
    và cột bị bỏ qua. Ô rỗng không tính.
  - **Cột của nhóm cha** (giá trị lặp lại / gộp ô trên các dòng con) chỉ cộng **một lần cho mỗi nhóm** — không bị nhân
    theo số dòng con.
  - **Định dạng**: in đậm, chữ đỏ (`C00000`), nền xám (`D9D9D9`), kẻ đậm trên và dưới, cỡ 11; số theo định dạng
    `#,##0` / `#,##0.00##` như các ô dữ liệu; nhãn "Tổng cộng" ở đầu dòng, gộp các ô đứng trước cột tổng đầu tiên.
    Dòng tổng nằm ngoài vùng auto-filter. Bản xem trước hiện dòng tổng của TOÀN BỘ dữ liệu (không chỉ 12 dòng đầu).
  - Tổng tính trên giá trị SAU nối bảng / 🕒 / hàm ƒ. Kiểm: `npm run check:es-aggs-join` (tính tổng + đọc lại file
    .xlsx soát vị trí, gộp ô, màu), tsc, build. **Chưa kiểm trong app thật**; hộp xuất Excel của Mongo / PG chưa có.
- **Tab query (Mongo · ES · PG): nút ✎ đặt tên tab ngay trên tab.** Đặt tên tab vốn đã có (bấm đúp) và tên tab vốn đã
  là tên biến `@tên` khi dùng kết quả tab đó ở tab khác (`{{@tên.field}}`); mặc định là tên bảng / index / danh sách
  index. Giờ có nút ✎ cạnh ✕ để thấy ngay, tooltip của tab ghi rõ cách viết biến hiện tại. ES: để trống tên = quay về
  tên index. Lưu ý: đổi tên tab thì các `{{@tên_cũ.…}}` đã viết ở tab khác KHÔNG tự đổi theo. **Chưa kiểm trong app thật.**
- **Ô viết hàm ƒ: gợi ý tự điền dùng đúng tên + chữ ký gốc của Java, thêm các hàm Java cơ bản.** Áp dụng cho mọi nơi
  dùng `CellFnEditor` (xuất aggregations ES, cột hàm của hộp xuất Excel Mongo / ES / PG).
  - **Bỏ gợi ý tiếng Việt**: không còn lọc theo `tron`, `lamtronlen`… và không còn nhãn kiểu "Math.round 2 số lẻ". Nhãn
    gợi ý là tên gốc (`Math.ceil`, `Integer.parseInt`), dòng phụ là chữ ký Java (`double Math.ceil(double a)`); giải
    thích tiếng Việt chỉ còn ở phần mô tả. Hàng mẫu trên ô soạn cũng đổi nhãn sang tên hàm gốc.
  - **Gõ tên hàm trần ra hàm tĩnh tương ứng**: `ceil` → `Math.ceil`, `parseInt` → `Integer.parseInt`, `format` →
    `String.format`… cho mọi lớp: `Math`, `String`, `Integer`, `Long`, `Double`, `Boolean`, `Objects`, `StringUtils`.
  - **Thêm hàm**: `Math.floorDiv / floorMod / signum / random`, `String.format` (%s %d %f, cờ `-` `0` `,` `+`, độ rộng,
    số lẻ), `Boolean.parseBoolean`, `Double.isNaN`, `Integer/Long/Double.toString`; phương thức String: `matches`,
    `charAt`, `lastIndexOf`, `strip`, `replaceFirst`, `concat`, `repeat`, `compareTo`, `compareToIgnoreCase`. Hàm nào
    JavaScript không có sẵn thì được cài thêm trong bộ chạy hàm (`installJavaShims`, `lib/cellFnCore.ts`).
  - Chưa có (nên không gợi ý): `replaceAll` theo regex kiểu Java, `BigDecimal`, `LocalDate`, `Math.round` trả `long`
    riêng biệt (số vẫn là số thường). Kiểm: `npm run check:es-aggs-join`, tsc, build. **Chưa kiểm trong app thật.**
- **Ô viết hàm ƒ (xuất aggregations): hết giật, có mẫu bấm-là-chèn và gợi ý tự điền cho làm tròn số.**
  - **Hết giật**: mỗi phím gõ trước đây ghi thẳng vào cấu hình hộp thoại → trải lại aggs, tra lại bảng nối, vẽ lại cả
    bảng xem trước. Giờ khung hàm giữ chữ đang gõ ở state riêng (`ColFnPanel`) và chỉ báo lên sau khi ngừng gõ 0,4 giây;
    bảng cũng chỉ trải lại khi đổi **độ sâu** (`cutSig`) — đổi tên cột / thời gian / hàm không còn kéo theo trải lại và
    tra lại bảng nối.
  - **Mẫu hàm** (hàng chip trên ô soạn): Làm tròn lên / xuống / gần nhất, 2 số lẻ, Giây → phút, Tiền VN, Epoch → ngày,
    Nếu… thì…, true / false, VIẾT HOA. Ô trống thì điền nguyên mẫu, đã có chữ thì chèn vào chỗ con trỏ.
  - **Gợi ý tự điền** (`CellFnEditor` — dùng chung nên cột hàm của hộp xuất Excel Mongo / ES / PG cũng có): thêm lớp
    `Math.` (`ceil`, `floor`, `round`, `abs`, `max`, `min`, `pow`, `sqrt`) và gợi ý ngay khi gõ chữ thường — `ceil`,
    `floor`, `round`, hoặc tiếng Việt không dấu `tron`, `lamtronlen`, `xuong`… ra `Math.ceil(v)` kèm giải thích.
  - Kiểm: `npm run check:es-aggs-join` (các mẫu làm tròn chạy đúng qua bộ dịch Java → JS), tsc, build production.
    **Chưa kiểm trong app thật** — độ mượt khi gõ và danh sách gợi ý của Monaco là phần cần bạn bấm thử.
- **Elasticsearch › Dữ liệu: ô đích (index) không còn bị ép hẹp + rê chuột hiện đủ tên.** Ô chọn index trên thanh tab
  trước đây co tới còn vài ký tự khi hàng có nhiều tab / nút, không biết đang query ở đâu. Giờ ô **không co dưới
  260px**: thiếu chỗ thì thanh điều khiển (☰ · ô đích · ⧉ · Documents/Mapping/Info) xuống hàng riêng dưới hàng tab và ô
  đích nở hết phần còn lại; bấm vào ô thì nở tới 560px. **Rê chuột** vào ô hiện thẻ liệt kê đủ từng đích đang query,
  mỗi đích một dòng kèm loại (alias · N index / index / mẫu wildcard / không thấy trong cụm) và tổng số index · docs.
  **Chưa kiểm trong app thật.**
- **Xuất aggregations › khung hàm ƒ: thêm nút `?`** — rê chuột (bấm để ghim) hiện hướng dẫn: `v` là gì, `[Tên cột]`,
  biểu thức hay thân hàm có `return`, 5 ví dụ, danh sách hàm có sẵn, cách xử lý ô trống và khi nào dùng 🕒 / ⇄ thay cho
  hàm.
- **Elasticsearch › Xuất aggregations: HÀM kiểu Java cho từng cột (nút ƒ).** Trong "Cột: chọn · đổi tên · 🕒 thời gian ·
  ƒ hàm", mỗi cột (cột của agg lẫn cột nối) viết được một hàm nhận **giá trị đang có của ô** (`v` — sau nối bảng, đổi
  giá trị, đổi thời gian) và trả giá trị mới: `date(v, "MM/yyyy")`, `if (num(v) > 1000) return "Cao"; return "Thấp";`…
  Cùng bộ máy và cùng ô soạn với cột hàm "ƒ" của hộp xuất Excel Mongo (`lib/cellFnCore` + `CellFnEditor`): cú pháp
  Java, `[Tên cột]` lấy ô cùng dòng của cột khác (hàm sau thấy kết quả hàm trước), các hàm tiện ích `date / num / money
  / pad / str / StringUtils…`, chạy trong Web Worker có hạn giờ. Mặc định bỏ qua ô trống, có ô tick "Chạy cả với ô
  trống". Kết quả hiện ngay ở bảng xem trước; hàm lỗi thì báo tên cột + dòng và **chặn Xuất**. Phần chạy ở
  `applyFnCols` (`lib/esAggsJoin.ts`). Kiểm: `npm run check:es-aggs-join`, tsc, build production. **Chưa kiểm trong app
  thật.**
- **Elasticsearch › Xuất aggregations › Nối bảng: thêm lọc bảng nối, nối chuỗi, đổi giá trị; và đổi cột sang thời gian.**
  - **Lọc bảng nối**: mỗi phép nối có danh sách điều kiện (field · toán tử · giá trị, AND) — cùng khung và cùng toán tử
    với hộp xuất Excel (`FilterList`), vd. `is_deleted ≠ true`. Điều kiện đi xuống tận câu hỏi database; đổi điều kiện
    là tra lại.
  - **Nối chuỗi**: ô "Khoá" của phép nối chọn được *field của một phép nối khác* thay cho cột của agg —
    `tenantId → tenants (agency_id) → agencies (name)`. Phép nối chỉ làm cầu thì không buộc phải lấy cột nào. Cột của
    phép nối con vẫn đứng sau cột khoá gốc. Khai con trước cha vẫn chạy đúng thứ tự; vòng lặp / mất phép nối cha thì
    báo ngay tại khung và chặn Xuất.
  - **Đổi giá trị** (nút ⇄ ở từng field lấy về): bảng luật `giá trị gốc → ghi ra Excel` + dòng **Còn lại**, cùng luật
    với hộp xuất Excel của Mongo (`ValueMap`). `true → Đang hoạt động`, Còn lại → `Ngừng hoạt động` áp cho cả `false`,
    `null` và document thiếu field; khoá không tìm thấy bên bảng nối thì ô vẫn để trống.
  - **Đổi sang thời gian theo pattern** (nút 🕒 ở từng cột trong "Cột: chọn · đổi tên…", dùng được cho MỌI cột — cột
    nhóm của agg như key của `date_histogram` lẫn cột nối): epoch giây / mili giây / micro / nano (tự nhận hoặc chọn
    tay) hoặc chuỗi ISO → chuỗi theo pattern + múi giờ, có ví dụ sống từ giá trị đầu của cột. Giá trị không phải thời
    gian thì giữ nguyên.
  - Kiểm: `npm run check:es-aggs-join` (thêm ca cho cả bốn phần), tsc, build production. **Chưa kiểm trong app thật**.
- **Elasticsearch › Xuất aggregations: NỐI BẢNG để lấy thêm cột từ bảng khác.** Agg `terms` theo `tenantId` chỉ ra một
  cột id; giờ trong hộp "Σ Xuất aggregations" có mục **Nối bảng**: chọn *cột nhóm* làm khoá → kết nối (MongoDB ·
  Elasticsearch · PostgreSQL, cùng hoặc khác cụm) + database / collection / index / bảng + *field khớp* → thêm các
  *field lấy về* (email, nation, agency.name…), mỗi field một cột **đứng ngay sau cột khoá** và cùng cấp với nó, nên
  "gộp ô theo nhóm cha" gộp cột nối y như cột khoá. Khai được nhiều phép nối; tên cột sửa được; bản xem trước hiện luôn
  dữ liệu thật đã nối và dòng "✓ Tìm thấy X/Y khoá". Dùng lại bộ máy nối của hộp xuất Excel (`lib/exportJoin.ts` —
  gom khoá khác nhau, hỏi theo lô, tự nhận ObjectId ↔ chuỗi); phần riêng của agg ở `lib/esAggsJoin.ts` +
  `components/es/AggJoinEditor.tsx`. Kết quả tra được giữ suốt lúc hộp thoại mở (đổi độ sâu / tên cột không hỏi lại
  database). Khai báo nhớ theo index. Phép nối khai dở hoặc bảng nối lỗi thì **chặn Xuất** — không ra file thiếu cột
  âm thầm. Kiểm: `npm run check:es-aggs-join` (phần thuần), tsc, build production. Đã thử trong app thật: agg `date_histogram › terms(tenant_id)` trên ES-02
  nối sang Mongo `tenant.tenants` theo `_id` — khớp 87/87 khoá, cột nối đứng đúng chỗ trong bản xem trước; **chưa bấm
  Xuất ra file** và chưa thử bảng nối là ES / PostgreSQL. Chưa làm: lọc bảng nối theo điều kiện, nối chuỗi A→B→C, cột thống kê như hộp xuất Excel.
- **Gợi ý query (MongoDB · Elasticsearch · PostgreSQL · Redis): đổi từ ô nhập nằm trong thanh query sang HỘP THOẠI CHAT.**
  Thanh query giờ chỉ còn nút **✨ Gợi ý query**; bấm mở hộp thoại (`components/AiQueryChat.tsx`):
  - **Trò chuyện liên tục**: mỗi câu trả lời là một thẻ query (đã qua kiểm) + lời giải thích + nút **Dùng query này** — bấm
    mới điền vào ô query và đóng hộp thoại (vẫn không tự chạy; Redis tự quét như cũ), cạnh nút có **↶ Hoàn tác**. Hỏi tiếp
    "thêm điều kiện…", "bỏ sort" là sửa trên query trước: các lượt cũ được gửi lại cho model. Yêu cầu chưa rõ thì trợ lý hỏi
    lại bằng chữ thay vì đoán. Có ⧉ Sao chép, Thử lại khi lỗi, ■ Dừng.
  - **Chọn model** ngay trên đầu hộp thoại (Fable / Sonnet / Opus / Haiku — mặc định Haiku), nhớ chung cho bốn màn.
  - **Lịch sử** (🕘): lưu theo KẾT NỐI + ĐỐI TƯỢNG (collection / index / bảng / DB Redis), không theo tab query — tab đổi
    collection thì ngữ cảnh cũ sai, còn đóng tab không nên mất query đã nhờ viết (`lib/queryChat.ts`). Mở hộp thoại là tiếp
    tục cuộc gần nhất của đúng đối tượng đang mở; danh sách Lịch sử có mọi cuộc của kết nối (tối đa 20, xoá từng cuộc được);
    cuộc của đối tượng khác chỉ xem / sao chép. **＋ Cuộc mới** để bắt đầu lại. Chỉ lưu câu hỏi + query + lời giải thích
    (localStorage), không có dữ liệu trả về.
  - Công tắc "Gửi kèm giá trị mẫu" chuyển vào chân hộp thoại, vẫn tắt sẵn và dùng chung.
  - **Cỡ hộp thoại**: mặc định nhỏ gọn (520×460), **kéo cạnh / góc** để đổi cỡ tuỳ ý, nút 🗖 / 🗗 phóng to – thu về; cỡ
    được nhớ chung cho bốn màn. **Bấm ra ngoài là đóng** (✕ và Esc vẫn dùng được); hộp thoại chỉ ẩn đi nên câu đang gõ
    và câu trợ lý đang viết dở không mất. Đã soát trong app thật ở MongoDB (kéo góc / cạnh, phóng to –
    thu về, bấm ra ngoài, Esc, mở lại còn câu nháp và cỡ đã kéo).
  - Kiểm: `npm run check:mongo-ai` + tsc + build production; mở hộp thoại trong app thật để soát bố cục (xem phần đã / chưa
    kiểm ở cuối entry bên dưới).
- **Redis: mô tả bằng lời → trợ lý viết mẫu tên key và điền vào ô tìm**, cùng hai nơi như MongoDB / ES / PostgreSQL.
  - **Ô ✨ trong Redis › Dữ liệu**: gõ "session của tenant acme" → trợ lý viết mẫu glob (`session:acme:*`) hoặc đúng tên một
    key, điền vào ô tìm (đổi DB nếu bạn nêu), có **↶ Hoàn tác**. **Trợ lý AI**: `redis_schema` / `redis_query` — khớp tên kết
    nối, chuyển sang Redis › đúng kết nối › Dữ liệu và điền mẫu.
  - **Khác ba loại kia: điền xong màn hình TỰ QUÉT.** Màn Redis vốn không có nút chạy — ô tìm đổi là SCAN (cursor, chỉ đọc);
    mẫu trợ lý điền đi đúng đường đó. Không wildcard thì tra thẳng đúng key như "Đúng key". Trợ lý không chạy lệnh Redis nào.
  - **Riêng tư**: "schema" của Redis là cách đặt tên key, mà tên key hay chứa id / số điện thoại / token. Mặc định chỉ gửi
    DẠNG key lấy mẫu bằng SCAN (tối đa ~1.200 key đầu) với phần trông như id / hash / token / email — và đoạn chữ có quá
    nhiều giá trị khác nhau (tên tenant…) — đã thay bằng `*`. Bật "Gửi kèm giá trị mẫu" mới gửi thêm một tên key thật mỗi
    dạng. GIÁ TRỊ của key không bao giờ được gửi.
  - Giới hạn: chỉ tìm theo TÊN key — không lọc được theo giá trị, TTL, kiểu. Dạng key chỉ gom từ mẫu đầu keyspace nên DB
    lớn có thể thiếu dạng hiếm gặp.
  - Kiểm: `npm run check:mongo-ai` (kiểm mẫu, gom dạng key + che dữ liệu, khối hành động) + tsc + build production. CHƯA
    chạy thử trong app thật với Redis và model thật.
- **MongoDB: mô tả bằng lời → trợ lý viết query và điền sẵn (Find / Aggregate), ở hai nơi.**
  - **Ô ✨ trong MongoDB › Dữ liệu** (trên ô Filter / Pipeline): gõ "tenant đang hoạt động, mới nhất trước" → trợ lý viết
    filter / sort / projection / limit hoặc pipeline và điền vào tab đang xem, kèm một câu giải thích giả định và nút
    **↶ Hoàn tác**. Biết query đang có trong ô nên "thêm điều kiện…" là sửa tiếp. Chọn model Haiku (mặc định) / Sonnet.
  - **Trợ lý AI** (bật "Thao tác màn hình"): "query giùm bảng tenants trong database tenant ở mongo-1 xem tenant nào đang
    hoạt động" → trợ lý tự khớp tên cụm / database / collection với tên thật (không khớp chắc thì đưa danh sách để chọn hoặc
    hỏi lại, không đoán), xem field, rồi **chuyển sang MongoDB › đúng cụm › Dữ liệu và mở một tab query mới điền sẵn**. Hai
    hành động mới `mongo_schema` / `mongo_query` (`lib/aiScreen.ts`).
  - **Chỉ điền, không chạy**: người dùng xem rồi tự bấm ▶ (tab trợ lý mở cũng không tự chạy trang đầu như khi bấm
    collection ở cây). Query của model phải qua `parseAiQuery` (`lib/mongoAi.ts`): đúng kiểu, limit ≤ 200, chặn
    `$out` / `$merge` / `$where` / `$function` / `$accumulator` — server vẫn giữ chốt riêng như cũ.
  - **Riêng tư**: mặc định chỉ gửi cho model TÊN FIELD + KIỂU. Công tắc "Gửi kèm giá trị mẫu" (tắt sẵn, dùng chung cho cả
    hai nơi) gửi thêm tối đa 5 giá trị ngắn mỗi field lấy từ 20 document đầu; field trông như mật khẩu / token / khoá, chuỗi
    dài, `_id` và ngày không được gửi.
  - **Elasticsearch và PostgreSQL có cùng tính năng** (`lib/queryAi.ts`, ô ✨ dùng chung `components/AiAskBar.tsx`):
    - Elastic › Dữ liệu: trợ lý viết NGUYÊN body `_search` theo mapping của index (biết `text` / `keyword` / `nested`), điền
      vào ô body. Trợ lý AI: `es_schema` / `es_query` — khớp tên cụm + index / alias (nhận cả wildcard `logs-*`), mở tab mới
      điền sẵn. Body qua `parseEsBody`: chỉ khoá `_search` quen thuộc, `size` ≤ 200, không script.
    - PostgreSQL › Dữ liệu: trợ lý viết một câu `SELECT` theo cột của bảng đang mở (biết tên các bảng khác để JOIN), điền
      vào ô SQL. Trợ lý AI: `pg_schema` / `pg_query` — khớp kết nối, database (bỏ trống = mặc định của kết nối), bảng
      (`schema.bảng`; trùng tên nhiều schema thì lấy `public`), mở tab query mới điền sẵn. SQL qua `parsePgSql`: một câu
      đọc, không `;` ở giữa, không INSERT / UPDATE / DELETE / DDL / `SELECT … INTO` (ô SQL vốn chạy READ ONLY).
    - Cùng công tắc "Gửi kèm giá trị mẫu" và cùng lựa chọn model cho cả ba màn.
  - Hạn chế đã biết: server trợ lý chỉ chạy một câu hỏi mỗi lúc, nên bấm "Gợi ý query" khi bảng Trợ lý đang trả lời sẽ
    dừng câu đó (và ngược lại). Tab trợ lý điền sẵn mà CHƯA chạy, nếu đóng app rồi mở lại, sẽ tự chạy khi bấm sang như
    mọi tab khôi phục khác (cờ "không tự chạy" chỉ sống trong phiên).
  - Kiểm: `npm run check:mongo-ai` (kiểm query Mongo / body ES / SQL PG, khớp tên, lọc giá trị mẫu, khối hành động) + tsc
    + build production. CHƯA chạy thử trong app thật với cụm Mongo / ES / PostgreSQL và model thật — chất lượng query, tốc
    độ và luồng chuyển màn cần bấm thử.
- **Kafka › Consumer groups: ô tìm group theo tên (group id).** Gõ tới đâu lọc tới đó trên danh sách đã tải, khớp một phần
  tên, không phân biệt hoa thường; dùng chung được với nút "Lệch consumer ↔ partition". Từ khoá giữ nguyên khi mở chi tiết
  rồi quay lại, xoá khi đổi cụm. Đã kiểm kiểu (tsc); CHƯA bấm thử trên cụm Kafka thật.
- **Gửi webhook (MongoDB · Elasticsearch · PostgreSQL): bắt buộc xác nhận khi gửi hàng loạt, và nhắc gửi thử.** Từ 2 dòng trở
  lên phải tick ô "đã kiểm tra và xác nhận gửi N dòng tới …" thì nút Gửi mới bật; số dòng / cách bỏ qua đổi là phải tick lại.
  "Gửi lại dòng lỗi" trước đây gửi thẳng, giờ cũng qua màn xác nhận. Cấu hình chưa gửi thử lần nào, hoặc lần thử gần nhất
  lỗi, thì màn xác nhận nhắc kèm nút quay lại gửi thử (nhớ tới khi tải lại app; đổi nội dung / đích là phải thử lại, đổi
  batch / nghỉ / timeout thì không).
- **PostgreSQL: nút 📡 Gửi webhook** ở ô SQL (kết quả câu vừa chạy) và Tìm nhanh — cùng hộp thoại, map biến, nối bảng, batch
  như MongoDB / Elasticsearch.
  - Lấy toàn bộ kết quả (tới 100.000 dòng, không dính trần 500 dòng của ô SQL) bằng một lần chạy qua cursor READ ONLY, không
    lật trang OFFSET, nên không sót / trùng dòng khi câu không có ORDER BY. Ô SQL chỉ nhận MỘT câu SELECT / WITH / VALUES.
  - SQL kết thúc bằng `LIMIT n` (câu mở bảng sẵn có LIMIT 50) thì hộp nhắc là chỉ gửi n dòng.
  - `bigint` gửi đi là số, `date` là `YYYY-MM-DD`; `numeric` giữ chuỗi để không sai số (cần số: `{{amount | number}}`).
  - Kiểm: `npm run check:pg-export` + bấm thử hai màn trên trình duyệt với PostgreSQL nhúng (PGlite), 620 dòng tới đủ,
    đúng đích. CHƯA thử với server PostgreSQL thật và webhook thật của khách.
- **Ảnh › Trợ lý tự kiểm kết quả kỹ hơn: ảnh cận cảnh + chấm khắt khe + điểm /10.** Bước kiểm sau
  "Làm giúp" chỉ nhận ảnh cả khung 1024 px — mặt người còn vài chục điểm ảnh nên mắt hoạt hình / mặt
  méo / đổi người đều lọt, chấm "đạt" cho ảnh xấu. Giờ server tìm tối đa 2 vùng đổi nhiều nhất
  (`regions`, ảnh xem trước nhận `crop`) và gửi thêm cặp ảnh CẬN CẢNH trước / sau ở độ phân giải gốc;
  tiêu chí chấm như khách khó tính (mặt méo / khác người, nhoè, viền ghép, tay chân, đồ lạ), kèm điểm
  1–10 — dưới 8 là chưa đạt, tự sửa kế hoạch chạy lại (tối đa 2 lượt). Chưa đạt thì chat có nút
  "↶ Hoàn tác lượt này" và gợi ý tick OpenAI nếu chưa tick. Chạy công cụ tay theo "Chỉ gợi ý cách
  làm" xong cũng tự kiểm. Đo: ảnh bỏ mũ mắt hoạt hình → chưa đạt 3–4/10, chỉ đúng lỗi; bản bỏ mũ
  bằng OpenAI trước đó tưởng đạt → 5/10, và đúng là hỏng (bé gái đeo khuyên tai thành bé trai tóc
  húi cua, mất khuyên tai, còn quai mũ). Câu lệnh vẽ lại vùng của OpenAI giờ dặn giữ giới tính, tuổi,
  khuyên tai / trang sức, tóc hợp người đó, bỏ cả quai / dây — chưa đo lại (engine app đang chạy).
- **MongoDB · Elasticsearch: nút 📡 Gửi webhook — gửi (lại) webhook từ kết quả truy vấn.** Ca chính: hệ thống khách bị
  miss webhook, lọc ra các dòng thiếu rồi gửi lại. Nút nằm cạnh nút Xuất ở Truy vấn, Aggregate, Tìm nhanh, Console; dùng
  chung cách tải dữ liệu và nối bảng / index / biến / tab với hộp xuất Excel.
  - **Map biến ở mọi chỗ** (URL, params, headers, body): `{{phone_number}}`, bảng khác `{{~tenant.name}}`, định dạng
    `{{created_at | date "dd/MM/yyyy"}}`, biểu thức `{{= phone.replace("09", "849") }}`, biến hệ thống `{{$uuid}}`,
    `{{$row}}`, ký body `{{$body | hmac "secret"}}`. Trong JSON: không nháy = giữ kiểu gốc, có nháy = luôn là chuỗi.
    Gõ `{{` có gợi ý, bấm biến ở bảng bên phải để chèn, xem trước bằng dữ liệu thật, dán cả lệnh curl vào ô URL.
  - **Gửi**: mỗi dòng một request hoặc gộp batch thành list (dòng khác URL / header tự tách request riêng); batch size,
    nghỉ giữa batch, gửi cùng lúc, timeout, thử lại (lỗi kết nối / 429 / 5xx), tự tạm dừng khi lỗi liên tiếp, khoá chống
    trùng, response phải chứa chuỗi. Không đi theo redirect: 3xx tính là lỗi.
  - **An toàn**: gửi thử một dòng; màn xác nhận dựng thử MỌI dòng nên số liệu chính xác và báo dòng bị bỏ kèm lý do; mặc
    định bỏ qua dòng đã gửi thành công (nhớ tới khi tắt / tải lại app); tạm dừng / dừng / gửi lại dòng lỗi; nhật ký CSV.
  - Cấu hình lưu theo tên ở localStorage của máy, kể cả token trong header.
  - Kiểm: `npm run check:webhook` + bấm thử trên trình duyệt với dữ liệu giả và server nhận tại chỗ. CHƯA thử với cụm
    Mongo / ES thật và webhook thật của khách.
- **Ảnh › Trợ lý thành khung chat có lịch sử.** Trước chỉ có một ô nhập, kết quả lượt trước bị thay
  bằng lượt sau, khó theo dõi. Giờ mỗi yêu cầu, kế hoạch, kết quả chạy, nhận xét và lỗi là một tin nhắn
  (bạn bên phải, trợ lý bên trái), ô nhập ở dưới: Enter gửi ("Làm giúp"), Shift+Enter xuống dòng; "Chỉ
  gợi ý cách làm", "Nhận xét kết quả", "📎 Ảnh kèm" nằm dưới ô nhập. Nói tiếp được ("to hơn chút",
  "dời sang trái"): 4 yêu cầu trước gửi kèm làm ngữ cảnh, dặn trợ lý ảnh hiện tại đã là kết quả của
  chúng. Lịch sử lưu theo từng ảnh (localStorage, 60 tin), mở lại ảnh vẫn còn; "Cuộc trò chuyện mới"
  xoá lịch sử. Ô tick OpenAI hết bị kiểu nhãn in hoa toàn cục. Đã chụp màn hình trên dev server
  (Edge headless, chat gieo sẵn); chưa gửi thử một tin thật.
- **Ảnh › "Vẽ bằng OpenAI": hoà mép người ghép + bóng chân do OpenAI vẽ.** Khi tick ô OpenAI, bước
  hoà mép sau khi ghép người không còn chạy model trên máy: OpenAI vẽ lại dải viền quanh người và dải
  sàn dưới chân; lõi người (mặt, quần áo) bị khoá, không đổi điểm ảnh nào. Đo trên ảnh 2 bé: chân hết
  lơ lửng trên vệt bóng elip mờ, có bóng tiếp đất tự nhiên; thay đổi chỉ 3,3% ảnh, thêm ~1 lượt gửi.
- **Elasticsearch › Dữ liệu: nút ⬇ Export xuất được cả kết quả aggregations, chọn được độ sâu agg con.**
  Trước đây nút Export chỉ xuất document (query `size: 0` thì nút bị mờ), xuất aggs nằm ở nút riêng trong
  phần Σ Aggregations nên khó thấy. Giờ một nút: chỉ có aggs → "⬇ Export aggs" mở thẳng hộp xuất; có cả
  document lẫn aggs → menu "Kết quả query / Σ Aggregations" (giống tab Console); nút riêng cũ đã bỏ, nút ⬇
  trên từng card agg vẫn còn. Trong hộp xuất aggs, mỗi agg có bucket lồng nhau thêm thanh **"Lấy sâu tới"**
  (① cha › ② con › ③ cháu): chọn cấp nào thì mỗi nhóm ở cấp đó một dòng, ô của các nhóm cha gộp lại (hoặc
  lặp giá trị, theo mục Trình bày); cấp sâu hơn bị bỏ thì dòng thu về nhóm cha, không còn dòng lặp. Trong
  "Chọn & đổi tên cột", bỏ tick một cột *nhóm* = không đi sâu vào riêng nhánh đó (cột con mờ đi). Lựa chọn
  nhớ theo index như cũ. Kiểm: `npx tsx scripts/check-es-aggs-export.ts` (thêm ca bỏ agg con) + `tsc`.
  CHƯA bấm thử trên app thật với một cụm ES.
- **Ảnh › "Vẽ bằng OpenAI": xoá và vẽ lại vùng cũng do OpenAI (gpt-image) làm.** Người dùng 2026-12-22:
  "không được điểm nào làm tôi hài lòng" — bỏ mũ ra mắt hoạt hình, bé vẽ lại đứng đè lên cối đá, xoá
  vùng lớn ra đồ vật lạ (SD 1.5 trên card 3 GB). Khi tick ô OpenAI (đổi tên "Vẽ bằng OpenAI"): bước
  `remove` / `inpaint` gửi MỘT KHUNG quanh vùng (vùng + ngữ cảnh, đúng tỉ lệ cỡ OpenAI nhận) kèm mặt
  nạ, ảnh trả về chỉ dán lại trong vùng (mép mềm), phần còn lại giữ nguyên điểm ảnh gốc; bước
  `harmonize` trên máy bị bỏ qua (vẽ đè làm xấu lại); trợ lý được báo. Vẽ lại vùng nới mặt nạ 2,5%
  + mép mềm 3% (nới ít thì bóng vành mũ cũ thành vệt tối ngang mặt). Đo trên 2 ảnh người dùng vừa
  làm: bỏ mũ — tóc, mặt thật tự nhiên, không vệt (128 s); bé giã cối → xoá sạch, nền gạch vẽ đúng,
  bé đứng (OpenAI vẽ) trên nền gạch phía sau cối (349 s). Lỗi gặp khi đo: sharp đổi mặt nạ 1 kênh
  sang 3 kênh khi resize / blur → mặt nạ lệch (mũ còn, bé chỉ mờ đi) — đã ép `b-w`.
  Đo thêm: xoá 2 bé ngồi (vùng 28% + 16% ảnh) — nền sạch, không người / đồ lạ; tách 2 bé thành 2 ảnh đứng hết 585 s (bản trên máy 1555 s).
- **Ảnh › Đổi tư thế qua OpenAI: tư thế tự do (`poseText`).** Bản trên máy chỉ có khung xương đứng /
  vẫy / giơ hai tay; OpenAI vẽ theo chữ nên giờ trợ lý ghi được tư thế bất kỳ bằng tiếng Anh (ngồi xếp
  bằng, ngồi ghế, chạy…) khi người dùng tick ô OpenAI. Kiểm (chỉ lập kế hoạch, không gửi ảnh): "bạn váy
  tím ngồi xếp bằng trên sàn" → `poseText` "sitting cross-legged on the floor, facing the camera, hands
  resting on knees". CHƯA chạy phần vẽ (cần gửi ảnh ra OpenAI — chờ người dùng đồng ý).
- **Ảnh › Đổi tư thế: khung xương cúi đầu theo mặt cúi (`faceDown`).** Chữ "head bowed" trong câu vẽ
  không có tác dụng (đo 2026-12-22). Giờ khi mặt người đó trong ảnh gốc cúi, khung xương OpenPose hạ
  mũi + hai mắt về phía cổ, tai giữ nguyên nên cao hơn mắt (dạng đầu cúi nhìn từ trước); chỉ dời theo
  chiều dọc (nghiêng đầu kiểu cũ từng ra người quay lưng); dùng được cùng `faceTurn`. Trợ lý đặt khi
  mặt cúi. CHƯA đo kết quả vẽ (chờ engine rảnh) — không ra đầu cúi thì sẽ gỡ.
- **Công việc › Team: 🤖 Giao việc bằng câu chữ, việc ⏰ chỉ có hạn, 🎯 đồng bộ Trọng tâm.**
  - Nút "＋ Thử nhận việc" đổi thành **＋ Thêm công việc** (hộp nhập: "Thêm công việc" / "Sửa công việc").
  - **🤖 Giao việc**: gõ / dán nội dung giao việc bằng câu chữ, trợ lý AI của Dev Box (`/api/ai`) tách
    thành từng việc cho từng người (khớp theo tên + tên gọi khác, dự án chỉ lấy trong danh mục). Trợ
    lý chỉ ĐỀ XUẤT: danh sách hiện ra để sửa người nhận / tên / loại / ngày / dự án, bỏ tick việc không
    muốn, có cờ khi việc trễ hạn, đẩy trễ việc khác hoặc làm tuần quá tải; bấm "Thêm N việc" mới lưu.
    Không khớp được người thì để trống cho người dùng chọn. Dùng chung hàng đợi với khung chat trợ lý.
  - **Loại ⏰ Chỉ có hạn** (`kind: 'due'`): chỉ cần xong trước một ngày, không nhập số ngày công. Không
    tính vào tải theo tuần và dự báo trễ (không biết khối lượng); vẫn hiện trên trục thời gian (thanh
    rỗng viền chấm), vẫn báo quá hạn và mốc dồn. Hai loại cũ (có số ngày công, sprint) giữ nguyên.
  - **🎯 Đồng bộ Trọng tâm**: chọn người nhận, các Nhiệm vụ trọng tâm còn mở thành việc chỉ có hạn
    (hạn = deadline, không có thì ngày cuối kỳ). Chạy lại không tạo trùng: việc đã liên kết được cập
    nhật tên, dự án, hạn, ưu tiên, trạng thái theo Trọng tâm; người nhận / loại / ngày công đã sửa ở
    Team được giữ. Một chiều — sửa ở Team không ghi ngược về Trọng tâm; nhiệm vụ bị xoá bên Trọng tâm
    thì việc ở Team ở lại. Action `team-sync-focus`.
  - Cam kết có thêm `source` (`manual` / `ai` / `focus`) và `focusId`; dữ liệu cũ đọc như `manual`.
  `npm run check:team` (24 kiểm tra, thêm: loại chỉ có hạn, đọc câu trả lời của trợ lý, đồng bộ Trọng
  tâm trên kho file). CHƯA thử trong app thật: chưa chạy "Giao việc" với trợ lý thật (chất lượng tách
  việc / suy ngày chưa đo), chưa thử đồng bộ trên kho Mongo.
- **Công việc › ⚙ Cấu hình: danh mục dự án, chọn thay cho gõ tự do.** Tab con mới ⚙ Cấu hình quản lý
  dự án: tên (bắt buộc, không trùng, không phân biệt hoa/thường), mô tả, màu hiển thị (bảng 12 màu
  của Trọng tâm). Sửa ngay trên dòng rồi Lưu.
  - Ô "Dự án" ở hộp nhập Công việc, Nhiệm vụ trọng tâm và cam kết Team giờ là ô CHỌN từ danh mục
    (có chấm màu), không còn gõ tự do. Giá trị cũ không có trong danh mục vẫn được giữ, hiện kèm
    "(chưa cấu hình)" — mở ra sửa không làm mất.
  - Nhãn dự án trên dòng công việc và thẻ / bảng Trọng tâm tô theo màu đã cấu hình, hover hiện mô tả.
  - Chip trên lịch tháng có vạch màu dự án bên trái (nền vẫn là mức ưu tiên), hover hiện tên dự án.
    Thanh cam kết trên trục Team tô theo màu dự án thay màu accent; kiểu viền cứng / dự kiến, sọc
    sprint, vạch ⚡ và viền đỏ ⚠ giữ nguyên. Ngăn chi tiết Team có chấm màu cạnh tên dự án.
  - Đổi tên dự án thì server sửa luôn tên trong công việc / nhiệm vụ / cam kết đang dùng tên cũ. Xoá
    dự án thì các bản ghi đó giữ nguyên tên (hỏi xác nhận, có báo số bản ghi đang dùng).
  - Cuối tab liệt kê các tên đã gõ tự do từ trước mà chưa có trong danh mục, bấm một cái để thêm.
  - Danh mục LUÔN lưu trên MongoDB (`devbox_work_projects`, cùng cụm/db với task), không có đường lui
    về file local. Chưa cấu hình Mongo thì tab ⚙ Cấu hình mời cấu hình, ô chọn dự án báo lý do. File
    `configs/workprojects.json` của bản đầu (nếu còn) tự được đưa lên Mongo ở lần tải đầu rồi xoá.
    Action `project-*` trong `/api/work`.
  `npm run check:projects` (5 kiểm tra: validate, chưa cấu hình Mongo, đổi tên trong kho local của
  Trọng tâm + Team).
  CHƯA làm: server không từ chối tên dự án ngoài danh mục (chỉ UI giới hạn). CHƯA thử trong app
  thật và CHƯA thử với kho Mongo thật — thêm / sửa / xoá / đổi tên trên Mongo và bước chuyển file cũ
  chưa có kiểm tra tự động (chỉ typecheck).
- **Công việc › Team: dashboard cam kết của cả team (bước 1 — nhập tay).** Tab con mới 👥 Team: mỗi
  người một hàng trên trục thời gian 4 / 8 / 12 tuần, để trước khi nhận việc mới biết ngay có đụng
  cam kết nào không.
  - Đơn vị là CAM KẾT, không phải task hằng ngày: "việc có mốc" (ngày công bước 0,5 + hạn) hoặc
    "sprint" (% thời gian suốt một khoảng). Cờ 🔒 cam kết cứng và ⚡ việc chen ngang. Hạn tự tính
    theo ngày làm việc ("2 ngày từ ngày 11" = hết ngày 12; bắt đầu rơi vào ngày nghỉ thì dời sang
    ngày làm việc kế), sửa tay được. Giữ hạn gốc + đếm số lần dời hạn.
  - Thành viên: tên, vai trò, tên gọi khác, số ngày làm việc/tuần, % dự phòng cho việc chen ngang
    (mặc định 5 ngày, 20%). Không xoá được người còn cam kết — bỏ tick "đang hoạt động" thay vào.
  - Dải tải theo tuần: công còn lại rải đều trên ngày làm việc còn lại, so với sức chứa đã trừ dự
    phòng; việc chen ngang ăn vào dự phòng trước. ≤85% / 85–100% / >100% (luôn kèm số, không chỉ màu).
  - Cảnh báo: quá hạn, dự báo trễ (xếp lịch thử: sprint → chen ngang → cam kết cứng → hạn gần),
    tuần quá tải, nhiều mốc dồn vào cùng / hai ngày liền nhau.
  - "＋ Thử nhận việc": hộp nhập tính ngay ảnh hưởng trước khi lưu — tải các tuần trước → sau, việc
    đang nhập có kịp hạn không, việc nào khác bị đẩy trễ. App chỉ hiện ra, không tự dời hạn.
  - Lưu như Nhiệm vụ trọng tâm: Mongo nếu tab Công việc đã cấu hình (`devbox_team_members`,
    `devbox_team_commits`), không thì `configs/workteam.json`. Action `team-*` trong `/api/work`.
  `npm run check:team` (21 kiểm tra: ngày làm việc, tải, dự báo trễ, cảnh báo, what-if, kho local).
  CHƯA làm: đồng bộ Jira, quét nhóm Zalo, thống kê việc chen ngang, trùng
  ngày nghỉ / sự kiện, đưa dữ liệu local lên Mongo, nút dời hạn ngay trong hộp ảnh hưởng. Công còn
  lại là ƯỚC (không có ô nhập tiến độ). CHƯA thử với kho Mongo thật (chỉ kho file).
- **Ảnh › Đổi tư thế: lấy MẶT từ một ảnh kèm khác của cùng người (`faceRefNo`).** Ảnh lấy dáng
  thường có mặt cúi / nhỏ / nghiêng nên mặt dán lên lộ ghép. Giờ có thể đưa thêm một ảnh chân dung
  rõ mặt của chính người đó: dáng vẽ theo ảnh lấy dáng, mặt dán lấy từ ảnh chân dung (cả khi người
  lấy từ chính ảnh đang sửa — `refNo: 0`). Trợ lý chỉ dùng khi chắc là cùng một người; không bao giờ
  lấy mặt người khác. Kiểm: với hai ảnh kèm khác người, trợ lý không dùng (đúng); ca dùng thật CHƯA đo
  (chưa có cặp ảnh cùng một người).
- **Ảnh › Làm giúp: làm được nhiều kiểu yêu cầu hơn trên máy (GTX 1050), ít từ chối hơn.**
  Trước đây "tách thành 2 ảnh, mỗi bạn một ảnh, cho các bạn đứng" (không có ảnh kèm) bị từ chối.
  - Đổi tư thế người CÓ SẴN trong ảnh: insert + repose với `refNo: 0` lấy người từ chính ảnh đang
    sửa (bản gốc lúc bấm), không cần ảnh kèm.
  - Nhiều ảnh từ một ảnh: mỗi bước có `from` (0 = ảnh gốc, k = kết quả bước k); ghi chú cuối nói
    rõ phiên bản nào là ảnh nào. Kế hoạch mẫu trợ lý tự lập: xoá các bạn → bạn A đứng (from 1) →
    bạn B đứng (from 1).
  - Công cụ mới `crop` (cắt khung) và `text` (viết chữ có dấu tiếng Việt vào khung, tự chọn cỡ
    chữ, tự ngắt dòng, viền tương phản; chạy bằng CPU, không cần engine).
  - Đổi tư thế: `pose` "wave" (vẫy một tay) / "arms-up" (giơ hai tay) ngoài đứng tay buông;
    `faceTurn` xoay đầu khung xương theo hướng mặt trong ảnh kèm (mặt nghiêng 3/4).
  - Tối đa 6 bước (trước 4); câu hỏi trợ lý tối đa 12 000 ký tự (câu lập kế hoạch tab Ảnh đã
    ~8,7k). Trợ lý được dặn thử ghép các công cụ trước khi từ chối.
  - `check:image-auto --plan-only`: chỉ hỏi trợ lý lập kế hoạch (không bật engine).
  Đo: trợ lý lập đúng kế hoạch 3 bước cho ảnh hai bạn ngồi ghế xe (22 s); chữ có dấu thử trên ảnh
  (đúng dấu, tự ngắt dòng). CHƯA chạy engine cho đổi tư thế từ chính ảnh / vẫy tay / xoay đầu
  (app đang dùng engine).
- **Công việc › Nhiệm vụ trọng tâm: nhắc việc dở dang của tuần / tháng trước.** Sang kỳ mới thì kỳ hiện tại trống
  trơn trong khi việc chưa xong vẫn nằm ở kỳ cũ — người dùng tưởng mất dữ liệu (dữ liệu vẫn đủ trên Mongo, chỉ là
  thuộc tuần 14–20/12). Giờ ở kỳ hiện tại có dải nhắc "Còn N nhiệm vụ chưa xong từ các tuần trước" (việc Cần làm /
  Đang làm của mọi kỳ trước cùng loại), với nút "↪ Chuyển cả N sang tuần này" (mỗi việc tính thêm một lần dời) và
  "Xem tuần …" để mở kỳ gần nhất. Không tự dời gì. Đã kiểm: tsc, `check:work-focus`, build; chưa bấm thử trong app.
- **Công việc › Nhiệm vụ trọng tâm: xem theo tháng thấy cả nhiệm vụ của các tuần trong tháng.** Trước đây chế độ
  Tháng chỉ hiện nhiệm vụ đặt cho tháng, nên việc đặt theo tuần "biến mất" khi chuyển sang xem tháng. Giờ (`inView`
  trong `lib/workFocusCore.ts`) tháng gồm mọi tuần có ngày nằm trong tháng — tuần vắt hai tháng (vd 28/12–03/01) hiện
  ở cả hai — có nhãn "Tuần dd/mm", được tính vào tiến độ / lọc của tháng; ↪ trên nhiệm vụ tuần vẫn dời sang tuần sau.
  Xem theo tuần không kéo nhiệm vụ tháng vào. Đã kiểm: `check:work-focus` thêm ca `inView` (18 ca), tsc, build;
  chưa bấm thử trong app.
- **Excel › Sửa, thêm, xoá biểu đồ ngay trong app.** Mỗi thẻ trong ngăn "📊 Biểu đồ" có ✎ (sửa) và 🗑 (xoá); nút
  "+ Mới" tạo biểu đồ từ vùng đang chọn trên lưới, như Excel: hàng đầu toàn chữ thành tên chuỗi, cột đầu có chữ thành
  nhãn, mỗi cột còn lại một chuỗi (vùng rộng hơn cao thì mỗi dòng một chuỗi), đặt cạnh phải vùng chọn. Khung sửa
  (`components/sheet/ChartEditor.tsx`): tiêu đề, loại (cột, thanh ngang, đường, vùng, tròn, vành khuyên, phân tán),
  xếp chuỗi (cạnh nhau / chồng / chồng 100%), chú thích, ô góc trên-trái, nhãn trục, và từng chuỗi (tên chữ hoặc `=B1`,
  vùng số liệu, màu); ô vùng nào cũng có ⌖ lấy vùng đang chọn. Sửa xong chỉ đổi trong app (dấu ● trên thẻ, tính vào
  số thay đổi chưa lưu); bấm Lưu mới ghi vào file — lưu được cả khi chỉ đổi biểu đồ, không sửa ô nào. Ghi ở
  `lib/xlsxChartKeep.ts`: xoá = gỡ anchor khỏi drawing (ảnh chung drawing giữ nguyên) và không chép part chart; dời =
  sửa from/to của anchor, giữ cỡ; chỉ đổi tiêu đề = thay `<c:title>` ngay trong XML gốc (giữ mọi định dạng); đổi thứ
  khác = dựng lại chart từ spec (`lib/xlsxChartWrite.ts`, theo kiểu mặc định của Excel); thêm mới = nối anchor vào
  drawing đang có của sheet, chưa có thì tạo drawing mới. Spec dùng chung client/server ở `lib/chartSpec.ts`, server
  kiểm lại toàn bộ (vùng ô, sheet có thật, loại hợp lệ, tối đa 50 chuỗi / 200 thay đổi). Vùng đã sửa vẫn dời theo
  chèn / xoá / kéo dòng-cột xảy ra SAU lúc sửa. Đã kiểm: `check:xlsx-chart-keep` lên 23 ca (đổi tiêu đề giữ
  `formatCode` gốc; đổi loại + màu + thêm chuỗi; dời + thêm vào sheet có / chưa có drawing; xoá mà ảnh còn; từ chối
  dữ liệu sai; khung sửa chỉ gõ tiêu đề vẫn nhận là "chỉ đổi tiêu đề"; tạo từ vùng chọn), các check cũ, build, và
  render thử ngăn + khung sửa bằng `react-dom/server` với file thật. Chưa bấm thử trong app (gõ, ⌖, lưu) và chưa
  mở file đã sửa bằng Excel thật. Chưa có: kéo thả / đổi cỡ biểu đồ bằng chuột, nhãn dữ liệu, tiêu đề trục, màu
  từng miếng của biểu đồ tròn.
- **Excel › Hiện biểu đồ gốc của file Excel + sửa lỗi "Không parse được file Excel: Cannot read properties of
  undefined (reading 'anchors')" khi file có biểu đồ.** File do openpyxl (và công cụ ghi drawing không tiền tố
  `xdr:`) xuất ra làm ExcelJS vỡ ngay lúc nạp; `lib/xlsxRepair.ts` giờ nhận ra drawing đó và gỡ khỏi bản nạp trong
  bộ nhớ (file trên đĩa giữ nguyên). Biểu đồ được đọc thẳng từ zip (`lib/xlsxCharts.ts`, khớp theo localName nên
  chịu cả file Excel lẫn openpyxl; số liệu lấy từ giá trị ô hiện tại, thiếu thì từ cache trong chart) và vẽ lại
  bằng SVG trong ngăn "📊 Biểu đồ" bên phải lưới (`components/sheet/SheetCharts.tsx`), theo sheet đang mở: cột,
  thanh, đường, vùng (gộp / chồng / chồng 100%), tròn, vành khuyên, phân tán; loại khác vẽ tạm dạng cột. Sửa ô
  thì biểu đồ vẽ lại ngay (gom 250 ms): mỗi chuỗi giữ công thức tham chiếu ô (`lib/chartRef.ts`) và trình xem đọc
  lại các vùng đó từ Univer mỗi khi có sự kiện `SheetValueChanged`, kể cả ô công thức được tính lại. Không sửa được
  bản thân biểu đồ. Đã kiểm: `check:xlsx-repair` (thêm ca biểu đồ openpyxl), `check:univer`, build; chưa bấm thử
  giao diện trong app và chưa thử file biểu đồ do Excel thật lưu.
- **Excel › Lưu từ app vẫn GIỮ biểu đồ.** ExcelJS ghi lại file không có biểu đồ; `lib/xlsxChartKeep.ts` chép nguyên
  phần biểu đồ của file gốc sang file vừa ghi (drawing — gồm cả ảnh nằm chung — chart, style/màu/dữ liệu nhúng đi
  theo rels; tên part mới không trùng, Target tương đối, khai `[Content_Types].xml`), thay drawing ExcelJS tự ghi
  cho sheet đó nên ảnh không bị nhân đôi. Bộ nhớ đệm số liệu trong chart được viết lại theo giá trị ô sau khi lưu
  (nhãn chữ openpyxl để dưới `numRef` đổi thành `strRef`). Chèn / xoá dòng-cột trong lưới thì vùng tham chiếu của
  biểu đồ dời theo như Excel (`shiftRef` trong `lib/chartRef.ts`, theo mutation của Univer) — cả trên ngăn biểu đồ
  lẫn trong file khi lưu; xoá hết vùng thì thành `#REF!`. Kéo di chuyển dòng/cột cũng dời theo: mỗi đầu mút của
  vùng đi theo ô của nó như cắt-chèn trong Excel (mutation `move-rows` / `move-columns`; `check:chart-ref` đối chiếu
  140 tham chiếu với Univer thật — mọi tham chiếu trỏ đúng ô đang giữ giá trị cũ). Kéo một khối ra khỏi giữa vùng
  thì vùng co lại ở chỗ cũ, khối kéo đi không còn trong biểu đồ (giống Excel). Đã kiểm: `check:xlsx-chart-keep` mới (13 ca: file kiểu openpyxl và kiểu Excel có ảnh chung drawing,
  lưu 2 lần liền, vùng dời, ExcelJS đọc lại được), `check:univer-save`, `check:xlsx-repair`, build. Chưa mở file
  đã lưu bằng Excel thật, chưa bấm thử trong app. Ảnh trong `xl/media` không còn rels nào trỏ tới (bản ExcelJS ghi
  cho sheet có biểu đồ, bị thay bằng drawing gốc) được xoá khi lưu, kèm khai báo của nó trong `[Content_Types].xml`
  (`orphanMedia`); ảnh của sheet khác giữ nguyên (`check:xlsx-chart-keep` có ca riêng).
- **Ảnh › "Làm giúp" nhận tối đa 3 ảnh kèm — ghép nhiều người trong một lượt.** Dưới ô Trợ lý
  đưa lần lượt ảnh riêng của từng người (mỗi ảnh một dòng, ✕ bỏ riêng). Trợ lý nhận
  "anh-kem-1…3" (đều kẻ lưới) và lập mỗi người một bước ghép, ghi ảnh nào bằng `refNo`; vòng
  tự kiểm cũng thấy đủ các ảnh. Một ảnh kèm thì mọi thứ như cũ. Đo trên GTX 1050 (lớp học + 2
  ảnh kèm, trợ lý tự lập kế hoạch): bé gái từ ảnh 1 sang bên trái, bé trai từ ảnh 2 sang bên
  phải — bé trai bị cắt ngang đùi nên trợ lý tự bật đổi tư thế; trợ lý tự kiểm chấm đạt, 324 s.
  Kèm theo: "bucket hat" trong mô tả làm SD vẽ thêm cái XÔ cạnh chân (đổi thành "sun hat", cấm
  vẽ đồ cầm tay), nền "xám" làm áo thành xám (bỏ chữ màu ở nền). Còn: SD 1.5 hay tráo màu giữa
  các món đồ (áo vàng quần trắng → áo kem quần vàng). Giao diện nhiều ảnh kèm chưa bấm thử.
- **Ảnh › Ghép người ĐỨNG SAU người khác (hàng sau ảnh gia đình / ảnh nhóm).** Bước ghép có cờ
  `behind`: engine tìm mọi người có sẵn trong ảnh (SAM "person", tối đa 20, ngưỡng 0.3), ai có
  chân thấp hơn chân người ghép (gần máy hơn) được giữ ở TRƯỚC và che người ghép đúng chỗ như
  chụp thật; chân bị che thì không vẽ bóng tiếp đất (khỏi đè lên người phía trước). Trợ lý tự
  bật khi yêu cầu nói "hàng sau" / "sau lưng". Đo trên GTX 1050 (5 bé đứng hàng, ghép một bé
  vào hàng sau): người trước che 75% người ghép, chỉ ló đầu giữa hai bạn, 200 s. Giới hạn: người
  có sẵn chạm nhau được tính là một khối — người hàng sau chạm người hàng trước cũng bị coi là
  "đứng trước".
- **Ảnh › Ghép người ĐỔI TƯ THẾ (ngồi → đứng) vào ảnh gia đình.** Khi người trong ảnh kèm
  đang ngồi / khác tư thế mà ảnh đang sửa mọi người đều đứng, "Làm giúp" vẽ lại người đó
  **đứng thẳng thấy đủ tới chân** rồi **dán lại đúng khuôn mặt thật** (pixel ảnh kèm, khớp
  tông da), sau đó ghép như thường (đúng cỡ, khớp màu, bóng dưới chân). Hai cách:
  - **Trên máy** (gói mới "Đổi tư thế": ControlNet OpenPose 723 MB + DreamShaper 8 có sẵn):
    khung xương đứng chuẩn (người lớn / trẻ em) → SD 1.5 vẽ thân theo mô tả trợ lý đọc từ
    ảnh kèm. Quần áo **có thể khác đồ thật**.
  - **OpenAI** (ô tick "Đổi tư thế bằng OpenAI" dưới ảnh kèm, mặc định TẮT): gửi **chỉ phần
    ảnh kèm quanh người đó** lên gpt-image-1, giữ quần áo tốt hơn; ảnh đang sửa không rời
    máy. Cần cấu hình OpenAI có khoá (tab OpenAI).
  Trợ lý không bao giờ ghép mặt người này lên người khác.
  Đo lại (GTX 1050, 553 s): áo đúng ren xanh navy, mặt hoà màu; nhấn mô tả quá mạnh (1.3)
  làm nền tối có rèm ren và quần thành ren xuyên thấu → hạ còn 1.15, ép nền xám trơn, cấm nền
  tối / rèm / đồ xuyên thấu. **Nhanh gần gấp đôi:** ControlNet chỉ áp 60% bước đầu + 16 bước
  (card 3 GB không chứa nổi ControlNet + UNet, 5–7 s/bước), bỏ lượt SAM tìm mặt ảnh kèm khi trợ
  lý đã chỉ khung (trả rỗng cả 3 lần, ~60 s). Đo lại: **553 s → 300 s**, đỉnh VRAM 2896 → 2675 MB;
  nền xám trơn, áo ren xanh navy đúng, quần bình thường, mặt hoà màu.
  Chặn người vẽ ra **quay lưng** (thử nghiêng đầu khung xương cho khớp mặt cúi → model vẽ người
  quay lưng, mặt dán lên gáy — đã bỏ): cấm "back view / from behind", và nếu lõi khung mặt là
  tóc (tối) chứ không phải da thì báo lỗi, không dán.
- **Hộp Xuất Excel (Elastic, Mongo, PG… dùng chung): mở ra là danh sách cấu hình thu gọn.** Danh sách gồm bản đang
  làm dở của tab, cấu hình đã lưu (📌) và **lịch sử xuất** (🕘 — mỗi lần xuất thành công tự ghi lại, cùng nội dung
  thì gộp, giữ 30 mục gần nhất). Mỗi dòng một cấu hình (tên, số cột, vài cột đầu, lúc dùng, số dòng lần trước); bấm
  để mở rộng xem cột / phép nối / tách dòng, **Mở** (hoặc đúp chuột / Enter) để vào màn khai cột, **＋ Cấu hình mới**
  để khai từ đầu. Cấu hình của nguồn đang xuất lên trước, nguồn khác gom vào nhóm thu gọn; có ô tìm khi trên 5 mục.
  Màn khai cột có **← Danh sách** để thu gọn về, nhãn "đã sửa" so với bản lưu, **Lưu / Cập nhật / Lưu bản mới**.
  Đổi sang cấu hình khác khi bản đang khai chưa lưu thì bản đó được cất vào lịch sử, không mất. Xoá hỏi lại ngay
  tại dòng, có Hoàn tác, và không đóng hộp. Lỗi hiển thị bên trong hộp xuất giờ báo tại chỗ (nút về danh sách)
  thay vì làm sập cả màn. _Đã kiểm:_ `tsc`; logic kho cấu hình (gộp lịch sử, trần 30, ghim khi đổi tên, xoá +
  hoàn tác) với localStorage giả. _Chưa kiểm:_ chưa bấm thử trong app thật; chưa tái hiện được lỗi "xoá thì văng ra"
  cũ (không thấy đường nào trong code tự đóng hộp khi xoá — nếu đó là lỗi render thì giờ bị chặn tại hộp).
- **Tools › 🛡 Tra cứu IP — điều tra IP lạ truy cập hệ thống.** Dán một IP, danh sách IP hoặc nguyên đoạn log
  (nginx / apache / auth.log / firewall): app rút IP (IP công khai lên trước, kèm số lần), tra **thụ động** nhiều
  nguồn cùng lúc (không quét, không kết nối tới IP đó): reverse DNS + FCrDNS, RDAP/WHOIS (chủ dải, CIDR, email
  abuse), RIPEstat (ASN/BGP), ipapi.is (vị trí, nhà mạng; có khoá thì thêm cờ datacenter/VPN/proxy/Tor), Shodan
  InternetDB (cổng mở, CVE, tag), GreyNoise, danh sách Tor exit, DNSBL (Spamhaus/SpamCop/DroneBL); AbuseIPDB và
  VirusTotal khi có khoá (⚙ Nguồn, lưu ở `configs/ipintel.json`, không trả về trang). Log được phân tích ngay
  trên máy: SQLi, path traversal, RCE, dò `.env`/`.git`, công cụ quét, dò mật khẩu và **đăng nhập thành công**.
  Điểm rủi ro 0–100 tính tại máy, giải thích từng tín hiệu (không chấm theo quốc gia). 🤖 Phân tích bằng Trợ lý
  AI (`claude -p` không công cụ), hoặc cấu hình Claude API / OpenAI đã lưu, theo khung SOC (kết luận, bằng chứng,
  hành vi, việc cần làm, săn tìm thêm); "↗ Hỏi tiếp trong Trợ lý" mở bảng chat với báo cáo đính kèm (sự kiện
  `devbox:ai-compose`, không tự gửi). Có lệnh chặn để copy (UFW, iptables, nftables, firewalld, fail2ban, nginx,
  Windows, ingress), mẫu email abuse, link tra thêm. IP nội bộ / CGNAT / loopback không bao giờ gửi ra ngoài.
  _Đã kiểm:_ `tsc`; phân loại IP v4/v6, rút IP, phân tích log với dữ liệu giả; tra thật 8.8.8.8, một Tor exit và
  một IP nội bộ (8 nguồn miễn phí trả lời). _Chưa kiểm:_ chưa bấm thử trong app thật; chưa chạy thật AbuseIPDB /
  VirusTotal / ipapi.is có khoá; phần 🤖 Phân tích chưa chạy trọn với model thật. ipapi.is không khoá chỉ trả bản
  rút gọn; GreyNoise không khoá có hạn mức thấp.
- **Ảnh › Làm giúp › Chỉnh vóc dáng (`reshape`)**: "cho bé áo xanh thon hơn một chút". SAM tách đúng người
  trợ lý chỉ, rồi kéo hai mép thân vào trong / ra ngoài theo dáng thật từng hàng (kiểu liquify), cả người
  hoặc một dải (eo, chân, tay, mặt). Ảnh không bị vẽ lại nên mặt giữ đúng người; nền xa hơn ~2,2 lần nửa
  bề ngang người thì giữ nguyên. Không đổi được tư thế (trợ lý được dặn từ chối). Đo trên GTX 1050: bé váy
  xanh thon 15%, 50 s, mặt và bạn bên cạnh không méo. Chưa thử: người đứng nghiêng / chồng lên người khác,
  mức chỉnh "đầy ra", trợ lý tự chọn `band`.
- **Ảnh › Ghép một người từ ảnh kèm có nhiều người (`refPoint`)**: trợ lý chỉ một điểm trên người cần lấy,
  SAM chọn đúng người đó, giữ viền tóc mềm của BiRefNet. Đo: lấy riêng bé bên phải trong ảnh 3 bé, 308 s
  (phần lớn là engine khởi động chậm). Đỉnh tóc còn ám xanh nhạt.
- **Elastic › Dữ liệu: truy vấn alias, wildcard hoặc nhiều index một lượt.** Ô chọn index trên đầu giờ là ô _đích
  truy vấn_, nhận đúng cú pháp `<target>` của ES: `idx_a, idx_b`, `logs-*`, alias. Gợi ý áp cho phần đang gõ (sau
  dấu phẩy cuối); Enter mở, Tab hoặc nút ＋ thêm vào danh sách để gõ tên tiếp, Ctrl+Enter mở đúng chữ đã gõ. Cây bên
  trái có thêm nhóm Alias (action mới `aliases` = `_cat/aliases`, bỏ alias hệ thống), Shift+click thêm index vào danh
  sách, Enter ở ô lọc mở nguyên chữ đã gõ. Đích không phải một index đơn thì có chip "alias → 5 index · 1.2M docs"
  (bấm để sang Info, nơi liệt kê từng index và tổng). Thêm/bớt index trong danh sách thì **giữ** body query; đổi sang
  dữ liệu khác hẳn thì làm mới như trước. Tên tab gọn thành `đầu-tiên +2`. Server không đổi: `requireIndex` đã nhận
  danh sách phẩy. _Đã kiểm:_ `tsc`, hàm giải đích (`lib/esTarget.ts`) với dữ liệu giả. _Chưa kiểm:_ chưa bấm thử
  trong app thật với cluster thật; cluster chặn quyền `_cat/aliases` thì chỉ mất gợi ý alias (gõ tay vẫn chạy).

### Fixed

- **Kafka: không đọc được topic nén LZ4 ("LZ4 compression not implemented")** — kafkajs chỉ có sẵn GZIP, nên topic nén kiểu
  khác không xem / tìm được message nào; trước đây lỗi này bị giấu sau nhãn "truncated". Nay đọc được cả LZ4, Snappy và
  ZSTD (`lib/kafkaCodecs.ts`, không thêm thư viện; ZSTD cần Node ≥ 22.15). Gửi message vẫn ở dạng không nén.
  - Đã đọc thử topic LZ4 thật. Snappy và ZSTD mới kiểm bằng dữ liệu mẫu (`npm run check:kafka-codecs`).
- **Kafka: xem message báo "truncated (chạm giới hạn)" mà không rõ vì sao, và thiếu message khi partition đổi leader** —
  lượt đọc dùng mãi metadata cũ và nuốt lỗi broker, nên phần đọc từ broker đó mất lặng lẽ. Nay gặp lỗi thì làm mới
  metadata rồi đọc tiếp đúng chỗ dở (tối đa 3 lượt); không đọc được gì thì báo lỗi thật thay vì danh sách trống.
  - Nhãn nói đúng lý do: đủ số kết quả / đủ số message được quét / hết thời gian / partition nào không đọc được và lỗi gì.
    Kết quả vừa khít giới hạn mà đã đọc hết thì không còn báo thiếu.
  - Thời gian tối đa cho một lượt "Xem" tăng từ 10 lên 30 giây.
  - Tìm message: giao diện chờ tới 180 giây (trước 60), vì server được quét tới 120 giây — trước đây topic lớn báo
    timeout trước khi server kịp trả kết quả.
  - Kiểm bằng `npm run check:kafka-scan` (cluster giả). Chưa kiểm trên Kafka thật, chưa xem nhãn trong app.
- **Office › Excel: bật / tắt Wrap Text rồi lưu, mở lại file thì dòng vẫn cao như cũ (chữ bị che, trông như wrap chưa lưu).**
  Cờ wrap vẫn vào file, nhưng chiều cao dòng thì không: khi wrap, Univer giãn dòng bằng chiều cao tự động (`ah`), còn
  bước so bản chụp (`lib/sheetUniverDiff`) chỉ nhìn chiều cao đặt tay (`h`). Giờ so và ghi đúng chiều cao đang hiển thị.
  Hệ quả kèm theo: dòng nào Univer tự co / giãn sau khi sửa ô thì file cũng lưu theo đúng như đang thấy trên màn hình.
  Kiểm: `npm run check:univer-save` (thêm 2 ca wrap, chạy Univer headless). CHƯA bấm thử trong app thật. File đã lưu
  trước bản sửa này (có wrap nhưng thiếu chiều cao dòng) phải tắt / bật Wrap Text lại một lần rồi lưu.
- **Ảnh · bỏ mũ / vật che mặt bằng OpenAI: mặt thật không còn bị vẽ lại** — trước đây vùng vẽ ăn vào mặt
  nên bé ra thành người khác (trợ lý kiểm chấm 3–5/10 suốt 9 lượt). Nay phần mặt ĐANG NHÌN THẤY (mũi, miệng,
  cằm, khuyên tai) được tìm bằng SAM và khoá: OpenAI chỉ vẽ phần bị che (tóc, trán, mắt dưới vành mũ). Bóng
  vật cũ trên mặt được gỡ bằng tách tần số — nét lấy từ ảnh thật, ánh sáng lấy từ bản vẽ, có dò độ lệch
  giữa hai ảnh và bỏ qua khi bản vẽ lệch hẳn. Sửa luôn đường tối ngang mắt ở ranh giới (hai lớp mép mềm
  nhân vào nhau để sót 75% vành mũ). Đo lại ảnh bỏ mũ: **8/10, đạt ngay lượt đầu, 125 s**. Thêm
  `scripts/replay-cloud-face.ts` chạy lại khâu trộn từ ảnh debug, không tốn lượt OpenAI.

- **Ảnh › OpenAI: dùng model ảnh mới nhất; vẽ lại vùng cắt ngang mặt không còn "hai mũi".** App gắn
  cứng ưu tiên `gpt-image-2` nên khoá có `gpt-image-2.6-*` vẫn dùng bản cũ → giờ chọn bản số cao nhất
  (bỏ "mini", ưu tiên tên không kèm ngày): 2.6 nhanh hơn (~80–100 s so với ~170–300 s mỗi lượt bỏ mũ).
  Bỏ mũ bằng OpenAI ra mũi mới chồng mũi cũ ("hai miệng") vì OpenAI vẽ lại cả mặt mà app chỉ dán phần
  trong vùng mũ → giờ tìm mặt (SAM "face") chạm vùng và gộp PHẦN TRÊN mặt (trán → hết mũi) vào vùng vẽ,
  giữ miệng / cằm thật. Đã thử và bỏ: gộp cả mặt (mặt liền nhưng thành bé khác, 4–5/10);
  `input_fidelity: high` (gpt-image-2 / 2.6 không nhận — app tự gửi lại không kèm). Đo bằng bước kiểm
  mới: hết lỗi mặt chắp vá, nhưng vẫn 5/10 vì mắt / trán bị mũ che trong ảnh gốc nên phải đoán.
- **Ảnh › "Vẽ bằng OpenAI": báo thiếu khoá ngay từ đầu, không đòi gói model trên máy cho bước xoá / vẽ lại.**
  Trước chỉ kiểm khoá OpenAI khi có bước đổi tư thế → bước xoá / vẽ lại vùng / hoà mép thiếu khoá thì
  hỏng giữa chừng. Bước xoá / vẽ lại vùng do OpenAI vẽ cũng không còn bị chặn vì máy chưa tải gói
  model vẽ (chỉ cần công cụ chọn vùng). Kiểm bằng typecheck; chưa bấm thử trong app.
- **Ảnh › Ghép người: không còn đứng đè lên người có sẵn.** Khung trợ lý chọn thô nên người ghép
  hay đứng trước che nửa người khác (ảnh 2 bé: che 26% bạn áo đỏ). Giờ (không "behind") engine tìm
  người có sẵn; người ghép đè > 8% thì trượt ngang, giữ nguyên đường chân, tới chỗ đè ít nhất trong
  khoảng 1,2 bề ngang người ghép. Đo: đè 26% → 3%, bé đứng ngay cạnh bạn áo đỏ. Lời nhắc trợ lý cũng
  dặn không đặt khung đè mặt / thân người (riêng lời nhắc chưa đủ — 2 lần lập kế hoạch vẫn đè).
- **Ảnh › Ô "Đổi tư thế bằng OpenAI" hiện cả khi không có ảnh kèm.** Ca "tách 2 bạn ra và vẽ lại
  dáng đứng" lấy người ngay trong ảnh đang sửa (không ảnh kèm) → ô tick bị ẩn và app luôn vẽ trên máy
  (mặt méo). Giờ ô luôn hiện; ghi rõ phần ảnh nào sẽ gửi ra ngoài (quanh người cần đổi tư thế, từ ảnh
  kèm hoặc ảnh đang sửa); chỉ gửi khi kế hoạch có bước đổi tư thế. Handoff ghi kết luận: đổi tư thế
  dùng OpenAI. Chưa bấm thử trong app (tsc ổn; đường OpenAI + người trong ảnh đang sửa đã đo qua script).
- **Ảnh › Xoá người: vẽ lại nền lần 3 nhẹ hơn trước khi lùi về bản LaMa.** Đo 2026-12-22 (2 bé ngồi):
  mốc "người > 25% lõi" chặn đúng bé quỳ ở cả 2 lần vẽ lại (26%, 32%), nhưng lùi về LaMa thì chỗ xoá
  là một mảng nhoè lớn. Giờ thêm lần 3: vẽ 0,45, câu tả thêm "empty floor, empty space, nobody".
  Chạy lại (667 s): lần 3 không còn người — chỗ bé áo xanh thành một túi / gối vải nâu, chỗ bé váy tím
  có thêm hộp gỗ (đồ vật vẽ thêm, không phải người). Vùng xoá rất lớn (~30% ảnh) trên card 3 GB vẫn
  hay được lấp bằng đồ vật lạ.
- **Ảnh › Đổi tư thế qua OpenAI: giữ mặt OpenAI vẽ, không dán mặt thật; xoá người chặn "người kéo dài".**
  Đo 2026-12-22 (2 bé ngồi, gpt-image-2): OpenAI vẽ dáng đứng tốt và giữ nét mặt theo ảnh kèm, nhưng
  app dán thêm mặt gốc (nhỏ, đang cúi) phóng to lên → nhoè, méo. Giờ đường OpenAI trả luôn người OpenAI
  vẽ; chạy lại: mặt hai bé sắc nét, giống. Cùng lượt: vẽ lại nền chỗ xoá bé áo xanh kéo dài bé áo đỏ ở
  mép thành một bé quỳ — kiểm "người mới" so với bản LaMa không bắt (SAM gộp mảng nhoè vào bé áo đỏ).
  Thêm mốc: người chiếm > 25% lõi vùng xoá cũng bị chặn → vẽ lại. Mốc mới CHƯA đo (đang chạy lại xoá).
- **Ảnh › Hướng C (OpenAI) chạy được: tự chọn model ảnh có trong tài khoản.** App gắn cứng
  `gpt-image-1` → OpenAI trả 400 "The model 'gpt-image-1' does not exist" (2026-12-22), tưởng là khoá
  không có quyền tạo ảnh. Thật ra cả hai cấu hình đều có `gpt-image-2` (danh sách model của app chỉ
  hiện model chat nên không thấy). Giờ app hỏi `/models` (nhớ 10 phút), ưu tiên gpt-image-2 → 1.5 → 1 →
  bất kỳ gpt-image-*; không có thì báo rõ cách bật quyền. Kiểm: cả hai cấu hình chọn `gpt-image-2`.
- **Ảnh › script đo không tắt engine khi app đang dùng chung.** Từ khi app dùng lại engine đang chạy
  (thay vì bật cái thứ hai), lệnh của app và của script đo chạy xen nhau trong một engine (log
  2026-12-22: hai "Prompt executed" liền nhau, mỗi lệnh 100–160 s) — và script xong thì TẮT engine giữa
  chừng việc của app. Giờ trước khi tắt, script hỏi hàng đợi engine (`/queue`): còn việc thì để engine
  chạy, app tự tắt khi rảnh. Chưa thử trên engine (logic hỏi hàng đợi; tsc ổn).
- **Ảnh › Đổi tư thế: bỏ `faceDown` (đầu vẽ cúi theo mặt thật) — đo không có tác dụng.** Đo 2026-12-22
  (bé váy tím, 1016 s, máy thiếu RAM): thêm "head slightly bowed, looking down" vào câu vẽ, đầu vẽ vẫn
  nhìn thẳng (khung xương OpenPose ép mặt thẳng mạnh hơn chữ); mặt cúi dán lên vẫn nhoè. Đã gỡ trường,
  câu vẽ và hướng dẫn trợ lý.
- **Ảnh › Xoá người lớn trong ảnh: nền dựng lại rõ kệ / sàn, không còn mảng nhoè, không người lạ.**
  Đo 2026-12-22 trên ảnh "2 bé ngồi chơi" (xoá 2 bé, 529 s): trước đó chỗ xoá là một mảng sương nâu
  (vẽ lại ở 0,85 cũng không cứu được — lần thì vẫn nhoè, lần thì vẽ thêm người). Giờ: (1) lỗ ≥ 10% ảnh
  chạy LaMa ở 512 thay vì 1024 (1024 ra sương; 512 kéo dài được cạnh kệ), vẽ lại vẫn ở 0,6; (2) kiểm
  người mới đếm điểm là người ở bản vẽ lại mà KHÔNG là người ở bản LaMa (lấy hiệu hai tỉ lệ thì bỏ sót
  một bé SD vẽ nối vào cậu bé bên cạnh); (3) có người mới thì vẽ lại thêm một lần trước khi lùi về
  LaMa. Kết quả: hai bé được xoá sạch, kệ gỗ + sàn rõ; cậu bé bị che được vẽ nốt thân, thêm một hộp đồ
  chơi tự nhiên. Đã thử và bỏ: vẽ lại 0,85 cho vùng lớn.
- **Ảnh › Xoá vật rất lớn: vẽ lại nền mạnh hơn để có kệ / sàn thật thay vì mảng nhoè.** Đo
  2026-12-22: xoá bé ngồi gần máy (≥ 10% ảnh) trước kệ đồ chơi, bước vẽ lại nền ở 0,6 giữ mảng sương nâu
  của LaMa (chi tiết trong vùng ~75–80% viền quanh, không có cấu trúc kệ). Giờ vùng ≥ 10% ảnh vẽ lại ở
  0,85, câu tránh thêm "blurry, smudge, fog"; người mới do SD vẽ ra vẫn bị bước kiểm chặn (lùi về
  LaMa). CHƯA đo (đang chạy).
- **Ảnh › Xoá một người trong nhiều người: xoá đúng cả người; kiểm "người mới" không báo nhầm.** Đo
  2026-12-22 trên ca "tách 2 bạn ra, vẽ lại đứng": (1) xoá theo điểm trợ lý chỉ chỉ bắt 1% ảnh nên bé
  váy tím vẫn ngồi đó — ảnh ra có hai bé váy tím. Giờ khi có cả tên lẫn điểm, tìm MỌI người theo tên
  rồi lấy người chứa điểm; đo lại: bé váy tím được xoá hẳn. (2) Bước kiểm "người mới" sau khi vẽ lại
  nền đếm cả bé ngồi cạnh chạm vùng xoá → báo nhầm 48%, bỏ bản nền tốt. Giờ so với bản LaMa, chỉ phần
  người TĂNG thêm mới tính. Còn yếu: vùng xoá rộng trước kệ đồ chơi vẫn ra một mảng nhoè. Thử Hướng C
  (OpenAI, người dùng đồng ý 2026-12-22): khoá đang cấu hình không có model ảnh (`gpt-image-1` báo
  không tồn tại; chỉ có model chat) → chưa chạy được, chưa ảnh nào gửi ra ngoài.
- **Ảnh › Xoá người: không để lại người lạ do vẽ lại nền; dán mặt luôn có vùng giới hạn.** Gặp
  2026-12-21 (ca "tách 2 bạn ra, vẽ lại đứng"): bước vẽ lại nền sau khi xoá bé ngồi vẽ thêm một em bé
  tóc vàng lạ dù đã dặn tránh "person, child". Giờ sau khi vẽ lại nền, SAM tìm "person" trong lõi vùng
  vừa xoá (co mép để không tính người bên cạnh); có người chiếm > 6% thì bỏ bản vẽ, giữ bản LaMa. Cùng
  ca: một bé không tách được da mặt vẽ → mặt dán không có vùng giới hạn (đè tóc mái) và bỏ qua bước hoà
  mặt; giờ dùng elip mặt vẽ làm vùng dán khi không tách được da. CHƯA đo (đang chạy lại ca đó).
- **Ảnh › Đổi tư thế: đo lại ca "tách 2 bạn ra, vẽ lại đứng"; giữ tóc mái người vẽ.** Đo 2026-12-21
  trên đúng ảnh + yêu cầu gặp trong app (1555 s, ra 2 ảnh): hết hai bộ mắt mũi — bé váy tím phủ 75% →
  99% sau khi dời / nới mặt dán. Còn: mặt dán đè cả tóc mái người vẽ (trán "hói") → giờ phía trên
  đường mắt, điểm tối ít màu của ảnh vẽ (tóc) được giữ, không dán đè (CHƯA đo). Vẫn yếu (ghi ở
  handoff mục 8): kế hoạch cũ đặt bé đứng lên chảo đồ chơi; bước xoá dựng lại nền tự vẽ thêm một em bé
  lạ; mặt cúi vẫn nhoè.
- **Ảnh › Đổi tư thế: mặt dán không còn để lộ mắt / mũi của mặt vẽ (mặt "biến dạng").** Gặp
  2026-12-21 trong app ("tách 2 bạn ra và vẽ lại đứng", hai bé cúi mặt): mặt thật dán lệch sang
  phải, mắt của mặt vẽ lộ ra cạnh mặt thật → hai bộ mắt mũi chồng nhau. Giờ: (1) canh theo hai mắt
  chỉ khi mắt tìm được trên ảnh kèm cũng nằm ở dải hợp lý của khung mặt (mặt cúi, mắt gần nhắm hay
  bắt nhầm); (2) đo độ phủ của mặt dán trên lõi mặt vẽ (mắt → miệng), thiếu (< 85%) thì dời tâm mặt
  dán về tâm lõi rồi nới cỡ tới 1,35× tới khi phủ kín. Trợ lý được dặn đáy khung đặt người phải là
  sàn trống, không đè lên đồ vật (bé đứng trên bếp + chảo đồ chơi). Đã đo ở lượt này: dáng "giơ hai
  tay" ra đúng (339 s). CHƯA đo bản sửa mặt (đang chạy lại đúng ảnh + yêu cầu đó).
- **Ảnh › engine: app không bật engine thứ hai khi đã có engine đang chạy.** App chỉ dùng lại engine
  ghi trong file run; file đó chỉ nhớ engine bật sau cùng và mất khi engine ấy thoát, nên app có thể
  bật thêm engine cạnh một engine còn sống (server khác, script đo) → hai engine tranh GPU 3 GB +
  RAM (đo 2026-12-21: RAM còn 0,6 GB, mỗi bước vẽ 60–80 s thay vì ~1 s). Giờ trước khi bật, app tìm
  tiến trình ComfyUI dùng model của repo này (Windows) và dùng lại nó. Thử với engine đang chạy:
  tìm đúng tiến trình gốc và cổng.
- **Ảnh › Đổi tư thế: tô màu quần áo hiểu nhiều màu hơn, không xoá hoạ tiết.** Trước chỉ nhận ~14 tên
  màu cơ bản: "dark green" ra xanh lá thường, "maroon" / "mint" / "olive" / "jeans" không tô, áo kẻ
  sọc xanh trắng bị tô phẳng một màu xanh. Giờ thêm ~20 màu (maroon, olive, mint, teal, lavender,
  coral, mustard, charcoal, denim / jeans…), mã `#rrggbb`, từ bổ nghĩa dark / deep (tối hơn) và
  light / pale / pastel / baby (pha trắng); món có hoạ tiết (striped, plaid, floral, polka, print…)
  thì giữ nguyên bản SD vẽ. Kiểm 15 mô tả mẫu (không cần engine), `check:image` ổn.
- **Ảnh › script đo: không chạy chồng lên engine ảnh khác.** File run chỉ nhớ engine bật sau cùng;
  2026-12-21 một lượt đo bật engine thứ hai cạnh một engine không có trong file → RAM còn 0,6 GB, mỗi
  bước vẽ 60–80 s thay vì ~1 s, phải dừng giữa chừng. `check:image-auto` giờ quét tiến trình ComfyUI
  dùng model của repo (Windows) và dừng nếu có (trừ `--shared` / `--plan-only`); thử: thấy đúng
  engine đang chạy. Lượt đo đó kịp cho thấy: dáng "vẫy tay" mới ra đúng (tay giơ cao, xoè bàn tay, xa
  vành mũ) và `faceTurn` trái ra đầu quay ¾ — chưa có ảnh ghép cuối.
- **Ảnh › Đổi tư thế: dáng "vẫy tay" đưa tay ra xa đầu.** Đo 2026-12-21: khuỷu tay chỉ lệch khỏi vai
  một chút nên bàn tay sát đầu, SD vẽ thành tay chạm vành mũ chứ không vẫy. Giờ khuỷu đưa ra ngoài
  ngang vai, cẳng tay dựng lên, bàn tay xa đầu; câu mô tả nói rõ "vẫy chào, lòng bàn tay mở". CHƯA đo
  bản mới (lượt đo kèm quay đầu sang trái đang chạy).
- **Ảnh › Đổi tư thế: tô quần không còn sót dải màu cũ ở cạp.** Đo 2026-12-21 (bé trai giơ tay,
  500 s): SAM chỉ lấy nửa dưới quần short nên cạp quần còn một dải be dưới áo vàng. Giờ vùng SAM
  được nới sang các điểm liền kề cùng màu vải gốc (quần được nới lên trên hông khung xương một đoạn,
  vì cạp SD vẽ cao hơn); da và áo đã tô khác màu nên không lan sang. Kiểm lại trên 3 thân người đã
  vẽ (không cần engine): dải be hết, chân / tay không bị tô. Cùng lượt đo: dáng "wave" ra đúng tay
  giơ lên (bé chạm vành mũ, chưa hẳn là vẫy).
- **Ảnh › Đổi tư thế: đo bước hoà mặt; trợ lý báo trước khi mặt ảnh kèm khó ghép.** Đo 2026-12-21
  (bé trai đội mũ, 320 s): hoà mặt 0,3 an toàn nhưng gần như không đổi (viền mềm hơn chút, nét mặt
  giữ nguyên); tô áo / quần theo vùng SAM cũng chạy đúng trên ảnh này. Gốc của mặt "lộ ghép" là mặt
  ảnh kèm nghiêng 3/4 / nhỏ / mờ dán lên đầu vẽ nhìn thẳng → trợ lý giờ nói rõ trong lời giải thích
  và gợi ý đưa ảnh chụp người đó nhìn thẳng, rõ mặt (đo: trợ lý nêu đúng "nhỏ, hơi quay nghiêng, bị
  vành mũ che một phần").
- **Ảnh › Đổi tư thế: hoà nhẹ khuôn mặt vừa dán.** Mặt thật dán lên đầu vẽ lộ viền, nhoè, lệch tông
  (mọi lượt đo 2026-12-21). Giờ sau khi dán, vùng da mặt được "Hài hoà" nhẹ (vẽ lại 0,3; công cụ
  cắt vùng mặt ra phóng ~512 rồi vẽ) để liền viền và thêm chi tiết; ở mức này nét mặt thật giữ gần
  nguyên. Chỉ trên máy, khi có gói vẽ lại. CHƯA đo trên engine (đang chạy).
- **Ảnh › Đổi tư thế: quần áo trùng màu da (be, vàng nhạt, kaki) giờ tô đúng màu, giữ dáng.** Tách
  da / vải theo màu không làm được khi vải gần màu da; vẽ lại thì đổi kiểu áo hoặc mất quần. Giờ
  SAM tìm món đồ theo TÊN trên người vừa vẽ ("shirt" / "polo shirt" / "shorts" / "pants"… lấy từ mô
  tả), rồi tô màu mô tả trong đúng vùng đó (∩ người ∩ khung món đồ), giữ nếp sáng tối. Không tìm
  được thì về cách cũ. Đo 2026-12-21 (bạn ngồi phía trong ghế xe → đứng, 397 s): vùng áo / quần SAM
  tìm sạch; polo vàng nhạt → vàng tươi giữ dáng polo, quần be → trắng, không loang.
- **Ảnh › Đổi tư thế: vẽ lại món đồ không bao giờ làm mất quần áo.** Đo 2026-12-21 trên engine
  (bạn ngồi phía trong ghế xe → đứng): phép so màu bỏ đúng bản vẽ lại quần sai (669 s); nhưng ở mức
  vẽ lại 1,0 rồi 0,8, áo polo thành áo bà ba rộng, và một lượt vẽ lại quần trắng ra CHÂN TRẦN mà
  vẫn được nhận (da sáng gần trắng hơn quần be). Giờ: bản vẽ lại làm phần da trong lõi món đồ tăng
  > 10% thì bỏ; "Vẽ lại vùng chọn" nhận `strength` (0,5–1) và vẽ lại món đồ dùng 0,65; câu tránh có
  thêm "bare legs". Đo lượt cuối (462 s): áo ở 0,65 không đổi đủ màu → giữ bản SD vẽ (vàng nhạt,
  quần be), quần áo nguyên vẹn. Chưa có mức vẽ lại vừa đổi đúng màu vừa giữ dáng áo. Trợ lý được dặn
  dùng repose thay refCut khi ảnh kèm cắt ngang người mà chỗ ghép cần đứng đủ chân.
- **Ảnh › Đổi tư thế: hết áo tô loang; vẽ lại món đồ chỉ giữ khi ra đúng màu.** Đo 2026-12-21 (2
  bạn ghế xe, 771 s): làm nét trước khi phóng 1,5× cho người ghép nét hơn rõ (vành mũ, áo); nhưng
  áo vàng nhạt của bạn thứ hai bị tô loang ở hai bên thân (ô mẫu giữa ngực vẫn đạt) và vẽ lại quần
  ra áo dài xuống thay quần. Giờ: phép thử "ô mẫu bị nhận là da > 15%" xét cả THÂN món đồ; câu vẽ
  lại chỉ tả món đó (bỏ giày dép / mũ), có trọng số; sau khi vẽ lại, lõi vùng món đồ phải gần màu
  mô tả hơn trước, không thì giữ bản trước. Thử trên ảnh 5 người vẽ: áo loang → chuyển sang vẽ lại,
  4 người còn lại như cũ. Bước vẽ lại mới CHƯA đo trên engine (đang chạy).
- **Ảnh › Ghép / Đổi tư thế: làm nét chủ thể (Real-ESRGAN) trước khi phóng to.** Người ghép bị
  phóng > 1,3× (ảnh kèm nhỏ; người vẽ lại 576 px ghép vào ảnh lớn — đo 2026-12-21: 1,33–2,5×) thì
  nhoè hẳn so với cảnh. Giờ phần chủ thể (≤ 1,5 MP) qua Real-ESRGAN ×4 rồi mới thu về cỡ ghép; mảnh
  mặt thật bị phóng > 1,25× khi dán cũng vậy. Bước phụ trả ảnh thẳng (`resultOnly`), không thêm
  phiên bản. CHƯA đo trên engine (đang chạy).
- **Ảnh › Đổi tư thế: đo trên engine bản dán mặt mới; bỏ phần canh cỡ / chỗ theo vùng da.** Đo
  2026-12-21: chỉ-dán-lên-da-mặt-người-vẽ chạy đúng (mặt thật không còn phủ vành mũ, 370 s); canh
  theo vùng da (mục ngay dưới) làm mặt TO hơn và vẫn chạm vành mũ → bỏ, giữ canh theo khung / hai
  mắt. Xoay đầu khung xương theo `faceTurn` không làm SD vẽ đầu nghiêng (1 lượt) → thêm "head
  turned …, three-quarter view" vào câu vẽ (chưa đo). Đổi tư thế từ chính ảnh đang sửa + nhiều ảnh
  từ một ảnh chạy trọn: "tách 2 ảnh, mỗi bạn đứng" (ảnh 2 bạn ngồi ghế xe) → xoá cả hai (vùng 54%
  ảnh, ghế dựng lại khá thật) → 2 ảnh mỗi bạn đứng, 980 s; mặt bạn ngồi phía trong (nhỏ, bị che)
  ra nhoè.
- **Ảnh › Đổi tư thế: mặt thật không còn đè lên vành mũ / tóc của người vẽ, cỡ và chỗ theo vùng da.**
  Đo 2026-12-21 (hai bạn ngồi ghế xe → đứng): mặt dán phủ cả vành mũ cói, to và cao hơn mặt vẽ
  (khung mặt ảnh kèm ôm cả tay chống cằm). Giờ: chỉ dán lên DA MẶT người vẽ (`faceSkinMask` trên
  ảnh vẽ, viền mềm); không canh được theo hai mắt thì cỡ theo bề ngang da ở dải má, chỗ theo tâm
  vùng da hai bên (chặn 0,65–1,5× cỡ cũ). Thử trên ảnh 4 mặt vẽ: da mặt tách sạch, còn sót vài
  góc vành mũ nhỏ. CHƯA chạy trên engine với code này.
- **Ảnh › Đổi tư thế: mặt thật cắt theo VÙNG DA, không còn dán kèm vành mũ.** Trước đây mặt lấy
  bằng elip trong khung đã thu về vùng da: elip hẹp dần ở trên nên mặt dưới vành mũ mất một mắt,
  phía bên kia lại lẫn một mảng mũ vải kem (đo 2026-12-21). Giờ: elip cao tới đỉnh khung trợ lý ∩
  điểm có sắc độ gần mẫu da má / mũi (môi — đỏ hơn da — vẫn tính là mặt), lấp lỗ cho mắt / lông
  mày, bỏ sợi mỏng, giữ mảng lớn nhất; không chắc (da < 30% elip) thì giữ elip cũ. Đo: thử trên
  ảnh 2 ảnh kèm (bé trai đội mũ nghiêng 3/4: đủ hai mắt + miệng, hết vành mũ; bé gái cúi: như cũ);
  cả lượt 480 s. Mặt ảnh kèm nhỏ, mờ, nghiêng 3/4 thì dán lên mặt vẽ nhìn thẳng vẫn lộ rõ là ghép.
- **Ảnh › Đổi tư thế: áo trùng màu da cũng được VẼ LẠI đúng màu.** Bước vẽ lại riêng một món (SD 1.5
  inpaint, câu chỉ có món đó) giờ áp cho cả áo khi tô màu không chắc (áo be / vàng nhạt): vùng từ
  sát cổ tới hông trong matte, TRỪ cẳng tay + bàn tay (SD 1.5 vẽ lại tay rất dễ hỏng); mỗi món một
  lượt (gộp một câu hai màu thì lại tráo màu). Đo (ép chạy cả hai một lần): quần kaki → trắng, áo
  vàng nhạt → polo vàng tươi rõ cổ / viền tay (SD tự thêm một logo nhỏ), tay giữ nguyên; cả lượt
  438 s.
- **Ảnh › Đổi tư thế: quần SD vẽ sai màu da (cát, kaki) giờ được VẼ LẠI đúng màu.** Khi bước tô màu
  báo không chắc ở món quần (màu trùng da), engine cho SD 1.5 inpaint vẽ lại riêng vùng quần (khung
  xương hông → gối / mắt cá, trong matte tách người) với câu chỉ có quần (vd "white shorts"). Đo
  (ép chạy bước này một lần): quần kaki → quần trắng tự nhiên, có nếp và gấu, không loang; cả lượt
  749 s (thêm ~5–6 phút nạp model inpaint trên GTX 1050). `runTask` có thêm `resultOnly` — bước phụ
  trên ảnh tạm trả ảnh thẳng, không chèn phiên bản vào lịch sử ảnh người dùng (lần đầu chạy bước
  này đã báo "Không có phiên bản này" vì kết quả luôn lưu vào ảnh đang sửa).
  Tô áo giờ bắt đầu sát cổ (trước còn một dải vàng nhạt ngang vai) và bỏ điểm tối hẳn (tóc rủ cổ).
- **Ảnh › Đổi tư thế: tô màu quần áo không còn ra loang lổ.** Lượt đo mới (bé trai, quần SD vẽ màu
  cát) cho quần trắng / cát xen kẽ: khi viết lại bước tô ở lần trước đã lỡ bỏ chốt "tô ra loang thì
  thôi", và màu cát lệch màu da vừa đủ để lọt chốt "trùng sắc độ da". Chốt mới: các ô mẫu chắc chắn
  là vải mà bị phân loại > 15% là da thì không tô món đó. Thử lại trên 6 người SD đã vẽ: không còn ca
  loang; quần vàng → trắng vẫn tô được, quần cát / kaki và áo vàng sẫm thì để nguyên. Đã thử và bỏ
  (không thấy tác dụng): tìm gấu quần theo hàng ở hai ống chân (đoán gấu sớm ~60 px), và cấm SD màu
  áo lan xuống quần ("yellow shorts, beige shorts" — vẫn vẽ quần cát).
- **Ảnh › Đổi tư thế: canh mặt thật theo hai mắt (khi tìm chắc được).** Tìm hai mắt trên mặt ảnh
  kèm và mặt người vẽ (không gọi model: ứng viên là chỗ tối cục bộ, chấm theo độ tối + độ tương
  phản — mắt có tròng đen sát lòng trắng, bóng tai thì tối đều; chọn CẶP cách nhau 20–58% bề ngang,
  gần ngang hàng), rồi lấy cỡ + góc xoay + vị trí từ hai cặp mắt. Chặn: mắt người vẽ phải ở dải giữa
  khung mặt, góc ≤ 35°, cỡ không lệch quá 0,6–1,6 lần cách cũ; không chắc thì canh tâm khung như
  trước. Thử trên ảnh: 2/3 mặt SD vẽ tìm đúng, mặt thứ 3 tìm nhầm chỗ tối dưới vành mũ (bị chặn
  bởi dải giữa); mặt bé trai nghiêng, mờ trong ảnh kèm: không tìm chắc được mắt. Chạy cả quy
  trình 1 lần (bé gái mặt cúi, 339 s): mắt trong ảnh kèm cũng không tìm chắc được → vẫn canh tâm
  như cũ, kết quả không đổi. Chưa gặp ca canh theo mắt thật sự chạy.
- **Ảnh › Đổi tư thế: mặt thật không còn bị phóng quá cỡ.** Mặt dán "nhạt" ở các lượt trước thật
  ra là mặt bị phóng to và lệch, tràn qua tai xuống cổ áo, kèm vệt vành mũ của ảnh kèm: SAM "face"
  trên người vừa vẽ ôm cả vành mũ rộng nên tưởng mặt rất to. Giờ khung SAM rộng hơn 1,4 lần cỡ mặt
  dự kiến hoặc lệch tâm đầu thì bỏ, dùng khung theo khung xương (đầu luôn nằm đúng chỗ khung xương
  đặt); khung dự phòng canh đúng mũi khung xương (trước đặt cao hơn ~15 px). Thu khung theo màu da
  như phía ảnh kèm thì không được: phông be, mũ cói cùng khoảng màu da. Đo lại (314 s): mặt đúng
  cỡ, nằm gọn trong mặt vẽ; còn lệch vì mặt trong ảnh kèm nghiêng, ngước nhìn lên (mắt / miệng
  không trùng mặt vẽ nhìn thẳng).
- **Ảnh › Đổi tư thế: tô màu quần áo theo matte tách người; khung mặt bỏ mũ.** Chạy cả quy trình
  (trợ lý tự lập kế hoạch, bé trai áo vàng quần trắng) lộ hai lỗi:
  (1) phông SD vẽ cùng màu be với quần → đoán phông theo màu mép dòng bỏ gần hết quần, chỉ tô vài
  nếp thành vệt trắng. Giờ tách người bằng BiRefNet (~15 s) rồi chỉ tô trong matte; da / vải phân
  theo SẮC ĐỘ gần mẫu da (cẳng tay) hay mẫu vải (giữa thân / ngay dưới hông) hơn; vải trùng sắc độ
  da (be, kaki, vàng nhạt) thì không tô món đó (thử tô riêng giữa thân ra một mảng chữ nhật). Đo:
  quần nâu → trắng sạch; quần kaki + áo vàng nhạt thì để nguyên.
  (2) khung mặt trợ lý ôm cả chóp mũ (30% trên khung) → elip dán một mảng vải kem lên trán, mặt
  trông nhạt. Giờ khung mặt thu về vùng có da (bỏ dòng / cột gần như không có da) trước khi dán.
  Đo lại cả quy trình (443 s): áo vàng sẫm → vàng tươi sạch, không mảng; khung mặt đã bỏ chóp mũ,
  nhưng mặt dán vẫn sáng / nhạt hơn thân — chưa rõ nguyên nhân (ghi trong handoff mục 8).
- **Ảnh › Đổi tư thế: tô lại màu quần áo không còn vệt / lem da.** Bỏ da theo màu da THẬT của
  người vừa vẽ (lấy ở hai cẳng tay theo khung xương) và so theo sắc độ (tỉ lệ R:G:B) thay vì một
  khoảng màu da chung: nếp vải nâu cam trước bị coi là da nên còn vệt trên quần trắng; da trong
  bóng (mép đùi, kẽ tay) vẫn nhận đúng là da. Thử lại trên 3 người SD đã vẽ (không cần engine):
  quần trắng hết vệt, đầu gối / tay không bị tô; ca cố ý tô áo đỏ cho bé áo navy thì áo đỏ sạch,
  không lem ra tay.
- **Ảnh › Xoá người: chừa người bên cạnh.** Mask xoá được nới quanh người cần xoá nên hay lấn
  sang tay / chân / váy người đang chạm họ, rồi LaMa + SD vẽ lại chỗ đó thành một vật lạ trên tay
  người ta. Giờ khi xoá vùng ≥ 1% ảnh, engine tách từng người (ảnh nhãn SAM): người nằm ≥ 50% trong
  vùng là người bị xoá, người khác lấn vào vùng thì phần lấn (nở 2 px) được trừ ra. Đo trên GTX
  1050: xoá bé trai ngồi giữa hai bạn ở ảnh lớp học — chừa 2 người bên cạnh, đầu gối / váy bé
  gái bên trái và bé trai bên phải nguyên vẹn, trợ lý tự kiểm chấm đạt, 176 s (thêm ~20 s tìm
  người).
- **Ảnh › Đổi tư thế: tô lại màu áo / quần sau khi SD vẽ.** SD 1.5 không giữ được hai màu khác
  nhau cho áo và quần (màu áo lan xuống quần). Giờ vẽ xong thì server tô lại từng món theo màu
  trong `wearTop` / `wearBottom` (vd "white shorts" → trắng): vùng lấy từ khung xương, chỉ đổi
  điểm ảnh vải (bỏ da, bỏ phông theo màu hai mép từng dòng, bỏ thứ khác màu chủ đạo của món như
  mũ rơi cạnh chân), giữ sáng tối nếp vải; món đã gần đúng màu thì để nguyên. Đo trên GTX
  1050 (bé trai áo vàng quần trắng, 258 s): SD vẽ quần vàng → tô lại thành quần trắng, áo vàng
  giữ nguyên; bé gái áo navy quần đen SD đã vẽ đúng → không đụng. Còn sót: vài vệt nếp màu nâu
  cam (lọt khoảng màu da nên bị bỏ qua); đồ khác CÙNG màu nằm sát quần (mũ rơi cạnh chân) có thể
  bị tô theo.
- **Ảnh › Đổi tư thế: áo / quần mô tả riêng, mô tả người không còn màu.** Trợ lý giờ ghi áo
  (`wearTop`) và quần / váy + giày (`wearBottom`) riêng khỏi `look`; câu vẽ đặt mỗi món một cụm
  trọng số riêng. Màu trong `look` (vd "cream bucket hat") lan sang cả bộ đồ (đo: áo vàng quần
  trắng → cả bộ màu kem). Đã thử vẽ theo VÙNG khung xương (ConditioningSetArea): áp từ đầu thì
  SD vẽ cả một em bé tí hon trong vùng chân, áp muộn thì không đổi được màu → bỏ. Đo lại (bé
  trai áo vàng quần trắng, 296 s): áo đúng vàng, nhưng quần cũng thành vàng — SD 1.5 vẫn chưa
  giữ được hai màu khác nhau cho áo và quần.
- **Ảnh › "Xoá tất cả …" đã đo:** "xoá tất cả các con bò đồ chơi màu đỏ" trên ảnh lớp học — cả
  4 con mất hẳn (trước đây chọn theo tên chỉ ra 1), mặt bàn dựng lại liền mạch, trợ lý tự kiểm
  chấm đạt, 190 s.
- **Ảnh › "Đứng sau" xét TỪNG người, "xoá tất cả …" xoá đủ, đổi tư thế lấy đúng viền mặt.**
  Node mới `DevBoxMaskLabels` gộp mask từng vật SAM tìm được thành một ảnh nhãn (mỗi vật một mức
  xám) để server tách lại từng người:
  - Ghép đứng sau: người có sẵn chạm nhau không còn bị gộp một khối (người hàng sau chạm vai hàng
    trước trước đây cũng bị coi là đứng trước). Đo: ảnh 5 bé + cô giáo + các bé ở xa tách được 11
    người, 5 người đứng trước, che 67% người ghép (gộp khối: 75%), 260 s.
  - Chọn theo tên khi trợ lý không đánh dấu "single" lấy tối đa 20 vật — trước đây luôn 1
    ("xoá tất cả quả bóng" chỉ xoá một quả). Chưa đo lại lượt xoá nhiều vật.
  - Đổi tư thế: SAM "face" giờ tìm ra mặt (trước luôn trả mặt bé khác). Nhưng viền mặt SAM lấy
    cả trán nên dán đè lên tóc mái người vẽ, lộ viền và má tái (đo) → khi trợ lý có khung mặt
    vẫn dùng elip như cũ; SAM chỉ dùng khi không có khung.
- **Ảnh › Chọn theo tên chỉ trả MỘT vật dù ảnh có nhiều.** Node chọn (SAM 3) đọc số vật tối đa
  từ cú pháp "tên:N" của bộ mã hoá chữ; không ghi N thì là 1 — "person" trên ảnh 5 bé chỉ ra 1
  bé, "face" trả mặt của bé KHÁC nên bị loại (lý do "SAM không tìm ra mặt" ở bước đổi tư thế).
  Thêm tuỳ chọn số vật tối đa + ngưỡng cho bước chọn; dấu ":" / "," trong tên bị bỏ để khỏi hiểu
  nhầm thành cú pháp. Các chỗ chọn đang dùng vẫn giữ 1 vật (chưa đo lại với nhiều vật).
- **Ảnh › Ghép người: quần áo tối không còn bạc màu khi ghép vào cảnh sáng.** Khớp độ sáng
  trước đây CỘNG một lượng cố định vào mọi điểm ảnh → đồ đen / navy thành xám xanh. Giờ NHÂN
  theo tỉ lệ (như chỉnh phơi sáng), ám màu giảm dần ở vùng tối. Đo trên GTX 1050: áo navy giữ
  đúng navy, quần đen vẫn đen (ghép đổi tư thế, 262 s).
- **Ảnh › Ghép người thấy đủ chân: bóng tiếp đất tự bật.** Thử ghép một bé đứng thấy cả bàn chân vào giữa sàn lớp học
  (trợ lý tự lập kế hoạch): trợ lý để `"shadow": false` nên bé trông lơ lửng; vòng tự kiểm thấy lỗi. Giờ server tự bật
  bóng khi chủ thể không bị cắt ở dưới và chân không sát mép dưới ảnh; bóng đo theo bề ngang BÀN CHÂN (6% hàng dưới
  cùng), hai lớp: loang mềm + lõi tối sát chân. Đo lại cùng kế hoạch (`shadow: false`): có bóng dưới chân; 165 s,
  VRAM 2534 MB. Còn yếu: ảnh kèm chụp từ trên cao nên bàn chân chúi xuống, ghép vào cảnh máy ảnh ngang tầm vẫn hơi
  như đang nhón / lơ lửng — lệch góc máy không sửa được khi không vẽ lại người.
- **Ảnh › Script đo không còn dùng chung / tắt engine của app.** 2026-12-18 14:36 app desktop thật của người dùng bật
  engine (sidecar `next start -p 3211`) và đang dùng tab Ảnh, thì `check:image-auto` của agent NHẬN luôn engine đó
  (`ensureRunning` đọc `.devbox-run.json`) — hai bên tranh GPU / RAM, bước vẽ lại chậm tới 33–57 s/bước — và nếu chạy
  xong bình thường thì `stopEngine` sẽ TẮT engine giữa phiên người dùng. Giờ `check:image-auto` / `check:image` dừng ngay
  khi engine của tiến trình khác đang chạy (`foreignEnginePid`), trừ khi thêm `--shared` (và khi đó không tắt engine).
  Đã kiểm: script báo "Engine (pid …) đang chạy cho app" và không đụng engine. Có thể đây cũng là nguồn của các lần
  "engine dừng giữa chừng" không rõ lý do trước đó (app và script cùng bật / tắt một engine) — chưa chứng minh.
  Phiên dùng thật của người dùng trong `engine.log` (14:36–14:44: xoá vật, chọn vùng, vẽ lại) không có lỗi.
- **Ảnh › Vòng tự kiểm của trợ lý nhận số đo của engine.** Trước đây trợ lý chỉ thấy ảnh trước / sau: khi một bước
  chọn nhầm vật (thẻ tên) nó chỉ thấy "gần như không khác" và tăng mức. Giờ server ghi kèm: chỉnh vóc dáng — vùng người
  cao bao nhiêu % ảnh, phủ bao nhiêu %, bao nhiêu % điểm ảnh thay đổi; xoá / vẽ lại — vùng phủ bao nhiêu % ảnh. Câu hỏi
  tự kiểm nhận số đo đó (đánh dấu là dữ liệu đo) và được dặn: vùng quá nhỏ = chọn nhầm → đổi "point" / "target", đừng
  chỉ tăng mức. Đo trên ảnh các bé đứng: trợ lý đọc "vùng cao 70% ảnh" → biết chọn đúng, chỉ tăng mức 8% → 15% và giữ
  điểm; trợ lý lập kế hoạch cũng tự tránh thẻ tên. Chưa có lượt chọn nhầm thật để thấy trợ lý đổi điểm.
- **Ảnh: báo rõ khi chạy chậm vì máy thiếu RAM.** Log engine mới (2026-12-18) cho thấy một lượt xoá người mất 524 s:
  engine khởi động chỉ 20 s, nhưng bước vẽ lại nền chạy 21,4 s/bước (bình thường 1,8 s) vì máy còn ~1 GB RAM trống —
  card 3 GB không chứa hết model nên trọng số bị kéo qua bộ nhớ ảo trên ổ HDD. Giờ bước lặp chậm hơn 8 s mà RAM trống
  dưới 2 GB thì thanh tiến độ ghi "máy thiếu RAM (còn N MB trống) nên chạy chậm — đóng bớt ứng dụng sẽ nhanh hơn" và
  ghi một dòng vào `engine.log`. Chưa thấy dòng này trên giao diện thật.
- **Ảnh › Thử xoá / ghép người trên ảnh khác** (trợ lý tự lập kế hoạch): xoá bé trai đứng sát mép phải trong hàng các
  bé khoác vai nhau → mất hẳn, nền cỏ + khung leo dựng lại hợp lý; tay bé gái từng đặt lên vai bé trai giờ cầm một vật
  vàng hơi lạ, người lớn phía sau bị vẽ lại dáng khác. Ghép một bé đang đứng sang ảnh lớp học → viền sạch, lật ngang
  nhìn vào lớp, đúng cỡ tiền cảnh (257 s). Giới hạn: bé trong ảnh kèm bị khung cắt ngang ống chân nên luôn được neo ở
  mép dưới ảnh (đứng trên bàn vàng tiền cảnh, che một con bò) — không thể "đứng giữa sàn" mà không lộ chân cụt.
- **Ảnh › Chỉnh vóc dáng chỉ bóp cái thẻ tên**: thử trên ảnh các bé ĐỨNG xếp hàng, tay đặt vai nhau (trợ lý tự lập
  kế hoạch): bé gái tóc dài thon đúng, nhưng bé trai ngoài cùng gần như không đổi kể cả khi trợ lý tự tăng lên 20% —
  điểm trợ lý chỉ rơi đúng thẻ tên trên ngực nên SAM chọn cái thẻ. Giờ vùng phải cao ≥ 15% ảnh mới coi là một người,
  không thì thử theo tên và chỉ giữ mảng liền chứa / gần điểm (không lấy cả hàng); trợ lý được dặn tránh đặt điểm vào
  thẻ / logo. Đo lại: bé trai thon 15%, mặt + mũ giữ nguyên, bé bên cạnh không đổi. Vòng tự kiểm của trợ lý đã thấy
  "gần như không khác" nhưng chỉ biết tăng mức — chưa có cách tự đổi điểm chọn.
- **Ảnh › Chỉnh vóc dáng cả người làm bè mặt**: thử "đầy 10%" cả người thì mặt cũng bè ra (đổi diện mạo) và bé
  ngồi sát bên bị kéo méo. Giờ chỉnh cả người thì chừa phần đầu (17% chiều cao trên cùng, chuyển mượt ở cổ); trợ lý
  chỉ đặt `band` phủ mặt khi yêu cầu nói rõ. Tầm ảnh hưởng hai bên giảm từ 2,2 xuống 1,6 lần nửa bề ngang người.
  Đo lại: mặt giữ đúng bề rộng, thân + tay đầy ra; 17 s. Chế độ chỉ chỉnh một dải (chân bé váy tím, thon 15%) cũng
  đã chạy; khác biệt nhẹ, chưa thử với người đứng.
- **Ảnh: log engine luôn ghi ra file** `data/comfyui/engine.log` (giờ máy, quá 2 MB thì đổi sang `engine.log.1`), kèm
  dòng `[devbox]` khi engine thoát ("tắt chủ động" / "NGOÀI Ý MUỐN" + RAM trống) và khi engine không trả lời. Lần
  "engine dừng giữa chừng" tới sẽ có log để tìm nguyên nhân thật.
- **Ảnh: "Engine dừng giữa chừng" báo nhầm.** Lỗi này tái hiện lần 2 (2026-12-18), cùng ở bước nạp LaMa, chạy lại
  thì được. Server kết luận engine chết sau 4 lần hỏi `/history` trượt (~10–40 s im lặng) — mà engine nạp model từ
  ổ HDD hay khi Windows đẩy RAM xuống đĩa có thể im lâu hơn thế dù vẫn sống. Giờ hỏi trượt thì kiểm tiến trình:
  còn sống thì chờ tiếp (thanh tiến độ ghi "engine đang bận (Ns không trả lời, vẫn chạy)"), chỉ báo lỗi khi tiến
  trình đã thoát hoặc im quá 3 phút. Chưa bắt được log của một lượt hỏng nên chưa CHẮC đây là nguyên nhân; engine
  chết thật thì vẫn báo như cũ.
- **Ảnh › Xoá người còn để lại bóng đồ vật**: bước vẽ lại nền sau khi xoá giờ cấm thêm (negative prompt, tuỳ chọn
  `avoid` chỉ server đặt) người / bóng / đồ chơi / mảng tối. Đo lại cùng ảnh: hết bóng tối hình đồ chơi, chỗ bé trai
  thành vách gỗ + giỏ + giá để đồ; 197 s (engine khởi động lạnh).
- **Ảnh: bật engine sớm hơn** khi chắc chắn sắp dùng AI — bấm "Làm giúp" (engine khởi động song song lúc trợ lý lập
  kế hoạch) hoặc đưa ảnh kèm vào. Mở ảnh thôi thì vẫn KHÔNG bật (engine chiếm vài GB RAM); không dùng thì vẫn tự tắt
  sau 10 phút. Chưa bấm thử trong giao diện.
- **Ảnh › IC-Light không còn đổi màu da** (vẫn TẮT mặc định, `DEVBOX_RELIGHT=1` để bật): chỉ lấy tỉ lệ độ sáng
  mờ(relight)/mờ(gốc), chuẩn hoá trung bình trong người = 1, kẹp 0,7–1,3, nhân đều 3 kênh. Đo cùng ảnh: màu trung
  bình vùng mặt gần như không đổi (R/G/B 107,9/97,7/83,4 → 107,2/97,0/83,1), độ sáng lệch trung bình 15/255 theo
  hướng đèn (dưới-phải tối hơn), mặt giữ đúng người; tổng 310 s (engine khởi động lạnh), VRAM 2854 MB. Hiệu quả
  còn nhẹ, chưa đáng thêm ~1 phút mỗi lần ghép nên chưa bật.
- **Ảnh › Ghép người cầm đồ trong suốt**: BiRefNet cho túi ni-lông trong tay alpha 0 / loãng nên cảnh mới lộ qua
  (vệt đen của bếp giữa túi). Lỗ kín nhỏ (< 0,5% diện tích người) được lấp đặc, alpha loãng nằm xa nền bên ngoài cũng
  làm đặc, giữ màu ảnh kèm; khe lớn (giữa tay và người) và viền tóc giữ nguyên. Đo lại: túi hiện như ảnh gốc. Chưa
  thử: ly thuỷ tinh / kính đeo mắt, người có khe tay nhỏ hơn ngưỡng (sẽ bị lấp thành nền cũ).
- **Ảnh › Làm giúp chạy trọn trong giao diện** lần đầu (next dev + Edge headless): gõ "thon hơn một chút + xoá bé
  trai phía sau" → kế hoạch 2 bước hiện trong ô Trợ lý → thanh tiến độ "Bước 1/2 · … Khởi động engine" → 3 phiên
  bản (xoá, vẽ lại nền, thon 8%), kết quả đúng. Mất ~12,5 phút vì máy chỉ còn ~1 GB RAM trống (riêng `next dev`
  thử chiếm 5,2 GB) nên engine khởi động lạnh rất lâu; Edge headless tắt giữa chừng nên không chụp được màn hình
  kết quả trong giao diện (kết quả kiểm trên file phiên bản).
- **Ảnh › Ghép chủ thể bị ám màu**: bước khớp màu chỉnh riêng từng kênh R/G/B theo cảnh, mà màu trung bình của
  người ghép do quần áo quyết định (áo vàng) nên tóc đen bị đẩy sang xanh. Giờ khớp độ sáng đầy đủ, màu chỉ nhích
  25% về tông cảnh (tối đa ±10). Đo lại cùng ảnh: tóc về nâu đen, da ấm theo đèn phòng; 120 s. Còn: túi ni-lông
  trong tay bé trong suốt một phần nên lộ vệt đen của bếp phía sau.
- **Ảnh › Làm giúp có trợ lý thật** cho "thon hơn một chút + xoá bé trai phía sau": trợ lý tự chọn `remove` (kèm
  mô tả nền) rồi `reshape` 0,08 chỉ ở dải thân + tay, tự kiểm ĐẠT; 106 s, VRAM 2413 MB. Mới chạy bằng script,
  chưa bấm trong app.
- **Ảnh › Xoá người**: LaMa lấp vùng lớn (vd một bé trai trước kệ gỗ) bằng một mảng nhoè nâu xám. Vật xoá
  phủ từ 3% ảnh trở lên giờ được vẽ lại bằng SD (mức 0,6) theo mô tả phần nền phía sau (trợ lý kèm
  `prompt`); bản LaMa giữ làm phiên bản riêng để lùi. Đo: 78 s, VRAM 2445 MB, ra tủ gỗ + đồ chơi hợp
  cảnh; còn một mảng tối mờ nhỏ không rõ hình. Lượt đầu engine chết lúc nạp LaMa ("hết RAM"), chạy lại
  thì được, không tái hiện được.
- **Ảnh › Nền vẽ mới bị mềm**: nền vẽ ở ~512 px rồi phóng ×4,3. Giờ thu bản vẽ về cỡ đã vẽ, cho Real-ESRGAN
  dựng lại chi tiết rồi chỉ thay phần nền (chủ thể giữ nguyên). Đo: ảnh 2560×1920, 113 s tổng, VRAM
  2766 MB; viền cây rõ hơn, hơi có vệt "tranh vẽ". Chưa thử trên CPU.
- `DEVBOX_ENGINE_LOG=<file>` (chỉ cho script đo): ghi trọn log engine ra file.
- **Ảnh: engine không còn bị huỷ khi khởi động chậm, và báo rõ đang chậm vì sao.** Bấm thử "Làm giúp" trong giao
  diện thật (2026-12-18): trợ lý lập kế hoạch đúng, nhưng engine đứng ở "Khởi động engine (lần đầu mất chừng nửa
  phút)…" rồi báo "Engine không trả lời sau 300s". Tìm ra nguyên nhân bằng stack dump của Python: engine **không
  treo**, nó đang nạp thư viện (torch → sympy) và kẹt ở bước đọc file. Ổ E: của máy thử là **HDD**. `.venv` của engine
  có hàng chục nghìn file nhỏ, nên khi cache file của Windows bị đẩy ra (máy thiếu RAM) thì đọc lại mất vài phút: đo
  được 206 s, lúc đĩa bận còn hơn 300 s. Trong khi đó, lúc còn cache thì chỉ khoảng 15 s.
  - `START_TIMEOUT_MS` từ 300 s lên 900 s. Engine chết thật thì sự kiện `exit` vẫn báo ngay.
  - Dòng trạng thái: sau 60 s đổi thành "Khởi động engine lâu hơn thường lệ (Ns) — đang nạp thư viện từ ổ đĩa…",
    thay cho câu "nửa phút" không đúng.
  - Ô yêu cầu của Trợ lý cao 3 dòng, chữ gợi ý không còn bị cắt.
  Lượt `check:image-auto` báo "Hỏng" không rõ lý do hôm qua rất có thể cũng là lỗi này.
  _Đã kiểm:_ `tsc`. Bấm thử giao diện qua `next dev` riêng + Edge headless: mở ảnh, chọn ảnh kèm, gõ yêu cầu, bấm
  Làm giúp. Thấy đúng thumbnail ảnh kèm, nút "Dừng (đang lập kế hoạch…)", kế hoạch 1 bước có `refCut`, thanh tiến độ.
  _Chưa kiểm:_ chưa chạy hết một lượt Làm giúp trong giao diện tới lúc có ảnh (engine kẹt vì đĩa chậm). Chưa thử dòng
  trạng thái mới trên giao diện. Muốn engine luôn nhanh thì nên để engine trên SSD (ổ C:): chưa làm, cần người dùng
  quyết định.
- **Ảnh › Làm nét ×2 ảnh lớn: hơn 10 phút → 4,7 phút trên GTX 1050.** Model chỉ có ×4, nên ×2 từng làm bằng cách
  dựng ×4 rồi thu một nửa: ảnh 12 MP thành 192 MP ở giữa, chạy quá 10 phút chưa xong (đo 2026-12-18). Ảnh trên
  4 MP (`UPSCALE_HALF_INPUT_PIXELS`) giờ được thu vào ½ rồi mới ×4: model chỉ xử lý ¼ số điểm ảnh. Ảnh nhỏ giữ cách
  cũ (nét hơn). _Đã kiểm:_ `tsc`. Chạy thật trên ảnh 3000×4000: 283 s, ra 6000×8000, đỉnh VRAM 2942 MB. _Chưa kiểm:_
  chưa so độ nét hai cách bằng mắt trên cùng ảnh. Bản "Nhanh" với ảnh lớn chưa đo. 4,7 phút vẫn lâu.
- **Ảnh › Làm giúp › Thay nền bằng ảnh kèm: trước đây không đổi gì.** Nhánh `source: "attached"` chưa từng chạy thật.
  Lượt đầu tiên (2026-12-18) cho ra ảnh y hệt ảnh gốc, vì `removeAlpha().joinChannel()` trong cùng pipeline sharp làm
  mất alpha, chủ thể thành đặc và che kín nền mới. Giờ tách RGB ra buffer thô trước rồi mới ghép alpha, và khử quầng
  viền (`defringe`) như bước ghép. _Đã kiểm:_ `tsc`. Chạy thật trên GTX 1050 (2560×1920): nền được thay, 80 s, đỉnh
  VRAM 2512 MB. _Chưa kiểm:_ mới một cặp ảnh. Có một lượt chạy báo "Hỏng" ngay sau khi engine khởi động, không tái
  hiện được (chạy lại và chạy với engine nguội đều được), không còn log.
- **IC-Light: thử bỏ phần "dời sáng chung" — không được, vẫn tắt.** Đo trên ảnh thử: IC-Light nâng cả chủ thể
  (R +31, G +21), nên da nhợt. Bỏ phần dời trung bình thì mặt lại xám xanh, vì IC-Light dồn độ sáng vào mặt. Chưa có
  cách chỉnh nào đạt.

- **Ảnh › Làm giúp › Ghép người bị vật che (mép bàn…): hết "nửa người lơ lửng".** Bước insert có thêm trường
  `refCut`: hai điểm trên ẢNH KÈM chỉ đường thân người bị vật che (đường được phép xiên). Server bỏ mọi thứ dưới
  đường đó (kể cả đồ đặt trên bàn trước người, như cái rổ) và neo đường cắt vào mép dưới ảnh đang sửa. Không đoán
  được bằng hình dạng matte: đã thử hai cách (đường đáy thẳng, bề ngang tụt đột ngột) trên ảnh thật và cả hai đều
  trượt, vì mép bàn xiên và cái rổ dính liền với thân. Vì vậy trợ lý là bên chỉ đường cắt. Ảnh kèm giờ cũng được
  gửi kèm lưới toạ độ. `DEVBOX_IMAGE_DEBUG_DIR` (chỉ cho script kiểm tra) lưu matte của ảnh kèm.
  _Đã kiểm:_ `tsc`. `check:image-auto` trọn luồng trên GTX 1050 với ảnh thật 1920×2560: trợ lý tự trả `refCut`,
  các bé được neo ở mép dưới. Vòng tự kiểm chấm "quá nhỏ" rồi chạy lại với khung to hơn: đây là lần đầu vòng tự sửa
  chạy thật. Khoảng 1 phút mỗi vòng. _Chưa kiểm:_ chỉ mới thử một cặp ảnh. Viền tóc vẫn còn hơi sáng.

### Added

- **Ảnh › gói "Ánh sáng theo cảnh" (IC-Light, chỉ GPU NVIDIA từ 3 GB).** Sau bước "Ghép chủ thể" của Làm giúp, nếu
  máy có gói này, engine vẽ lại ánh sáng / tông của chủ thể theo nền bằng IC-Light fbc (`autoRelight`, node
  `DevBoxICLight`). Node phỏng theo huchenlei/ComfyUI-IC-Light (Apache-2.0); trọng số diff 1,7 GB giữ ở CPU cho card
  nhỏ. Server chỉ lấy phần tần số thấp của thay đổi (ánh sáng), còn chi tiết giữ nguyên từ ảnh gốc, nên mặt người
  không bị vẽ lại. Gói gồm IC-Light fbc (1,72 GB, Apache-2.0) và DreamShaper 8 thường (2,13 GB) làm nền. Trường
  `relightPrompt` của bước insert để trợ lý mô tả chủ thể.
  File IC-Light gốc dùng khoá kiểu diffusers, nên `UNETLoader` báo "Could not detect model type" (lượt chạy đầu
  hỏng ở đây). Node giờ tự đọc file và đổi khoá bằng `comfy.utils.unet_to_diffusers` của UNet nền (khớp 686/686
  tensor), có cache trong RAM.
  _Đã kiểm:_ `tsc`. Chạy thật trên GTX 1050 3 GB (ghép + ánh sáng + hoà mép, ảnh 1920×2560): 176 s, đỉnh VRAM 2824 MB,
  mặt giữ đúng nét. _Chưa đạt:_ với cặp ảnh thử, da mặt các bé sáng và nhợt hơn thay vì ấm theo đèn phòng. Chưa
  chỉnh mức áp (đang 0,9) hay prompt ánh sáng. Mới thử một cặp ảnh. Chưa bấm thử nút tải gói trong app.
  **Đang tạm tắt** (`toolState('relight')` báo chưa sẵn sàng) cho tới khi chỉnh xong chất lượng. Bật lại để đo:
  `DEVBOX_RELIGHT=1`.

- **Ảnh › Làm giúp › Ghép người từ ảnh kèm: hết cảnh "nửa người lơ lửng", mặt mờ, viền quầng.** Xem trên một lượt
  ghép thật (ảnh 1920×2560, GTX 1050 3 GB): GPU và engine chạy đúng (cu126, fp16). Lỗi nằm ở luồng ghép:
  - Ảnh kèm cắt ngang người (chỉ có nửa trên) mà trợ lý vẫn đặt khung giữa ảnh, khiến nửa người đè lên đồ vật.
    Server giờ dò chủ thể bị khung ảnh cắt ở mép nào (`cutEdges`) và ép mép đó dính mép ảnh: đáy khung = đáy ảnh.
    Khung cao thêm nên chủ thể cũng to lên theo phối cảnh tiền cảnh.
  - Trợ lý hay thêm bước "Hài hoà" trùm cả người vừa ghép. SD 1.5 trên GPU nhỏ vẽ vùng đó ở 512 rồi phóng lên,
    nên mặt mờ và đổi nét. `executeAuto` giờ giữ mask chủ thể đã ghép / giữ lại, và mọi bước xoá / vẽ / hài hoà
    sau đó đều chừa phần bên trong. Bước nằm gọn trong chủ thể thì bỏ qua, có ghi chú.
  - Khớp tông: thay "nhân gain mũ 0,35" (quá nhẹ) bằng khớp trung bình + độ tương phản từng kênh theo vùng quanh
    chỗ đặt (`matchTone`, dời 70%, có kẹp).
  - Khử quầng nền cũ ở viền tóc (`defringe`): pixel alpha loãng lấy màu ước lượng từ phần đặc bên trong.
  _Đã kiểm:_ `tsc`. Chạy `check:image-auto --plan` trên GTX 1050, phát lại đúng kế hoạch đã cho ra ảnh xấu (insert
  khung góc dưới phải + harmonize trùm các bé): bước Hài hoà giờ chừa mặt các bé (mặt giữ nét). Chủ thể chạm mép
  phải của ảnh kèm thì được dồn sát lề phải. Tổng 406 s, đỉnh VRAM 2738 MB. _Chưa đạt / chưa kiểm:_ ảnh kèm thử có
  người bị **mép bàn che** chứ không bị khung ảnh cắt, nên `cutEdges` không bắt được và các bé vẫn "lơ lửng".
  Cần thêm cách nhận ra người bị đồ vật che, hoặc bắt trợ lý chọn khung lại. Chưa xem riêng hiệu quả khử quầng và
  khớp tông trên nhiều ảnh. Chưa thử trong app thật. Chưa làm relight bằng IC-Light (người dùng đã chọn, chưa kịp).
  Luồng 2 bước mất ~7 phút trên card 3 GB, chậm.

- **Office › PowerPoint: mở / sửa / trình chiếu file `.pptx` với giao diện kiểu Microsoft PowerPoint.** Loại tab
  thứ ba "▶ Trình chiếu" cạnh Bảng tính và Văn bản. Thả file `.pptx` vào app, hoặc mở bằng "Open with" từ Explorer
  (đã thêm `pptx` vào danh sách đuôi file ở `open_with.rs`, `lifecycle.rs` và bộ cài NSIS), cũng mở thẳng vào tab này.
  - Thanh tiêu đề cam, ribbon File · Home · Insert · Slide Show · View (dùng chung khung ribbon với Excel / Word).
    Cột thumbnail bên trái, slide lớn ở giữa, ô ghi chú bên dưới, thanh trạng thái có "Slide N of M", Notes,
    Normal / Slide Sorter, nút trình chiếu và zoom.
  - Vẽ slide bằng DOM, đúng vị trí và kiểu chữ được kế thừa theo chuỗi theme → master → layout → slide. Vẽ được nền
    (màu / ảnh), ảnh, hình cơ bản (chữ nhật, bo góc, elip, tam giác, mũi tên…), đường kẻ, nhóm hình, bảng (chỉ xem),
    bullet, cỡ chữ autofit. Biểu đồ / SmartArt / video chỉ hiện khung có tên.
  - Sửa: bấm chọn ô chữ, bấm lần nữa (hoặc nhấp đúp, Enter, F2) để gõ. Enter tách đoạn, Shift+Enter xuống dòng.
    Ribbon áp định dạng cho **cả ô**: font, cỡ chữ, tăng / giảm cỡ, B / I / U (cả Ctrl+B/I/U), màu chữ, căn lề.
    Thêm slide (Ctrl+M, gallery chọn layout), nhân bản (Ctrl+D), xoá, ẩn / hiện, kéo thả đổi thứ tự trong cột
    thumbnail và Slide Sorter, menu chuột phải. Hoàn tác / làm lại (Ctrl+Z / Ctrl+Y). Ghi chú người thuyết trình.
  - Trình chiếu toàn màn hình: F5 từ đầu, Shift+F5 từ slide đang xem. Phím mũi tên / Space / PageDown / bấm chuột để
    sang slide, Esc để thoát. Slide bị ẩn sẽ được bỏ qua, có màn hình "End of slide show".
  - File › New tạo file `.pptx` trắng 16:9: theme Office, 4 layout (Title Slide, Title and Content, Title Only, Blank),
    có notes master, một slide tiêu đề.
  - Lưu kiểu **vá đúng chỗ đổi** (`/api/slides`, `lib/pptxClient.ts`): server đọc lại file, kiểm mtime, chỉ ghi lại
    slide có chữ / định dạng / ghi chú đổi, cùng `presentation.xml` khi thứ tự hoặc số slide đổi. Đoạn chữ không
    đổi giữ nguyên XML. Đoạn bị sửa giữ định dạng của đoạn / run đầu cũ. Ảnh, biểu đồ, hiệu ứng, chuyển cảnh giữ
    nguyên byte. Nhân bản slide có biểu đồ / SmartArt thì chép riêng các part đó, để PowerPoint không đòi "repair".
    Ô có trường tự động (số trang, ngày) hay công thức thì chỉ xem. Từ chối `.ppt`, `.pptm`, `.potx` kèm lời
    giải thích. Trần dung lượng 80 MB (Word / Excel vẫn 20 MB). Ghi log `PPTX_AUDIT`.
  _Đã kiểm:_ `tsc`. Thêm `npm run check:pptx-edit`: tạo file trắng, sửa chữ, đậm và màu, thêm slide từ layout,
  nhân bản, ghi chú, đổi thứ tự, xoá, chặn lưu khi mtime cũ, toàn vẹn gói. Chạy kèm bản sao 2 file thật
  (8 và 10 slide): lưu chỉ đổi đúng slide đã sửa và `presentation.xml`. File sau khi lưu mở được bằng python-pptx,
  đúng chữ, layout và ghi chú. Chụp màn hình qua Edge headless với `next dev` riêng (cổng 3301): mở file thật,
  chọn / gõ / bấm ra ngoài, Ctrl+I, Ctrl+S (XML giữ `sz` / `b` gốc), gallery layout, Enter tách đoạn, ghi chú,
  Ctrl+D, Slide Sorter, F5 + mũi tên + Esc, trang File, menu chuột phải → Delete + Ctrl+Z, cửa sổ 1100 px.
  _Chưa kiểm:_ chưa mở file đã lưu bằng Microsoft PowerPoint thật (máy kiểm thử không có Office / LibreOffice).
  Chưa thử kéo thả đổi thứ tự bằng chuột thật (chỉ thử ở phía server). Chưa bấm thử trong app desktop thật
  (WebView2, fullscreen của trình chiếu). Chưa thử file có ảnh EMF/WMF, video, hay file nhiều trăm slide.
  `cargo test` đạt (28 test).

- **Office › Excel: chỉ còn MỘT giao diện, kiểu Microsoft Excel (Univer).** Bỏ hẳn "lưới tự dựng" từng là mặc định:
  nó vẽ sai khi có dòng / cột cố định (chữ dòng 1 lấn sang dòng 2, dòng 14–16 bị che sau dòng tiêu đề), và hai giao
  diện giữ thay đổi chưa lưu ở hai nơi khác nhau. Mở file `.xlsx` / `.csv` giờ vào thẳng giao diện Univer, không còn
  nút "🧪 Giao diện Excel mới" / "Classic grid". Nâng cấp kèm theo:
  - Thanh tiêu đề xanh như Excel bản desktop: Lưu / Hoàn tác / Làm lại bên trái, tên file ở giữa, bên phải là
    "N unsaved changes" (hoặc "✓ Saved") và **một** nút Save duy nhất. Trước đây có hai nút Save ở hai chỗ.
  - Ribbon thu gọn từng nhóm như Excel: cửa sổ hẹp thì nhóm không đủ chỗ (Editing, Cells, Styles, Number…) thành một
    nút mang tên nhóm, bấm ra đúng nhóm đó. Trước đây cả đám bị dồn vào một nút "…". Word dùng chung khung ribbon nên
    cũng được thu gọn kiểu này.
  - Trang File kiểu backstage, phủ cả vùng bảng tính: **Info** (đường dẫn đầy đủ + nút Copy path, dung lượng, số ô,
    lưu được gì / chưa lưu được gì), **New**, **Open** (Browse + danh sách file gần đây), Save, Reload from disk,
    Open in desktop Excel, **Close** (về màn hình chào). Esc để quay lại.
  - Bỏ tab Draw (không có chức năng nào). Màn hình chào mới; danh sách "Mở gần đây" có nút ✕ để bỏ từng file.
  - Dọn code: `SheetWorkspace.tsx` từ ~2.960 dòng còn ~370 dòng (chỉ là phần vỏ). Xoá `SheetFormatBar.tsx`,
    `lib/sheetFill.ts`, `lib/formulaEval.ts`. Nút chọn màu tách ra `components/ColorPicker.tsx`. Route
    `/api/sheet` giữ nguyên.
  _Đã kiểm:_ `tsc`, `check:univer`, `check:univer-load`, `check:univer-save`. Chụp màn hình qua Edge headless với
  `next dev` riêng (cổng 3301): mở file mẫu, ribbon ở 1700 px và 1100 px, bấm nhóm thu gọn, trang File (Info / Open),
  Back về bảng, gõ một ô → "1 unsaved change" → Ctrl+S → OK → file trên đĩa đổi, tiêu đề về "Saved". _Chưa kiểm:_
  chưa bấm thử trong app desktop thật. Ribbon Word với kiểu thu gọn mới chưa xem. Gói `fast-formula-parser` (chỉ lưới
  cũ dùng) vẫn còn trong `package.json`.

- **Xuất Excel (Mongo / ES / PG): chèn cột vào vị trí bất kỳ.** Rê chuột vào khe giữa hai dòng cột (hoặc mép trên dòng
  đầu) → hiện vạch ngang + nút **+**; bấm là có một dòng cột trống đúng chỗ đó, con trỏ nằm sẵn ở ô "Tên cột". Thứ tự
  dòng trong bảng là thứ tự cột trong file nên không phải xoá rồi khai lại. "+ Thêm cột" vẫn thêm vào cuối (tooltip
  của nó chỉ cách chèn giữa). Dòng vừa chèn muốn thành cột tính toán thì bấm `ƒ+` như mọi dòng trống khác.
  _Đã kiểm:_ `tsc`, `check:export-map` (thêm 5 ca cho `insertColumnAt`). _Chưa kiểm:_ chưa rê / bấm thử khe chèn
  trong app thật (độ dễ trúng chuột, màu ở giao diện sáng).

- **Xuất Excel: nối chuỗi A → B → C** (nối tiếp từ một phép nối sang bảng / index thứ ba, thứ tư…). Ở phép nối C, ô
  "Khoá ở dữ liệu đang xuất" giờ nhận cả field của phép nối khác — chọn `~b.companyId` từ gợi ý (field của các phép
  nối đã khai hiện ngay dưới field của dữ liệu đang xuất). C vẫn là phép nối thường: tên ngắn riêng, cột viết
  `~c.name`, dùng trong hàm như cũ. Dưới ô khoá và trên thanh thu gọn có dòng báo đường đi
  (`dữ liệu đang xuất → ~b → ~c`). Nút 🔗 "tra sang bảng khác" bật cho cả cột `~b.x` nên tra tiếp chỉ một lần bấm.
  - App tự lo: phép nối cho khoá chạy trước (khai theo thứ tự nào cũng được); chỉ dùng cột của C thì B vẫn chạy và
    field khoá của B vẫn được tải; đổi tên ngắn của B thì khoá của C đi theo; nối vòng / trỏ vào phép nối chưa khai /
    lấy khoá từ cột Σ thì báo lỗi ngay ở phép nối. Dòng "thử khớp trên dòng mẫu" và cột Σ thống kê cũng đi được qua chuỗi.
  - Mô hình PHẲNG có chủ ý: một dòng khớp NHIỀU bản ghi B thì các bản ghi C của chúng gộp chung vào một ô (không giữ
    cặp B nào – C nào). Tra cứu 1-1 (đơn → khách → công ty) không bị ảnh hưởng.
  - Tiện thể: khoá là list lồng list (list bản ghi, mỗi bản ghi có list id) giờ được trải hết thay vì bị bỏ qua.
  _Đã kiểm:_ `tsc`, `check:export-stats` (thêm 4 ca: thứ tự chạy, lỗi cấu hình, nối thật qua fetch giả lập, B rỗng thì
  C không gửi request), `check:export-map`, `check:export-drafts`. _Chưa kiểm:_ chưa bấm thử trong app thật với
  database thật (gợi ý ô khoá, dòng thử khớp, 🔗 trên cột `~b.x`, xuất file).

- **Xuất Excel (Mongo / ES / PG): kéo thả đổi vị trí cột.** Mỗi dòng cột có tay nắm `⠿` ở đầu dòng: giữ chuột kéo lên /
  xuống, vạch sáng báo chỗ sẽ thả (trước / sau cột nào), nhả chuột là cột về đúng chỗ đó; cấu hình của cột (định dạng,
  đổi giá trị, hàm…) đi theo nguyên vẹn. Bảng dài thì kéo sát mép trên / dưới để tự cuộn; `Esc` khi đang kéo = huỷ.
  Bàn phím: bấm vào tay nắm rồi `↑` / `↓` để dời từng bậc. Làm bằng pointer event, không dùng drag & drop HTML5 (trong
  vỏ Tauri / WebView2 sự kiện drag bị lớp nhận file thả vào cửa sổ giữ mất).
  _Đã kiểm:_ `tsc`, `check:export-map` (thêm 8 ca cho `moveColumn`). _Chưa kiểm:_ chưa kéo thử trong app thật (cảm
  giác kéo, tự cuộn, vạch báo chỗ thả).

- **Automation › Lịch kiểm tra** (port module "Lịch kiểm tra" của vhs-infrastructure-monitor): theo lịch chạy truy
  vấn CHỈ ĐỌC trên Elasticsearch / PostgreSQL / MongoDB → hàm phân tích có sẵn trong mã nguồn (mỗi dòng một dữ kiện,
  gom nhóm & đếm, IP đăng nhập nhiều tenant) → luật nếu/thì khớp đầu tiên + "ngược lại" → sự kiện.
  - Sự kiện đi chung `infra.metric` / `infra.recovered` với watch (`watchId` = `chk:<id>`, thêm field `checkId`,
    `checkType`, `checkKey`, `checkEvents`, `checkWindow`), nên quy tắc, kênh dự phòng, log và báo cáo Sự cố dùng lại
    nguyên vẹn; mỗi sự cố có `incidentId` riêng (theo Check, theo key, hoặc lỗi chạy).
  - Hai cách báo: **sự kiện** (mỗi key một lần trong khoảng chống trùng) và **trạng thái** (còn vi phạm là còn báo,
    hết N lần chạy sạch thì hồi phục; gộp cả lịch hoặc mỗi key một sự cố). Lỗi chạy N lần liên tiếp → "lịch kiểm tra
    KHÔNG chạy được" một lần mỗi đợt, chạy lại được thì báo.
  - Cửa sổ quét "từ lần chạy trước" (không hở, không chồng; lần lỗi không tiến mốc; lỡ nhịp chạy bù có trần) hoặc
    trượt N phút; lùi mốc cuối chờ dữ liệu trễ. Lịch: mỗi N phút hoặc giờ cố định theo thứ trong tuần.
  - Đọc qua đúng các đường chỉ-đọc sẵn có: ES `search`/scroll (cấm script), PG transaction READ ONLY + chỉ nhận
    SELECT/WITH bọc trong subselect LIMIT, Mongo find/aggregate (cấm `$where`/`$out`/`$merge`). Quá 50.000 dòng là
    lỗi, không cắt bớt âm thầm. Biến `{{window.*}}`, `{{param.*}}`, `{{nguồnTrước.field}}` thay MỘT lượt (gồm bản
    sửa fc9b145: dữ liệu đọc được chứa `{{…}}` không kéo thêm biến, không phá chuỗi JSON / literal SQL).
  - Chỉ cửa sổ giữ lease runner mới chạy theo lịch; trạng thái (mốc, chống trùng, sự cố mở, 20 lần chạy gần nhất) ghi
    ở `automation-checks-state.json` để sống qua mở lại app / đổi leader. Tắt mặc định (`checksEnabled`).
  - Tab mới 🗓 Lịch kiểm tra: danh sách + trình soạn (nguồn, tham số, luật dạng form — nhóm lồng nhau sửa JSON —, lịch,
    cách báo), **Thử chạy** bản nháp (không tiến mốc, không phát), **Chạy ngay** bản đã lưu, lịch sử chạy, quên mốc quét.
  _Đã kiểm:_ `tsc`, `check:checks` (41 ca, mới: thay biến chống injection, luật, type phân tích, lịch/cửa sổ, máy trạng
  thái event/state/lỗi, sự kiện Automation, normalize), `check:incidents`, `check:monitor`, `check:rate`,
  `check:channel-health`, `check:kafka-stall`, `check:automation` (ngoài lỗi `minio.buckets` có sẵn).
  _Chưa kiểm:_ chạy thật trên ES/PG/Mongo; giao diện tab mới (sáng/tối); `next build`.

- **Log & báo cáo: đếm SỰ CỐ thay vì đếm dòng log + bỏ nhiễu lúc mở app** (port luật đếm của báo cáo sự cố bên
  vhs-infrastructure-monitor).
  - Trước đây báo cáo đếm dòng log: một sự cố kéo dài 2 giờ, nhắc mỗi 5 phút thành ~24 "lần", hai quy tắc cùng bắt
    một watch thì nhân đôi. Nay watcher gắn **mã sự cố** (`incidentId` = watch + lúc bắt đầu vượt ngưỡng, field mới
    dùng được trong template) cho mọi tin của cùng một lần vượt ngưỡng; báo cáo gộp theo mã đó.
  - Báo cáo mới **Sự cố** (mặc định): số sự cố, số tin, tổng thời gian ảnh hưởng, lâu nhất, chưa hồi phục, mức độ —
    theo watch × kết nối. **Thời gian tồn tại sự cố** và **Watch nhảy liên tục** cũng gộp theo sự cố. "Watch ồn nhất"
    giữ nguyên (đếm tin) và ghi rõ là đếm tin.
  - Sự cố bắt đầu **và** tự hết trong 5 phút đầu sau khi watcher chạy (mở app) là nhiễu khởi động
    (`startupNoise` = 1 trên tin hồi phục): không đếm, không tính thời gian; báo cáo ghi số đã bỏ. Còn lỗi sau 5 phút
    thì vẫn là sự cố thật.
  - Sự cố bắt đầu từ trước khoảng xem: không đếm là sự cố mới nhưng vẫn tính thời gian ảnh hưởng. Dòng log cũ chưa
    có mã sự cố vẫn đếm theo từng dòng như trước.
  _Đã kiểm:_ `tsc`, `check:incidents` (14 ca, mới), `check:automation` (catalog khớp emission, ngoài lỗi `minio.buckets`
  có sẵn), `check:monitor`, `check:rate`, `check:channel-health`, `check:kafka-stall`.
  _Chưa kiểm:_ chạy báo cáo trên MongoDB thật; giao diện bảng Sự cố; `next build`.

- **Theo dõi hạ tầng: cảnh báo "không có số liệu" + mức gác cho watch tốc độ** (port từ vhs-infrastructure-monitor).
  - Watch không đọc được chỉ số trong khi kết nối vẫn trả lời (probe đổi định dạng, mất quyền đọc, exporter thôi trả
    chỉ số) trước đây chỉ im lặng — trông y hệt watch khoẻ. Nay quá N phút (mặc định 30, 0 = tắt; ô ở đầu danh sách
    Theo dõi) → phát sự kiện "KHÔNG có số liệu" mức Cảnh báo (`alertType` `<stack>.nodata`); đọc được lại → sự kiện
    "đã có số liệu lại" (`infra.recovered`, theo cờ báo hồi phục của watch). Mất kết nối không tính (đã có watch `up`).
    Danh sách watch hiện nhãn "⚠ không có số liệu N phút".
  - Watch tốc độ có ô **Mức gác**: chỉ báo khi giá trị gốc hiện tại đã chạm mức này theo chiều watch (tăng: ≥, giảm:
    ≤) — vd RAM tăng 25% → 36% trong 15 phút nhưng mức gác 70% thì không báo. Tin cảnh báo và mô tả watch nêu mức
    gác; mức gác nằm trong khoá chống trùng theo bậc ngưỡng.
  _Đã kiểm:_ `tsc`, `check:rate` (thêm 15 ca), `check:monitor`, `check:channel-health`, `check:kafka-stall`.
  _Chưa kiểm:_ watch thật mất chỉ số quá 30 phút trong app; ô Mức gác / ô số phút trên giao diện; `next build`.

- **Automation: sức khoẻ kênh gửi + kênh dự phòng** (port từ vhs-infrastructure-monitor). Trước đây kênh chết
  (token Telegram bị thu hồi, Zalo mất phiên, webhook đổi địa chỉ) chỉ để lại dòng "error" trong tab Hoạt động, và mọi
  cảnh báo qua nó âm thầm không tới ai.
  - Mỗi lần gửi thật (Telegram, gọi API, Zalo DOM, Zalo API, Kafka) được ghi vào kênh của nó. Dry-run, bị công tắc
    chặn hay chờ duyệt thì không tính. Lỗi liên tiếp ≥ N (mặc định 3) → kênh **hỏng**: toast khẩn (+ thông báo hệ điều
    hành nếu nhóm Hệ thống đã bật) và tin báo qua **kênh dự phòng**; gửi được lại → báo đã hoạt động lại.
  - Quy tắc có hành động gửi mà **mọi** hành động gửi đều lỗi → gửi cùng sự kiện qua kênh dự phòng (ghi vào tab Hoạt
    động là "gửi qua kênh dự phòng").
  - Tab mới **📮 Kênh gửi**: bảng tình trạng từng kênh (lỗi liên tiếp, lần gửi được cuối, lỗi gần nhất), số lần lỗi để
    coi là hỏng, chọn kênh dự phòng (Telegram / gọi API / Zalo). Nhãn kênh không lộ query, mật khẩu hay token.
  - Trạng thái nằm trong RAM của cửa sổ — mở lại app là đếm lại.
  _Đã kiểm:_ `tsc`, `check:channel-health` (18 ca, mới), `check:monitor`, `check:kafka-stall`, `check:rate`.
  _Chưa kiểm:_ gửi thật qua kênh hỏng / kênh dự phòng trong app; giao diện tab Kênh gửi; `next build`.

- **Kafka: "group đứng im" đo đúng hơn + báo group mất message do retention** (port từ vhs-infrastructure-monitor).
  - Chỉ báo đứng im khi đã đọc được message thật đang chờ. Trước đây hết ngân sách Fetch của vòng quét hoặc không đọc
    được thì lấy luôn "offset đứng yên bao lâu" — topic ít traffic có lag ảo bị báo "đứng 16 giờ".
  - Kết quả đọc gắn với offset: đọc một lần, các vòng sau dùng lại timestamp (trước đây vòng nào cũng Fetch lại).
    Lag ảo (chỉ control record) nhớ theo high-watermark, chỉ đọc lại khi có message mới.
  - Tách hai con số: **offset không nhích bao lâu** (consumer ngừng commit) và **tuổi message đầu đang chờ** (gồm cả
    thời gian nằm trong tồn đọng). Tin cảnh báo: `offset không nhích 10 phút · message đầu chờ 5 giờ tại t:3 …`.
    Bảng Lag ở tab Kafka, Phân tích và chi tiết Monitor hiện cả hai.
  - Offset commit nằm dưới log-start = message chưa đọc đã bị retention xoá → báo `MẤT N msg do retention`, chỉ số
    watch mới `retentionLostGroups`, luật vàng ở Monitor. Trước đây ca này bị đọc lỗi rồi rơi về số của cửa lọc.
  _Đã kiểm:_ `tsc`, `check:kafka-stall` (20 ca, mới), `check:monitor`, `check:kafka-diagnose`, `check:kafka-balance`,
  `check:kafka-cluster`, `check:rate`. `check:automation` vẫn đỏ ở `minio.buckets` thiếu alertCode — lỗi có sẵn, không
  thuộc thay đổi này.
  _Chưa kiểm:_ chạy với cụm Kafka thật; xem bảng Lag / Monitor trong app thật.

- **Mail: tìm thư (Zimbra và mọi hòm IMAP).**
  - Thanh tìm dưới tên thư mục: ô từ khoá (Enter để tìm, Esc để bỏ), chọn trường (Mọi trường / Tiêu đề / Người gửi /
    Người nhận / Nội dung), 📅 lọc khoảng ngày. Tìm bằng IMAP SEARCH trên server, nên ra cả thư cũ chưa tải về; kết
    quả mới nhất trước, mỗi trang 50 thư, có "Tải thêm kết quả". Đổi thư mục khi đang tìm thì tìm lại ở thư mục mới.
    Các nút xoá / spam / chuỗi hội thoại / lọc "Chưa đọc" dùng được trên kết quả. Action mới `search` ở `/api/mail`.
  - Tiếng Việt có dấu: Zimbra trả `BAD illegal character in quoted string` khi chuỗi tìm có byte UTF-8 trong ngoặc
    kép (cách imapflow gửi), và imapflow nuốt lỗi đó thành "không có kết quả". Nay chữ có dấu được gửi bằng IMAP
    literal (`searchUtf8` trong `lib/mailServer.ts`); server từ chối lệnh thì báo lỗi, không hiện "0 thư".
  _Đã kiểm:_ `tsc`, `next build`, chạy thật trên hòm Zimbra (3.428 thư INBOX): từng trường, chữ có dấu, khoảng ngày,
  trang 2; mỗi lần tìm ~0,5–0,7 giây.
  _Chưa kiểm:_ bấm thanh tìm trong app thật; hòm Gmail (token Google của hòm thử đã hết hạn).

- **MongoDB: Xuất Excel cho kết quả Aggregate** (trước chỉ có ở Find).
  - Nút "⬇ Xuất Excel" cạnh "▶ Aggregate", mở đúng hộp xuất của Find: tiêu đề, khai cột, pattern thời gian, tách
    dòng theo list, nối cột từ bảng khác, lưu cấu hình. Gợi ý cột lấy từ kết quả pipeline. Bản nháp cột nhớ riêng
    cho Aggregate (khoá phụ `#agg` của tab, đóng tab / dọn tab xử lý chung với khoá gốc).
  - Xuất TOÀN BỘ kết quả pipeline (tới 100.000 dòng, trần 150 MB, 120 giây), không chỉ 500 dòng đang hiện. Action
    mới `aggregateExport` chạy pipeline MỘT lần và duyệt cursor; không phân trang bằng `$skip` vì thứ tự đầu ra của
    `$group` / `$unwind` không cố định giữa các lần chạy (dễ trùng / sót dòng). Số dòng ở hộp xác nhận: lần chạy
    chưa chạm trần 500 thì dùng luôn số đó, chạm trần thì đếm bằng `$count` (action `aggregateCount`). Vẫn chặn
    `$out` / `$merge` như aggregate thường. Pipeline có `{{biến}}` mà đã sửa sau lần chạy cuối thì nhắc chạy lại.
  _Đã kiểm:_ `tsc`, `next build`, `check:export-drafts` (thêm ca khoá phụ), chạy thật trên DB dev (collection 7.000
  docs: xem 500 + capped, đếm 7.000, xuất trần 1.000 → đúng 1.000 dòng không trùng, `$group`, `$out` bị chặn).
  _Chưa kiểm:_ bấm nút và tải file .xlsx trong app thật.

- **Bấm link trong Zalo/Telegram: hộp "Mở liên kết" hiện lại được + 3 lựa chọn.**
  - Lỗi: hộp hỏi "mở ở đâu" vẫn mở nhưng nằm SAU webview Zalo (WebView2 vẽ đè lên HTML của trang chính) nên bấm
    link không thấy gì. Nay hộp giữ cờ `popup` của `useOverWebview` (đẩy riêng webview đi, thanh công cụ và tài khoản
    giữ nguyên) và lấy lại bàn phím từ guest (`focusHost`).
  - Ba lựa chọn: **1 🌐 Mở trong Browser của app**, **2 🧭 Mở bằng Chrome** (Chrome đang mở thì thành tab mới
    trong cửa sổ đó, chưa mở thì bật Chrome, máy không có Chrome thì dùng trình duyệt mặc định và báo rõ),
    **3 📋 Copy link**. Phím 1/2/3, ↑↓, Enter (lựa chọn lần trước), Esc. Link Google cần đăng nhập có thêm lối
    "Mở trong tab Links".
  - Lệnh IPC mới `ws_open_chrome` (`src-tauri/src/features/open_link.rs`): tìm chrome.exe qua App Paths (HKCU, HKLM)
    rồi các thư mục cài mặc định. Chỉ nhận URL http(s) không có khoảng trắng, để URL từ trang web không thành
    tham số dòng lệnh của Chrome.
  _Đã kiểm:_ `cargo test` (28, có test chặn URL lạ), `tsc`, `next build`. _Chưa kiểm:_ bấm link thật trong Zalo
  trên app (hộp nổi trên webview, Chrome nhận tab mới và được đưa lên trước).
  - Sửa: "Mở bằng Chrome" lại mở Edge. Exe đang chạy build ngày 08/12, trước khi có bước tự build lại Rust, nên
    không bao giờ tự lên bản có `ws_open_chrome`; UI thiếu lệnh đó thì rơi về `openExternal` (trình duyệt mặc định
    = Edge). Đã build tay exe một lần (từ nay mở lại app là tự build như quy tắc chung). Hộp chọn không còn lặng lẽ
    mở trình duyệt mặc định khi lõi app thiếu lệnh mở Chrome: báo "tắt hẳn app rồi mở lại để cập nhật".
    _Đã kiểm:_ `cargo build --release` (exe mới có `ws_open_chrome`), `tsc`. _Chưa kiểm:_ bấm thử trong app sau khi mở lại.

- **Công việc › Nhiệm vụ trọng tâm: việc con có trạng thái riêng + màu cho nhiệm vụ và việc con.**
  - Mỗi việc con có 4 trạng thái như nhiệm vụ (○ Chưa làm · ◐ Đang làm · ✓ Hoàn thành · ✕ Đã bỏ), màu riêng
    (bỏ trống = theo màu nhiệm vụ), ghi chú ngắn, đổi thứ tự ↑↓. Dán nhiều dòng vào ô thêm = thêm nhiều việc con một lần.
  - Ngay trên thẻ Kanban / dòng Bảng (bấm ▸): xem danh sách việc con, bấm nhãn tròn để đổi trạng thái, "＋ Việc con" để
    thêm nhanh, không cần mở hộp sửa. Thanh tiến độ chia màu (xong / đang làm), việc "đã bỏ" không tính vào tổng.
  - Nhiệm vụ có màu nhận diện (12 màu): viền trái + nền nhạt của thẻ, dòng bảng, hộp sửa. Đổi nhanh bằng chấm màu trên thẻ.
  - Việc con chuyển sang Đang làm / Xong mà nhiệm vụ còn "Chưa làm" → nhiệm vụ tự thành "Đang làm". Xong hết việc con
    thì thẻ hiện nút "Đóng nhiệm vụ" (không tự đóng).
  - Dữ liệu cũ (việc con chỉ có `done`) đọc lại đúng, không cần chuyển đổi. Vẫn lưu trường `done` cho tương thích.
  _Đã kiểm:_ `npm run check:focus` (17 kiểm tra, có đọc dữ liệu cũ, màu lạ, luật tự chuyển Đang làm), `tsc`, `next build`.
  - Sửa: chọn màu / trạng thái không ăn. Popover nằm trong `.modal` (backdrop-filter) và thẻ (transform khi hover) nên
    `position: fixed` bị lệch rồi bị overflow cắt mất. Nay popover render qua portal ra `<body>`. Gỡ style `button`
    chung (nền gradient, bóng phát sáng, `button.sm` làm chấm màu thành viên thuốc) cho các nút nhỏ; ô thêm việc con
    không còn cao 130px. Nút màu việc con trong hộp sửa thành ô màu + ▾, popover có tên màu và dấu ✓; chọn màu việc
    con được ngay trên thẻ (chấm hiện khi rê chuột).
    _Đã kiểm:_ trang xem thử với dữ liệu giả, bấm thật qua Chrome headless (CDP): popover nằm ở `<body>`, đổi màu nhiệm
    vụ / việc con trên thẻ, màu và trạng thái việc con trong hộp sửa, chế độ Bảng. _Chưa kiểm:_ trong app thật.
  - Sửa: Kanban không kéo thẻ được. Cửa sổ Tauri bật bộ bắt kéo-thả file (`WindowEvent::DragDrop` cho "thả file từ
    Explorer") nên WebView2 không đưa `dragover` / `drop` của HTML5 cho trang. Kéo thẻ nay dùng pointer events: giữ chuột
    kéo, bóng thẻ bay theo, cột đích viền nét đứt màu trạng thái + dòng "Thả để chuyển sang …", gần mép cột thì tự cuộn,
    Esc huỷ. Thêm nút trạng thái tròn ở đầu thẻ (thay ô tick) để đổi trạng thái bằng menu, không phải mở hộp sửa.
    _Đã kiểm:_ kéo thật qua Chrome headless (CDP): Chưa làm → Hoàn thành, Chưa làm → Đang làm, Đang làm → Chưa làm, Esc
    giữa chừng giữ nguyên, thả xong không mở hộp sửa, bấm thường vẫn mở hộp sửa, menu trạng thái trên thẻ. _Chưa kiểm:_
    trong app thật (WebView2).

- **Elastic / Mongo: chuột phải trong ô query → "🕘 Chèn thời gian…" (Alt+T).** Đang gõ `"range": {"createdDate": `
  thì khỏi phải đi nơi khác đổi `10:00:00 20/11/2026` ra epoch.
  - Drawer bên phải cho chọn: **Một mốc** (chèn một số) hoặc **Khoảng** (chèn `{"gte": t1, "lte": t2}`, Mongo
    `{"$gte", "$lte"}`); đơn vị **giây / millis**; múi giờ (mặc định giờ máy).
  - **Gợi ý nhanh** Hôm nay, Hôm qua, Tuần này, Tuần trước, Tháng này, Tháng trước. Một mốc thì chọn **Đầu ngày**
    (00:00:00.000) hay **Cuối ngày** (23:59:59.999). Kỳ luôn là trọn kỳ: "Tuần này" = thứ Hai 00:00 → Chủ Nhật 23:59:59.999,
    kể cả khi tuần chưa hết. Tuần bắt đầu thứ Hai.
  - **Nhập tay theo pattern** (mặc định `HH:mm:ss dd/MM/yyyy`, có sẵn vài mẫu). Không khớp pattern vẫn đọc được
    `2026-11-20 10:00`, `20/11/2026`, ISO có offset, hoặc số epoch dán vào. Mỗi ô hiện ngay epoch và thứ / ngày giờ để soát.
  - Mặc định tự đoán theo chỗ con trỏ: đứng sau `gte` / `$lt`… thì chèn một mốc (sau `lt` / `lte` thì mốc cuối ngày),
    đứng sau tên field thì chèn khoảng. Đơn vị nhớ theo connection + field. Pattern và múi giờ nhớ chung.
  - Có ở: Elastic › ô Body _search, Console (Monaco: mục đầu menu chuột phải); Mongo › Filter, Pipeline, tab Exec
    (Filter / Body), ô query Mongo trong hộp Biến truy vấn. Ô textarea của Mongo thay menu chuột phải mặc định bằng
    menu riêng: Chèn thời gian, Cắt, Copy, Dán, Chọn hết.
  _Đã kiểm:_ `npm run check:time-insert` (mốc 6 kỳ gợi ý, kể cả tháng 2 và tuần vắt qua năm; đọc pattern / chỉ ngày /
  số epoch; đoán field + toán tử với JSON ES và Mongo kiểu khoá không nháy; chuỗi chèn giây / millis), `tsc`,
  `next build`. _Chưa kiểm:_ bấm thử trong app thật (menu chuột phải Monaco, Dán qua clipboard trong WebView2).

- **Giọng nói › STT: thêm 9 mẫu nhà cung cấp nhận dạng giọng nói.** Ở ⚙ Nhà cung cấp (STT), trước chỉ có mẫu "kiểu
  OpenAI".
  - Dịch vụ: **Groq** (Whisper large-v3 turbo, có gói miễn phí), **Google Gemini** (chép lời bằng `gemini-2.5-flash`,
    lời nhắc sửa được ở biến `prompt`), **Google Cloud Speech-to-Text v1** (vi-VN, ≤ 1 phút), **Azure Speech** REST âm
    thanh ngắn (vi-VN, ≤ 60 giây), **FPT.AI**, **Deepgram Nova-2**, **ElevenLabs Scribe**.
  - Mã nguồn mở tự dựng: **speaches** (faster-whisper-server, cổng 8000) và **whisper.cpp server** (cổng 8080).
  - Hãng bắt buộc mã ngôn ngữ (Google, Azure, Deepgram) dùng biến riêng `lang` (mặc định tiếng Việt), vì `{{language}}`
    để trống khi chọn "Tự nhận diện". Âm thanh gửi nguyên file một lần, không cắt, nên giới hạn độ dài của từng hãng
    ghi ở nhãn mẫu.
  _Đã kiểm:_ `npm run check:speech-tts` (mỗi mẫu STT có gửi âm thanh; giả lập phản hồi từng hãng → `callStt` đọc ra
  đúng chữ, nối nhiều đoạn của Google / Gemini; URL không sót biến), `tsc`. _Chưa kiểm:_ gọi thật (chưa có khoá, chưa
  dựng máy chủ). Cấu hình theo tài liệu của hãng, có thể phải chỉnh tên model / trường.

- **Giọng nói › TTS: thêm mẫu nhà cung cấp Google Gemini TTS + ba máy chủ TTS mã nguồn mở tự dựng.**
  - **Google Gemini TTS** (`gemini-2.5-flash-preview-tts`, khoá AI Studio, có gói miễn phí, đọc được tiếng Việt, 30
    giọng: Kore, Puck…). Gemini trả PCM 16-bit 24 kHz thô (`audio/L16`) nên server bọc thêm header WAV (`pcmRate` ở
    `lib/speechProviderServer.ts`). Danh sách định dạng audio có thêm "PCM 16-bit thô 24 kHz (đổi sang WAV)".
  - **openai-edge-tts** (travisvn, Docker, cổng 5050): giọng Microsoft Edge, có `vi-VN-HoaiMyNeural` /
    `NamMinhNeural`, miễn phí. App không tự gọi dịch vụ Edge (lý do ở mục Piper bên dưới). Người dùng tự chạy máy chủ
    này thì dùng được qua mẫu.
  - **Kokoro-FastAPI** (cổng 8880, Kokoro 82M; chưa có tiếng Việt) và **openedai-speech** (cổng 8000, Piper / XTTS v2).
    Cả ba đều nói chuẩn OpenAI `/v1/audio/speech`.
  _Đã kiểm:_ `npm run check:speech-tts` (mọi mẫu qua `normalizeProvider`, body điền ra JSON hợp lệ, Gemini giả lập
  phản hồi → WAV 24 kHz đúng độ dài, gọi đúng model / giọng), `tsc`. _Chưa kiểm:_ gọi thật cả bốn mẫu (chưa có khoá
  Gemini, chưa dựng các máy chủ Docker). Cấu hình theo README của từng dự án.

- **Giọng nói › TTS: giọng đọc tiếng Việt chạy trên máy (Piper) + mẫu nhà cung cấp có giọng Việt tốt.**
  - Nhà cung cấp mới **"Piper tiếng Việt (giọng nữ vais1000) — chạy trên máy"** cạnh giọng Google, ở tab TTS, nút 🔊 Đọc
    của trợ lý và Import file. Miễn phí, chữ không rời máy. Chạy bằng `sherpa-onnx-node` (đã có cho STT) trong tiến trình con
    `scripts/tts-worker.cjs`, tự thoát khi rảnh 10 phút. sherpa-onnx 2.x không còn espeak nên chữ → âm vị qua
    `lexicon-vi.txt` (có thanh điệu) + luật chuẩn hoá `vietnamese_tn.fst` (đọc số, ngày tháng, giờ), cả hai do sherpa-onnx
    phát hành. Lần dùng đầu tải ~67 MB vào `data/models/` (client gọi `tts.prepare` rồi chờ, nút hiện "Đang tải model
    giọng đọc x%"), file `.tar.bz2` giải nén bằng `tar` có sẵn của Windows. Đo trên máy 6 nhân, 2 luồng: đọc ~4× nhanh
    hơn thời gian thực, ~270 MB RAM; mỗi lượt 400 ký tự để phần đầu ra tiếng sớm. Ra WAV 22 kHz.
  - Đã thử và **không** đưa vào: hai giọng Piper `vi_VN-25hours_single` / `vivos` (bộ token không có ký hiệu thanh điệu
    của từ điển → đọc mất dấu); Edge TTS (Microsoft đã thêm token chống dùng ngoài trình duyệt, các thư viện phải dịch
    ngược để vượt — dùng mẫu Azure chính thức thay, cùng giọng HoaiMy / NamMinh).
  - Mẫu điền sẵn mới ở ⚙ Nhà cung cấp (TTS): **FPT.AI v5** (giọng Bắc / Nam, trả link `async`), **Google Cloud TTS**
    (vi-VN Neural2 / Chirp 3 HD, base64), **Azure Speech** (vi-VN-HoaiMyNeural / NamMinhNeural, SSML), **ElevenLabs**
    (Flash v2.5, `language_code`), **VieNeu-TTS** tự dựng (mã nguồn mở, Docker, kiểu OpenAI `localhost:8000`). Khoá API
    người dùng tự dán.
  - Template nhà cung cấp có thêm bộ lọc `{{x|xml}}` (escape & < > " ' — để chữ có ký tự đặc biệt không làm vỡ SSML).
  - Phần tải model của `scripts/sherpa-worker.cjs` (STT) chuyển sang `scripts/model-fetch.cjs` dùng chung, thêm kiểu file
    tải từ URL ngoài Hugging Face / file nén.
  _Đã kiểm:_ `npm run check:speech-tts -- --run` (engine khớp worker, `ttsChoice`, `|xml`, mọi mẫu qua
  `normalizeProvider`, đọc thật một câu từ thư mục model trống), nghe lại bằng Whisper ra đúng chữ (kể cả số, ngày, giờ),
  `tsc`, `next build`. _Chưa kiểm:_ bấm thử trong app thật (tab TTS / trợ lý / Import file); các mẫu FPT.AI / Google /
  Azure / ElevenLabs / VieNeu chưa gọi thật (chưa có khoá) — cấu hình theo tài liệu của hãng, có thể phải chỉnh tên giọng;
  STT bằng model sherpa-onnx sau khi tách phần tải (chưa chạy lại tải model STT).

- **Xuất Excel: cột "Σ Thống kê từ nguồn khác" (đếm / tổng / trung bình / nhỏ nhất / lớn nhất / đếm giá trị khác
  nhau).** Mỗi dòng của file nhận một CON SỐ tính trên nguồn khác: đang xuất danh sách tenant (Mongo) thì thêm được cột
  "Số cuộc gọi tháng này", "Cuộc gọi lỗi", "Tổng phút gọi", "Lần gọi gần nhất" (ES `calls`), "Số agent đang hoạt
  động" (Mongo `users`)… Database tự đếm / cộng theo từng khoá, không kéo dòng về: ES `size: 0` + aggs `terms` theo
  khoá, Mongo `aggregate` `$group`, PG `COUNT(*) FILTER (WHERE …) … GROUP BY` — 200 khoá một lần hỏi, mọi chỉ số của
  một nguồn tính chung một lần (`lib/exportStats.ts`, thiết kế ở `docs/EXPORT-STATS-HANDOFF.md`).
  - Nút **"Σ Thống kê từ nguồn khác"** ở cả hàng nút dưới bảng cột và khung "Lấy thêm cột từ nơi khác". Thẻ cấu hình:
    chọn nguồn (bảng / index / collection bất kỳ, biến đã khai, hoặc tab query đang mở — đếm trên đúng tập tab đó lọc),
    cặp khoá, điều kiện chung, rồi các chỉ số. Mỗi chỉ số đọc như một câu: phép tính · field · "chỉ tính khi…" (điều
    kiện riêng) → cột `~alias.$tên`. **"＋ Thêm chỉ số cùng nguồn"** không phải khai lại kết nối / bảng / khoá.
  - Chỉ số **là cột bình thường** trong bảng cột (đổi tên, kéo thứ tự, định dạng) có huy hiệu **Σ** bấm để mở lại thẻ.
    Thêm chỉ số là có cột ngay; đổi phép tính / field / điều kiện / thời gian thì tên + tiêu đề cột tự theo (trừ tiêu đề
    đã sửa tay); bỏ chỉ số / bỏ nguồn thì bỏ cột của nó. Hàm của cột dùng `~alias.$count`.
  - **Khoảng thời gian bấm nhanh**: Tất cả · Hôm nay · 7 ngày · 30 ngày · Tháng này · Tháng trước · Tuỳ chọn — tính ra
    ngày cụ thể LÚC XUẤT theo giờ máy (cấu hình đã lưu dùng lại tháng sau vẫn đúng "Tháng này"); field thời gian lưu
    dạng ngày / epoch ms / epoch s.
  - **Xem trước giá trị thật** của 5 dòng đầu ngay trong thẻ ("VIHAT → 1,250"), kèm dòng thử khớp: không dòng nào có
    dữ liệu thì nhắc kiểm kiểu khoá (ObjectId ↔ chuỗi).
  - **Tách theo giá trị**: "Số cuộc gọi theo trạng thái" → bấm "Tạo cột theo giá trị" để app hỏi nguồn các giá trị
    đang có (tối đa 50, nhiều dòng nhất trước) và tạo mỗi giá trị một cột (`~alias.$tên.failed`).
  - Không có dòng khớp: đếm ra **0**, chỉ số khác để trống. Dòng có nhiều khoá (field list): đếm / tổng cộng dồn,
    nhỏ / lớn nhất lấy nhỏ / lớn nhất, trung bình tính lại = tổng ÷ số giá trị; đếm giá trị khác nhau cộng dồn theo khoá
    (≈). ES "đếm giá trị khác nhau" là gần đúng (`cardinality`). Biến Mongo dạng pipeline chỉ tính trên ≤ 500 dòng
    pipeline trả về (tính phía máy) — UI ghi rõ tại chỗ. ES: field khoá kiểu text tự thử lại với `.keyword`.
  - Định dạng cột mới **"Số nguyên (1,234)"** và **"Số 2 chữ số lẻ (1,234.56)"** (đếm / trung bình mặc định dùng hai
    định dạng này; ô vẫn là số thật, cộng / lọc được trong Excel).
  - Cấu hình cũ (đã lưu theo tên + bản nhớ theo tab) không có `mode` → chạy y như phép nối thường.
  _Đã kiểm:_ `npm run check:export-stats` (15 ca, giả lập backend: truy vấn gửi đi của ES / Mongo / PG, biến ES / PG /
  pipeline Mongo, tách giá trị, khoá list, thời gian, thử lại `.keyword`), các script xuất cũ (`check:es-vars`,
  `check:export-drafts`, `check:export-map`, `check:es-export`), `tsc`, `next build`. _Chưa kiểm:_ bấm thử trong app và
  chạy trên database thật (cú pháp `$cond` / `$regexMatch` của Mongo cần ≥ 4.2; `COUNT … FILTER` của PG cần ≥ 9.4).
  Field thời gian Mongo lưu dạng CHUỖI ISO thì chọn "Ngày" sẽ không khớp (so với kiểu Date) — chưa hỗ trợ.

- **Xuất Excel: thu gọn / mở rộng từng phép nối bảng.** Mỗi phép nối có thanh tiêu đề `▾ ~alias` — bấm để thu gọn
  thành một dòng tóm tắt (nguồn · `khoá = khoá` · số điều kiện lọc · số cột đã đưa vào file, kèm trạng thái: ⚠ lỗi cấu
  hình hoặc "18/20 dòng mẫu khớp"), bấm lần nữa để mở ra sửa. Có từ 2 phép nối thì thêm nút "Thu gọn tất cả" / "Mở
  rộng tất cả". Khung thu gọn vẫn giữ nguyên (chỉ ẩn) nên mở lại không phải tải lại field; bấm 🔗 ở bảng cột tới một
  phép nối đang thu gọn thì nó tự mở ra.
  _Đã kiểm:_ `tsc`, `next build`. _Chưa kiểm:_ bấm thử trong app.

### Fixed

- **Ảnh › Cài engine: thấy được đang cài tới đâu, và biết khi nào xong.** Trước đây bấm "Cài engine" xong chỉ có chấm
  vàng "Đang cài…" suốt 10–15 phút. Nhật ký thì vỡ vụn: output được cắt theo từng mẩu dữ liệu chứ không theo dòng, nên
  "Downloading kornia (2.1MiB)" thành ba dòng. Giờ hộp thoại Engine có khung tiến độ: bước đang làm ("Bước 3: Cài torch
  (cu126)…"), đã chạy bao lâu (tổng và riêng bước này), dòng nhật ký mới nhất, và ghi rõ đóng hộp thoại thì việc cài
  vẫn chạy tiếp. Cài xong thì hiện "✅ Đã cài xong engine (mất N phút)"; hỏng thì báo lỗi kèm dòng "❌" cuối của trình
  cài. Nếu hộp thoại đang đóng lúc cài xong / hỏng, nó tự mở lại. Trình cài (`image-engine-setup.cjs`) và server đều
  ghép output theo dòng trọn.
  _Đã kiểm:_ `tsc`, thử phần ghép dòng của trình cài với output cắt giữa dòng. _Chưa kiểm:_ chưa xem khung tiến độ trong
  app thật (cần mở lại app rồi cài lại / cài lần đầu).

- **Kafka › group đứng im: hết báo "hồi phục" giả sau khi đóng / mở lại app** (cùng bản sửa với
  vhs-infrastructure-monitor). Mốc "offset đứng yên từ lúc nào" của từng partition chỉ nằm trong RAM, nên vòng quét
  đầu sau khi mở lại không thấy group nào đứng im → watch đứng im báo hồi phục, vài phút sau lại cháy lại. Giờ các mốc
  đã qua cửa lọc (offset, thời điểm bắt đầu đứng, kết quả đọc message) được ghi ra `configs/kafka-stall-state.json`
  (chỉ ghi khi đổi) và nạp lại khi mở app: offset vẫn y nguyên thì tính tiếp từ mốc cũ, không đọc lại message; offset
  đã nhích thì tính lại từ đầu. Bản lưu hỏng bị bỏ qua từng dòng.
  _Đã kiểm:_ `tsc`, `check:kafka-stall` (thêm ca đóng / mở lại). _Chưa kiểm:_ đóng / mở app thật với cụm Kafka thật;
  lần mở lại đầu tiên sau khi cập nhật vẫn có một tin hồi phục giả (chưa có mốc nào được lưu).
- **Mọi hộp thoại hỏi/báo/nhập của app không còn bị webview đè và làm treo app.** Tiếp nối bản sửa "gỡ tài khoản
  Workspace": 80+ chỗ còn lại dùng `window.confirm` / `alert` / `prompt` (xoá dấu trang, hồ sơ Browser, branch Git,
  document Mongo, dòng Postgres, object MinIO, đóng tab chưa lưu ở Code/Sheet/Word/Office, gỡ tài khoản Mail/Zalo
  API…) đều là hộp thoại native, nằm dưới các WebView2 con (Zalo, Browser, Links…) nên có thể bị che, mất input
  và treo app như lỗi cũ. Nay đi qua `lib/dialog.ts` (`confirmDialog` / `alertDialog` / `promptDialog`, trả
  Promise) và `components/DialogHost.tsx` (gắn một lần trong `app/layout.tsx`): hộp thoại HTML portal ra `body`,
  bật `useModalOverWebview` + `focusHost` trong lúc hiện, nhiều lời gọi thì xếp hàng. Giữ nguyên câu chữ và cách xử
  lý khi bấm Huỷ; Enter = OK như hộp thoại gốc, Esc / bấm ra ngoài = Huỷ; đóng xong focus trở về chỗ cũ; phím gõ
  trong hộp thoại không lọt ra phím tắt của tab bên dưới. Thao tác xoá / ghi đè có nút OK màu đỏ.
  Hai chỗ dùng `prompt` (nhập link trong soạn mail, gõ lại tên index Mongo để xoá) trước đây trả `null` im lặng
  trên Electron — nay dùng được; soạn mail giữ lại vùng bôi đen để bọc link đúng chỗ.
  _Đã kiểm:_ `tsc`; grep không còn `window.confirm/alert/prompt` trong `web/` (ngoài chú thích).
  _Chưa kiểm:_ bấm thử trong app thật (hộp thoại hiện trên tab có webview, Enter/Esc, focus quay lại, xoá dòng/cột
  Sheet, nhập link trong mail, xoá index Mongo); `next build`.

- **Workspace: gỡ một tài khoản (vd. 1 trong 4 tài khoản Facebook) làm treo cả app.** Nút × hỏi lại bằng
  `window.confirm`. Ở v2 mỗi tài khoản là một WebView2 con do Rust đặt ĐÈ lên khung (`src-tauri/shim/webview.js`,
  `guests.rs`), nằm trên trang chính ở tầng native: hộp thoại native của trang chính bị guest (Zalo…) vẽ đè lên, guest
  còn giữ input, trong khi `confirm` chặn đồng bộ JS của trang → không thấy/không bấm được nút, app như đơ. Giờ hỏi
  bằng hộp thoại HTML trong app (`RemoveAccountDialog` trong `components/BrowserWorkspace.tsx`, portal ra `body`),
  bật `useModalOverWebview` (+ `focusHost`) trong lúc hỏi để đẩy pane Workspace và mọi guest ra khỏi màn hình, đóng
  là guest về chỗ cũ. Esc / bấm ra ngoài = Huỷ; tài khoản biến mất trong lúc hỏi thì hộp thoại tự đóng, không gỡ nhầm.
  Thứ tự gỡ (bỏ khỏi state → guest unmount → xoá phiên) giữ nguyên.
  _Đã kiểm:_ `tsc`. _Chưa kiểm:_ bấm thử trong app thật (gỡ tài khoản Facebook khi Zalo đang chạy nền, gỡ tài khoản
  cuối, Esc/Huỷ rồi guest hiện lại đúng chỗ); `next build`.

- **Xuất Excel có nối bảng: điều kiện lọc true/false báo "thiếu giá trị" dù màn hình ghi rõ `true`.** Chọn field kiểu
  boolean từ gợi ý (vd. `is_owner`) thì kiểu tự đổi thành true/false nhưng giá trị vẫn để trống; ô chọn lại HIỆN
  "true" (không có lựa chọn trống), còn bước kiểm tra đọc giá trị trống → "điều kiện lọc "is_owner": thiếu giá trị".
  Chọn tay "false" (như `is_deleted = false`) thì có giá trị nên không lỗi. Giờ giá trị dùng khi kiểm tra / chạy luôn
  đúng như ô đang hiện (`filterValue` trong `lib/exportJoin.ts`), và chọn field boolean từ gợi ý đặt sẵn `true`. Cấu
  hình đã lưu (bản nhớ theo tab, cấu hình theo tên) cũng chạy được, không phải khai lại.
  _Đã kiểm:_ `check-es-query-vars` (thêm ca lọc true/false), `tsc`, `next build`. _Chưa kiểm:_ xuất thật trong app.

- **Liên kết Google / "🔗 Liên kết lại" không xong được trên bản v2.** Sau bước đồng ý, Google chuyển về
  `http://localhost:3000/api/google/callback` (mặc định cũ, cổng của v1) — v2 chạy ở cổng gateway **3210** nên trang
  đó không mở được và tài khoản không bao giờ được cập nhật. Giờ địa chỉ tự theo cổng gateway (`DEVBOX_PORT`, mặc
  định 3210); `GOOGLE_OAUTH_REDIRECT` vẫn ghi đè được. **Cần thêm** `http://localhost:3210/api/google/callback` vào
  Authorized redirect URIs của OAuth client trong Google Cloud Console (hướng dẫn trong tab Google hiện đúng địa chỉ).
  Ghi chú: tài khoản đang lưu bị Google báo `invalid_grant` (token hết hạn / bị thu hồi — hay gặp khi OAuth client ở
  chế độ Testing, token chết sau 7 ngày), phải liên kết lại.
  _Đã kiểm:_ `tsc`, `next build`, `/api/google/callback` trả lời ở cổng 3210. _Chưa kiểm:_ trọn luồng đồng ý với
  Google (cần thêm redirect URI ở Console trước).

### Added

- **Menu Giọng nói có tab con — mỗi tab một việc, chạy cùng lúc.** Thay cho hai chế độ "Từng file" / "Import file":
  thanh tab ở đầu màn hình, nút **＋** mở tab mới theo loại 🎙 STT / 🔊 TTS / 📥 Import file (Excel); tên tự đặt
  (STT 1, TTS 2, Import 1…, đóng rồi mở không dùng lại số), bấm đúp để đổi tên. Mặc định có STT 1, TTS 1, Import 1.
  Các tab **chạy độc lập, cùng lúc được** — tab Import 1 đang nhận dạng thì Import 2 vẫn bấm Bắt đầu được (Whisper /
  model trên máy dùng chung nhóm tiến trình ở server nên xếp hàng chia CPU; nhà cung cấp API song song thật). Tab
  đang chạy có chấm ●; đóng nó phải bấm ✕ hai lần ("Dừng & đóng?") và việc của tab bị dừng. "→ Sang TTS" của tab STT
  giờ mở một tab TTS mới điền sẵn chữ. **Lịch sử theo phiên**: tab + nội dung chỉ nằm trong bộ nhớ (`lib/speechTabs.ts`)
  — sang menu khác rồi quay lại vẫn còn, thoát app là mất.
  Cấu trúc: kho Import file thành `createSpeechBatch()` + `batchStore(id)` / `dropBatchStore(id)` theo tab
  (`lib/speechBatchRun.ts`, trước là một kho chung); khung STT / TTS tách thành `components/speech/SttCard.tsx` /
  `TtsCard.tsx` (mỗi tab một bản, khoá phát âm riêng). Nhà cung cấp vẫn chọn chung giữa các tab (lượt Import đang chạy
  giữ cấu hình lúc bấm Bắt đầu).
  _Đã kiểm:_ `npm run check:speech-tabs` (16 ca: mở / đóng / đổi tên / đánh số, tab đang xem khi đóng, kho Import độc
  lập + bị bỏ khi đóng tab), `tsc`, `next build`. _Chưa kiểm:_ **chưa bấm thử giao diện trong app desktop** (thanh tab,
  menu ＋, hai tab Import chạy cùng lúc, đóng tab đang chạy).

### Fixed

- **File Excel có ghi chú (comment / note) không mở được ở menu Office** — "Không parse được file Excel: Cannot read
  properties of undefined (reading 'comments')". ExcelJS 4.4 chỉ nạp ghi chú ở `xl/commentsN.xml` +
  `xl/drawings/vmlDrawingN.vml` và tra chúng bằng đúng nguyên văn Target trong rels của sheet; file do Excel bản mới /
  Google Sheets / WPS xuất (ghi chú trong thư mục con, đường dẫn tuyệt đối, tên VML lạ, hoặc rels trỏ tới file không
  có) làm nó vỡ. Giờ khi gặp lỗi này, app sửa cấu trúc zip **trong bộ nhớ** (chép phần đó sang tên chuẩn, viết lại
  Target; file thiếu thì bỏ rel) rồi nạp lại — **ghi chú giữ nguyên**, file trên đĩa không đổi, file lành không bị
  đụng tới. Phần sửa ở module mới `lib/xlsxRepair.ts` (browser-safe, gộp luôn cách xử lý lỗi `'anchors'` cũ của
  `lib/xlsxLoad.ts`), dùng ở server (`loadXlsx`: menu Office, Trợ lý AI…) và trình duyệt (`readWorkbook`, nạp động:
  Giọng nói › Import file, bảng tính đính kèm Trợ lý AI).
  _Đã kiểm:_ `npm run check:xlsx-repair` (24 ca: 6 kiểu file hỏng — mỗi kiểu xác nhận ExcelJS gốc vỡ đúng lỗi, mở
  được qua đường server và trình duyệt, ghi chú còn nguyên chữ; file lành không bị sửa), `tsc`, `next build`.
  _Chưa kiểm:_ file thật của người dùng trong app desktop.

### Added

- **Trợ lý AI đọc được PowerPoint `.pptx` đính kèm.** Server đọc qua action `file.read` của `/api/ai` (`pptxText` trong
  `lib/fileText.ts`, mở zip bằng JSZip): mỗi slide một mục `## Slide N — tiêu đề` theo **thứ tự trình chiếu** (lấy từ
  `presentation.xml`, không theo tên file slide), đoạn chữ thành gạch đầu dòng giữ cấp thụt, bảng thành bảng
  Markdown, hình trong nhóm đọc đủ, **ghi chú người thuyết trình** kèm từng slide, slide ẩn có đánh dấu; bỏ số trang /
  ngày / chân trang, ảnh, biểu đồ, SmartArt. Rê chuột lên thẻ đính kèm thấy số slide / slide có ghi chú. `.ppt` cũ
  báo lưu lại thành `.pptx`. System prompt dặn trợ lý ghi số slide khi nói về nội dung.
  _Đã kiểm:_ `npm run check:pptx-text` (4 ca: .pptx dựng tay có thứ tự ngược, slide ẩn, bảng có `|`, nhóm hình, ghi
  chú, ký tự `&` / `<`, file hỏng, zip không phải PowerPoint), `tsc`, `next build`. _Chưa kiểm:_ file .pptx thật do
  PowerPoint / Google Slides xuất, hỏi trợ lý thật trong app desktop.

- **Trợ lý AI: dự phòng cho PDF lớn — chỉ gửi phần chữ.** PDF vừa phải (≤ 10 MB và ≤ 100 trang) vẫn gửi NGUYÊN FILE
  cho Claude như trước (đọc được bố cục, ảnh, biểu đồ, trang scan). PDF lớn hơn (tới 20 MB) trước đây bị chặn ở giới
  hạn 12 MB đính kèm hoặc Claude từ chối vì quá ~100 trang; giờ server rút phần chữ (`unpdf`, chia theo `[Trang N]`)
  gửi thay, đầu nội dung có dòng ghi chú "[PDF lớn …] chỉ phần chữ" để trợ lý nói rõ khi câu hỏi cần ảnh / biểu đồ.
  Đếm trang bằng action mới `pdf.pages` của `/api/ai` (`pdfPageCount`, không rút chữ — 150 trang ~7 ms); không đếm
  được (PDF có mật khẩu…) thì gửi nguyên file như trước. PDF scan lớn (không có lớp chữ) báo lỗi rõ, gợi ý tách nhỏ.
  Ngưỡng ở `AI_LIMITS` (`lib/aiChat.ts`). Thẻ đính kèm hiện số trang + cách gửi khi rê chuột.
  _Đã kiểm:_ `npm run check:pdf-fallback` (8 ca, PDF dựng tay 3 / 150 trang, bản không lớp chữ, file hỏng), `tsc`,
  `next build`. _Chưa kiểm:_ PDF thật lớn (nhiều font / tiếng Việt), hỏi trợ lý thật trong app desktop.

- **Trợ lý AI đọc được Word `.docx` / `.doc` đính kèm, giữ nguyên bảng.** Trước đây file Word bị từ chối "không phải
  file chữ". Giờ client gửi file lên action mới `file.read` của `/api/ai` (chỉ nhận `.docx` / `.doc`), server đọc
  bằng `lib/fileText.ts` rồi đưa chữ vào câu hỏi; rê chuột lên thẻ đính kèm thấy số ký tự / phần bị cắt (tài liệu quá
  200.000 ký tự bị cắt, có ghi chú cho trợ lý). `.docx` giờ đọc qua HTML của mammoth → Markdown (`htmlToMarkdown`):
  giữ **bảng thành bảng Markdown** (trước đây `extractRawText` trải bảng thành từng đoạn rời, mất quan hệ hàng–cột),
  tiêu đề thành `#`, danh sách thành `-` / `1.`, bỏ ảnh; HTML lạ ra rỗng thì quay về chữ thô. Đổi này có tác dụng
  cả ở menu 🤖 OpenAI / Claude (dùng chung `fileToText`).
  _Đã kiểm:_ `npm run check:docx-text` (10 ca: .docx thật có bảng tiếng Việt + ô nhiều đoạn + ký tự `|` / `&` / `<`,
  danh sách lồng, bảng lồng, file hỏng), `tsc`, `next build`. _Chưa kiểm:_ file Word thật có tiêu đề / danh sách
  (cần styles.xml / numbering.xml — chỉ kiểm qua HTML), `.doc` cũ (đường word-extractor không đổi), hỏi trợ lý thật
  trong app desktop.

- **Trợ lý AI đọc và phân tích được bảng tính `.xlsx` / `.xlsm` / `.csv` / `.tsv` đính kèm.** Trước đây bảng ✨ đọc
  mọi file như file chữ nên `.xlsx` (zip) bị từ chối "không phải file chữ", CSV xuất từ Excel tiếng Việt cũ thì lỗi
  font. Giờ file được đọc ngay trong app (`lib/sheetDigest.ts`, dùng `readWorkbook` của Giọng nói — file gốc không gửi
  đi đâu) thành chữ cho trợ lý: mỗi sheet có **hồ sơ cột tính trên TẤT CẢ các dòng** (kiểu, số ô có dữ liệu, số giá
  trị khác nhau; cột số: min / max / tổng / trung bình; cột ngày: khoảng ngày; cột chữ: giá trị hay gặp kèm số lần)
  rồi tới dữ liệu CSV (cột `#` = số dòng trong file gốc). File dài thì phần CSV bị cắt (ngân sách 400.000 ký tự, chia
  đều các sheet, ghi rõ chỗ cắt) nhưng con số tổng hợp vẫn đúng. Dòng tiêu đề = dòng đầu không trống; công thức lấy
  kết quả. Rê chuột lên thẻ đính kèm thấy số sheet / dòng / phần bị cắt. System prompt dặn trợ lý lấy số tổng từ hồ
  sơ cột, ghi số dòng khi trích, và nói rõ khi chỉ dựa trên N dòng đầu. `.xls` cũ báo lưu lại thành `.xlsx`.
  Sửa kèm: CSV mã Windows-1258 đọc đúng ở cả Giọng nói › Import file (`decodeCsv`).
  _Đã kiểm:_ `npm run check:sheet-digest` (26 ca: .xlsx thật 2 sheet 2.000 dòng, cắt theo ngân sách, CSV 1258, ô có
  dấu phẩy / ngoặc / xuống dòng), `tsc`, `next build`. _Chưa kiểm:_ hỏi trợ lý thật trong app desktop với file thật.

- **Giọng nói › STT: thêm hai nhà cung cấp chạy trên máy có TIẾNG VIỆT — "Zipformer tiếng Việt" và "Qwen3-ASR
  0.6B".** SenseVoice Small không hỗ trợ tiếng Việt (chỉ zh / yue / en / ja / ko; thử câu tiếng Việt ra chữ Quảng
  Đông vô nghĩa) nên giữ cho mấy ngôn ngữ đó. Cả ba model chạy bằng `sherpa-onnx-node` trong một worker chung
  `scripts/sherpa-worker.cjs` (đổi tên từ `sensevoice-worker.cjs`, chọn model theo `engine`); danh sách model, file,
  ngôn ngữ ở `LOCAL_STT_ENGINES` (`lib/speech.ts`). Zipformer (k2-fsa, ~75 MB) chỉ tiếng Việt, ra chữ IN HOA không
  dấu câu → đổi về chữ thường + hoa chữ đầu. Qwen3-ASR (bản int8 của sherpa-onnx, ~940 MB) 30 ngôn ngữ, tự nhận
  ngôn ngữ (không ép được), có dấu câu. Tải model giờ **tải tiếp từ chỗ đứt** (HTTP Range) và thử lại 5 lần — lần
  đầu tải Qwen bị đứt giữa chừng (`terminated`).
  Số đo thật (máy 6 nhân, 3 file tiếng Việt mẫu 1,6–3,7 s của bộ test Zipformer):
  Zipformer ~0,1 s / file, RSS ~200 MB, đúng nội dung cả 3 câu; Qwen3-ASR 0,7–1,0 s / file (sau khi nạp), RSS ~1,4 GB,
  đúng nội dung, có dấu câu ("Âm lượng TV giảm.").
  _Đã kiểm:_ `tsc`, `next build`, chạy worker thật cả ba model. _Chưa kiểm:_ ghi âm thật dài / nhiều tạp âm, chạy qua
  server trong app desktop, nhiều tiến trình Qwen cùng lúc (RAM ~1,4 GB mỗi tiến trình).

- **Giọng nói › STT: thêm nhà cung cấp "SenseVoice Small — chạy trên máy" cạnh Whisper.** Chọn ở ô "Nhà cung cấp"
  (Import file và nhận dạng một file). Model SenseVoice của Alibaba, bản ONNX int8 của sherpa-onnx, chạy bằng thư viện
  mới `sherpa-onnx-node` (2.0.4) trong tiến trình con `scripts/sensevoice-worker.cjs`, dùng chung nhóm tiến trình song
  song với Whisper (`lib/speechServer.ts`, ô "SenseVoice song song"). Model ~240 MB tự tải từ Hugging Face lần dùng đầu
  vào `data/models/` (tải ra `.part` rồi đổi tên). Không tự hồi quy nên nhanh hơn Whisper nhiều, nhưng **chỉ tối ưu
  tiếng Trung, Quảng Đông, Anh, Nhật, Hàn** — danh sách ngôn ngữ đổi theo nhà cung cấp, ngôn ngữ không hỗ trợ (vd
  tiếng Việt) bị chặn trước khi chạy; dòng có cột ngôn ngữ ngoài danh sách thành lỗi, đổi về Whisper rồi "Chạy lại
  dòng lỗi" được. Đổi nguồn giữa chừng: ⏸ Tạm dừng → chọn nhà cung cấp khác (Whisper / SenseVoice / API) → ▶ Tiếp tục
  (có dòng hướng dẫn trên giao diện); cột "Nhà cung cấp" trong Excel ghi nguồn từng dòng. Nhóm tiến trình: thiếu chỗ
  thì thay tiến trình rảnh khác engine.
  _Đã kiểm:_ `tsc`, `next build`; chạy worker thật (tải model 22 s, nạp 2,5 s, 6 s âm thanh tổng hợp nhận trong 0,5 s,
  giao thức IPC đúng). _Chưa kiểm:_ độ chính xác trên giọng nói thật, đổi nguồn giữa chừng và chạy qua server trong app
  desktop, RAM mỗi tiến trình.

- **Giọng nói › Import file: Whisper trên máy chạy song song thật + nâng trần "Song song" lên 32.** Trước đây chọn
  1–8 việc song song nhưng server chỉ có MỘT tiến trình Whisper (`lib/speechServer.ts` xếp hàng từng job) nên thực
  chất vẫn tuần tự. Giờ server giữ một **nhóm tiến trình** (ô mới "Whisper song song", 1 … nửa số luồng CPU, tối đa
  8; mặc định 1 = như cũ); mỗi tiến trình được chia `số nhân ÷ N` luồng onnxruntime (`STT_THREADS` →
  `session_options.intraOpNumThreads`) để không giành nhau CPU. Mỗi tiến trình nạp model riêng → RAM nhân N (model
  small ≈ 0,5–1 GB / tiến trình). Model chưa có trên máy thì chỉ một tiến trình chạy (tải model) — nhiều tiến
  trình cùng ghi cache là hỏng file. Nhận dạng một file (màn STT thường) luôn dùng 1 tiến trình trọn CPU. Sửa kèm:
  tiến trình bị kill vì Dừng thoát trễ không còn đánh lỗi nhầm job mới của slot đó (lỗi có từ trước). Trần "Song
  song" (tải + giải mã + gửi; nhà cung cấp API gọi song song thật) nâng từ 8 lên 32.
  _Đã kiểm:_ `tsc`, `next build`. _Chưa kiểm:_ **chưa đo tốc độ / RAM thật với 1 / 2 / 3 tiến trình** (lệnh tạo file
  âm thanh mẫu bị chặn), chưa bấm thử trong app desktop.

- **Giọng nói › Import file: giới hạn số dòng đặt ngay trên giao diện, mặc định KHÔNG giới hạn** (trước cố định 500).
  Ô "Giới hạn … dòng" cạnh tên file: trống / 0 = không giới hạn, Enter hoặc rời ô là áp; đổi số không mất kết quả
  các dòng đã chạy (luôn lấy N dòng đầu), app nhớ cho file sau (localStorage `speech.batchMaxRows`). Bảng kết quả
  vẽ từng trang 500 hàng (nút "Hiện thêm" / "Hiện hết") để file lớn không làm app giật — chạy và xuất Excel vẫn đủ
  mọi dòng.
  _Đã kiểm:_ `tsc`, `next build`. _Chưa kiểm:_ bấm thử trong app desktop, file thật vài chục nghìn dòng.

- **Σ Aggregations của tab Elasticsearch chọn được cách xem.** Bộ chọn `▦ Bảng` (mặc định, như cũ) /
  `{ } JSON response`: xem nguyên JSON aggregations ES trả về trong khung Monaco chỉ-đọc (tô màu, gấp/mở, Ctrl+F)
  kèm nút **⧉ Copy**. Lựa chọn được nhớ (localStorage `es.aggsView`) cho mọi tab và lần mở app sau. Kết quả aggs bị
  server cắt bớt thì báo ngay trên khung (bản copy cũng thiếu).
  _Đã kiểm:_ `tsc`, `next build`. _Chưa kiểm:_ bấm thử trong app desktop.

- **Xuất Excel nhớ cột đã khai theo từng tab query** (tab MongoDB · Elasticsearch). Đóng hộp xuất rồi mở lại trên
  cùng tab thì thấy đúng tiêu đề, cột (field code, định dạng, hàm…), phép nối, tách dòng như lúc đóng — không phải
  khai lại. Nhớ theo **tab + nguồn**: cùng tab mà đổi collection / index thì mở trống, quay lại bảng cũ có lại cột
  cũ (tối đa 8 nguồn / tab). Lưu xuống máy (`lib/exportDrafts`, khoá `export.drafts`) nên mở lại app vẫn còn;
  **đóng tab** thì xoá, nạp bộ tab thì dọn luôn bản nháp của tab không còn. "Cấu hình đã lưu theo tên" giữ nguyên.
  Màn không có tab (Tìm nhanh, Console ES) vẫn mở hộp trống như cũ.

_Đã kiểm:_ `check:export-drafts` (mới — nạp / tách theo tab + nguồn / đóng tab / dọn không xoá nhầm kết nối khác),
`check:query-tabs`, `tsc`, `next build`. _Chưa kiểm:_ bấm thử trong app desktop.

### Fixed

- **Hộp "𝑥 Biến truy vấn" (MongoDB · Elasticsearch · PostgreSQL) không còn che menu trái.** Lớp phủ chỉ phủ vùng
  của màn đang xem (`components/PaneOverlay`, cùng cách với hộp Xuất Excel): sang menu khác rồi quay lại thì hộp
  và biến đang khai dở vẫn còn nguyên.
- **Ô Filter / Pipeline của tab MongoDB và ô filter của biến MongoDB có trợ lý gõ JSON.** Gõ `{` bung sẵn khung `{ "": "" }` đã format (con trỏ trong
  nháy key, gợi ý field bật ngay); gõ `{` thêm lần nữa → `{{|}}` để chọn biến; `"` `[` tự đóng, gõ dấu đóng thì
  nhảy qua, Backspace giữa cặp xoá cả hai (luật chung ở `lib/jsonEdit` `typeKey`). Ô filter của biến có thêm Enter
  đóng ngoặc + format như ô Filter chính và nút Format / Minify (Ctrl+Shift+F). Ô biến ES vốn là Monaco nên đã tự
  đóng ngoặc.

- **Ô Projection / Sort của tab MongoDB cũng có trợ lý gõ JSON (bản một dòng, `typeKeyInline`).** Ô trống gõ
  `{` → `{"|": 1}` (Projection) / `{"|": -1}` (Sort), con trỏ trong nháy key; chỗ khác `{` → `{|}`, `{` nữa →
  `{{|}}`; `"` `[` tự đóng, nhảy qua dấu đóng, Backspace xoá cả cặp. Projection dạng `name, phone` gõ như cũ.
  Hai ô có thêm **gợi ý field** của collection (`components/mongo/KeySuggestInput`, `buildKeyMatches`): chọn là ra
  `"field": 1` / `"field": -1` (value bôi đen sẵn để gõ đè), khung có sẵn `: value` thì chỉ đổi tên key, dạng
  danh sách thì chèn tên trần.

- **Ô "Lấy field" trong khung @ Tab dùng bảng gợi ý như ô Filter** thay cho `datalist` của trình duyệt: ô trống
  là thấy cả danh sách field của tab nguồn (kèm kiểu: Mongo / ES / PG), gõ để lọc, ↑↓ chọn · Tab/Enter điền tên
  field; chọn xong bảng ẩn đi để Enter lần nữa là "⤵ Chèn". Ô **"Field mặc định"** của hộp "𝑥 Biến" dùng
  chung bảng gợi ý này (`components/FieldPickInput`): field của collection / index / cột PG, cùng các đường dẫn
  `aggs.…` suy từ body ES. Áp thêm cho **Tìm nhanh của Elasticsearch**: ô field của khoá sắp xếp (bỏ `datalist`)
  và ô "thêm field / nested path" — gợi ý field khai sẵn của Tìm nhanh (kèm kiểu) + field lấy mẫu từ document.
  Cả ô là chữ để lọc, nên field có ký tự lạ (`@timestamp`, `user-agent`) chọn vẫn đúng; gõ đúng tên field
  duy nhất còn khớp thì bảng ẩn, Enter chạy / thêm luôn.

_Đã kiểm:_ `check:json-edit` (thêm ca `{{` / `typeKey` / `typeKeyInline`), `check-mongo-query` (thêm ca
Projection / Sort), `tsc`, `next build`. _Chưa kiểm:_ bấm thử trong app
desktop (chuyển menu khi hộp đang mở, gõ trong ô Filter / Pipeline / Projection / Sort / filter biến Mongo, ô "Lấy field" của @ Tab, ô "Field mặc định" của biến, Tìm nhanh ES).

- **Hộp xuất Excel mất nút Xuất khi có nối bảng / tab.** Lớp phủ bám nhầm vào khung con của màn (vd. bảng dữ liệu
  Mongo) nên đáy hộp bị cắt; giờ lớp phủ đặt thẳng vào vùng của màn, và hàng Huỷ / Xuất .xlsx ghim ở đáy hộp — cột
  / phép nối dài đến đâu vẫn thấy nút.
- **Ô "Tên ngắn" của phép nối** quá hẹp: tên tab dài bị cắt và dòng `→ ~tên.field` đè lên chữ bên cạnh. Ô giờ rộng
  theo tên, cách dùng ghi ngay dưới ô.
- **Hàm dùng `[Tên cột]` mà cột đã đổi tên** thì trước ra giá trị rác; giờ xuất bị chặn kèm tên cột đúng, ô hàm
  gạch chân chỗ sai. Lời nhắc trong ô hàm hiện bên dưới dòng (dòng đầu không còn bị cắt). Nhãn "không tìm thấy
  thì giữ giá trị gốc" (🔗) không còn viết hoa.

_Đã kiểm:_ server thử — Mongo + nối tab @zaloapi_threads, ES + nối index / tab, luồng 🔗 trên ES; chặn `[cột
sai]` kiểm bằng script. _Chưa kiểm:_ tab PG, app desktop.

### Added

- **Xuất Excel — cửa sổ viết hàm lớn, có gợi ý.** Bấm `ƒ+` mở cửa sổ riêng gần kín vùng làm việc (không còn
  phải cuộn bảng cột mới thấy ô nhập). Ô hàm là trình soạn code (tô màu kiểu Java) với gợi ý theo ngữ cảnh:
  gõ vài chữ → field của dòng; `~` → các bảng / tab đang nối; `~b.` → field của `b`; `.` → phương thức kiểu Java
  (`equals`, `isBlank`, `substring`…); `StringUtils.` / `Objects.`…; mẫu `if`. Field không có trong dữ liệu mẫu,
  phép nối / cột chưa khai bị gạch chân vàng kèm lý do. Xem trước chạy trên 10 dòng thật, hiện thêm giá trị các
  field / cột mà hàm dùng, đếm số dòng ok / lỗi (lỗi ở một dòng không che các dòng khác).
- **Xuất Excel — hàm tham chiếu cột khác bằng `[Tên cột]`,** như công thức Excel:
  `if (StringUtils.isNotBlank([Cột 1])) return [Cột 1]; return "https://" + [Cột 2] + "/" + [Tên file];`.
  Giá trị lấy là giá trị trước định dạng / thêm trái phải; cột được tham chiếu có hàm thì lấy kết quả hàm (chạy
  theo thứ tự phụ thuộc). Tham chiếu vòng (`[A] → [B] → [A]`) và tự tham chiếu bị chặn, báo rõ chuỗi vòng. Gõ `[`
  để chọn cột; có chip "Cột khác của file" để bấm chèn. `x[0]` vẫn là lấy phần tử mảng.

### Changed

- **Hộp xuất Excel không còn khoá menu.** Lớp phủ chỉ phủ vùng của màn đang xem: chuyển sang menu khác rồi quay
  lại thì hộp xuất, cột đang khai, hàm đang viết vẫn còn nguyên. Bấm ra ngoài hộp không đóng hộp nữa (tránh lỡ tay
  mất cấu hình) — đóng bằng ✕ / Huỷ.

### Fixed

- **Cột chỉ khai tên + hàm (bỏ trống field code) bị rơi khỏi file xuất.** Cột như vậy giờ được coi là cột tính
  toán; gõ hàm vào cột trống thì cột tự chuyển thành "ƒ Cột tính toán".

_Đã kiểm:_ trên server thử với cụm Mongo dev — gợi ý `[`, gợi ý field, gạch chân `[Thred]` / field lạ, xem
trước `[Thread Id]` / `[STT]`, chuyển Redis ↔ MongoDB giữ nguyên hộp xuất, hộp xác nhận đếm đủ 3 cột; thứ tự phụ
thuộc + chặn vòng + nội dung giá trị kiểm bằng script. _Chưa kiểm:_ chưa bấm lưu file thật, chưa thử trong app
desktop, chưa thử ES / PG; hai sửa cuối (không đếm chữ trong `[Thread Id]` thành field, lời nhắc của `[cột sai]`)
chỉ qua type-check + script. Một lần thử, trang bận ~30 giây ngay sau khi gõ nhanh vào ô hàm, không tái hiện được.

### Changed

- **Desktop v2 — mở lại app là chạy code mới nhất, kể cả phần Rust.** Lúc mở, bản chạy từ repo tự làm
  theo thứ tự: build lại exe Rust (rồi mở lại bằng exe mới), `npm install` khi package.json/lock đổi,
  `next build` khi code giao diện đổi. Một quy tắc chung cho cả ba bước: nguồn mới hơn sản phẩm thì làm lại
  (`src-tauri/src/autobuild.rs`, xem README "Quy tắc chung"). Build Rust lỗi thì vẫn chạy bản cũ, hiện toast và
  không thử lại tới khi code đổi. Bản cài không bao giờ tự build. Nút Cập nhật giờ báo "mở lại app" cho mọi
  thay đổi (trước đây nhận sai đường dẫn `web/package.json` của v2). `features.rs` được tách thành
  `features/` theo chủ đề.
  _Chưa kiểm:_ chưa chạy trọn luồng tự build Rust trong app thật (app của người dùng đang mở). Mới kiểm bằng
  `cargo test` (có test cho quy tắc mtime), type-check web, và `cargo build --release`.

### Security

- **Desktop v2 — guest không còn gọi được lệnh IPC của app.** Capability trước khai theo cửa sổ `main`, nên
  guest (trang web ngoài, webview con trong cửa sổ đó) cũng được quyền. Chỉ danh sách URL `127.0.0.1` chặn,
  nên trang mở ở `http://127.0.0.1:xxxx` trong tab Browser gọi được mọi lệnh (CDP, cookie, giải mã mật khẩu…).
  Giờ capability khai theo webview: `main`, `tf`, `term-*`. Địa chỉ Remote bắt đầu bằng `-` hay `/` bị từ chối,
  để không thành cờ dòng lệnh của AnyDesk/TeamViewer/VNC.
  _Chưa kiểm:_ chưa thử trong app thật rằng cửa sổ chính, dịch nổi, terminal rời vẫn gọi được lệnh.

### Changed

- MongoDB › Dữ liệu › Xuất Excel: tiêu đề báo cáo mặc định là tên collection viết hoa (vd. `ZALOAPI_MESSAGES`) thay vì
  `database.collection`. Sửa tay / cấu hình đã lưu vẫn như cũ. _Chưa kiểm trên giao diện_ (chỉ type-check).

### Added

- **Xuất Excel: hướng dẫn và bắt lỗi cách viết tham chiếu sang tab / biến / bảng khác.** Ba chỗ dùng ba cú pháp:
  ô query `{{@tên_tab.field}}`, field code của cột `~tên_ngắn.field`, hàm của cột `~tên_ngắn.field`.
  - Tooltip "📖 Viết tham chiếu thế nào?" (khung nối) / "📖 Dùng dữ liệu tab / bảng khác?" (khung hàm): bảng ba chỗ ×
    ba cách viết kèm ví dụ, các bước dùng tab 2 trong file xuất của tab 1, và danh sách phép nối đang có
    (`~thread.…` = tab @zaloapi_threads).
  - Bắt lỗi viết sai ở field code lẫn trong hàm (`lib/exportRefs.ts`): `{{…}}`, `@tab.x`, `~@tab.x`, `~q2.` khi `q2`
    chưa được nối, hoặc dùng tên tab thay cho tên ngắn — hiện ⚠ kèm cách viết đúng theo phép nối đang khai.
  - Ô "Tên ngắn" ghi kèm `→ ~tên.field`; chip field của bên nối trong khung hàm nhóm theo từng phép nối.

_Chưa kiểm:_ đã xem trên trình duyệt (server Next riêng) tooltip và cảnh báo ở field code `{{~q2.xyz}}`, kiểm các luật
bắt lỗi bằng script; chưa xem cảnh báo trong khung hàm và chip nhóm theo phép nối trên giao diện, chưa thử trong app desktop.

- **Xuất Excel: 🔗 "Tra sang bảng khác" trên từng cột** — vd. cột `tenantId` → `fullName` của collection `tenant` (khớp
  `_id`, ObjectId ↔ chuỗi tự nhận). Bấm 🔗: khung nối mở sẵn và cuộn tới, điền sẵn kết nối / database của dữ liệu đang
  xuất, khoá hai bên (`tenantId` = `_id`) và tên ngắn (`tenant`). Ô **"Tra trong"** chọn được **tab query đang mở /
  biến đã khai** thay cho bảng bất kỳ. Chọn field cần lấy rồi chọn cách đưa vào file — **Thay cột** (tuỳ chọn "không tìm
  thấy thì giữ giá trị gốc"), **Thêm cột bên cạnh**, **Ghép** `tên (id)` — bấm ✓ Áp dụng, không phải viết hàm.
- **Thử khớp phép nối ngay lúc khai**: mỗi phép nối đã khai đủ được chạy thử trên 20 dòng đầu — "✓ 20/20 dòng tìm
  thấy · vd. khoá → vài field", hoặc đỏ "0/20 … không thấy: <các khoá>" khi sai field khoá / kiểu khoá.

### Changed

- **Hàm của cột xuất Excel viết kiểu Java**: gọi field bằng tên trần (`recordingFileCdn`, thiếu field → `null`), field
  của phép nối bằng `~b.domainFusion` (cả trong code lẫn trong chuỗi `"/~b.domainFusion/"`), khai biến `String s = …;`,
  `int n = …;`, `.equals()`, `.equalsIgnoreCase()`, `.isEmpty()`, `.isBlank()`, `.contains()`, `.length()`, ép kiểu
  `(String) x`, `StringUtils.isBlank`, `Objects.equals`, `Integer.parseInt`, `String.valueOf`. Vd:
  `if (recordingFileCdn != null) return recordingFileCdn; return "https://cdn.abc.xyz/" + ~b.domainFusion + "/" + recordingFileName;`
  Bên dưới vẫn dịch sang JavaScript chạy trong Web Worker (cú pháp JS cũ vẫn chạy). Field nào hàm dùng tới vẫn được tự
  tải; `~x.` mà `x` chưa phải phép nối thì cảnh báo. Mẫu và hướng dẫn trong khung hàm viết lại theo kiểu Java.

_Chưa kiểm:_ đã thử trong trình duyệt trên server Next riêng (Mongo dev: 🔗 tra `threadId` qua tab
`@zaloapi_threads`, thử khớp báo 0/20 khi khoá sai rồi 20/20, ✓ Áp dụng chế độ Ghép ra cột tính toán và xem trước đúng)
và kiểm bộ dịch kiểu Java bằng script. Chưa thử chế độ Thay cột / Thêm cột bên cạnh trên giao diện, chưa tra sang
bảng PG / index ES, chưa bấm xuất file thật, chưa thử trong app desktop. Lần sửa cuối (ẩn ô "Cột lấy từ bên nối" khi
đang tra, chữ của các chế độ) chỉ qua type-check.

- **Xuất Excel: cột tính toán — cột = f(field A, field B…)** (nút "ƒ Thêm cột tính toán"). Cột không gắn field, giá trị do
  hàm JavaScript tính từ cả dòng, luôn chạy trên mọi dòng. Vd. file ghi âm lúc ở `recordingFileName`, lúc phải dựng từ
  `fileName`: `first(row.recordingFileName, row.fileName && "https://cdn/rec/" + row.fileName)`.
  - Hàm (của cột tính toán lẫn cột thường) dùng thẳng dữ liệu **biến / tab đang nối** theo tên: `q1.fileName`, tab
    `@orders` → `orders.total` (bản ghi khớp đầu tiên), `all.q1` = mọi bản ghi khớp. Hàm tiện ích mới `first(a, b, …)`.
  - **Tự dò field mà hàm dùng** (`row.x`, `get(row, "a.b")`, `q1.x`) rồi tải thêm khi xuất và tự bật phép nối tương ứng —
    trước đây field chỉ dùng trong hàm (không cột nào khai) luôn rỗng mà không báo. Dưới ô hàm có dòng "Hàm dùng: …";
    chỗ đọc `row[x]` không dò được thì cảnh báo.
  - **Xem trước trên 5 dòng đầu của dữ liệu thật** (đã nối biến / tab), thay cho chỉ gõ tay một giá trị (vẫn giữ ô thử tay
    cho cột thường). Chip field của dòng và của biến / tab đang nối, bấm là chèn vào chỗ con trỏ.

### Fixed

- Xuất Excel: danh sách "Lấy cột từ biến / tab" không còn liệt kê chính tab đang xuất (chọn vào chỉ để nhận lỗi tự tham
  chiếu). Ô xem trước của hàm mờ đi ngay khi đổi phép nối / field và đang tải lại dòng mẫu, không còn hiện kết quả cũ như
  thể là mới. _Chưa kiểm trên trình duyệt_ (chỉ type-check).

_Chưa kiểm:_ đã thử trong trình duyệt trên server Next riêng (Mongo dev: cột tính toán, xem trước 5 dòng, nối tab
`@zaloapi_messages` dùng trong hàm) và kiểm file Excel có cột tính toán bằng script; chưa bấm xuất file thật từ giao diện,
chưa thử với ES / PG, chưa thử trong app desktop. Dòng mẫu được tải bằng chính hàm tải dữ liệu xuất với trần 5 dòng — với
nguồn tải theo trang lớn có thể tải nhiều hơn 5 dòng rồi mới cắt.

- **MongoDB · PostgreSQL · Elasticsearch: dùng tab query đang mở làm biến — `{{@tên_tab.field}}`.** Query ở tab A lọc theo
  kết quả của tab B mà không phải khai biến (`lib/tabVars.ts`). Mỗi tab (mọi kết nối, mọi loại) được dựng thành một biến
  ảo rồi đi qua bộ giải biến sẵn có: chuỗi tab (A gọi B, B gọi C), một tab gọi nhiều tab, hàm xử lý `| oid`, trần số giá
  trị. **Gọi vòng bị chặn trước khi chạy** và báo rõ đường vòng (`@a → @b → @a`), tab gọi chính nó cũng bị chặn.
  - Tên biến = tên tab (bỏ dấu, ký tự lạ thành `_`); đặt tên tay bằng cách bấm đúp vào tab để tên đứng yên.
  - Mỗi lần chạy, tab nguồn được CHẠY LẠI đầy đủ (dữ liệu mới); Mongo / ES bỏ qua limit, sort, size của tab nguồn, PG
    dùng nguyên câu SQL (kể cả LIMIT).
  - Nút **@ Tab** trên thanh tab: danh sách tab dùng được, chọn tab → gõ field (có gợi ý) → ⤵ Chèn. Gõ `{{@` trong ô
    query cũng có gợi ý.
  - Xuất Excel: "Lấy cột từ biến / tab" nhận cả tab, và tự đề nghị khi query đang lọc theo một tab.
  - Tab của **Elasticsearch** giờ được nhớ lại khi mở app (index + body, `es.tabs.<kết nối>`), đặt tên được bằng bấm đúp.
  - Body ES / filter Mongo có biến thì không tự chạy khi mở tab.
- **Xuất Excel: "Bổ sung dữ liệu cho ô" theo từng cột** (nút `ƒ+`): thêm chuỗi bên trái / phải và/hoặc gọi **hàm tự viết
  bằng JavaScript** (`v`, `row`, `i` + hàm tiện ích `str num pad date money get join empty`), có 9 mẫu bấm-là-chèn và ô
  **xem trước** chạy ngay lúc gõ. Thứ tự: giá trị gốc → đổi giá trị → hàm → định dạng → thêm trái/phải. Ô trống giữ
  trống trừ khi bật "áp cả cho ô trống". Hàm chạy trong Web Worker (`lib/cellFn*.ts`), quá 30 giây thì huỷ; lỗi ở dòng
  nào thì dừng xuất và báo dòng + giá trị. Lưu cùng cấu hình xuất. Chọn JavaScript thay vì Java: chạy tại chỗ trong app,
  không cần JDK, không tốn thời gian khởi động JVM, xem trước được tức thì.

### Changed

- Hướng dẫn trong hộp **𝑥 Biến** không còn mở sẵn: thành nút "📖 Cách dùng" dạng tooltip — rê chuột để xem, bấm để ghim
  (`components/HelpTip.tsx`, dùng chung cho các hướng dẫn mới).

_Chưa kiểm:_ đã thử trong trình duyệt trên server Next riêng (Mongo dev: tab gọi tab, chặn vòng, popover @ Tab, xem trước
hàm, tooltip), và kiểm file Excel có hàm bằng script; chưa xuất file thật từ giao diện, chưa chạy tab PG / ES làm nguồn
với dữ liệu thật, chưa thử trong app desktop.

- **Giọng nói › Import file — làm lại theo file thật (danh sách phiên gọi + link ghi âm), nhanh hơn, dễ dùng hơn, hỏi được trợ lý AI.**
  - _Nhanh hơn:_ gộp dòng trùng (cùng file / cùng chữ + ngôn ngữ + nhà cung cấp chỉ chạy một lần, dòng sau dùng lại kết quả); chạy song song
    1–8 việc (đổi được lúc đang chạy) — với Whisper trên máy thì file sau được tải + giải mã sẵn trong lúc file trước nhận dạng; lỗi
    mạng tạm thời tự thử lại 2 lần. File mẫu 18 dòng chỉ còn 7 file phải nhận dạng, chạy hết khoảng 5 phút (Whisper small, CPU, có dò ngôn ngữ).
  - _Tự nhận cột theo NỘI DUNG ô:_ cột có link / đường dẫn âm thanh → chế độ STT; không có → TTS với cột nhiều chữ nhất; tự chọn cột
    ngôn ngữ và 3 cột "Tên…" để hiện trong bảng. Thêm màn bắt đầu (3 bước + tải file mẫu), thẻ thiết lập tự thu gọn khi chạy, tuỳ chọn
    ít dùng gập trong "Nâng cao".
  - _Bảng kết quả:_ thanh tiến độ + thời gian còn lại, Tạm dừng / Tiếp tục, chip lọc theo trạng thái, tìm chữ, chọn cột hiển thị, bấm
    dòng mở chi tiết (đủ mọi cột gốc, sửa chữ STT), nghe file nguồn / file đã đọc ngay trong bảng, đánh dấu dòng dùng lại kết quả.
  - _Chạy nền:_ dữ liệu + bộ chạy nằm ngoài React (`lib/speechBatchRun.ts`) — chuyển công cụ khác vẫn chạy tiếp, quay lại vẫn thấy.
  - _Hỏi trợ lý AI về kết quả STT_ (`lib/speechBatchAi.ts`): vd "tìm các file ghi âm liên quan đến nhắc nợ". Trợ lý đọc chữ nhận dạng
    + các cột hiển thị (gửi dạng file đính kèm; dòng trùng chỉ ghi "giống dòng X"), trả lời và chỉ ra dòng khớp kèm nhãn + lý do → bảng
    đánh dấu, lọc "AI chọn", file xuất thêm cột "AI chọn" + lý do. Hỏi tiếp được (giữ hội thoại). Dùng chung hàng đợi với khung chat
    trợ lý (hỏi ở đây sẽ dừng câu đang chạy bên khung chat).
  - Thêm ngôn ngữ STT: Lào, Khmer, Myanmar, Indonesia, Mã Lai, Tagalog, Kreyòl (Haiti), Bồ Đào Nha, Nga, Hindi, Ả Rập. Ngôn ngữ
    mặc định của chạy hàng loạt là "Tự nhận diện".
  - _Chưa kiểm:_ STT qua nhà cung cấp API và TTS hàng loạt lưu lên MinIO thật chưa chạy trong lượt này; chưa bấm thử trong app
    desktop (mới thử trên server Next riêng ở cổng 3299). Chữ nhận dạng tiếng Creole / Lào / Khmer với model small còn sai nhiều.

### Fixed

- **STT "Tự nhận diện" thật sự dò ngôn ngữ.** transformers.js không tự dò — bỏ trống là ép tiếng Anh, nên âm thanh tiếng khác bị
  DỊCH sang tiếng Anh thay vì chép lại. Worker (`scripts/stt-worker.cjs`) giờ chạy một bước giải mã trên đoạn có tiếng đầu tiên, lấy
  token ngôn ngữ có xác suất cao nhất rồi nhận dạng bằng ngôn ngữ đó; `stt.poll` trả thêm `language`. Áp cho cả chế độ từng file.

- **Giọng nói › Import file — chạy STT / TTS hàng loạt từ Excel / CSV.** Thanh "Từng file | Import file" ở đầu tab.
  Chọn file (.xlsx/.xlsm/.csv), sheet, dòng tiêu đề, **cột đích** (STT: đường dẫn file âm thanh trên máy hoặc URL
  http(s), có ô "Thư mục gốc" cho đường dẫn tương đối; TTS: chữ cần đọc) và cột ngôn ngữ theo dòng (tuỳ chọn). Tối đa
  500 dòng mỗi lượt; STT chạy tuần tự, TTS 2 dòng song song; dừng được, chạy lại dòng lỗi.
  Âm thanh TTS lưu vào **thư mục trên máy** (chọn bằng FolderPicker, mỗi lượt một thư mục con) **hoặc MinIO** (cụm có
  sẵn hoặc thêm mới bằng form chuẩn của menu MinIO, chọn / tạo bucket). Với MinIO, file nằm dưới `devbox-tts/` và một
  luật lifecycle tự xoá sau 7 ngày được thêm **chỉ cho prefix đó** (luật cũ của bucket giữ nguyên). Link là presigned
  7 ngày. Ghi MinIO vẫn cần đủ khoá `MINIO_TOOL_ENABLED` + `MINIO_ALLOW_WRITE` + cụm không Read-only.
  Kết quả hiện dạng bảng (lọc trạng thái, STT sửa chữ được, TTS nghe thử) và **xuất Excel**: giữ mọi cột gốc, thêm cột
  kết quả + metadata (trạng thái, lỗi, nhà cung cấp, ngôn ngữ, model, thời lượng, số ký tự, nơi lưu, thời gian xử lý…),
  cộng sheet "Thông tin" ghi lại cấu hình lượt chạy. Route mới: `/api/speech/source` (đọc file âm thanh, chỉ đuôi âm
  thanh/video), `/api/speech/save` (ghi file TTS local), action `ensureExpiry` của `/api/minio`.
  _Chưa kiểm:_ chưa bấm thử giao diện trong app thật; chưa chạy với MinIO thật (luật lifecycle mới thử vòng đọc→ghi XML
  của SDK bằng script); STT hàng loạt chưa chạy trọn luồng. Đã kiểm: type-check, `next build`, đọc/xuất Excel bằng
  script, và trên server thử: TTS Google → lưu local → đọc lại qua `/api/speech/source` khớp từng byte.

- **MongoDB › Dữ liệu — ô Projection nhận danh sách field cách nhau bởi dấu phẩy.** Ngoài JSON như cũ
  (`{"fullname": 1}`), giờ gõ được `fullname, agency, address.district` (field con đi qua dấu chấm) và server
  đổi thành `{"fullname":1,"agency":1,"address.district":1}`. Field có thể bọc trong dấu nháy; field bắt đầu
  bằng `$` hoặc có đoạn rỗng quanh dấu chấm (`a..b`, `address.`) bị từ chối. Ô bắt đầu bằng `{` vẫn đọc như JSON.
  _Chưa kiểm:_ mới thử hàm đọc (`parseProjection` trong `lib/mongoClient.ts`) bằng script và qua type-check,
  chưa chạy query thật trên giao diện.

- **Biến truy vấn — danh sách biến đã lưu, sửa / nhân bản / xoá từng biến.** Hộp 𝑥 Biến giờ mở ra danh sách
  **Biến đã lưu** (tên, nguồn, index/collection, field, ghi chú). Mỗi dòng có ✎ Sửa · ⧉ Nhân bản · ⤵ Chèn · 🗑 Xoá.
  Sửa một biến trên form riêng, bấm **💾 Lưu biến** là ghi ngay (hộp thoại vẫn mở để sửa tiếp biến khác). Biến vẫn
  lưu ở `configs/presets.json` (khoá `es.queryvars`) như trước, dùng chung ba tab ES · MongoDB · PostgreSQL.
  Thêm ô **Ghi chú** cho biến. Xoá hỏi lại ngay trên dòng và báo nếu biến khác đang dùng biến này; đổi tên biến mà
  biến khác đang dùng tên cũ cũng được nhắc (không tự sửa query của chúng). Đang sửa dở mà chuyển biến / đóng hộp
  thoại thì hỏi Lưu rồi tiếp · Bỏ thay đổi · Ở lại (không dùng `window.confirm`).
  _Chưa kiểm:_ mới qua type-check và `check:es-vars`, chưa bấm thử trên giao diện thật.


- **Biến truy vấn nguồn Elasticsearch — lấy giá trị từ kết quả aggs, không chỉ từ các hit.** Field của biến bắt
  đầu bằng `aggs.` (hoặc `aggregations.`) + tên agg thì giá trị lấy trong phần `aggregations` của response:
  `{{q1.aggs.by_tenant.key}}` = key của mọi bucket của agg `by_tenant`. Tự đi xuyên qua `buckets` (cả bucket
  dạng `keyed`) nên agg con viết nối tiếp (`aggs.by_tenant.by_user.key`); agg metric: `aggs.total.value`;
  stats: `aggs.st.max`…; composite: `aggs.c.key.tenant`; `doc_count` / `key_as_string` cũng lấy được. Ô "Field
  mặc định" của biến ES gợi ý sẵn các field này, suy từ phần `aggs` của body (đứng trước field của mapping).
  Phần aggs chạy một lần `_search` size 0, lấy nguyên aggregations không cắt bucket; biến dùng cả field hit lẫn
  field aggs thì hit vẫn đi đường scroll như cũ. Lỗi rõ khi gõ sai tên agg (kèm tên các agg đang có) hoặc body
  không có `aggs`. Hàm xử lý `| …`, giới hạn "tối đa giá trị", cách thay theo vị trí giữ nguyên như field thường.
  "Xuất Excel › Lấy cột từ biến" không tự điền cặp field khi biến được dùng qua path `aggs.…` (giá trị aggs
  không phải cột của dòng) — chọn tay. **Đã kiểm:** `npm run check:es-vars` (thêm 3 ca: đi buckets / agg con /
  metric / composite / keyed, một lần search, trộn hit + aggs, lỗi thiếu aggs, gợi ý field), type-check.
  **Chưa kiểm:** chưa chạy với cluster ES thật trong app.
  *Lỗi hay gặp được bắt trước khi chạy, kèm cách viết đúng:* ghép `$oid` với placeholder (`[$oid{{q1.id}}]`,
  `{"$oid": "{{q1.id}}"}` → dùng `{{q1.id | oid}}`); bọc `[ ]` quanh placeholder trần (ra mảng lồng mảng, `$in`
  khớp 0 dòng); `.value` trên agg chia bucket (báo "trong aggs.tenant không có value — có: key, doc_count", gợi ý
  `.key`); agg `terms` bị cắt bucket (không ghi `size` thì ES chỉ trả 10) → báo lỗi thay vì lấy thiếu. Khung
  "Cách dùng" của hộp 𝑥 Biến có thêm bảng "Lỗi hay gặp" và một ví dụ trọn vẹn ES aggs → Mongo `$in` + `oid`.

- **Trợ lý AI — mở được trang web người hỏi nêu ("mở vnexpress.net xem và tổng hợp"), có xin phép.** Trước đây
  trợ lý trả lời "không gõ được URL": phần mở địa chỉ tự do (`open_link` với `url`) đã có trong app nhưng hướng
  dẫn cho model chỉ nói tới link có sẵn trên màn hình (số L), nên model không biết dùng. Giờ hướng dẫn nêu rõ:
  người hỏi nêu một trang / địa chỉ thì mở thẳng bằng `url` (tên miền trần tự thêm `https://`), ở tab Browser mới
  chạy nền, rồi đọc và mở tiếp bài bên trong bằng số L. **Đi ra internet luôn phải được bấm Cho phép**: thẻ xin
  phép ghi rõ "mở trang internet" kèm địa chỉ đầy đủ; cho phép một lần áp cho các trang cùng tên miền trong câu
  hỏi đó, tên miền khác hỏi lại; từ chối thì trợ lý dừng, không thử địa chỉ khác. Model chỉ được dùng `url` cho
  địa chỉ do chính người hỏi nêu, không đưa dữ liệu đọc được vào đường dẫn. Link có sẵn trên màn hình (số L) vẫn
  mở không hỏi như trước. **Đã kiểm:** type-check. **Chưa kiểm:** chưa chạy một lượt thật với trợ lý trong app
  (model có chọn đúng `open_link` + `url` không, thẻ xin phép, đọc trang sau khi mở).
- **Xuất Excel — lấy thêm cột từ biến truy vấn, và chọn nơi lưu file.**
  *Lấy cột từ biến:* phần "Nối cột từ bảng khác" của hộp xuất (Mongo · ES · PG) có thêm nguồn là **kết quả của một
  biến** (𝑥 Biến). Ca điển hình: đang xuất `tenants` lọc theo `{"_id": {"$in": {{q1.tenant_id | oid}}}}` và muốn
  thêm cột `apiKey` của chính các dòng mà q1 trả về. Query đang xuất có dùng biến thì hộp xuất tự đề nghị
  "💡 … + Lấy cột từ biến q1", bấm một cái là có sẵn phép nối với cặp field hai bên đoán từ chỗ biến đứng trong
  query (`_id` = `q1.tenant_id`) — sửa được (vd. `name` = `q1.name`); biến bất kỳ khác chọn ở "+ Lấy cột từ biến…".
  Không phải khai lại kết nối / bảng / điều kiện: nguồn luôn là query của biến lúc xuất. Vẫn có điều kiện lọc thêm,
  sắp xếp, tối đa dòng nối / dòng; một dòng khớp nhiều dòng của biến thì các giá trị nằm chung ô, cách nhau bằng
  ký tự **phân cách** của cột. Cách chạy: query của biến chạy một lần (trần 200.000 dòng), so khoá phía client
  dạng chuỗi nên ObjectId ↔ chuỗi hex tự khớp, không cần chọn kiểu khoá. Lưu được trong "Cấu hình đã lưu" (thêm
  trường tuỳ chọn `varName`, cấu hình cũ không đổi).
  *Chọn nơi lưu:* bấm xác nhận xuất là mở hộp "Lưu thành" của Windows (đổi tên / thư mục, nhớ thư mục lần trước)
  **trước khi** tải dữ liệu — Huỷ ở hộp lưu thì chưa request nào chạy. Áp cho hộp xuất chung (Mongo / ES / PG /
  Redis / Kafka) và xuất aggregations của ES. Không mở được hộp lưu thì tải về Downloads như cũ.
  **Đã kiểm:** `check:es-vars` (19 ca — có nối từ biến, đoán cặp field, lọc phía client), `check:export-map`,
  `check:es-export`, type-check, build production. **Chưa kiểm:** chưa bấm thử trong app thật — đặc biệt hộp
  "Lưu thành" (`showSaveFilePicker`) chưa xác nhận là WebView2 của app cho mở; biến PostgreSQL chưa có gợi ý
  tên cột (phải tự gõ); tab Tìm nhanh không truyền query gốc nên không có dòng đề nghị 💡 (vẫn chọn biến tay được).
- **Biến truy vấn dùng được ở cả ba tab: MongoDB, PostgreSQL, Elasticsearch.** Trước đây nút **𝑥 Biến** và
  placeholder `{{q1.field}}` chỉ có ở tab ES › Dữ liệu (Mongo / PG chỉ làm *nguồn* của biến). Giờ tab MongoDB ›
  Dữ liệu (ô Filter và Pipeline) và tab PostgreSQL › Dữ liệu (ô SQL) cũng có nút 𝑥 Biến trên hàng tab query và
  thay `{{…}}` trước khi gửi: `{"_id": {"$in": {{q1.tenant_id | oid}}}}`, `WHERE tenant_id IN ({{q1.tenant_id}})`.
  Cả ba tab dùng **chung một danh sách biến** (preset `es.queryvars`, không đổi định dạng). Dưới nút chạy có dòng
  tóm tắt số giá trị + mở ra xem query đã thay biến. Gõ `{{` gợi ý tên biến, gõ `|` gợi ý hàm xử lý — ở ô Filter /
  Pipeline của Mongo, ô SQL của PG và ô SQL của biến PG trong hộp Biến. "⤵ Lưu & chèn" đưa biến vào ô của tab đang
  xem (ô trống → dựng sẵn khung `$in` / `WHERE … IN`). Mongo: lật trang, Count, Xuất Excel, Update dùng lại đúng bộ
  giá trị của lần Find cuối (không chạy lại query nguồn mỗi lần Next); sửa filter có biến mà chưa Find lại thì Xuất
  / Update báo "bấm Find lại" thay vì gửi placeholder lên server; Format / Minify chịu được placeholder đứng trần.
  Tab khôi phục có biến trong query **không tự chạy** khi mở app (nó kéo theo query sang kết nối khác). **Đã
  kiểm:** type-check, `check:es-vars`, `check:sql`, `check:mongo-query`, build production. **Chưa kiểm:** chưa bấm
  thử trong app thật ở cả hai tab mới; mục "⚡ Thực thi SQL" / "Thực thi" (lệnh ghi) và "Tìm nhanh" chưa dùng biến.
- **Biến truy vấn (𝑥 Biến) — hàm xử lý từng giá trị: `{{q1.tenant_id | oid}}`.** Trước đây giá trị
  lấy từ query nguồn luôn được thay vào nguyên dạng (chuỗi / số), nên biến Mongo kiểu
  `{"_id": {"$in": {{q1.tenant_id}}}}` trên bảng `tenants` so chuỗi với ObjectId và không ra dòng nào. Giờ sau tên
  biến được ghi thêm `| hàm`, **không bắt buộc** — không ghi thì lấy nguyên giá trị trả về như cũ, placeholder và
  preset đã lưu không đổi gì. Hàm: `oid`, `date` (ra EJSON, chỉ trong query Mongo) · `str`, `num`, `bool` · `trim`,
  `lower`, `upper` · `prefix:abc-`, `suffix:-abc`; nối được (`| trim | oid`), xử lý xong bỏ trùng lại. Placeholder để trong dấu nháy mà đứng ở chỗ bắt buộc là mảng (`"$in": "{{q1 | oid}}"`, `$nin`, `$all`, `terms` của ES) vẫn ra mảng — trước đó lấy một giá trị và Mongo báo `$in needs an array`. Giá trị
  không đổi được thì báo lỗi kèm chính giá trị đó; viết `oid?` để bỏ qua giá trị sai (số đã bỏ hiện ở dòng tóm
  tắt). Dùng sai chỗ (oid trong body ES / SQL, oid lẫn trong chuỗi, tên hàm lạ) báo lỗi trước khi chạy query nào.
  Gõ `|` trong placeholder là hiện bảng chọn hàm (gõ tiếp để lọc) ở ô body ES và ô filter của biến Mongo; ô
  filter Mongo giờ cũng gợi ý tên biến khi gõ `{{`. **Đã kiểm:** `npm run check:es-vars` (15 ca, fetch giả lập),
  type-check. **Chưa kiểm:** chưa bấm thử trong app thật — bảng gợi ý sau `|` (Monaco và textarea) và một lượt
  chạy `| oid` trên Mongo thật.

### Changed

- **Tab Browser — khôi phục phiên kiểu "lazy" như Chrome.** Mở lại app thì thanh tab vẫn hiện đủ các tab cũ
  nhưng chỉ tab đang xem được dựng `<webview>`; tab khác chỉ tải khi được bấm vào lần đầu (rồi giữ nguyên như
  trước). Mỗi `<webview>` là một tiến trình renderer, khôi phục 15 tab trước đây là 15 tiến trình chạy ngay lúc
  mở app. **Đã kiểm** (bản v2 Tauri): phiên 18 tab → lúc mở chỉ 1 webview, bấm sang tab khác thì thêm đúng tab đó.
  **Chưa kiểm:** bản Electron v1; menu chuột phải "Tải lại" / "Tắt tiếng" trên tab chưa từng mở (tải lại sẽ
  chạy khi tab được mở, tắt tiếng bị vô hiệu như khi guest chưa attach).
- **Trợ lý AI — tự cuộn / tự mở hội thoại ở MỌI màn hình, kể cả khung Zalo người dùng đang xem; thêm `list_chats`.**
  Trước đây app chủ động từ chối ("KHÔNG cuộn" / "KHÔNG mở") khi người dùng đang xem đúng tài khoản Zalo đó, nên
  trợ lý không xem được tin / hội thoại bị khuất và quay ra bảo người dùng đổi menu. Giờ bỏ hai chốt chặn đó: trợ
  lý cuộn hoặc mở hội thoại thì màn hình ấy bị **khoá tạm** (thẻ báo + nút Huỷ, như bản trước), xong tự mở lại hội
  thoại cũ. Hành động mới **`list_chats`**: app tự cuộn danh sách hội thoại Zalo (danh sách ảo chỉ hiện ~13 dòng)
  để đọc cả phần khuất phía dưới, trả về tên, nhóm / cá nhân, giờ tin cuối, số chưa đọc, chữ xem trước của các hội
  thoại có tin từ mốc thời gian. `collect_chats` nhận tối đa 20 tên mỗi lần (trước 12). Hướng dẫn cho model sửa
  theo: cần phần khuất thì tự cuộn, không bảo người dùng cuộn / đổi menu. Skill "Tổng hợp Zalo cho Techlead" trong
  `configs/ai-skills.json` đổi một dòng sang dùng `list_chats` (có bản sao lưu cạnh nó). **Đã kiểm:** type-check;
  `list_chats` trên trang chat giả (63 dòng qua 8 màn hình, đọc đúng số chưa đọc, bỏ qua ô "+12" của avatar, trả
  danh sách về đầu); cách đọc dòng danh sách (`.preview-time`, avatar nhóm) đã đo trên Zalo thật hôm 02/12.
  **Chưa kiểm:** chưa chạy trong app thật sau thay đổi này — việc bỏ chốt chặn cuộn / mở khi đang xem Zalo và
  `list_chats` qua bảng trợ lý chưa có lượt chạy thật nào.

### Fixed

- **Hộp thoại lỗi "git-credential-manager.exe — .NET Framework Initialization Error (mscoreei.dll could not
  be loaded)" bật ra liên tục.** Tự pull Git (lúc mở app và mỗi 10 phút) và màn tổng quan tab Git chạy
  `git fetch` song song cho MỌI repo của project (project "service" có 23 repo). Mỗi lệnh fetch qua https bật
  một Git Credential Manager — app .NET Framework 32-bit — nên vài chục tiến trình .NET khởi động cùng lúc và
  một số chết với hộp thoại trên. Giờ cả server chỉ chạy tối đa 3 lệnh `git fetch` cùng lúc (các repo còn lại
  xếp hàng), và fetch nền đặt `GCM_INTERACTIVE=never` để không bao giờ bật cửa sổ đăng nhập. Tổng quan tab
  Git / một lượt tự pull có thể chậm hơn vài giây. **Đã kiểm:** type-check. **Chưa kiểm:** chưa chạy đủ lâu
  để xác nhận hộp thoại không còn hiện.

- **Workspace Zalo (bản v2) — thỉnh thoảng đơ rồi nạp lại trắng xoá.** Ba nguyên nhân:
  (1) vỏ Tauri báo `render-process-gone` cho MỌI lỗi tiến trình của WebView2 — trang treo vài giây
  (UNRESPONSIVE), GPU process khởi động lại (bắn cho mọi webview cùng lúc), iframe chết — và `WorkspaceView`
  thấy sự kiện đó thì tự nạp lại trang. Giờ chỉ renderer của chính trang chết mới tính là crash; trang treo
  chỉ phát `unresponsive` (như Electron), không nạp lại. (2) Mẹo "nắn bề rộng" của bản Electron (đổi
  width −1px rồi trả lại mỗi khi khung Workspace hiện ra) vẫn chạy ở v2, bắt Zalo dựng lại bố cục hai lần
  mỗi lần mở tab — giờ bỏ qua khi chạy trong vỏ Tauri. (3) Nhịp đọc tin 3 giây không chờ lượt trước xong:
  trang bận thì các lượt quét DOM dồn lại chạy một lúc khi trang tỉnh — giờ lượt trước chưa xong thì bỏ
  nhịp. **Đã kiểm:** type-check, `cargo test`. **Chưa kiểm:** chưa chạy lâu với Zalo thật để xác nhận hết đơ.

- **Nút ⌨ Console ở chân trang luôn hiện.** Trước đây nút chỉ hiện khi có cầu `desktopConsole` của Electron, nên
  ở bản v2 (vỏ Tauri) và khi mở bằng trình duyệt thường nút biến mất hẳn. Giờ nút luôn có; không có cầu Electron thì
  drawer đọc log của server giao diện (Next sidecar) từ gateway `/__devbox/logs`, 2 giây một lần và chỉ khi drawer
  đang mở; đọc không được (vd. chạy `next dev` trần không qua gateway) thì ghi lý do ngay trên đầu drawer. Log v2
  không có giờ từng dòng nên cột giờ được ẩn. **Đã kiểm:** type-check. **Chưa kiểm:** chưa bấm thử trong app v2.

- **Trợ lý AI — gom tin Zalo (`collect_chats`): hai lỗi lộ ra khi chạy trên chat.zalo.me thật (02/12/2026).**
  (1) Số "chưa đọc" bị nhận nhầm từ ô "+12" của avatar nhóm (số thành viên còn lại) — giờ bỏ qua avatar, nhãn giờ và
  chữ xem trước. (2) Một số nhóm bị chép lặp cả đoạn vì vài dòng đầu của phần đã gom đổi giữa hai lần đọc nên không
  tìm được chỗ nối — giờ trượt điểm neo xuống sâu hơn, và khi lần đọc mới đã bao trọn phần cũ thì lấy nó thay vì
  ghép lặp. Bỏ thêm chữ thừa của giao diện Zalo lẫn trong tin (mã nút thả cảm xúc, "Đã nhận"). **Đã kiểm trên Zalo
  thật** (lái các script của app qua cổng gỡ lỗi): gom 58 hội thoại có tin trong ngày hết ~6,5 phút, nhận đúng dòng
  phân cách "Hôm nay / HH:mm Hôm nay / Hôm qua / dd/mm/yyyy", 4 nhóm từng bị lặp ghép liền mạch sau khi sửa, lớp khoá
  hiện đúng trong khung Zalo. **Chưa kiểm:** trường hợp hội thoại CÓ tin chưa đọc (lúc thử mọi hội thoại đều đã đọc
  nên chỉ thấy số 0); chạy trọn luồng qua bảng trợ lý (model gọi `collect_chats`); giới hạn 12 hội thoại / lần gọi
  còn thấp so với ~58 hội thoại một ngày.

### Changed

- **Trợ lý AI — báo "đang tổng hợp dữ liệu" và KHOÁ màn hình trợ lý đang điều khiển, có nút Huỷ.** Khi trợ lý chỉ
  **đọc** một màn hình: hiện thẻ báo, màn hình vẫn dùng bình thường. Khi trợ lý **cuộn / bấm** trên màn hình đó,
  hoặc đang gom tin Zalo (`collect_chats`): phủ lớp khoá — không bấm, không lăn chuột được trên màn hình đó cho tới
  khi xong; các menu khác dùng bình thường. Với Zalo chỉ khoá **đúng tài khoản đang bị quét** (rail tài khoản, tài
  khoản Zalo khác, Telegram vẫn dùng được). Nút **Huỷ** trên thẻ: dừng việc trợ lý đang làm và mở khoá — đang gom
  tin thì trợ lý trả lời bằng phần đã gom và ghi rõ phần chưa đọc; các trường hợp khác tương đương bấm Dừng trong
  bảng chat. Bấm Dừng trong bảng chat giờ cũng dừng luôn lần gom tin đang chạy (trước đó nó chạy tiếp ở nền).
  Trang web nhúng thì lớp khoá nằm NGAY TRONG trang (HTML của app không nổi lên trên `<webview>` được), trong shadow
  root đóng nên trợ lý không đọc phải chữ của chính thẻ báo, và được ẩn lúc chụp màn hình gửi model. Thay cho thanh
  "Dừng" nhỏ của bản `collect_chats` đầu. Gom tin giờ chạy trong cùng một lượt hàng đợi của tài khoản — automation
  gửi tin không chen vào giữa lúc đang đọc. **Đã kiểm** (trang chat giả, Electron ẩn, chuột giả lập ở mức hệ thống):
  khoá nuốt cú bấm + lăn chuột thật, script của app vẫn mở / đọc / cuộn được dưới lớp khoá, nút Huỷ phát tín hiệu,
  chế độ chỉ báo không chặn gì. **Chưa kiểm:** chưa chạy trong app thật — lớp phủ cho menu KHÔNG phải trang web
  (bám theo khung pane) và việc kéo focus bàn phím về cửa sổ chính khi bấm vào lớp khoá mới chỉ qua type-check.
  Không chặn phím trong trang bị khoá (automation gửi tin cần phím thật) — dựa vào việc bỏ focus.
- **Trợ lý AI — gom tin nhiều hội thoại Zalo trong MỘT bước (`collect_chats`), chạy được cả khi đang xem Zalo.**
  Trước đây tổng hợp Zalo là vòng "mở nhóm → cuộn → đọc", mỗi nhịp một lượt hỏi model, và hễ người dùng đang xem
  đúng tài khoản Zalo đó thì app chặn hẳn (chỉ đọc được nhóm đang mở sẵn — "đã quét 1/8"). Giờ app tự lái bằng
  script: mở từng hội thoại, cuộn tới mốc thời gian, ghép chữ các lần đọc, rồi trả khung Zalo về hội thoại cũ; model
  chỉ nhận kết quả một lần để tổng hợp. Trước khi mở mỗi hội thoại app **ghi lại số tin chưa đọc** (mở là Zalo đánh
  dấu đã xem) và bản tổng hợp nêu "bạn chưa đọc / đã đọc" cho từng nhóm. Đang xem Zalo thì khung hiện thanh báo
  "Trợ lý AI đang gom tin (i/n)…" kèm nút **Dừng**; tự bấm sang hội thoại khác giữa chừng thì phần đọc dở bị bỏ chứ
  không ghi nhầm. Giới hạn: 12 hội thoại và ~2 phút mỗi lần gọi, 40 000 ký tự mỗi hội thoại. `open_chat` giữ nguyên
  (vẫn không chuyển hội thoại khi người dùng đang xem). Hai skill Zalo trong `configs/ai-skills.json` đã đổi sang
  dùng `collect_chats` (bản cũ sao lưu cạnh nó). **Đã kiểm:** ghép tin + đọc mốc ngày (test đơn vị); script mở /
  đọc / cuộn / thanh báo trên một trang chat GIẢ bằng Electron ẩn (400 tin liền mạch, huy hiệu chưa đọc, nút Dừng).
  **Chưa kiểm:** chưa chạy trên chat.zalo.me thật — cách nhận khung tin (vùng cuộn lớn nhất bên phải danh sách), dòng
  phân cách ngày và huy hiệu chưa đọc của Zalo thật là suy đoán có căn cứ, chưa đo. Chưa nối kho tin của nhánh Zalo
  API (listener đang không đăng nhập được từ 23/11 — lỗi 102).
- **Nút Cập nhật không còn bị chặn chỉ vì đang có code sửa dở.** Trước đây hễ thư mục app có thay đổi chưa commit
  là từ chối, phải cất tạm (stash) mới kéo được. Giờ chỉ chặn khi file đang sửa dở **trùng** với file mà bản mới
  đụng tới (so tên file bằng git, kể cả file đổi tên, tên có dấu, thư mục mới chưa add); không trùng thì kéo về
  ngay và việc đang dở giữ nguyên, thông báo ghi rõ "N file bạn đang sửa dở vẫn giữ nguyên". Khi trùng, hộp thoại
  chỉ liệt kê đúng các file trùng, vẫn có nút "Cất tạm rồi cập nhật". Vẫn chỉ `merge --ff-only`: nếu phép so sót,
  git tự từ chối trước khi ghi gì. **Đã kiểm:** ba ca (không trùng / trùng / cất tạm) trên repo giả qua
  `lib/selfUpdate.ts`. **Chưa kiểm:** chưa bấm thử trong app thật; không phát hiện được ca "không trùng file nhưng
  code mới làm hỏng code đang sửa dở" (ví dụ bản mới đổi tên hàm mà code dở đang gọi).

### Added

- **Tab Ảnh — nút "✕ Đóng" để thoát khỏi ảnh đang sửa.** Nằm cạnh tên ảnh trên thanh trên; đóng xong về màn hình
  trống "Thả ảnh vào đây" và app không tự mở lại ảnh đó lần sau. Có thay đổi chưa lưu thì hiện thanh hỏi lại
  (Ở lại / Lưu thành… / Đóng, không lưu). Đóng ảnh cũng bỏ luôn ảnh kèm và kế hoạch của Trợ lý. **Chưa kiểm:** mới
  type-check, chưa bấm thử trong app thật.
- **Tab Ảnh — "Làm giúp" ghép được người từ ảnh khác và thay nền.** Ô Trợ lý có **＋ Ảnh kèm** (hoặc dán ảnh thẳng
  vào ô yêu cầu): đưa ảnh thứ hai rồi gõ "ghép người này vào bên phải", "lấy ảnh này làm nền"… **Ghép**: engine tách
  chủ thể khỏi ảnh kèm, đặt đúng chỗ và đúng cỡ theo phối cảnh, lật ngang nếu hướng nhìn ngược, khớp tông nhẹ, thêm
  bóng tiếp đất — và **không vẽ lại bên trong chủ thể**, nên mặt người giữ nguyên. **Thay nền**: giữ chủ thể, vẽ nền
  mới theo mô tả hoặc dùng ảnh kèm làm nền. Trợ lý nhận thêm bản ảnh có kẻ lưới toạ độ để chỉ vị trí cho chính xác
  (không có lưới nó từng đặt người lơ lửng giữa tán cây), và sau khi chạy **tự kiểm kết quả**: chưa đạt mà sửa được
  thì tự chỉnh kế hoạch và chạy lại một lần. Đo trên GTX 1050 3 GB với ảnh chụp thật 1400×933: ghép người đứng 15 s,
  ghép cận cảnh có hoà mép 53 s, đổi nền 54 s (chưa kể trợ lý lập kế hoạch 7–16 s). Thử bằng
  `npm run check:image-auto -- --image=<cảnh> --ref=<ảnh người> --wish="…"`. **Chưa kiểm:** chưa bấm thử nút trong
  app thật; mới thử 3 ảnh thật; ảnh kèm nhiều người và "lấy ảnh kèm làm nền" chưa chạy thật; nhánh tự chạy lại chưa
  có lượt nào kích hoạt (trợ lý đều chấm đạt). Còn lỗi nhỏ: viền tóc ngả màu nền cũ, nền vẽ mới hơi mềm.
- **Tab Ảnh — "Làm giúp": gõ một câu, trợ lý và engine tự sửa ảnh.** Ô Trợ lý có nút **Làm giúp** (Ctrl+Enter):
  trợ lý nhìn ảnh + đọc yêu cầu tiếng Việt, lập tối đa 4 bước (xoá vật thể, vẽ lại, hài hoà, tách nền, làm nét,
  chỉnh màu), rồi engine **tự chạy** — tự tìm vùng cần sửa bằng tên vật thể (SAM), lùi về điểm / khung trợ lý chỉ
  nếu không tìm thấy, tự khoanh cả bóng đổ khi xoá. Không cần tô vùng, không cần viết mô tả tiếng Anh. Mỗi bước là
  một phiên bản trong lịch sử; xong thì trợ lý tự so trước / sau và nhận xét. Đây là đường "sửa theo câu lệnh" cho
  máy GPU nhỏ (Qwen-Image-Edit cần ≥ 10 GB VRAM vẫn khoá, thông báo khoá giờ chỉ sang nút này). "Gợi ý cách làm"
  (điền sẵn, bạn tự bấm) vẫn còn. Đo trên GTX 1050 3 GB: "bỏ quả bóng đỏ đi" 32 s; "bỏ bóng đỏ, đổi tam giác vàng
  thành quả cam, làm ảnh ấm hơn" 73 s cho 3 bước. Kiểm bằng `npm run check:image-auto` (trợ lý thật + engine thật).
  **Chưa kiểm:** chưa bấm thử nút trong app thật (mới kiểm đường server và type-check); mới thử ảnh dựng bằng SVG,
  chưa thử ảnh chụp thật.
- **Tab Ảnh chạy được trên GPU NVIDIA nhỏ / đời cũ (đo thật trên GTX 1050 3 GB).** Trình cài engine chọn bản torch
  theo đời card (`cu126` cho GTX 10 trở về trước, `cu130` cho RTX 20+), **chạy thử một phép tính CUDA thật** sau khi
  cài, hỏng thì thử bản còn lại rồi mới lùi về CPU kèm lý do — trước đây luôn cài `cu130`, card cũ không dùng được
  GPU mà không báo gì. Máy đã lỡ cài sai: bấm "Cài lại" là tự sửa. Thêm tầng **GPU nhỏ** (dưới 6 GB VRAM): vẽ lại /
  hài hoà ở 512 px, 20 bước (**132 s → 34 s**), xoá vật thể ở 1024 px, bấm-chọn một vòng (**10–17 s → 6 s**), nhả
  model khi đổi công cụ. Node xoá vật thể báo bộ quản lý VRAM dọn chỗ trước và tự lùi về CPU khi hết VRAM.
  `npm run check:image -- --run` in thêm đỉnh VRAM từng công cụ. Số đo đầy đủ ở `comfy/GPU-3GB-HANDOFF.md`.
  **Chưa kiểm:** ngưỡng 6 GB mới đo ở 3 GB; làm nét ảnh trên ~12 MP chưa đo.
- **Tab Ảnh — nhanh hơn, nhẹ hơn, đỡ phải gõ tiếng Anh.**
  · *Làm nét* có hai mức: **Nhanh** (model gọn 5 MB, mặc định trên máy không GPU — ảnh 0,5 MP từ ~165 giây còn ~11
  giây) và **Đẹp nhất** (Real-ESRGAN đầy đủ, mặc định trên GPU). Gói "Cơ bản" cần tải thêm 5 MB.
  · *Bấm chọn* vật thể trên CPU chỉ chạy một lượt model thay vì hai: ~45 giây mỗi lần thay vì ~90; thêm ô **gõ tên
  vật thể** (tiếng Anh) để chọn mà không cần bấm.
  · Mô tả viết **tiếng Việt được tự dịch sang tiếng Anh** (nhờ trợ lý) trước khi chạy; ô mô tả đổi thành bản dịch
  để thấy model nhận gì.
  · **Kéo để di chuyển ảnh** khi phóng to (hoặc nút chuột giữa); ảnh lớn hơn 2560 px hiển thị bằng bản thu nhỏ khi
  đang xem thu nhỏ — đổi bước không còn phải nạp lại PNG vài chục MB.
  · Engine **nhả model của công cụ trước** khi đổi sang công cụ khác trên máy CPU (hết lỗi hết bộ nhớ ở lượt đầu
  sau khi đổi công cụ), và ảnh tạm gửi cho engine được **xoá sau mỗi lượt** (trước đây dồn mãi trong
  `data/comfyui/input/devbox`). Bấm Dừng lúc engine đang khởi động thì huỷ ngay.
  · Đã kiểm trên bản production chạy bằng Electron: sharp, bật engine, mức ưu tiên thấp, tự tắt khi rảnh, trình cài.

- **Tab Ảnh — chỉnh sửa ảnh, có AI (ComfyUI chạy ngầm).** Mở ảnh bằng nút, kéo thả, dán Ctrl+V, hoặc thả lên menu.
  **Cơ bản** (không cần engine): cắt theo tỉ lệ, xoay / lật / nắn nghiêng, đổi cỡ, chỉnh màu có xem trước đúng kết
  quả. **AI**: xoá vật thể (LaMa), tách nền (BiRefNet — nền trong suốt / màu / làm mờ), làm nét ×2 ×4 (Real-ESRGAN),
  vẽ lại vùng chọn theo mô tả, hài hoà vùng ghép, sửa theo câu lệnh (Qwen-Image-Edit), bấm-chọn vật thể (SAM 3).
  Engine là ComfyUI ghim `v0.46.4` trong `data/comfyui`, **chỉ bật khi bấm chạy** một công cụ AI và tự tắt sau 10
  phút rảnh. **Mỗi máy tự dò phần cứng**: có GPU NVIDIA → torch CUDA + mở công cụ nặng; không có → CPU, công cụ nặng
  hiện mờ kèm lý do. Cài bằng nút trong hộp thoại Engine hoặc `npm run image:setup`; model tải theo gói, tạm dừng /
  tải tiếp được. Công cụ có tô vùng chỉ đổi pixel trong vùng tô (ngoài vùng giữ nguyên từng bit — có kiểm trong
  `npm run check:image -- --run`). Mỗi thao tác là một bước lịch sử, file gốc chỉ đổi khi bấm Lưu. Ô **Trợ lý** xem
  ảnh + yêu cầu tiếng Việt để chọn công cụ và điền mô tả tiếng Anh, và nhận xét kết quả.
  Engine chạy ở mức ưu tiên thấp hơn app để giao diện không giật khi model dùng hết CPU.
  *Chưa kiểm:* nhánh GPU (torch CUDA, Qwen-Image-Edit, SD 1.5 28 bước) mới đối chiếu cấu trúc với ComfyUI, chưa
  chạy thật vì máy viết ra nó không có GPU.

- **Trợ lý AI đọc nhóm Zalo mà không cần mở nhóm.** Đang ở menu khác, hoặc đang đọc hội thoại khác ngay trong
  Zalo, vẫn hỏi được "phân tích nhóm A", "nhóm X hôm nay bàn gì", "mở các link trong nhóm Y": trợ lý có hành động
  mới `open_chat` — tìm hội thoại theo tên trong Zalo của menu Workspace (không phân biệt dấu / hoa thường, khớp
  "chứa"; quét cả tab Chưa đọc / Tất cả; nhóm cũ không còn trong danh sách thì tìm bằng ô tìm kiếm của Zalo), mở nó
  **ở nền** rồi đọc / cuộn lên xem tin cũ / mở link như mọi màn hình khác. Nhiều tài khoản Zalo thì thử lần lượt
  (hoặc theo tên tài khoản người hỏi nói); tên khớp nhiều nhóm thì trợ lý hỏi lại. Xong câu hỏi, Zalo tự **mở lại
  hội thoại bạn đang để** (trừ khi bạn đã tự chuyển sang hội thoại khác). Link trong thẻ link của Zalo (chỉ hiện tên
  miền) giờ lấy được **URL thật** nên `open_link` mở đúng trang. Mở hội thoại thì Zalo đánh dấu đã xem, như mở tay.

- **Trợ lý AI — Kỹ năng.** Bảng trợ lý có thêm màn **Kỹ năng**: mỗi kỹ năng là một quy trình bạn soạn cho một loại
  việc (tên, "Dùng khi", từ khoá, màn hình áp dụng, hướng dẫn Markdown) — vd "Phân tích nhóm Zalo" (có sẵn **mẫu**).
  Khác kho tri thức (luôn gửi kèm), kỹ năng chỉ được nạp khi cần: câu hỏi (hoặc câu hỏi liền trước) có từ khoá —
  không phân biệt dấu, nguyên từ —, đang mở đúng màn hình, hoặc **trợ lý tự xin nạp** sau khi đọc danh mục tên +
  "Dùng khi" của các kỹ năng còn lại (khối `<dung_ky_nang>`, app hỏi lại kèm kỹ năng, tối đa 2 lần / câu hỏi). Tối
  đa 3 kỹ năng / câu hỏi; dưới câu trả lời ghi kỹ năng đã dùng, chip 🧩 cho biết kỹ năng nào hợp màn đang mở.
  Bật/tắt từng kỹ năng, nhập / tải về dạng **SKILL.md** (frontmatter `name`, `description`, `keywords`, `screens`).
  Kỹ năng chỉ là chữ trong prompt — không cấp thêm công cụ hay hành động nào cho trợ lý. Lưu ở `ai-skills.json`
  trong thư mục cấu hình.
- **Trợ lý AI xuất file — phải bấm đồng ý.** Hỏi "xuất báo cáo ra docx", "làm file Excel số liệu này", "vẽ biểu đồ
  thành ảnh"… thì trợ lý viết nội dung file trong câu trả lời (khối `<xuat_file>`, vẫn không có công cụ), bảng chat
  hiện thẻ **Xuất file** liệt kê các file; chỉ khi bấm **Xuất** mới dựng file và mở hộp thoại Lưu của app. Hỗ trợ
  `.txt .md .csv` (thêm BOM cho Excel) `.json .html`, `.docx` (từ Markdown — tiêu đề, danh sách, bảng, code,
  link; `.docs` hiểu là docx) và `.doc` (HTML kiểu Word), `.xlsx` (từ CSV, nhiều sheet, tiêu đề đậm + lọc, giữ số 0
  đầu), ảnh `.png .jpg .webp .svg` (trợ lý vẽ SVG, hoặc lấy ảnh chụp màn hình của câu hỏi), video `.webm` / `.mp4`
  (khung SVG hoặc trình chiếu các ảnh chụp màn hình, ghi bằng MediaRecorder). File dựng **trong bộ nhớ**, không
  ghi file tạm; xuất xong hoặc bấm **Bỏ** thì nội dung + ảnh chụp bị xoá khỏi bộ nhớ, URL tải được thu hồi; nội dung
  không lưu cùng lịch sử chat (tải lại trang = hết hạn).
- **Trợ lý AI tự mở link rồi đọc.** Mỗi lần đọc màn hình có thêm mục **Link mở được**, gom link ở MỌI nơi: thẻ
  link trong giao diện app và trong trang web nhúng (Browser, Workspace, Zalo, Mail…, cả iframe), URL trần trong
  chữ, và **link ẨN trong ô Google Sheets** (ô chỉ hiện chữ như tên repo — lấy bằng bản .xlsx tải qua phiên đăng
  nhập của tab, đọc link từng ô kể cả `=HYPERLINK()`, ghi rõ ô `Sheet!I5`) / trong Google Docs (bản .html). Hành
  động mới `open_link` mở link sang một **tab Browser mới ở nền** (màn hình người dùng không đổi, hồ sơ đăng nhập
  theo trang chứa link) rồi đọc luôn trang đó. Số link (L1, L2…) giữ nguyên suốt câu hỏi nên trợ lý mở lần lượt
  cả một cột tài liệu rồi tổng hợp; giữ tối đa 3 tab trợ lý sống cùng lúc, xong câu hỏi đề nghị tắt các tab đã mở.
  Link không có trên màn hình phải được người dùng cho phép. Một câu hỏi được tới 45 bước thao tác.
- **Menu ✳ ClaudeAI — gửi prompt tới Claude qua Claude API.** Cùng giao diện với menu OpenAI (nhiều cấu hình,
  ⚙ góc phải, nhiều tab request, đổi tên trên tab, chọn model bằng dropdown + nhập tay, import file, Nâng cao,
  lịch sử 5 request, Copy cURL, thời gian xử lý), gọi bằng SDK chính thức `@anthropic-ai/sdk` (API 2026-10-21,
  khoá gửi dạng Bearer). Khác OpenAI: không có temperature (API Claude hiện tại không nhận) — thay bằng **Effort**
  (low … max); **Max tokens** bắt buộc, để trống = 64.000; **token input đếm thật** bằng endpoint `count_tokens`
  của Anthropic; kết quả hiện input (gồm phần cache đọc / ghi) và output; báo rõ khi bị cắt (`max_tokens`) hoặc bị
  từ chối (`refusal`, kèm loại). Model đời mới (Fable 5.x, Opus 5 / 5.5, Sonnet 5.5) bật sẵn **fallback** — bị từ
  chối thì API tự chạy lại trên model khác và báo model đã trả lời (tắt được trong Nâng cao). Cấu hình lưu ở
  `configs/claude.json`. Kho cấu hình + prompt mẫu tách thành `lib/llmProfiles.ts` dùng chung cho hai menu.
- **Menu 🤖 OpenAI — gửi prompt tới ChatGPT qua API.** Tab **Cấu hình** lưu được **nhiều cấu hình** (vd Công ty,
  Cá nhân, OpenRouter), mỗi cái có tên, khoá API, model mặc định; mục **Nâng cao** (thu gọn, tuỳ chọn) có base URL
  (dùng dịch vụ tương thích OpenAI như proxy Azure, OpenRouter, LM Studio, Ollama), organization, project; một cấu
  hình là mặc định; nút **Thử kết nối** lấy danh sách model bằng cấu hình đang soạn. Khi gửi request thì **chọn
  cấu hình** rồi chọn model (danh sách model theo tài khoản của cấu hình đó). Cấu hình cũ (một khoá) tự thành cấu
  hình "Mặc định". Màn gửi request gọn: cấu hình, model, prompt, file; **prompt mẫu, định hướng (system prompt),
  temperature, max tokens, dạng kết quả** nằm trong mục **⚙ Nâng cao** thu gọn — dòng tiêu đề tóm tắt những gì
  đang bật bên trong, tự mở khi chọn prompt mẫu. **Import file** vào prompt (nút 📎 hoặc kéo thả, tối đa 5 file): doc, docx, txt, csv, pdf, xlsx —
  chữ trong file được đọc ra ở server (mammoth, word-extractor, unpdf, ExcelJS; mỗi sheet thành bảng) và gửi kèm
  sau prompt, mỗi file một khối có tên; PDF scan không có lớp chữ thì báo rõ. Nút **⧉ Copy cURL** (bấm được khi
  request đã điền đủ) chép lệnh cURL tương đương — cùng cấu hình, model, định hướng, prompt, tham số, file — để
  chạy lại ở Postman / terminal mà so sánh; gửi với `"stream": false`, khoá là biến `$OPENAI_API_KEY` trừ khi chọn
  "kèm khoá thật" (có hỏi xác nhận). Phần Kết quả hiện **thời gian xử lý** tính từ lúc bấm Gửi tới lúc có kết quả
  đầy đủ (đồng hồ chạy trong lúc chờ; xong thì kèm lúc chữ đầu tiên về) — dưới 5 giây hiện mili giây, dưới 1 phút
  làm tròn giây, từ 1 phút hiện phút + giây; lịch sử lưu luôn thời gian này.
  Tab Gửi request mở được **nhiều tab** như menu API (＋ mở tab, ✕ / chuột giữa đóng, chuột phải: nhân bản, đóng
  tab khác / bên trái / bên phải / tất cả); mỗi tab có cấu hình, model, prompt, file, kết quả riêng và chạy nền được
  khi đang xem tab khác (nhãn tab: … đang chạy, chấm xanh xong, chấm đỏ lỗi); các tab + bản nháp được nhớ qua lần mở
  sau. **Lịch sử** giữ **5 request gần nhất** trong trình duyệt, dùng chung mọi tab — bấm một mục là mở lại request
  đó (cấu hình, model, định hướng, tham số, kết quả) ở tab mới.
  **Tên request** (tuỳ chọn, lưu cùng bản nháp và lịch sử) đổi ngay trên tab: bấm đúp tên tab (hoặc chuột phải →
  Đổi tên), Enter lưu / Esc huỷ; tên dài được cắt bằng "…", rê chuột xem đủ. Bố cục dồn chiều cao: hàng trên chỉ
  có các tab request (trái) và nút **⚙ Cấu hình** (góc phải, chấm cam khi chưa có khoá); khung request và kết quả
  cao hết màn hình, ô prompt / định hướng và ô kết quả giãn theo nội dung, chỉ cuộn khi vượt chiều cao màn hình.
  Hàng nút (Gửi, Copy cURL…) luôn thấy: prompt ngắn thì nằm ngay dưới, prompt dài thì ghim ở đáy khung và ô prompt
  co lại tự cuộn; màn hẹp thì ô prompt cao tối đa ~60% màn hình, hàng nút dính đáy khi cuộn. **Token**: trước khi gửi hiện ước tính
  token input (đếm ở server bằng tokenizer của OpenAI — js-tiktoken, o200k / cl100k theo model — trên đúng các message
  sẽ gửi, cập nhật khi gõ / đính file); sau khi có kết quả hiện số thật từ API: input (kèm phần cache), output (kèm
  phần suy luận). Model luôn **chọn bằng
  dropdown** (model của tài khoản lấy qua API; gợi ý sẵn khi chưa lấy được), mục cuối **Nhập tay model khác…** cho
  model mới app chưa kịp biết — model nhập tay được nhớ cho lần sau. Khoá chỉ lưu ở `configs/openai.json` trên máy
  (không lên git) và không bao giờ trả về trang — trang chỉ thấy dạng `sk-p…3fQa`, lỗi từ API cũng được che khoá.
  Tab **Gửi request**: ô **Định hướng** (system prompt — vai trò, giọng văn, định dạng kết quả) + **Prompt**, chọn
  model, temperature, max tokens, kết quả dạng chữ hoặc JSON; kết quả hiện dần (Markdown hoặc JSON đã định dạng),
  sao chép, dừng giữa chừng, báo số token và khi bị cắt vì max tokens. **Prompt mẫu** (định hướng + tham số, có thể
  kèm prompt) lưu để dùng lại. Ctrl+Enter để gửi.
- **Trợ lý AI chạy nền.** Câu hỏi (khi bật 🖱 "Thao tác màn hình") bám vào màn hình lúc hỏi: bảo trợ lý
  "tổng hợp sheet này" ở tab Browser rồi chuyển sang Công việc hay bất kỳ menu nào khác, trợ lý vẫn đọc,
  cuộn và chụp đúng màn hình cũ ở nền — không kéo bạn quay lại, không đọc nhầm màn hình mới. Áp dụng cho mọi
  menu: trang web nhúng chụp thẳng trang ở nền; màn hình thường thì đọc chữ theo cấu trúc trang và dựng ảnh
  từ giao diện. View đang chạy nền được giữ "sống" (vẫn dựng giao diện, trang web vẫn vẽ) để cuộn và chụp
  đúng. Trợ lý cần xem menu khác thì mở nó **ở nền** — màn hình bạn đang xem không đổi; xong câu hỏi, các
  view trợ lý tự mở thêm (trừ view bạn đang ở) được đề nghị **Tắt các view này / Giữ lại** để giải phóng bộ
  nhớ. Cần bấm nút thì bảng trợ lý tự mở để xin phép.
  **Google Sheets / Docs / Slides** đọc thẳng dữ liệu xuất của Google (CSV của sheet đang mở, chữ của Docs /
  Slides) bằng phiên đăng nhập của chính tab đó — có toàn bộ dữ liệu, không phải cuộn, chạy nền vẫn đủ.
- **STT / TTS qua API: đọc kết quả linh hoạt hơn.** Ở mục Response, đường dẫn JSON khai được nhiều phương án
  ngăn bằng `|` (vd `data.url | data.link | url`) — lấy cái đầu tiên có giá trị, nên chịu được API đặt tên
  trường khác nhau, lồng bao nhiêu cấp cũng được. TTS có thêm kiểu **"URL hoặc base64 trong JSON (tự nhận)"**
  và ô **Định dạng audio** (Tự nhận / MP3 / WAV / OGG / M4A / AAC / FLAC / WebM); để "Tự nhận" thì đoán theo
  đuôi file trong URL, rồi Content-Type, rồi nội dung file — trước đây file `.wav` CDN trả kiểu chung chung bị
  gắn nhầm thành MP3. Văn bản dài phải gọi nhiều lần mà nhà cung cấp trả WAV nay được ghép thành một file WAV
  đúng (trước chỉ nghe được phần đầu). STT có thêm kiểu **"URL file kết quả trong JSON"**: tải file đó về,
  đọc chữ thuần hoặc đọc theo đường dẫn nếu file là JSON. Nút "Thử" hiện đường dẫn đã khớp, URL đã tải và
  định dạng nhận ra. Có mẫu điền sẵn cho API kiểu OMI AI (body JSON, kết quả ở `data.url`). Chỉ hỗ trợ API
  đồng bộ; kiểu job + hỏi lại kết quả để sau.
- **Trợ lý AI đọc được mọi view.** Khi bật 🖱 "Thao tác màn hình", lệnh đọc màn hình nay lấy cả chữ bên
  trong trang web nhúng (tab Browser, Zalo, Workspace, Google Docs… gồm cả iframe), toàn bộ nội dung
  editor Monaco, 300 dòng cuối của terminal, và mọi pane đang hiện trong Ultra View — nên có thể bảo trợ lý
  "tóm tắt / phân tích trang này, log này, màn hình này". Chỉ đọc: vẫn không bấm hay gõ vào bên trong
  trang web / editor / terminal. Mỗi bước còn gửi kèm **ảnh chụp màn hình** đang xem (như Claude in Chrome)
  để trợ lý nhìn được phần vẽ bằng canvas — ô dữ liệu Google Sheets, biểu đồ, bảng tính. Trợ lý còn **tự cuộn**:
  mỗi lần đọc liệt kê các vùng có thanh cuộn (dọc / ngang, đang ở đâu, còn bao nhiêu màn hình), rồi cuộn từng
  màn hình để đọc phần đang bị khuất — trang tự vẽ như Google Sheets thì lăn chuột thật. Tối đa 20 bước mỗi câu hỏi.
- **Git: Clone cả group GitLab.** Trong tab Git → **⚙ Quản lý** có nút **⇊ Clone cả group…**: dán đường dẫn
  hoặc ID của một group (URL đầy đủ, `nhom/nhom-con`, hay số ID kèm host), app quét mọi repo của group
  gồm cả nhóm con và liệt kê ra. Tick repo cần lấy (có **Chọn tất cả** / **Bỏ chọn tất cả**, ô lọc theo
  tên), nhập branch (để trống = branch mặc định của từng repo; repo nào thiếu branch đã nhập thì tuỳ chọn
  lùi về branch mặc định), chọn thư mục cha trên máy rồi bấm clone. Repo đã có sẵn trong thư mục cha được
  đánh dấu "đã có" và bỏ qua; repo lỗi vẫn giữ tick để bấm thử lại. Clone chạy nền 3 repo một lúc, dừng
  được giữa chừng; thư mục cha chưa phải project thì có thể thêm luôn thành project của tab Git. Quét
  dùng token GitLab đã lưu theo host (thiếu thì nhập ngay trong hộp thoại, scope `read_api`); clone dùng
  credential git của máy.
- **STT & TTS: nhiều nhà cung cấp, tích hợp qua API bằng cấu hình động.** Mỗi cột của công cụ Giọng nói
  có ô chọn nhà cung cấp; mặc định vẫn là Whisper trên máy (STT) và giọng Google (TTS). Nút
  **⚙ Nhà cung cấp** mở hộp thoại thêm nhà cung cấp khác: tên, endpoint, authentication (Bearer / API key
  trong header hoặc trên URL / Basic), headers, body (JSON, form, urlencoded, file âm thanh, chuỗi thô) và
  response (đường dẫn JSON tới chữ; hoặc audio dạng file, base64, URL). Input đưa vào bằng biến
  `{{audio}}`, `{{audio_base64}}`, `{{text}}`, `{{language}}`… cùng biến tự đặt (model, voice…); nút **Thử**
  gọi thật và hiện nguyên phản hồi của API để dò đường dẫn output. Có sẵn hai mẫu kiểu OpenAI. Nhà cung
  cấp đang chọn cũng được nút micro và nút Đọc của trợ lý dùng. Cấu hình (kèm khoá API) lưu ở
  `configs/speech-providers.json`.
- Mục **🎙 Giọng nói** trên menu chính (trước đây chỉ là tab con trong Tools).
- **STT & TTS (giọng nói ⇄ chữ).** Tab Tools có công cụ mới **🎙 Giọng nói**: thả / chọn file âm thanh
  hay video (hoặc ghi âm) để ra chữ, và dán chữ để nghe hoặc tải file `.mp3`. Trong khung chat trợ lý
  có nút micro (nói thay vì gõ) và nút **🔊 Đọc** dưới mỗi câu trả lời.
  STT dùng Whisper **chạy ngay trên máy** (`@huggingface/transformers`, không cần key, âm thanh không
  rời máy): hai model "Chính xác" (small, 240 MB) và "Nhanh" (base, 77 MB) tự tải về `data/models/` ở
  lần dùng đầu; tối đa 30 phút mỗi lượt, chữ hiện dần theo từng đoạn, dừng được giữa chừng. Whisper
  chạy trong tiến trình riêng (`scripts/stt-worker.cjs`) nên app không đứng hình lúc nhận dạng.
  TTS dùng giọng đọc Google (cùng nguồn nút 🔊 của Dịch nhanh) — chữ cần đọc được gửi tới Google.
  Cần `npm install` sau khi kéo bản này về (thêm một dependency).
- **Trợ lý AI: thao tác màn hình.** Bật công tắc 🖱 "Thao tác màn hình" trong khung chat thì trợ lý
  tự mở tab của app, đọc chữ đang hiện trên màn hình và bấm phần tử để trả lời (vd "vào Công việc xem
  hôm nay có deadline nào không"). Tab / tab con được bấm ngay; mọi nút khác phải bấm **Cho phép** trong
  bảng chat. Không gõ chữ, không điền form, không chạy lệnh; không đọc được trang web nhúng (Zalo,
  Browser). Tối đa 8 bước mỗi câu hỏi, từng bước hiện trong câu trả lời.
- **Trợ lý AI + kho tri thức riêng.** Nút ✨ Trợ lý trên thanh menu mở bảng chat neo bên phải
  (khung app co lại nên dùng song song được với mọi tab, kể cả Zalo/Browser). Mỗi câu hỏi gửi kèm
  tên màn hình đang mở; trả lời hiện dần, dừng được, chọn model, đính kèm ảnh/PDF/file chữ bằng dán,
  kéo thả hoặc nút 📎. Màn **Kho tri thức**: thêm / sửa / bật-tắt / xoá tài liệu, nhập file chữ, lưu
  một câu trả lời thành tài liệu; tài liệu đang bật được gửi kèm mỗi câu hỏi (quá 60.000 ký tự thì
  chỉ gửi các đoạn liên quan nhất). Chạy bằng `claude` CLI của máy, **không có công cụ**: trợ lý chỉ
  gợi ý, không chạy lệnh hay đọc/ghi gì trên máy. Kho lưu ở `configs/ai-knowledge.json`.
- **Tab MinIO: quản lý bucket / object ngay trong DevBox, và Monitor giám sát luôn MinIO.**
  Cấu hình server (endpoint dán URL cũng được, access/secret key, ssl, region) lưu local cùng
  kiểu với Postgres; có export/import cấu hình và nút Test. Duyệt bucket → thư mục → object,
  lọc, xem chi tiết + xem trước ảnh/văn bản, tải xuống (stream qua server, không lộ secret),
  copy link tạm (presigned). Ghi (upload, xoá object/thư mục, tạo/xoá bucket) cần
  `MINIO_ALLOW_WRITE=true` **và** bỏ chọn Read-only trên server đó; xoá thư mục/bucket bắt
  gõ lại tên. Monitor có thêm loại **MinIO**: độ trễ, số bucket, quorum ghi
  (`/minio/health/cluster`), dung lượng / node / ổ đĩa (Prometheus metrics) và đĩa/RAM/CPU máy
  chủ (node_exporter); luật xanh/vàng/đỏ kiểm bằng `npm run check:monitor`. Bật bằng
  `MINIO_TOOL_ENABLED=true`.
  MinIO tách **S3 API** (cổng 9000) và **Console** (cổng 9001) nên mỗi server cấu hình riêng:
  endpoint S3 API, địa chỉ Console (nút “Console ↗” mở nhanh), Metrics URL + token và
  node_exporter. Mọi ô địa chỉ nhận cả `IP:port` lẫn domain/URL đầy đủ (thiếu scheme thì tự
  thêm). Tổng quan có thanh dung lượng, ổ đĩa, node, tổng object, dung lượng từng bucket
  (từ metrics, không phải quét) và mục máy chủ — thanh chỉ số dùng chung với PostgreSQL
  (`components/health/Meters.tsx`) và tô màu theo đúng luật của Monitor.
  Mục **🖥 Console** nhúng thẳng MinIO Console vào tab và đăng nhập sẵn: server đăng nhập hộ bằng
  key đã lưu (secret không xuống trình duyệt, chỉ cookie phiên được nạp vào `<webview>`), nên
  không phải gõ lại. Chỉ chạy ở app desktop; Console chỉ cho SSO/OIDC thì vẫn phải đăng nhập tay.
- **Tab PostgreSQL: ô Host nhận cả cluster** (`pg1:5432,pg2:5433,pg3`) — tự chọn node primary.
- **PostgreSQL có số liệu thật ở Monitor và tab Tổng quan** (trước đây chỉ đo mỗi `SELECT 1`).
  Bằng SQL chỉ đọc: kết nối/`max_connections`, phiên chờ lock, `idle in transaction`, query và
  giao dịch chạy lâu nhất, cache hit, tổng dung lượng database, tuổi XID (nguy cơ wraparound),
  replica/replay lag, replication slot không hoạt động. Đĩa/RAM/CPU/load của **máy chủ** thì SQL
  không biết — khai `Metrics URLs` (node_exporter) trong cấu hình server là đo được, dùng chung
  bộ đọc với Kafka (`lib/hostMetrics.ts`). Tổng quan có thanh chỉ số tô màu theo đúng luật của
  Monitor, mục máy chủ và danh sách phiên đang chạy. Thiếu quyền ở truy vấn nào thì chỉ số đó
  vắng mặt, không làm hỏng cả lần đo.
- **Monitor Redis: phân tích hit rate chạy được cả giờ cao điểm.** Trước đây trên 2.000 miss/giây
  là từ chối hẳn. Giờ app **bắt theo lát**: bật cờ key-miss vài chục ms đủ ~1.000 mẫu, tắt ngay,
  nghỉ sao cho trung bình vẫn ≤ 2.000 sự kiện/giây (tải thêm như lúc thấp điểm), tốc độ đo lại sau
  mỗi lát. Chỉ không bật khi CPU luồng chính Redis ≥ 90% hoặc RTT cao tới mức lát ngắn nhất đã quá
  10.000 sự kiện. Kết quả có mục “bắt theo lát” nói rõ số lát, tổng thời gian bật cờ và rằng cột
  Miss là số mẫu.
- **Monitor Redis: nút “Phân tích” trên cảnh báo phân mảnh bộ nhớ.** Tách RSS thừa theo số
  INFO memory báo sẵn — lỗ giữa object (`allocator_frag`), trang jemalloc chưa trả OS
  (`allocator_rss`), ngoài allocator (`rss_overhead`: fork copy-on-write, THP), tỉ lệ < 1 (swap),
  dữ liệu nhỏ (báo động giả) — rồi đề xuất đúng cách: bật/chỉnh activedefrag theo trạng thái thật
  (tắt / đang chạy / bật mà bị ngưỡng chặn), MEMORY PURGE, tắt THP, failover; kèm bối cảnh RAM máy
  chủ và maxmemory. Chỉ đọc: `INFO` từng section + `CONFIG GET` đúng tên, mỗi node hạn 5 giây (node
  treo thì bỏ qua và báo), không SCAN / MEMORY USAGE. Lệnh đề xuất chạy trên luồng chính đều kèm
  trần CPU thấp hoặc lưu ý thấp điểm. Luật kiểm bằng `npm run check:redis-frag`.
- **Monitor Redis: nút “Phân tích” trên cảnh báo RAM đã dùng.** Trả lời bốn câu: RAM nằm ở đâu
  (`MEMORY STATS`: dữ liệu / bộ đệm client — kèm client nào khi ≤ 1.000 client / bộ đệm replica /
  backlog / cache Lua / bảng băm key), đầy thì sao (noeviction, volatile-* mà ít key có TTL, số
  lệnh đã bị từ chối vì OOM, không đặt maxmemory), đang diễn ra gì (evict / hết hạn mỗi giây, key
  hết hạn chưa dọn, fork khi lưu đĩa), tăng nhanh cỡ nào (hồi quy trên lịch sử RAM của Monitor →
  còn bao lâu thì đầy). Nút **🧪 Lấy mẫu key** (bấm mới chạy): SCAN tối đa 50.000 key + MEMORY
  USAGE trên tối đa 2.000 key theo lô nhỏ có nghỉ → dạng key nào chiếm bao nhiêu % dữ liệu, % không
  TTL, key lớn trong mẫu; bỏ qua khi CPU luồng chính ≥ 80%, tự dừng nếu một lô chậm bất thường,
  trần 20 giây. Luật kiểm bằng `npm run check:redis-mem`.
- **Monitor Redis: nút “Phân tích” trên cảnh báo số client.** So với `maxclients` thật (cảnh báo
  Monitor dùng ngưỡng cố định 5.000 / 9.000 — còn xa trần thì nói rõ và gợi ý ngưỡng theo
  maxclients), đang từ chối kết nối hay chỉ là số cộng dồn cũ, kết nối mới mỗi giây (ứng dụng không
  dùng pool), `timeout` / `tcp-keepalive`. Nút **👥 Xem client theo nguồn** (bấm mới chạy):
  `CLIENT LIST` gom theo máy nguồn / tên client / thời gian rảnh / tuổi kết nối / pub/sub — chỉ chạy
  sau một bước xác nhận có ước tính thời gian chiếm luồng chính, chỉ khi node ≤ 5.000 client và
  CPU luồng chính < 80%, cụm thì lần lượt từng node; chỉ trả số đếm.
  Luật kiểm bằng `npm run check:redis-clients`.
- **Redis: không để cờ key-miss chạy ngầm trên production.** Phân tích hit rate là chỗ duy nhất
  ghi cấu hình Redis (bật tạm `notify-keyspace-events` "m"); giờ có ba lớp chặn sót:
  (1) nghe đúng từng kênh `__keyevent@<db>__:keymiss` bằng SUBSCRIBE và `PUBSUB NUMSUB` trước khi
  bật — có kết nối khác đang nghe (phiên ở dev-box / vhs-monitor khác, công cụ khác) thì không bật,
  tránh hai phiên trả lại nhầm cờ của nhau; (2) ghi dấu “đang bật” kèm giá trị cũ ra đĩa trước khi
  bật, trả lại xong mới xoá; (3) **quét nền 10 phút/lần** mọi kết nối Redis đã lưu (chỉ CONFIG GET +
  PUBSUB NUMSUB) — thấy cờ bật mà không ai nghe thì **toast hỏi** “Tắt cờ / Nhắc lại sau / Để
  nguyên”, không bao giờ tự tắt. Kiểm tra tay bất cứ lúc nào: nút **🔎 Cờ key-miss** trong chi tiết
  Redis của Monitor (từng node, ai đang nghe, dấu từ lần nào, nút Tắt). Tắt = trả đúng giá trị cũ
  nếu có dấu, không thì chỉ bỏ cờ m. Toast giờ hỗ trợ nút hành động (`automation.actionNotify`).

- **Redis: ô “Không dùng làm cache — bỏ cảnh báo hit rate” cho từng kết nối.** Redis làm lock /
  queue / session / pub-sub (vd Redisson) kiểm “có chưa” rất nhiều — trả về không có là đúng nhưng
  Redis vẫn tính là miss, nên hit rate thấp mà không có lỗi. Tick ô này trong form kết nối thì
  Monitor không cảnh báo hit rate cho Redis đó; RAM / phân mảnh / client vẫn cảnh báo, dải thông số
  tab Redis vẫn hiện hit rate.

### Fixed

- **Tab Ảnh: sửa vùng trên ảnh lớn không còn mất vài phút ở bước dán.** Ảnh 4000×3000, vùng tô ~900 px: xoá vật
  thể **215 s → 36 s**, vẽ lại **268 s → 55 s**. Hàm nở mask của node dán dùng max-pool kernel vuông (141×141 ở cỡ
  đó); đổi sang tách trục ngang-dọc, kết quả giống hệt từng pixel. Lỗi có cả trên máy CPU.
- **Tab Ảnh: hết báo "Engine chạy xong nhưng không trả ảnh" khi ảnh thật ra đã có.** Tin "xong" có lúc tới trước khi
  engine ghi kết quả; giờ hỏi lại vài lượt (tối đa 6 s) rồi mới coi là lỗi.
- **Bấm "Cài thư viện & khởi động lại" không còn làm app mất luôn, không mở lại được.** App chạy chế độ
  production nên `npm install` của nút Cập nhật kế thừa `NODE_ENV=production` và xoá sạch devDependencies —
  trong đó có `electron`, chính cái vỏ đang chạy (cùng `typescript`, `tsx`). Giờ lệnh cài gỡ `NODE_ENV` và
  chạy với `--include=dev`. Máy đã dính: `npm install --include=dev` rồi `node node_modules/electron/install.js`.
- **Trợ lý đọc Zalo không còn giật mất hội thoại bạn đang xem.** Mỗi tài khoản Zalo chỉ có một khung, nên
  trước đây khi bạn đang xem Zalo mà nhờ trợ lý đọc nhóm khác, khung chat của bạn bị nhảy sang nhóm đó (và
  bị cuộn). Giờ nếu bạn đang nhìn đúng tài khoản Zalo đó thì trợ lý không chuyển hội thoại, không cuộn khung
  chat, mà báo lại để bạn chuyển sang menu khác rồi hỏi lại. Hội thoại cần đọc đang mở sẵn thì vẫn đọc được
  ngay, không bấm gì. Ở menu khác hoặc đang xem tài khoản Zalo khác thì vẫn đọc ở nền như cũ.
- **Trợ lý mở link đọc nhầm tab khác.** Khi Browser vừa được dựng ở nền, `open_link` có thể bám vào một tab cũ
  đang khôi phục (vd claude.ai) thay cho trang vừa mở — giờ chọn đúng tab theo URL.
- **Trợ lý AI treo ở "Đọc màn hình" khi chạy nền.** Hỏi ở tab Browser rồi chuyển menu khác, trợ lý có thể
  đứng im hàng chục phút: lệnh vào trang web bị ẩn (chạy script trong từng khung, chụp ảnh, tải dữ liệu xuất)
  chờ trang trả lời mãi. Nay mọi lệnh đó có hạn (vài giây tới 25 giây, ghi log khi quá hạn), mỗi bước tối đa
  90 giây (không tính lúc chờ bạn bấm Cho phép), quá hạn thì bỏ qua bước đó và trả lời bằng dữ liệu đã có;
  nút Dừng cắt ngang được ngay cả khi một bước đang treo.

- **Phân tích hit rate chọn “60 giây” không còn báo hết giờ.** Hạn chờ ở trình duyệt là 60s cho
  mọi thao tác Redis, trong khi phân tích 60s cần thêm thời gian đo trước + quét sau — trình duyệt
  báo lỗi dù server vẫn chạy xong và trả lại cờ. Giờ hạn chờ = thời gian bắt + 90s.
- **Monitor Redis: cảnh báo hit rate không còn lùi về số cộng dồn.** Khi chưa đủ số liệu gần đây
  (lần đo đầu, < 200 lượt tra trong 15 phút) chỉ số cảnh báo trước đây lấy hit rate cộng dồn từ lúc
  khởi động — Redis ít traffic bị báo mãi bằng một đợt miss cũ. Giờ cảnh báo chỉ dùng hit rate gần
  đây (`hitRateRecentPct`); chưa có thì không báo. Dải thông số tab Redis vẫn hiện như cũ.
- **Phân tích hit rate không còn tự kéo hit rate xuống.** Bước kiểm “key vừa miss đã được nạp lại
  chưa” dùng `MEMORY USAGE … SAMPLES 1` thay cho `EXISTS` — EXISTS bị Redis tính vào
  keyspace_hits/misses nên ~200 lần tra của chính phân tích có thể kéo dài cảnh báo ở Redis ít
  traffic. MEMORY bị chặn thì quay về EXISTS.
- **Tab Git: project vừa là repo vừa chứa repo con giờ hiện ĐỦ, không chỉ mỗi root.**
  Bố cục rất thật: một thư mục vừa là repo (tài liệu, script, manifest dùng chung) vừa chứa
  các repo service bên trong. Bản trước ưu tiên root và **bỏ qua** repo con, với lập luận
  “submodule có vòng đời riêng do repo cha quản lý” — nhưng lập luận đó coi mọi repo con đều
  là submodule. Hậu quả: các repo con biến mất khỏi tool, không commit/push được, mà không có
  lấy một dòng giải thích — đúng kiểu lỗi im lặng mà chính thay đổi đó đặt ra để tránh.
  Giờ root đứng đầu danh sách kèm nhãn `(gốc)`, repo con xếp theo tên ngay sau; dòng mô tả
  project nói rõ “project này là repo + N repo con”. Manifest cũng đối chiếu ĐỦ hai tầng:
  cờ `self` lấy theo từng entry thay vì một cờ chung (cờ chung sẽ đánh dấu mọi repo con là
  “self” và báo khống), root so theo “đã là repo hay chưa” còn repo con so theo tên.
  Nút Clone/Tạo repo vẫn ẩn ở project loại này — lý do cũ không đổi: thư mục đích sẽ nằm bên
  trong working tree đang mở.

### Added

- **Menu Monitor: dashboard giám sát toàn bộ hạ tầng đã cấu hình.** Một màn hình cho Redis ·
  Kafka · RabbitMQ · MongoDB · Elastic · PostgreSQL. Mặc định xem dạng **ô**: mỗi kết nối một
  ô xanh/vàng/đỏ, gom theo loại (hoặc theo dự án), có banner tổng quan, dải đếm theo loại và
  khung “Cần chú ý” liệt kê mọi tài nguyên đang vàng/đỏ. **Hover** ô → nguyên nhân cụ thể
  (“RAM đã dùng = 93% (đỏ khi > 90%)” kèm vì sao đáng lo, và đã ở trạng thái đó từ bao lâu);
  **bấm** → ngăn chi tiết (toàn bộ chỉ số + đồ thị nhỏ, dải lịch sử trạng thái, consumer group
  và host broker của Kafka, chẩn đoán TCP khi mất kết nối). Có dạng **bảng** sắp xếp được, lọc
  theo mức/dự án/từ khoá, chu kỳ đo 10s–5 phút, tạm dừng, và hộp ⚙ chỉnh ngưỡng từng chỉ số.
  Số liệu dùng lại đúng `probeStack()` của Automation — không thêm đường thu thập mới. Đo song
  song tối đa 3 kết nối (renderer chỉ có 6 socket/host); Kafka chỉ quét lag/host mỗi 5 vòng.
  Tab ẩn vẫn đo thưa hơn để nút menu hiện chấm đỏ/vàng. Luật ngưỡng ở `lib/monitor/status.ts`,
  kiểm bằng `npm run check:monitor`.

- **Tab PostgreSQL: ô SQL có gợi ý kiểu IDE.** Gõ `se` ra `SELECT`, gõ `WHERE ten` ra thẳng cột
  `tenantId` của bảng đang chọn — nhận xong thành `WHERE tenantId = ''` với con trỏ nằm sẵn giữa
  hai nháy, gõ tiếp giá trị là xong. `↑↓` chọn · `Tab`/`Enter` nhận · `Esc` đóng · `Ctrl+Space`
  gọi lại · `Ctrl+Enter` vẫn chạy câu lệnh như cũ.
  Gợi ý bám NGỮ CẢNH chứ không đổ một danh sách chung: sau `FROM`/`JOIN`/`UPDATE` thì tên BẢNG nổi
  lên trước, sau `WHERE`/`AND`/`SELECT`/`ORDER BY` thì tên CỘT nổi lên trước — nếu không, gõ
  `WHERE ten` sẽ ra từ khoá `THEN` đứng trên cột `tenantId`, đúng thứ người dùng không muốn.
  Phần điền sẵn `= …` theo KIỂU cột: `text`/`uuid`/`timestamp` ra `= ''` (có nháy), số ra `= `,
  boolean ra `= true` — thêm nháy vào cột số là câu lệnh sai ngay.
  Khớp cả tiền tố lẫn rời rạc (`tid` vẫn ra `tenantId`), nhưng khớp tiền tố luôn xếp trên. Thứ tự
  từ khoá trong bảng là ĐỘ PHỔ BIẾN và được dùng để xếp hạng: xếp theo bảng chữ cái hay độ dài thì
  `se` ra `SET` trước `SELECT`.
  Cột/bảng lấy từ dữ liệu đã nạp sẵn cho cây bên trái và tab Columns nên **không thêm một request
  nào**. Chưa chọn bảng thì vẫn gợi ý từ khoá + tên bảng, chỉ thiếu phần cột — đúng bằng những gì
  tool thực sự biết lúc đó.
  Toàn bộ phần "nghĩ" nằm ở `lib/sqlComplete.ts` (hàm thuần) với
  `npm run check:sql` phủ 34 ca — sai ở đây không ném lỗi, chỉ làm gợi ý "hơi ngu" nên không kiểm
  tự động thì không ai phát hiện.

- **Tab Git: project trỏ THẲNG vào một repo — bản thân project là repo, không cần repo con.**
  Trước đây một project bắt buộc phải là thư mục CHỨA các repo: quét repo chỉ nhìn thư mục con
  trực tiếp, mà một repo thì không chứa repo con nào, nên trỏ project vào chính repo (mono-repo,
  hay một service lẻ như `dev-box`) là tab Git trắng trơn — không lỗi, không thông báo, không có
  cách nào đoán ra là do trỏ sai kiểu. Giờ khi root chính là gốc working tree, danh sách repo trả
  về đúng một mục là chính project đó, nên toàn bộ phần còn lại của tool (dropdown repo, kiểm tra
  trạng thái tất cả, pull tất cả, commit/push, manifest) chạy y như một project có duy nhất một
  repo con — không phải học thêm khái niệm nào.
  Chi tiết đáng lưu ý:
  - **Chỉ nhận GỐC repo, không nhận thư mục con.** `--is-inside-work-tree` trả true cho cả
    `repo/src/lib`, nếu dùng nó thì trỏ project vào một subfolder cũng "đỗ" rồi mọi lệnh git
    lặng lẽ chạy lên repo CHA với đường dẫn hiện ra sai. So `--show-toplevel` với root mới kết luận.
  - **Ẩn Clone/Tạo repo ở project loại này** (và chặn cả ở server, không chỉ ẩn nút): thư mục đích
    sẽ nằm BÊN TRONG working tree đang mở, repo mới hiện ra thành file lạ của repo cha chứ không
    thành repo ngang hàng. Thông báo lỗi chỉ đúng việc cần làm: thêm project trỏ tới thư mục CHỨA repo.
  - **Repo lồng repo** — root là repo VÀ có repo con bên trong: hiện ĐỦ CẢ HAI, root đứng đầu
    (đánh dấu `(gốc)` trong dropdown) rồi tới các repo con theo tên.
  - **Manifest không báo khống.** Với project-là-repo, tên folder khác nhau giữa các máy
    (`dev-box` vs `vhs-dev-box`) mà vẫn là đúng repo đó; so theo tên sẽ báo cùng lúc "thiếu 1" và
    "dư 1" trong khi chẳng thiếu gì, nên entry được đánh dấu `self` và đối chiếu theo "root đã là
    repo hay chưa".
  Kiểm bằng `npm run check:selfrepo` (repo thật dựng bằng `git init`, canh đủ 5 ca: thư mục chứa
  repo, root là repo, thư mục con trong repo, repo lồng repo, thư mục rỗng/không tồn tại).

### Changed

- **Desktop shell mặc định chạy server production (`next build` + `next start`) thay vì `next dev`
  — RAM giảm ~2.5-3GB.** Đo thực tế: riêng tiến trình `next dev` chiếm ~3GB (cache biên dịch
  webpack/HMR của mọi route, phình dần theo thời gian dùng), trong khi server production chỉ vài
  trăm MB — giao diện không đổi một pixel, trang còn mở nhanh hơn vì không phải biên dịch lần đầu.
  Cách hoạt động: lúc khởi động, shell so commit HEAD của repo với HEAD ghi lại ở lần build thành
  công trước (`data/browser/build-info.json`); lệch (vừa bấm ⬇ Cập nhật, hoặc tự `git pull`) thì
  tự `next build` lại — có splash "đang khởi động" trong lúc chờ, log build đổ vào Console trong
  app. Build hỏng thì **fallback về `next dev`** để app vẫn dùng được (và log rõ lý do).
  Ai đang sửa code và cần hot reload: `npm run desktop:dev` (đặt `DESKTOP_DEV=1`), hoặc cứ
  `npm run dev` trước rồi mở app như trước giờ — thấy :3000 có người trả lời là shell dùng lại,
  không build gì cả. Kéo theo: ở chế độ production, nút ⬇ Cập nhật đổi followUp `reload` thành
  `restart` (F5 không đủ — server đang phục vụ bản build cũ, phải khởi động lại để shell build lại).
  Kèm một fix build chặn đường: `next build` trên Windows chết `EPERM scandir 'C:\Users\<user>\
  Application Data'` vì @vercel/nft tính tĩnh được `os.homedir()` trong lib/configSync.ts rồi glob
  đệ quy cả thư mục home để gom "asset" (trên Linux/Docker home đọc được nên chưa bao giờ lộ).
  next.config.js giờ loại home khỏi trace ở cả hai pha: `outputFileTracingExcludes` (pha
  collect-build-traces) + đẩy pattern vào `TraceEntryPointsPlugin.traceIgnores` qua webpack hook
  (pha compile — Next không có config chính thức cho pha này). Đã xác minh trên bản copy sạch:
  build pass, `next start` phục vụ đúng trang + API.

- **Tab Kafka — "⚡ Tìm nhanh" đổi mặc định thành 30 phút và chuyển lên thanh trên.**
  Khung thời gian mặc định khi chạy một chức năng đã lưu là **30 phút gần nhất** (trước là 15).
  Preset cũ đã tự khai `windowMinutes` thì **giữ nguyên** giá trị của nó — hằng số mới chỉ áp cho
  preset chưa khai và cho ô mặc định lúc tạo mới.
  Nút **chuyển lên thanh trên**, ngang hàng *Topics · Consumer groups* (cạnh "↻ Tải lại"), và panel
  bung xuống ngay dưới nút. **FAB nổi ở góc dưới trái đã bỏ** — nó nằm ngoài luồng mắt và chỉ hiện
  sau khi đã có cluster, nên rất dễ tưởng là tính năng không tồn tại. Là dropdown nên có thêm đóng
  khi bấm ra ngoài và phím `Esc` (dock nổi trước đây không cần).
  Trần chiều cao panel hạ xuống `min(52vh, 420px)` vì tổ tiên `.kafka-layout > .panel` có
  `overflow: auto` — dropdown không phủ ra ngoài được, để 60vh thì danh sách preset dài bị cắt cụt.

- **Nút "Sync" (đồng bộ config) giờ TẮT mặc định — chỉ chủ repo config mới thấy.** dev-box là repo
  public, ai clone về cũng chạy được, nhưng vault config (`dev-box-config`) là repo **private** của
  riêng chủ sở hữu. Người khác vốn đã không sync được — không có quyền clone repo đó, cũng không có
  passphrase — nhưng nút vẫn hiện với badge `!` mời gọi, bấm "Thiết lập tự động" thì app đi cài
  `age` rồi cố clone một repo họ không có quyền và kết thúc bằng một lỗi git khó hiểu.
  Giờ Sync theo đúng quy ước của mọi tool khác trong repo: **OFF mặc định**, bật bằng
  `CONFIG_SYNC_ENABLED=true` trong `.env.local` (đã gitignored nên không đi theo git sang máy
  người khác). Tắt thì nút **không được vẽ ra**, và `/api/config-sync` trả **403** cho
  `setup`/`push`/`pull` — ẩn nút ở client không phải một ranh giới, chỗ chặn thật nằm ở route.
  Riêng `status` vẫn trả lời để UI biết có nên vẽ nút hay không.
  Đây **không phải** một lớp bảo mật — bảo mật thật vẫn là repo config private + vault mã hoá bằng
  age. Cờ này chỉ để tính năng không xuất hiện với người không dùng được nó.

### Added

- **Tab Browser: nhân đôi tab, và chuột phải trên liên kết trong trang để mở ở tab mới — hai thao
  tác quen tay của trình duyệt thật mà app còn thiếu.**
  *Nhân đôi tab*: chuột phải lên một tab trên dải tab → **⧉ Nhân đôi tab** (cũng có trong menu ⋯
  cho tab đang xem). Bản sao dùng CÙNG profile nên vẫn nguyên phiên đăng nhập, mở ra ngay **cạnh
  tab gốc** (nhân đôi là để so hai bên — đặt ở cuối dải thì lại phải đi tìm), và nhân ra đúng
  **trang đang xem** chứ không phải trang lúc mở tab: `LinkViewer` giờ báo mọi lần điều hướng lên
  chủ khung (`onUrlChange`) để `tab.url` luôn mới — trước đó nó đứng ở địa chỉ khởi đầu, nên dò
  "trang này đang mở sẵn chưa" cũng so với một địa chỉ đã cũ. Nhân đôi KHÔNG hỏi lại "trang đang
  mở sẵn, chuyển tới hay mở thêm?" (trùng URL ở đây chính là mục đích), và KHÔNG chép `creds` của
  dấu trang gốc sang bản sao — mật khẩu tự điền đã đi theo origin trong 🔑 Mật khẩu đã lưu, còn
  chép `creds` thì một tab đã điều hướng sang site khác sẽ mang user/pass của dấu trang cũ đi theo.
  Menu chuột phải trên tab có sẵn luôn **↻ Tải lại · ⧉ Copy địa chỉ · ☆ Lưu vào dấu trang ·
  ✕ Đóng tab · ✕ Đóng các tab khác**.
  *Chuột phải trên liên kết*: menu ngữ cảnh trong `<webview>` (menu native ở `electron/main.cjs`,
  chỗ đang có Cắt/Sao chép/Dán/Inspect) thêm **⊞ Mở liên kết trong tab mới** và **↗ Mở liên kết
  bằng trình duyệt ngoài**. Mục "tab mới" chỉ hiện ở tab **Browser** — đó là nơi duy nhất có dải
  tab để mở thêm vào, hứa nó ở tab Links hay viewer Google là trỏ vào một chỗ không tồn tại. Đi
  đúng kênh `workspace:openInBrowserTab` mà `target=_blank`/`window.open` đang dùng, nên mở thành
  **tab nền**: trang đang đọc giữ nguyên. Trước đây muốn mở link ra tab khác phải Ctrl+click hoặc
  chuột giữa — biết thì tiện, không biết thì không có đường nào khác.

- **Nút ⬇ Cập nhật ở footer — app tự kéo bản mới của chính nó từ Git về.** Trước đây muốn có bản
  mới phải mở terminal, `cd` vào thư mục app, `git pull`, rồi tự đoán xem có phải chạy
  `npm install` hay khởi động lại app không.
  Nút nằm cạnh **Sync**, thấy ở mọi tab, và **có ích ngay cả khi không bấm**: badge trên nút là số
  commit đang chờ, ngầm kiểm tra bằng `git fetch` 30 phút một lần (fetch không đụng working tree
  nên chạy nền vô hại). Bấm vào thì panel **liệt kê đúng những commit sắp nhận** — biết mình sắp
  lấy về cái gì thay vì cập nhật mù.
  Phần đáng giá nhất là **sau khi pull**: app tự đọc danh sách file đã đổi rồi biết cần làm gì
  tiếp và làm hộ — chỉ đổi giao diện thì **Tải lại** (`next dev` đã tự biên dịch), đụng
  `electron/**` thì **Khởi động lại app**, đụng `package.json` thì **Cài thư viện & khởi động
  lại**.
  **An toàn:** chỉ `merge --ff-only`, không bao giờ `reset --hard`. Repo đang có thay đổi chưa
  commit thì **dừng lại và liệt kê đúng file nào đang vướng**, kèm nút *Cất tạm rồi cập nhật*
  (`git stash -u`) để người dùng tự quyết — không có đường nào trong tính năng này làm mất việc
  chưa commit. Nhánh local đã đi lệch khỏi remote thì báo rõ và bảo xử lý tay ở tab Git, thay vì
  đẻ ra một commit merge lộn xộn trong thư mục app.
  Cập nhật theo **nhánh đang đứng** và upstream của nó. Không tự động cập nhật bao giờ — luôn cần
  một cú bấm có chủ ý.

- **Tab 🤖 Automation — thêm hai loại hành động: 🌐 gọi API và ✈️ gửi Telegram.** Trước đây muốn
  đẩy một cảnh báo ra ngoài chỉ có `webhook` trần (URL + POST/PUT/GET + body), header phải sửa tay
  trong `.automation.json` vì editor không có ô nhập.
  **🌐 Gọi API** là chính `webhook` đó lớn lên (giữ nguyên discriminator nên **quy tắc cũ chạy y
  nguyên**, không phải sửa gì): thêm `PATCH`/`DELETE`, **query params** (tên *và* giá trị đều
  `{{template}}`, tự encode), **bảng header**, **xác thực** (Bearer · Basic · API key trong header
  tự đặt tên) tách riêng khỏi `headers` để editor che được và chỗ ghép `Authorization` chỉ có một,
  **kiểu body** `json`/`text`/`form` quyết định `content-type` khi bạn không tự đặt, **timeout**
  1–60s (mặc định 10, kẹp cả khi sửa tay file), và tuỳ chọn **giữ 500 ký tự đầu của response**
  trong tab Hoạt động — thứ duy nhất trả lời được "API nhận rồi nhưng nó nói gì".
  **✈️ Gửi Telegram** mặc định **dùng lại bot sẵn có của máy**: `TELEGRAM_BOT_TOKEN` /
  `TELEGRAM_ALLOWED_CHAT_ID` trong `.env.local` mà `bot/` (MR-review) đang dùng — token đọc lúc
  gửi, **không** chép vào `.automation.json`, **không** đi xuống renderer, và các chat id khai báo
  sẵn hiện thành chip bấm một cái là xong; muốn bot khác thì chọn "nhập token". Kèm `parse_mode`,
  gửi im lặng, tắt xem trước link (mặc định bật), `message_thread_id` cho nhóm có chủ đề, cắt nội
  dung ở 4000 ký tự thay vì để Telegram trả 400, và nút **Kiểm tra bot** (`getMe` + `getChat`, đọc
  thôi, không gửi tin) để phát hiện sai token / bot chưa vào nhóm ngay lúc soạn quy tắc.
  Cả hai chạy **phía server** (`/api/automation/dispatch`): không dính CORS, token không lọt vào
  network log của browser. Lỗi trả về đã **xoá token** khỏi chuỗi (một lỗi mạng có thể kéo nguyên
  URL kèm token vào tab Hoạt động), và tab Thử che `botToken`/`token` trong bản dump plan.
  (`lib/automation/{types,normalize,engine,catalog,runtime,telegram}.ts` ·
  `app/api/automation/{dispatch,telegram}/route.ts` · `components/automation/ActionCard.tsx` tách
  ra từ `RuleEditor.tsx` · `app/globals.css`.)

- **Tab ▦ Office › Bảng tính — thanh định dạng như Excel + chèn dòng/cột đủ 4 hướng.** Trước đây
  chỉ sửa được nội dung ô: không đổi được font, màu, căn lề, không trộn ô, và chèn thì chỉ chèn
  được *xuống dưới* / *bên phải*. Nay có **ribbon** phía trên lưới (chỉ `.xlsx` — CSV là text
  thuần nên hiện thanh chèn/xóa dòng-cột kèm ghi chú): **font** (10 kiểu chữ · cỡ 8→48 ·
  **B** *I* <u>U</u> S̶ · màu chữ · màu nền, mỗi màu kèm nút ⌫ bỏ màu) · **kẻ viền** (tất cả ô ·
  viền ngoài vùng · từng cạnh · bỏ viền) · **căn lề** (trái/giữa/phải/đều + trên/giữa/dưới + wrap
  text) · **định dạng số** (Chung · `#,##0` · `#,##0.00` · tiền ₫ · tiền $ · % · ngày · ngày giờ ·
  giờ · văn bản, thêm hai nút **thêm/bớt số thập phân** tự sửa pattern đang có mà giữ ký hiệu tiền)
  · **trộn ô & căn giữa** + **bỏ trộn** · **xóa định dạng**. Định dạng áp cho **ô đang chọn hoặc cả
  vùng đã quét**; `Ctrl+B/I/U` chạy ngay trên lưới; **bấm đầu dòng/cột là chọn cả dòng/cột** để
  định dạng hàng loạt, **chuột phải** (trong lưới hoặc trên đầu dòng/cột) ra menu chèn dòng
  lên trên/xuống dưới · chèn cột bên trái/bên phải · xóa · trộn ô · xóa định dạng — chọn 3 dòng thì
  chèn 3 dòng như Excel (trần 200/lần để không lỡ tay thêm mấy nghìn dòng khi đang chọn cả cột).
  Đổi định dạng số là **thấy ngay trong lưới** (1234567 → `1,234,567 ₫`, số ngày → `05/08/2026`)
  chứ không phải lưu rồi mở lại, vì client format lại từ giá trị thô.
  **Cơ chế lưu vẫn là op log**: thêm ba op `style` / `merge` / `unmerge` (patch mang ngữ nghĩa
  *giữ / xóa / đặt* từng thuộc tính, nên "bôi đậm" không làm mất màu và cỡ chữ sẵn có của ô), server
  đọc lại file rồi replay theo thứ tự — ô không đụng tới giữ nguyên style và công thức, vẫn backup
  `.bak` trước khi ghi đè. Server **clone** style trước khi sửa (ExcelJS dùng chung một object style
  cho mọi ô cùng xf khi đọc file — sửa tại chỗ là đổi lây sang ô khác), chặn màu không phải
  `#rrggbb`, chặn vùng > 200.000 ô, và ghi thêm số liệu `style=`/`merge=` vào dòng `SHEET_AUDIT`.
  (`lib/sheet.ts` · `lib/sheetClient.ts` · `lib/numFmt.ts` · `components/SheetFormatBar.tsx` ·
  `components/SheetWorkspace.tsx` · `app/globals.css`.)

- **Tab ⎇ Git — clone repo mới + bỏ toàn bộ thay đổi của một repo.** Hai việc trước đây phải mở
  terminal. **⧉ Clone repo…** (nút cạnh đường dẫn project, dùng được cả khi project chưa có repo
  nào) `git clone` về **thư mục gốc của project đang chọn**, nên repo mới tự xuất hiện trong danh
  sách repo và được chọn luôn sau khi xong; tên thư mục tự suy ra từ URL (bỏ đuôi `.git`) nhưng sửa
  được, có ô branch tùy chọn (`--branch`, trống = mặc định của remote), cảnh báo ngay khi tên đã
  tồn tại trong project, và không đóng được modal khi đang clone (repo lớn mất vài phút).
  **⟲ Bỏ tất cả** (header khối "Thay đổi", chỉ hiện khi có thay đổi) = `git reset --hard` +
  `git clean -fd`: hủy rebase dở dang trước (nếu không `reset --hard` để repo kẹt giữa rebase),
  đưa index + working tree về HEAD (cả phần đã stage), xóa file/thư mục chưa theo dõi, nhưng
  **giữ nguyên file trong .gitignore** (`node_modules`, `.env`, build) vì `clean` chạy không có
  `-x`; repo chưa có commit nào (không có HEAD) thì làm rỗng index rồi clean. Confirm liệt kê rõ
  từng nhóm sẽ mất và báo lại số liệu thật ("2 file về HEAD, xóa 2 file mới"). **An toàn**: URL chỉ
  nhận `https://` · `ssh://` · `git://` · `git@host:group/repo.git` (chặn `ext::` — transport chạy
  lệnh tùy ý — và URL mở đầu bằng `-`), tên thư mục bắt buộc là **một** đoạn đường dẫn nên clone
  không thể ra ngoài root project, đường dẫn đích dựng ở server chứ không lấy từ client,
  `GIT_TERMINAL_PROMPT=0` để repo private thiếu credential **lỗi ngay** thay vì treo chờ nhập mật
  khẩu ẩn, timeout riêng 10 phút cho clone. (`lib/gitCore.ts` · `lib/git.ts` ·
  `app/api/git/route.ts` · `components/GitWorkspace.tsx`.)

- **Tab 🤖 Automation — một engine cấu hình được cho cả tin nhắn lẫn hạ tầng (không hardcode).**
  Mọi nguồn được chuẩn hoá về **một** kiểu sự kiện rồi chạy qua đúng một pipeline
  `nguồn → trigger → phạm vi → khung giờ → điều kiện → giới hạn → hành động`, nên quy tắc viết cho
  Zalo và quy tắc "Redis RAM > 80%" dùng chung code. Chia **nhóm tính năng**: 💬 **social**
  (`message.received` từ tab Workspace — Zalo/Telegram/WhatsApp) · 📡 **infrastructure**
  (`infra.metric`/`infra.recovered` từ watch trên chính registry kết nối Redis/Mongo/ES/Kafka/
  Rabbit/PG) · ⚙ **system** (dành sẵn). **Hành động**: `notify` (toast trong app + OS
  notification, mức urgent không tự tắt) · `webhook` (chạy **server-side** → không dính CORS,
  header auth không lọt vào network log của browser, timeout 10s) · `log` (JSON-lines) ·
  `kafka` (produce qua connection đã lưu) · `reply` (**không bao giờ tự gửi** — chỉ
  `pending-approval` cho người duyệt). Điều kiện có 15 toán tử (contains/regex/anyOf/gt/lt/
  empty…), body/key/value hỗ trợ `{{template}}` đọc mọi field của sự kiện. Chống bão bằng
  `dedupeSec` + `cooldownSec` + `maxPerHour`, thứ tự quy tắc sắp xếp được vì `stopOnMatch`.
  **Theo dõi hạ tầng**: watch = `stack + kết nối + metric op ngưỡng`, poll tối thiểu 15s, phải giữ
  vi phạm đủ `forSec` mới bắn (debounce), nhắc lại theo cooldown, tự bắn "đã hồi phục"; runner
  dùng **một** tick 2s với `nextDue` riêng từng watch (không đẻ N timer), đổi ngưỡng là xoá lịch
  sử vi phạm; probe **không bao giờ throw** (hỏng → `up=0`, nên mất kết nối vẫn cảnh báo được) và
  **thiếu metric ≠ vi phạm** (im lặng còn hơn báo động giả); 6 adapter gộp cụm theo hướng "xấu
  nhất thắng" (gauge lấy max, hit rate lấy min, khối lượng lấy sum, alarm Rabbit một node = chặn
  cả cluster). **An toàn mặc định**: đọc tin nhắn OFF · theo dõi hạ tầng OFF · cho phép gửi OFF ·
  quy tắc mới luôn `dryRun` (dry-run vẫn hiện toast — đó chính là mục đích), và mọi công tắc an
  toàn áp dụng ngay bằng một cú click chứ không kẹt trong bản nháp. UI dựng **từ catalog dữ liệu**
  (thêm metric/trigger/nhóm = thêm entry, không sửa editor), 4 tab con Quy tắc / Theo dõi hạ tầng /
  Hoạt động / Thử — Hoạt động hiện cả sự kiện **không** khớp kèm lý do bỏ qua của từng quy tắc,
  Thử dựng sự kiện tay và chạy trên state vứt đi nên không ăn mất cooldown thật. Cấu hình + log
  lưu per-máy (`.automation.json`, `.automation-log.jsonl`) và **đã gitignore** vì có thể chứa
  webhook URL kèm token và nội dung tin nhắn. (`lib/automation/*` · `lib/workspace/capture.ts` ·
  `components/automation/*` · `components/AutomationHost.tsx` ·
  `app/api/automation/{route,dispatch/route}.ts` · `app/page.tsx` · `app/globals.css` ·
  `.gitignore` · `lib/automation/README.md`.)

- **Workspace: thêm Telegram + nhận diện thương hiệu ngay trên rail.** Telegram Web A
  (`web.telegram.org/a/`) thành plugin thứ hai, cũng `multiAccount` — nhiều tài khoản Telegram và
  Zalo đăng nhập song song, mỗi tài khoản một phiên độc lập (`persist:ws-{plugin}-{account}`),
  không chia sẻ cookie/storage. Không tách phân vùng riêng cho từng app: chỉ cần **nhìn là biết**,
  nên mỗi plugin khai báo `brand: { color, logo }` và UI vẽ **logo vector thật**
  (`components/BrandMark.tsx` — zalo · telegram · whatsapp, fallback emoji) ở hàng plugin, ở từng
  chip tài khoản và trên toolbar, kèm màu nhận diện tô viền hàng đang mở / vòng avatar / bong bóng
  chưa đọc. Bộ thu gom về **một script generic** hook cả `new Notification()` lẫn
  `ServiceWorkerRegistration.showNotification()` (PWA như Telegram/WhatsApp dùng dạng service
  worker) + quét badge DOM + đọc `(N)` trên title; plugin chỉ khai báo `capture: { genericTitles,
  bodySenderSeparator, extraScript, disableBadgeScan }` chứ không fork script. Nội dung tin chỉ
  được ghi khi cờ `window.__wsCap` bật (renderer đặt theo công tắc "đọc tin nhắn" — mặc định tắt).
  WhatsApp Web để sẵn dạng comment, bật là chạy. (`lib/workspace/{plugins,types,capture,accounts}.ts`
  · `components/{BrandMark,BrowserWorkspace,WorkspaceView}.tsx` · `app/globals.css` ·
  `lib/workspace/README.md`.)

- **Tab 🗂 Office — nút ＋ Tạo file mới (Excel/CSV/Word) + Esc thoát hộp thoại chọn file.**
  Cả hai editor nay tạo được file trống ngay trong DevBox: modal dùng chung nhập tên file
  (tự thêm đuôi, chọn `.xlsx`/`.csv` cho Bảng tính, `.docx` cho Văn bản), chọn thư mục lưu bằng
  FolderPicker (folder mode, pre-fill theo file đang mở / mở gần đây) rồi "Tạo & mở" — file
  được tạo xong mở luôn vào editor. Server: action `create` trên `/api/sheet` + `/api/word`,
  CREATE-ONLY (`wx`, không bao giờ ghi đè file trùng tên), tên file bị lọc ký tự cấm Windows
  (`\ / : * ? " < > |`…), cùng gate `OFFICE_ALLOW_WRITE` với Lưu và audit-log
  `SHEET_AUDIT`/`WORD_AUDIT operation=CREATE`; `.xlsx` mới có sẵn "Sheet1", `.docx` mới là
  skeleton OOXML tối thiểu hợp lệ (1 đoạn trống + trang A4, Word/LibreOffice mở được).
  Kèm sửa UX: phím **Esc** giờ đóng được FolderPicker (mọi chỗ dùng chung: Office, Git,
  ＋ Projects) và modal tạo file (đang mở picker con thì Esc đóng picker trước).
  (`lib/{officeFiles,sheet,sheetClient,word,wordClient}.ts` · `app/api/{sheet,word}/route.ts` ·
  `components/{OfficeNewFileModal,SheetWorkspace,WordWorkspace,FolderPicker}.tsx`.)

- **Tab Ⓖ Google — quản lý tài liệu Drive theo dự án (READ-ONLY, MULTI-ACCOUNT).** Dành cho
  dev/techlead nhiều dự án, nhiều tài khoản: đăng nhập **nhiều tài khoản Google song song**
  (chip chuyển tài khoản trên toolbar, ✕ đăng xuất từng cái, "＋ Tài khoản" chạy lại consent
  với `select_account`; tài khoản đang chọn nhớ theo máy). Ba phân vùng theo tài khoản đang
  chọn: **📁 Dự án** (dán link thư mục Drive gốc của từng dự án → `.googleroots.json` per-máy,
  gắn per-tài-khoản; duyệt cây thư mục con với breadcrumb, folder trước file sau, mở file là
  nhảy sang Drive), **📝 Docs** và **📊 Sheets** (danh sách toàn Drive — My Drive + Shared
  Drives — mới sửa trước, tìm theo tên, lọc ⭐ đã gắn sao của chính Drive, phân trang "Tải
  thêm"; mỗi dòng hiện owner + thời gian sửa tương đối). Đăng nhập OAuth loopback: tạo OAuth
  client Web trên Google Cloud một lần (dùng chung mọi tài khoản), bỏ `GOOGLE_CLIENT_ID/SECRET`
  vào `.env.local` (UI có hướng dẫn từng bước khi chưa cấu hình), bấm Đăng nhập → consent →
  token lưu per-máy `.googleauth.json` (gitignored, `{ accounts: [...] }`), tự refresh
  per-tài-khoản; Đăng xuất = revoke + gỡ khỏi danh sách. An toàn: scope `drive.readonly`,
  server chỉ gọi `files.list`/`files.get` — không tồn tại code path ghi lên Drive; browser
  không bao giờ thấy token; mọi API call phải chỉ định `accountId` tường minh. Không thêm
  dependency (gọi thẳng REST v3 bằng fetch). Gate: `GOOGLE_TOOL_ENABLED`.
  (`lib/{google,googleAuth,googleDrive,googleRoots}.ts` ·
  `app/api/google/{route,callback/route}.ts` · `components/GoogleWorkspace.tsx` · `app/page.tsx` ·
  `app/globals.css` · `.env.example` · `.gitignore`.)

- **Tab 🗂 Office — đọc & sửa Excel (.xlsx) / CSV / Word (.docx) ngay trong DevBox.** Một tab, hai
  phân vùng (mount-and-keep, file đang mở sống sót khi chuyển qua lại): **▦ Bảng tính** — lưới
  cột A/B/C… + số dòng sticky, nhiều sheet, ô công thức gắn badge ƒ (sửa sẽ ghi đè công thức bằng
  giá trị — có cảnh báo), sửa ô (click → gõ → Enter/Tab), thêm/xóa dòng; **🗎 Văn bản** — tài liệu
  hiện theo đoạn văn đúng cấp heading/bullet, click ¶ chọn đoạn, click chữ để sửa (textarea,
  Ctrl+Enter/blur), thêm/xóa đoạn; bảng chỉ-xem, đoạn chứa ảnh/link/field bị KHÓA sửa (server
  cũng từ chối) để không phá nội dung đó. Cả hai dùng chung mô hình OP LOG: server đọc lại file
  và replay từng thao tác — Excel qua ExcelJS (ô không đụng giữ style/độ rộng cột/merge/công
  thức), Word sửa thẳng `word/document.xml` qua JSZip + xmldom (đoạn không sửa giữ nguyên
  100%, đoạn sửa giữ định dạng run đầu), CSV qua papaparse (tự nhận delimiter, giữ BOM UTF-8
  kiểu Excel Việt, giữ CRLF/LF). Lưu = ghi đè sau modal xác nhận, LUÔN sao lưu `<file>.bak`
  (ghi tạm + rename atomic), từ chối khi file đổi từ lúc mở (so mtime); `.xlsm`/`.doc`/`.docm`
  bị từ chối. Nút 📂 Browse mở file picker server-side (FolderPicker dùng chung nay liệt kê FILE
  theo đuôi + dải quick-access Desktop/Documents/Downloads/Home/Ổ đĩa như hộp thoại Windows —
  Git tab và ＋ Projects hưởng chung), "Mở gần đây" nhớ theo máy. Trần 20 MB; hiển thị tối đa
  5.000 dòng × 256 cột/sheet · 5.000 đoạn. Gates: `OFFICE_TOOL_ENABLED` + `OFFICE_ALLOW_WRITE`
  (tên cũ SHEET_* vẫn nhận) — audit-log `SHEET_AUDIT`/`WORD_AUDIT`.
  (`lib/{officeFlags,officeFiles,sheet,sheetClient,word,wordClient,fsBrowse}.ts` ·
  `app/api/{sheet,word,fs-browse}/route.ts` ·
  `components/{OfficeWorkspace,SheetWorkspace,WordWorkspace,FolderPicker}.tsx` · `app/page.tsx` ·
  `app/globals.css` · `.env.example` · `package.json` (papaparse, jszip, @xmldom/xmldom).)

- **Nhiều tài khoản Zalo cùng lúc + báo tin nhắn mới trên menu.** (1) Plugin có thể bật
  `multiAccount` (Zalo đã bật): mỗi tài khoản là một phiên trình duyệt độc lập với partition riêng
  (`persist:ws-zalo-<account>`) nên 2 Zalo đăng nhập song song không đụng nhau. Thêm/đổi tên/xoá tài
  khoản ngay trên rail; danh sách nhớ theo máy (`localStorage`), xoá tài khoản là xoá luôn phiên trên
  đĩa. (2) Mỗi workspace báo số tin chưa đọc (đọc từ tiêu đề trang, Zalo đặt `(N) Zalo`) → bong bóng
  đỏ trên tài khoản **và** trên tab 🧭 Workspace (thấy được từ tab khác), cập nhật tiêu đề cửa sổ
  (`(N) VHS DevBox`), và **kêu chuông** khi tổng tăng. Nút 🔔/🔕 ở đầu rail để tắt/bật chuông (nhớ).
  Guest ẩn không bị throttle (`backgroundThrottling=false`) nên báo kịp khi đang ở tab khác; thông báo
  OS gốc của Zalo vẫn chạy nhờ quyền `notifications`.
  (`lib/workspace/{types,plugins,accounts}.ts` · `lib/workspace/config.ts` ·
  `components/{BrowserWorkspace,WorkspaceView}.tsx` · `app/page.tsx` · `app/globals.css` ·
  `electron/main.cjs`.)

- **Browser Workspace Framework — nhúng web app thật (Zalo cá nhân, Grafana, Kibana…) làm
  workspace hạng nhất trong tab 🧭 Workspace.** Framework plugin-based, generic: mỗi workspace là
  một cửa sổ trình duyệt thật (Electron `<webview>`, KHÔNG phải iframe, không reverse-engineer) với
  **phiên đăng nhập riêng lưu trên máy** (cookies/localStorage/IndexedDB/cache tại `data/browser/`),
  nên đăng nhập một lần (quét QR) là dùng được qua nhiều lần khởi động. Thêm/bớt workspace chỉ cần
  khai báo trong `lib/workspace/plugins.ts` (`{id, name, icon, url, permissions, keepAlive}`) — không
  đụng code engine. Zalo chỉ là plugin đầu tiên, không phải trung tâm. Engine/Manager/UI tách rời:
  Browser Engine + hardening (permission allow-list, chặn/nới download theo config, popup mở ra
  trình duyệt ngoài, log lifecycle created/navigate/fail/crash) ở `electron/main.cjs`; Workspace
  Manager (chọn active, mount-and-keep, LRU theo `maxActiveWorkspace`, `keepAlive`, `lazyLoad`) +
  UI (rail plugin, toolbar back/forward/reload/home/devtools/logout/mở-ngoài, trạng thái
  loading/failed/crashed + tự reload 1 lần khi treo) ở `components/BrowserWorkspace.tsx` +
  `components/WorkspaceView.tsx`. Chạy: `npm run dev` rồi `npm run desktop`; ngoài app desktop tab
  hiện hướng dẫn thay vì lỗi. Không ảnh hưởng module cũ.
  (`electron/main.cjs` · `electron/preload.cjs` · `lib/workspace/{types,plugins,config}.ts` ·
  `components/{BrowserWorkspace,WorkspaceView}.tsx` · `app/page.tsx` · `app/globals.css` ·
  `package.json` · `.gitignore` · `.env.local`.)

- **Telegram MR-review bot trở lại — workspace lấy từ project đã đăng ký, không hardcode.**
  Cụm `bot/` port từ `omicx-local-all-in-one` (long-poll Telegram → chạy engine read-only
  `/review-mr-dev` qua `claude` CLI → reply verdict + SCORE vào group; dedup theo sha commit,
  offset + trạng thái trong `bot/.state.json` / `bot/.status.json`, `npm run bot:status` để xem
  snapshot, tùy chọn DM owner lúc START/DONE). Không mở cổng lắng nghe nào.
  Điểm khác bản gốc: **cấu hình theo đúng mô hình integration pack** — bot không còn đòi
  `OMICX_BASE_PATH`, mà đọc chính registry per-máy do UI ghi ra, theo thứ tự
  `BOT_BASE_PATH` → `BOT_PROJECT=<id|tên>` → **đúng 1** pack trong `.apiintegrations.json` →
  **đúng 1** project trong `.gitprojects.json` → thư mục cha của repo. Nhiều lựa chọn mà không
  có `BOT_PROJECT` → **fail-fast kèm danh sách project đang có**, không đoán bừa; nguồn đã dùng
  được in ở dòng log boot (`workspace lấy từ: project "OMICX" (.apiintegrations.json)`).
  Prefix nhận diện service reviewable cũng thành env `REVIEW_SERVICE_PREFIX` (mặc định
  `cloud-saas-omicx-`, export từ `lib/reviewMr.ts` để bot và Git tab dùng chung một định nghĩa).
  Scripts mới: `npm run bot` · `bot:status` · `bot:test` (deps `tsx`, `dotenv`).
  (`bot/*` (12 file), `lib/reviewMr.ts`, `package.json`, `.gitignore`, `.env.example`,
  `README.md`, `bot/README.md`.)

- **Nút 📂 Browse khi đăng ký integration pack — không còn gõ đường dẫn tay.** Ô "Folder chứa
  `devbox.api.json`" ở tab **＋ Projects** giờ có nút Browse mở folder picker chạy trên server
  (browser không bao giờ đọc được absolute path, nên server list thư mục cho user click). Picker
  được **tách thành component dùng chung** `components/FolderPicker.tsx` (Git workspace và ＋
  Projects dùng chung một bản), thêm khả năng **đánh dấu marker**: thư mục nào có
  `devbox.api.json` hiện badge `▤ pack`, thư mục đang mở hiện `✓ devbox.api.json` /
  `⚠ chưa có devbox.api.json` → thấy đúng repo cần chọn thay vì thử-sai. Ô text vẫn giữ (dán
  đường dẫn / Enter để đăng ký), tên pack tự điền từ tên thư mục nếu còn trống.
  Route mới `/api/fs-browse` (project-neutral, nhận `marker` — chỉ là tên file, không cho path
  fragment; trả listing thư mục, không bao giờ trả nội dung file; bật sẵn, tắt bằng
  `FS_BROWSE_ENABLED=0`); implementation chuyển sang `lib/fsBrowse.ts`. `/api/git-fs` +
  `lib/gitFs.ts` giữ lại làm alias deprecated cho script cũ.
  (`components/FolderPicker.tsx`, `components/PackManager.tsx`, `components/GitWorkspace.tsx`,
  `lib/fsBrowse.ts`, `lib/gitFs.ts`, `lib/git.ts`, `app/api/fs-browse/`, `app/api/git-fs/`,
  `app/globals.css`, `.env.example`, `README.md`.)

- **API Explorer trở lại — dưới dạng engine generic + integration packs.** Tab **API Explorer**
  mới hoàn toàn project-neutral: project tự "cắm" vào bằng manifest **`devbox.api.json`** đặt
  trong repo của chính nó — khai báo `services[]` (id, label, authMode
  `apikey|tool|jwt-user|jwt-agent|jwt-admin`, `spec` path tương đối repo, defaultBaseUrl,
  apiPrefix) và `flows[]` (chuỗi request với `{{var}}` capture — model Flow cũ, giờ là JSON data).
  Operator đăng ký pack trong UI (tên + folder; registry per-máy `.apiintegrations.json`,
  gitignored, validate manifest tồn tại; spec path được **containment-check** không cho trỏ ra
  ngoài pack root). Engine port từ bản gốc: `lib/openapi.ts` (parse spec từ file path),
  `lib/types.ts`, `EndpointForm`/`FlowRunner`/`ResponseView`, route `/api/curl` +
  `/api/agent-token` (mint agent token qua tool-service cấu hình ở tab Webhooks);
  `lib/request.ts` khôi phục đầy đủ (callEndpoint/fetchCurl/interpolate/readPath) với auth-mode
  metadata inline (không còn services.ts hardcode). Config kết nối per-(pack, service) lưu key
  `"<pack>:<service>"` qua store chung; global vars API_KEY/JWT_TOKEN_* như cũ. Route mới:
  `/api/api-integrations` (CRUD registry + đọc manifest), `/api/api-catalog` (parse spec).
  **OMICX là pack đầu tiên** — manifest nằm trong repo `omicx/omicx-local-all-in-one`
  (4 services: public/tool/ai/admin + 2 flows public-service).
  (`lib/apiIntegrations.ts`, `lib/openapi.ts`, `lib/types.ts`, `lib/request.ts`,
  `app/api/api-integrations/`, `app/api/api-catalog/`, `app/api/curl/`, `app/api/agent-token/`,
  `components/ApiExplorerWorkspace.tsx`, `components/{EndpointForm,FlowRunner,ResponseView}.tsx`,
  `app/page.tsx`, `app/globals.css`, `.gitignore`.)

### Fixed

- **Bấm link trong tin nhắn Zalo vẫn báo "Có lỗi xảy ra khi mở popup mới" — vì cửa sổ ẩn bị huỷ
  quá sớm.** Lần sửa trước chỉ kiểm `w !== null` nên tưởng đã xong, nhưng phép dò popup chuẩn của
  web là `if (!w || w.closed || typeof w.closed === 'undefined')` và **Zalo kiểm lại sau một nhịp**
  — lúc đó cửa sổ ẩn đã `destroy()` nên `w.closed === true`, và toast vẫn hiện dù link mở đúng.
  Giờ cửa sổ ẩn được `stop()` (không tải gì) rồi mới huỷ sau `POPUP_STUB_TTL_MS` = 10s. Đo bằng
  harness Electron dựng đúng phép kiểm trên: huỷ ngay → sync OK / **async BLOCKED (closed=true)**;
  giữ rồi huỷ → sync OK / **async OK (closed=false)**; và URL của cửa sổ ẩn rỗng suốt, tức link
  thật không bị request lần hai. (`electron/main.cjs`.)

- **Bỏ hẳn việc đẩy link của tab Workspace đi nơi khác — Zalo/Telegram ở lại trong cửa sổ của nó.**
  Gỡ cả hộp thoại "Mở liên kết ở đâu?" (3 lựa chọn Links / Browser / trình duyệt ngoài) lẫn lớp
  chặn điều hướng `will-navigate`/`will-redirect` đã đẩy link ra browser ngoài. Cả hai đều **hiểu
  sai vấn đề**: chúng bắt luôn cả điều hướng của chính app, nên **quét QR xong Zalo bị chặn lại và
  hỏi mở ở đâu** thay vì hiện giao diện chat. Workspace là một app đóng trong app — quét QR, đăng
  nhập, đổi subdomain, bấm link trong tin nhắn đều phải diễn ra **ngay trong cửa sổ đó**; DevBox
  không chặn, không hỏi, không đẩy URL đi đâu. `window.open` của workspace giờ điều hướng thẳng
  trong chính webview đó (về chat bằng nút ← trên thanh công cụ). Các webview khác (tab Links, tab Browser, viewer Google) **không đổi**
  hành vi: popup vẫn ra trình duyệt thật. Kèm một lỗi lặng: cờ "guest này có phải workspace không"
  từng chốt theo biến tạm của `will-attach-webview` — event đó rời khỏi `did-attach-webview` nên
  nhiều `<webview>` mount cùng một nhịp render là thứ tự xen vào nhau và luật áp sai guest; giờ đọc
  bằng **danh tính session** (`session.fromPartition(p) === guest.session`) nên không thể lẫn.
  Xoá `components/OpenLinkDialog.tsx`, `lib/openTarget.ts` và IPC `workspace:openRequest` (giữ
  `workspace:openExternal` — nút ↗ tab Google và panel lỗi mail đang dùng).
  (`electron/{main,preload}.cjs`, `app/page.tsx`, `app/globals.css`,
  `components/{LinksWorkspace,BrowserTabWorkspace}.tsx`, `lib/workspace/types.ts`.)

- **Cửa sổ xin quyền Google: không cuộn được xuống nút Continue.** Trang consent cao hơn khung mà
  cuộn bằng chuột trong `<webview>` lồng trong modal không đáng tin (hit-testing của Electron lệch
  khi có compositing ancestor), lại thêm `html/body` của trang consent bị Google khóa
  `overflow:hidden` — cuộn thật nằm ở một div bên trong nên cả `window.scrollBy` cũng vô dụng.
  Sửa theo hướng **không phụ thuộc cuộn**: (1) sau mỗi lần tải, đo phần thiếu rồi **tự thu nhỏ
  guest** (`setZoomFactor`, sàn 60%) đến khi trọn trang vừa khung → nút Continue hiện ra mà không
  cần cuộn; (2) header có nút **↓ / ⤓ / − / ＋** cuộn và zoom guest qua `executeJavaScript` — chạy
  trong chính guest, tự tìm div cuộn thật nên không dính hit-testing; (3) wheel rơi vào host được
  chuyển tiếp xuống guest (guest ăn được wheel thì handler này không chạy → không cuộn đôi).
  Kèm hai bẫy cũ: bỏ `min-height:560px` của modal (cửa sổ app thấp là modal tràn 2 đầu, backdrop
  căn giữa nên phần cắt ở đáy — đúng chỗ nút Continue — không lấy lại được), và overlay "đang tải"
  giờ `pointer-events:none` + tự tắt sau 12s để nó không ngồi che chặn chuột nếu `did-stop-loading`
  không bao giờ nổ. (`components/GoogleAuthWindow.tsx`, `lib/workspace/types.ts`, `app/globals.css`.)

### Changed

- **Fork thành `vhs-dev-box` — infra toolbox trung lập dự án.** Tách từ
  `omicx/omicx-local-all-in-one` (bản gốc giữ nguyên trong repo omicx): **bỏ OMICX API Explorer**
  (endpoint catalog/openapi, Explore/Flows, Sidebar, SettingsDrawer, EnvManager, HealthDot,
  `/api/spec` `/api/config` `/api/curl` `/api/agent-token`, `lib/{openapi,flows,services,types}`)
  và **bỏ Telegram review bot** (`bot/`, scripts `bot`/`bot:status`, deps `dotenv`/`tsx`).
  Giữ nguyên: Webhooks (vẫn dùng `/api/proxy` + tool auth), Git (gồm Review MR runner), Redis,
  Kafka, RabbitMQ, MongoDB, Elasticsearch, PostgreSQL — đầy đủ quick-find/export/monitor.
  `page.tsx` viết lại gọn (tabs data-driven, lazy mount-and-keep), `lib/request.ts` slim còn
  auth helpers, rebrand **VHS DevBox**. Lịch sử bên dưới kế thừa từ bản gốc.

### Changed

- **Đổi tên hiển thị `OMICX DevBox` → `OMI DevBox`.** Tool giờ dùng chung cho toàn OMI (không riêng
  OMICX) nên wordmark ở header, `<title>` trang, và dòng footer đổi sang **OMI DevBox**.
  (`app/page.tsx`, `app/layout.tsx`.)

### Added (monitor Redis · Mongo · Kafka — theo mô hình node monitor của Elastic)

- **MongoDB: mục Monitor trong Tổng quan (auto 30s).** `serverStatus` + `dbStats` +
  `replSetGetStatus` mỗi 30s (chỉ khi đang mở Tổng quan + browser tab visible, toggle tắt được):
  **RAM resident/virtual** của mongod, **Disk data volume** (`fsUsedSize/fsTotalSize`, MongoDB ≥4.4),
  **Connections** current/available (gauge %), **WiredTiger cache** used/max (gauge %), **ops/s**
  theo từng opcounter (client tự diff 2 lần poll), và bảng **replica-set members** với state
  (PRIMARY/SECONDARY) + **replication lag** (đỏ khi >10s). Gauge đổi màu ≥75%/≥90%.
- **Redis: dải 📈 Monitor trong workspace (auto 30s khi mở).** INFO per node (single, hoặc **mỗi
  master của cluster**): **memory used vs maxmemory** (fallback so với system RAM; gauge, card viền
  đỏ khi ≥90%), clients, **ops/s** (instantaneous), **keyspace hit-rate**, **fragmentation ratio**
  (vàng khi >1.5), uptime, role + số replica. Mặc định **thu gọn** — chỉ poll khi mở.
- **Kafka: dải 📈 Cluster health (auto 60s khi mở).** Wire protocol Kafka không expose CPU/RAM/disk
  (cần JMX/exporter) nên monitor tập trung đúng thứ làm operator mất ngủ: **brokers** (★ controller,
  số partition leader mỗi broker — nhìn lệch tải), **under-replicated partitions** (ISR hụt) và
  **offline partitions** (mất leader — producer đang fail), kèm danh sách **topic bị ảnh hưởng**;
  panel viền đỏ khi có sự cố. Mặc định thu gọn — chỉ poll khi mở. **RAM/disk/CPU/load per broker
  host** có được qua ô **Metrics URLs** (tuỳ chọn) trên connection: khai báo endpoint
  **node_exporter** (`http://host:9100/metrics`, qua VPN không auth) → server fetch + parse
  Prometheus text (5s timeout, lỗi per-URL hiện inline), render card per host với gauge **RAM**,
  **Disk per mount** (bỏ tmpfs/overlay, top 3 theo size), **CPU %** (diff counter `node_cpu_seconds_total`
  giữa 2 lần poll) và **load 1m·5m·15m**; card viền đỏ khi RAM/disk ≥90%. Không khai báo URL thì
  strip hiện hint. (`lib/kafkaConnections.ts` (+`metricsUrls`), `lib/kafkaClient.ts`, `lib/kafka.ts`,
  `app/api/kafka/route.ts`, `components/kafka/HealthStrip.tsx`, `components/KafkaWorkspace.tsx`.)
- RabbitMQ đã có sẵn node monitor (RAM watermark / disk / fd / alarms, tự tải 10s opt-in) từ trước
  — không đổi.
  (`lib/mongoClient.ts`, `lib/mongo.ts`, `app/api/mongo/route.ts`, `components/mongo/OverviewView.tsx`,
  `components/MongoWorkspace.tsx`, `lib/redisClient.ts`, `lib/redis.ts`, `app/api/redis/route.ts`,
  `components/redis/MonitorStrip.tsx`, `components/RedisWorkspace.tsx`, `lib/kafkaClient.ts`,
  `lib/kafka.ts`, `app/api/kafka/route.ts`, `components/kafka/HealthStrip.tsx`,
  `components/KafkaWorkspace.tsx`, `app/globals.css`.)

### Added (PostgreSQL manager)

- **PostgreSQL manager (chạy local).** Tab **PostgreSQL** 🐘 hoàn thiện bộ datastore: cấu hình
  nhiều server theo **project** (host:port + database mặc định + username/password + ssl, nút
  **Test** báo version + latency; pool nhỏ max 3, key theo (connection, database) nên cây mở được
  các database anh em). **Tổng quan** (version, ping, danh sách DB + size). **Dữ liệu**: cây
  database → table (ước lượng rows + size), chọn bảng tự chạy `SELECT * … LIMIT 50`, editor SQL
  tự do — **mọi query đọc chạy trong transaction `READ ONLY` + `statement_timeout` 15s** (database
  tự từ chối write lén trong "read"), kết quả trần 500 dòng, render **bảng thật** cuộn ngang, click
  dòng mở JSON; tab **Columns** + **Indexes** per table. **🔎 Tìm nhanh** preset như Mongo/ES nhưng
  WHERE build **server-side dạng parameterized** (`= $n` / `= ANY($n)` cho list) — giá trị không
  bao giờ nối chuỗi vào SQL; gợi ý cột lấy đúng từ `information_schema`; đủ UX thu gọn tóm tắt +
  tab cột trả về + **📄 xuất .xlsx** (chung engine — timestamp ISO của PG thành date-cell thật).
  **Ghi duy nhất: UPDATE-with-WHERE** qua 3 lớp khoá (env `PG_ALLOW_WRITE` mặc định OFF +
  readOnly per-connection mặc định ON + typed-confirm modal với dry-run count); server luôn từ
  chối WHERE rỗng, `;` trong WHERE (1 câu lệnh duy nhất), và **không tồn tại code path
  insert/delete/DDL**; SET đi bằng bind parameter trên identifier đã validate; audit `PG_AUDIT …`.
  Gate `PG_TOOL_ENABLED` (mặc định OFF → 403). Hồ sơ lưu per-máy `.pgconnections.json` (gitignored,
  API chỉ trả `hasPassword`). Driver `pg` + `@types/pg`. Styles `.pg-*` tự sở hữu (clone `.mongo-*`).
  Engine báo cáo mở rộng nhận **ISO date string** (PG serialize timestamp) → date-cell.
  (`lib/pgConnections.ts`, `lib/pgClient.ts`, `lib/pg.ts`, `lib/pgQuickFinds.ts`,
  `app/api/pg-connections/route.ts`, `app/api/pg/route.ts`, `components/PgWorkspace.tsx`,
  `components/pg/*`, `lib/mongoReport.ts`, `app/page.tsx`, `app/globals.css`, `.gitignore`,
  `.env.example`, `package.json`.)

### Added (ES node monitor)

- **Elastic: monitor node realtime (heap / disk / CPU / load).** Mục **Nodes** trong Tổng quan:
  mỗi node 1 card với gauge **Heap %**, **Disk %** (kèm dung lượng còn trống), **CPU %** và
  **Load 1m·5m·15m**; ★ đánh dấu elected master; gauge đổi màu theo ngưỡng (≥75% vàng, ≥90% đỏ)
  và card viền đỏ khi heap/disk chạm 90%. **Tự fetch mỗi 10s** (`_cat/nodes` + `_cluster/health`)
  — chỉ chạy khi đang mở Tổng quan **và** browser tab visible, có toggle `auto 10s` tắt được +
  hiển thị thời điểm cập nhật gần nhất; refresh im lặng nên gauge trượt mượt không nháy.
  Cột `_cat/nodes` dùng giống nhau trên ES 6.8 → 8.x.
  (`lib/esClient.ts`, `app/api/es/route.ts`, `lib/es.ts`, `components/es/OverviewView.tsx`,
  `components/EsWorkspace.tsx`, `app/globals.css`.)

### Changed (export báo cáo — Mongo + ES)

- **Bỏ nội dung query khỏi dòng phụ đề (hàng 2)** của file .xlsx — giờ chỉ còn
  `namespace · số dòng · thời điểm xuất (· ghi chú cắt trần nếu có)`; filter nội bộ không lộ ra
  file gửi đi nữa.
- **Cột STT mặc định** (`__no` — số thứ tự 1..n, không phải giá trị document) luôn đứng đầu danh
  sách cột, xoá được như cột thường.
- **Trần 5 cột gợi ý mặc định** (chưa kể STT) để khung mapper vừa màn hình không phải cuộn;
  field còn lại vẫn nằm trong datalist gợi ý khi thêm cột.
- **Bề ngang tối thiểu cỡ A4**: báo cáo ít cột (2–5 cột) được **giãn cột theo tỷ lệ** cho tổng
  bề ngang đạt ~1 trang A4 thay vì co cụm thành dải hẹp; kèm print setup **A4 + fit-to-width**
  (dọc ≤6 cột, ngang >6 cột) nên in ra vừa đúng khổ giấy.
  (`lib/mongoReport.ts`, `components/mongo/ExportModal.tsx`, `components/es/ExportModal.tsx`.)

### Fixed

- **Modal cao quá viewport bị cụt mất phần đầu (title).** `.modal` là flex item của backdrop nên
  `min-height:auto` (= chiều cao nội dung) **thắng** `max-height:82vh` — modal xuất báo cáo với
  collection nhiều field phình cao hơn màn hình, căn giữa làm header/ô tiêu đề văng khỏi viewport.
  Sửa gốc: `.modal { min-height: 0; overflow: auto }` để `max-height` thực sự cap; đồng thời danh
  sách cột trong modal xuất báo cáo (Mongo + ES) cuộn nội bộ (`.export-colscroll`, trần 44vh) nên
  title + nút Xuất luôn nhìn thấy. (`app/globals.css`, `components/mongo/ExportModal.tsx`,
  `components/es/ExportModal.tsx`.)

### Added

- **Elasticsearch manager (read-only, chạy local).** Tab **Elastic** mới, nhân bản trải nghiệm tab
  MongoDB cho ES: cấu hình nhiều cluster theo **project** — mỗi cluster là **node list `host:port`**
  (phẩy, mặc định :9200 — như brokers bên Kafka; server **failover node-to-node** khi lỗi kết nối,
  HTTP response kể cả 5xx là authoritative không retry; record host+port cũ tự migrate). Hỗ trợ
  **ES 6.8 → 8.x**: major version được dò 1 lần per cluster — `track_total_hits` chỉ gửi cho ≥7
  (6.8 reject key lạ), `hits.total` chuẩn hoá cả dạng số (6.x) lẫn object (7+/8.x). Cluster qua VPN
  không auth; nút **Test** báo cluster name · version · health · số node · latency), **Tổng quan**
  (health xanh/vàng/đỏ, nodes, shards, **unassigned shards** nổi bật đỏ, danh sách indices với
  docs/size/pri×rep — ẩn index hệ thống `.*`, click index nhảy vào browser), **Dữ liệu** (danh sách
  index + query **DSL** phần `query`, sort/_source/size, phân trang from/size, **Count**, tab
  **Mapping** pretty JSON + **Info**), **🔎 Tìm nhanh** preset giống Mongo (field checkbox → `bool.filter`,
  kiểu **Exact(term) / Text(match) / Số / Boolean**, chế độ **single/list → terms**, thu gọn panel
  thành tóm tắt `{tenantId:t_123}`, tab **Trường trả về** = `_source` chip từ sample docs), và
  **📄 Xuất báo cáo .xlsx** styled (tái dùng engine `lib/mongoReport`). **Read-only tuyệt đối** —
  không tồn tại code path ghi (chỉ `_search/_count/_mapping/_cat/_cluster/health`); mọi search bị
  chặn `script`/`script_score`, size ≤200/trang, timeout 15s, giữ trong result window 10k. Gọi ES
  bằng **fetch thuần** (không thêm dependency). Gate `ES_TOOL_ENABLED` (mặc định OFF → 403); hồ sơ
  kết nối lưu per-máy `.esconnections.json` (gitignored). Styles `.es-*` tự sở hữu (clone từ
  `.mongo-*`, đúng convention kafka/rabbit).
  (`lib/esConnections.ts`, `lib/esClient.ts`, `lib/es.ts`, `lib/esQuickFinds.ts`,
  `app/api/es-connections/route.ts`, `app/api/es/route.ts`, `components/EsWorkspace.tsx`,
  `components/es/*`, `app/page.tsx`, `app/globals.css`, `.gitignore`, `.env.example`.)

- **MongoDB: Xuất báo cáo .xlsx từ kết quả Tìm nhanh.** Nút **📄 Xuất báo cáo** hiện sau khi query
  xong: đặt **tiêu đề báo cáo** (in đầu sheet + thành tên file slug), khai báo **cột** (tên cột ·
  field code — có datalist gợi ý từ field đã dò · định dạng). Định dạng **Auto** tự nhận diện
  từng giá trị: chữ → text, số → number (căn phải), **epoch timestamp** (giây hoặc mili — nhận theo
  độ lớn) → **date-cell Excel thật** (sort/filter chuẩn, đã bù timezone máy); 2 định dạng thời gian
  chọn tay per-cột: **Ngày** `dd/MM/yyyy` và **Ngày giờ** `HH:mm:ss dd/MM/yyyy`. File style chỉn
  chu: dòng tiêu đề 16pt merge toàn bảng, dòng phụ (namespace · query · số dòng · thời điểm xuất),
  header nền teal đậm chữ trắng, **zebra banding**, kẻ ô mảnh, freeze 3 dòng đầu, auto-filter,
  độ rộng cột tự tính theo dữ liệu. Xuất **toàn bộ kết quả khớp filter** (re-query server theo trang
  200, trần 5.000 dòng, projection chỉ các field trong cột nên nhẹ), không chỉ trang đang xem.
  ExcelJS nạp bằng **dynamic import** — không phình bundle chính.
  (`lib/mongoReport.ts`, `components/mongo/ExportModal.tsx`, `components/mongo/QuickFindView.tsx`,
  `package.json` (+`exceljs`).)

- **MongoDB: Tìm nhanh (quick-find preset, giống preset bên Kafka).** Sub-view **🔎 Tìm nhanh**
  trong tab MongoDB: tạo **nút tìm kiếm đặt tên sẵn** (ví dụ “Tìm tenant”) trỏ tới 1 connection +
  database + collection (có datalist gợi ý db/collection khi cấu hình) và khai báo sẵn **list field
  được query** (tên hiển thị · field path · kiểu mặc định). Khi chạy: **tích chọn** field cần dùng,
  điền giá trị — nhiều field = **AND** (equality per-field); mỗi field có **selector kiểu
  Text / ObjectId / Number / Boolean** (mặc định theo cấu hình, đổi được lúc chạy) — chọn
  **ObjectId** thì nhập hex 24 ký tự và tool tự convert sang ObjectId khi query (validate sớm ở
  client, báo đúng field sai). Mỗi field còn có chế độ **= single / ∈ list ($in)**: chọn list thì
  nhập nhiều giá trị cách nhau dấu phẩy (`quidn,tamtd`) → query `{domain: {$in: [...]}}`, từng phần
  tử vẫn được convert theo kiểu (list ObjectId ra ObjectId thật); tóm tắt hiển thị
  `domain:$in[quidn,tamtd]`. Row điều kiện layout **grid cột tường minh** (label · kiểu · chế độ ·
  giá trị) — tên field dài tự ellipsis trong cột riêng, không đè lên select. Kết quả: **mỗi document 1 dòng plaintext** trong dải cuộn ngang,
  **click mở modal JSON** pretty + copy (giống luồng tìm message bên Kafka). Bấm **Chạy** thì khung
  chọn field **tự thu gọn** thành 1 dòng tóm tắt dạng `{domain:quidn, is_deleted:false}` (bấm ✎ mở
  lại) để **kết quả chiếm tối đa màn hình** (72vh). Panel chạy có 2 tab: **Điều kiện** và **Trường
  trả về** — tab projection chọn **lúc chạy** (không nằm trong cấu hình preset): field gợi ý dạng
  chip được **tự dò từ documents thật** của collection (lấy mẫu 5 docs), tích để chọn, `_id` có
  toggle giữ/loại riêng, thêm được nested path thủ công (vd. `profile.phone`); để trống = trả
  nguyên document. Preset lưu
  **localStorage** (convention `kafkaPresets`); query chạy qua đúng action `find` của `/api/mongo`
  nên mọi giới hạn server (maxTimeMS, limit ≤200, chặn `$where`) áp dụng nguyên vẹn.
  (`lib/mongoQuickFinds.ts`, `components/mongo/QuickFindView.tsx`, `components/MongoWorkspace.tsx`,
  `app/globals.css`.)

- **MongoDB manager (kiểu Robo3T-lite, chạy local).** Tab **MongoDB** mới: cấu hình nhiều cluster
  theo từng **project** (standalone / replica set / `mongodb+srv`, TLS, authSource, có nút **Test**
  báo version + topology + latency trước khi lưu — giống Redis/Rabbit), cây **database →
  collection** kiểu Robo3T, truy vấn **find** (filter/projection/sort dạng JSON/EJSON — hỗ trợ
  `$oid`/`$date`, limit trần 200/trang + phân trang Prev/Next), **Count**, **Aggregate read-only**
  (chặn `$out`/`$merge`/`$where`/`$function`, tự gắn `$limit 500`, `allowDiskUse=false`), xem
  **Indexes** (unique/sparse/TTL/partial) + **Stats** ($collStats) + **Tổng quan** server
  (version, replica set, members, danh sách DB + size). **Đọc không giới hạn** phạm vi nhưng mọi
  query đều bounded `maxTimeMS` server-side. **Ghi chỉ có đúng 1 thao tác: update-có-query** —
  updateOne/updateMany bắt buộc **filter khác rỗng** (server từ chối `{}`), update doc chỉ nhận
  **toán tử `$`** (chặn thay thế cả document), không upsert/insert/delete/drop; qua **3 lớp khoá
  độc lập**: env `MONGO_ALLOW_WRITE` (mặc định OFF) + cờ **read-only per-connection** (mặc định
  ON) + modal **typed-confirm** (gõ lại `db.collection`, có **dry-run count** xem khớp bao nhiêu
  docs trước khi chạy); mọi update **audit** ra log server (`MONGO_AUDIT …`). Browser không nối
  thẳng MongoDB — mọi thao tác qua route server (driver `mongodb`, cache client theo hồ sơ, evict
  sau 10 phút idle). Toàn bộ tính năng **gate** bằng `MONGO_TOOL_ENABLED` (mặc định OFF →
  `/api/mongo*` trả 403). Hồ sơ kết nối lưu **per-máy** trong `.mongoconnections.json` (đã
  gitignore; API chỉ trả `hasPassword`, không trả password).
  (`lib/mongoConnections.ts`, `lib/mongoClient.ts`, `lib/mongo.ts`,
  `app/api/mongo-connections/route.ts`, `app/api/mongo/route.ts`,
  `components/MongoWorkspace.tsx`, `components/mongo/*`, `app/page.tsx`, `app/globals.css`,
  `package.json` (+`mongodb@^5` — driver v5 để nói chuyện được với server cũ MongoDB 3.6→7.0;
  driver v6 đòi server ≥4.2, còn cụm 4.0 wire-version 7 sẽ bị từ chối; server <4.4 không có lệnh
  `hello` nên có fallback `isMaster`), `.gitignore`, `.env.example`.)

- **Redis manager (kiểu RedisInsight, chạy local).** Tab **Redis** mới: cấu hình nhiều Redis
  **single-node** theo từng **project** (nhóm hiển thị theo project, badge màu theo môi trường
  dev/staging/**prod**), **Ping** đo độ trễ, tìm key bằng **SCAN** cursor-based (KHÔNG dùng `KEYS`
  để không block instance) + lọc theo kiểu + nút "Tải thêm" theo cursor, xem **value/type/TTL**
  (list/set/zset/hash tải bounded ≤500 phần tử + cờ `truncated`), **đặt/đổi TTL 1 key** (chặn
  `>30 ngày` cả ở UI lẫn server, không expose `PERSIST`), và **xoá 1 key** với **typed-confirm**
  (gõ lại tên key) + banner cảnh báo đỏ khi key là `*:lock:*` hoặc kết nối `env=prod`; mọi lần xoá
  đều **audit** ra log server. KHÔNG có bulk-delete/`FLUSHDB`/`FLUSHALL`. Browser không nối thẳng
  Redis — mọi thao tác đi qua route server (`ioredis`, tái dùng socket theo hồ sơ). Toàn bộ tính
  năng **gate** bằng `REDIS_TOOL_ENABLED` (mặc định OFF → `/api/redis*` trả 403, an toàn khi
  deploy). Hồ sơ kết nối lưu **per-máy** trong `.redisconnections.json` (đã gitignore, password
  plaintext như convention `.apitester-config.json`; API chỉ trả `hasPassword`, không trả password).
  (`lib/redisConnections.ts`, `lib/redisClient.ts`, `lib/redis.ts`, `app/api/redis-connections/route.ts`,
  `app/api/redis/route.ts`, `components/RedisWorkspace.tsx`, `app/page.tsx`, `app/globals.css`,
  `package.json` (+`ioredis`), `.gitignore`, `.env.example`.)

- **Git workspace: nhiều project (root folder cấu hình được) thay vì 1 root hard-code.** Trước đây
  root chỉ đến từ env (`GIT_TOOL_ROOT`) → chỉ 1 nơi quét repo. Giờ mỗi **project = `{ name, root }`**
  hiện thành 1 **tab** ở đầu Git workspace; đổi tab là đổi thư mục gốc → danh sách repo + toàn bộ
  chức năng (status/overview/pull-all/history/commit) chạy theo root đó. Có khối **Quản lý** để
  thêm/sửa/xóa project ngay trên UI. Config lưu **per-máy** trong `.gitprojects.json` (đã gitignore
  — mỗi máy cấu trúc folder khác nhau, cấu hình 1 lần); chưa có file thì tự fallback về root
  auto-detect như cũ (tab `auto`) nên không vỡ hành vi cũ. Root **không giới hạn base** (tool chạy
  local, ai chạm được đã có filesystem của dev) — chỉ cần thư mục tồn tại; `GIT_TOOL_BASE`/
  `GIT_TOOL_ROOT` chỉ là **điểm xuất phát** cho folder picker, có thể cấu hình. Lựa chọn repo được
  nhớ **theo từng project**. Backend: `detectRepos/statusAll/pullAll` nhận `root` động,
  `authorizeRepo` nhận danh sách root cho phép; thêm route `/api/git-projects` (GET/POST/PUT/DELETE)
  + `lib/gitProjects.ts`. (`lib/gitProjects.ts`, `lib/gitCore.ts`, `app/api/git-projects/route.ts`,
  `app/api/git/route.ts`, `lib/git.ts`, `components/GitWorkspace.tsx`, `app/globals.css`,
  `.gitignore`.)
- **Git workspace: nút Browse chọn thư mục gốc (server-backed folder picker).** Ô "Đường dẫn thư
  mục gốc" có nút **📂 Browse** mở modal duyệt thư mục của máy host — vì trình duyệt không đọc được
  absolute path, server liệt kê thư mục qua `/api/git-fs` (list ổ đĩa trên Windows + thư mục con,
  gắn nhãn `⎇ repo` cho thư mục là git repo). Chỉ trả **danh sách thư mục**, không đọc nội dung
  file; mọi path đều `path.resolve` (không nối chuỗi từ client). Chọn thư mục xong tự điền tên
  project nếu đang trống. (`lib/gitFs.ts`, `app/api/git-fs/route.ts`, `lib/git.ts`,
  `components/GitWorkspace.tsx`, `app/globals.css`.)
- **Git workspace: dropdown báo repo cần pull + Pull từng repo tại chỗ.** Khi mở dropdown chọn
  repo (mousedown/focus), tự chạy `status-all` (throttle 4s) và gắn glyph trạng thái ngay trước
  tên mỗi option: `↓ repo (n)` = cần pull (behind/diverged, kèm số commit), `↑` = cần push,
  `✎` = có thay đổi chưa commit, `•` = sạch, `?` = chưa rõ/không upstream/lỗi — do `<option>`
  native không nhúng được markup nên dùng 1 ký tự dẫn. Overview này **dùng chung** với panel
  `Tất cả repo` (một nguồn dữ liệu). Trong panel, mỗi dòng repo `cần pull`/`phân kỳ` có thêm nút
  **↓ Pull** để pull lẻ ngay (gọi action `pull` đơn-repo, tự refresh overview sau đó); nút
  **Pull tất cả** hiện kèm số repo pull được và disable khi không có repo nào cần pull.
  (`components/GitWorkspace.tsx`, `app/globals.css`.)
- **Git workspace: panel `Tất cả repo` — Status Check + Pull All.** Thêm khối tổng quan mọi repo
  ở đầu Git workspace với 2 nút: **↻ Kiểm tra tất cả** (chạy `git status` song song mọi repo,
  suy ra state từng repo: `sạch` / `cần commit` / `cần push` / `cần pull` / `phân kỳ` /
  `chưa có upstream` / `lỗi`, kèm số file thay đổi + ahead/behind, màu-mã hóa) và **↓ Pull tất cả**
  (`git pull --ff-only` song song; **bỏ qua** repo có thay đổi chưa commit / detached / chưa có
  upstream để không làm hỏng, và **báo rõ repo xung đột** khi không fast-forward được). Bảng cho
  click để mở nhanh repo tương ứng; có dòng summary + cảnh báo danh sách repo conflict. Backend
  thêm 2 action `status-all` / `pull-all` (không throw — repo lỗi được report riêng).
  (`lib/gitCore.ts`, `app/api/git/route.ts`, `lib/git.ts`, `components/GitWorkspace.tsx`,
  `app/globals.css`.)
- **Git workspace: tab `History` xem commit gần đây.** Bên cạnh tab **Thay đổi**, thêm sub-tab
  **History** hiển thị tối đa 50 commit mới nhất của branch hiện tại — mỗi dòng gồm short-hash,
  subject, ref (branch/tag) nếu có, tác giả + thời gian tương đối. Backend thêm action `log`
  (`git log --pretty` với delimiter `%x1f`/`%x1e` để parse an toàn, giới hạn ≤200, chạy qua
  `execFile` như các action khác). History chỉ tải khi mở tab, tự refresh khi đổi repo/branch,
  có nút ↻. (`lib/gitCore.ts`, `app/api/git/route.ts`, `lib/git.ts`, `components/GitWorkspace.tsx`,
  `app/globals.css`.)

### Fixed

- **Dropdown `<select>` chữ trắng trên nền trắng khi bung (không đọc được).** Popup option của
  native select được OS vẽ trên nền riêng, bỏ qua `--glass-2` (translucent) nên option ra nền
  trắng + chữ sáng. Thêm rule `select option, select optgroup` với nền **đục** theo theme
  (`--bg-1`) + `color: var(--text)` — fix cho cả dark/light. (`app/globals.css`.)

### Changed

- **UI: đổi title hiển thị `OMICX All-in-One` → `OMICX DevBox`.** Cập nhật `<title>` tab, `<h1>`
  appbar (wordmark `OMICX` đậm + `DevBox` nhẹ) và footer. (`app/page.tsx`, `app/layout.tsx`.)
- **UI: trau chuốt lại wordmark brand `OMICX All-in-One`.** Tách thành 2 tông — `OMICX` đậm
  (weight 800 + gradient nhấn), `All-in-One` nhẹ + muted (weight 500) — thay vì đổ gradient đều
  cả chuỗi nhìn nhạt. (`app/page.tsx`, `app/globals.css`.)
- **UI: đổi tên hiển thị `OMICX API Tester` → `OMICX All-in-One`.** Cập nhật `<title>` tab
  (`app/layout.tsx`), `<h1>` trên appbar + dòng footer (`app/page.tsx`); subtitle appbar đổi
  `flow-based backend testing` → `internal dev toolkit` cho đúng phạm vi all-in-one
  (API Explorer + Webhooks + Git Workspace). Giữ nguyên localStorage key `apitester.theme` và
  config literal `.apitester-config.json` (đổi sẽ reset theme / mất config của user).
- **Đổi tên repo `cloud-saas-omicx-api-tester` → `omicx-local-all-in-one`.** Rename thư mục
  local + git remote (`.../omicx/service/omicx-local-all-in-one.git`), `package.json` name
  (`omicx-api-tester` → `omicx-local-all-in-one`), và các định danh k8s/Docker: Deployment/
  Service/Ingress name + labels, image tag `ci/api-tester` → `ci/omicx-local-all-in-one`
  (`Dockerfile`, `k8s/*.yaml`, `k8s/README.md`, `README.md`). Config literal
  `.apitester-config.json` / `APITESTER_CONFIG_PATH` và command `/sync-api-tester` giữ nguyên.
  ⚠️ Cần đổi path project trên GitLab để push/fetch hoạt động.

- **Webhooks: gom cấu hình vào drawer ⚙ ở góc phải (giống PUBLIC API)** — hai khối
  **“Kết nối tool-service”** (Base URL / API prefix / X-KEY / X-VALUE) và **“Realtime socket”**
  (WS URL + Thử kết nối + Lưu & giữ kết nối) được chuyển khỏi thân trang vào một **drawer trượt
  từ phải**, mở bằng nút bánh răng ⚙ trên appbar (chỉ hiện ở mode Webhooks) — dùng lại đúng
  pattern `.drawer`/`.drawer-backdrop` của SettingsDrawer, đóng bằng Escape / backdrop. Thân
  trang giờ chỉ còn khối **“URL webhook của bạn”** + danh sách link + luồng request live, gọn hơn.
  Nút ⚙ có kdot báo trạng thái credential + host tool-service. Khi **lưu Base URL / API prefix**,
  **URL webhook tự sinh cập nhật theo** (vì `publicBaseUrl` mặc định suy từ Base URL + API prefix —
  trừ khi đã đặt Public base URL riêng). (`components/WebhookReceiver.tsx`, `app/page.tsx`.)

### Fixed

- **Webhooks: "Create failed: 200 OK" dù link đã tạo thành công.** `createLink` yêu cầu
  `r.ok && r.bodyJson` — khi upstream trả 200 nhưng proxy không parse được body thành JSON
  (thiếu/khác `application/json` content-type, hoặc body rỗng), `bodyJson` = undefined nên UI báo
  lỗi nhầm dù link đã được tạo. Giờ chỉ báo lỗi khi `!r.ok`; nếu 200 mà không có object link trả về
  thì coi là thành công và **reload danh sách từ server**. (`components/WebhookReceiver.tsx`.)
- **Webhooks: link URL hiển thị/copy dùng `link.url` backend trả (kẹt `localhost:8080/tool-svc/api`).**
  Danh sách link + nút copy + dòng "gửi request tới …" đang lấy thẳng `l.url` do tool-service sinh
  (base của chính backend), nên không bám Base URL + API prefix đã config trên UI. Đổi cả 3 chỗ sang
  `buildHookUrl(publicBaseUrl, l.id)` — giống hệt khối "URL webhook của bạn" (quick) — nên mọi link
  đều dựng URL = `{Base URL + API prefix}/tools/hook/{id}`. (`components/WebhookReceiver.tsx`.)
- **Webhooks: public URL không bám theo Base URL + API prefix đã cấu hình (kẹt ở localhost).**
  Trước đây `toolPublicBase = toolCfg.publicBaseUrl || defaultPublicBase(...)` — một khi
  `publicBaseUrl` đã từng được lưu (kể cả giá trị localhost cũ) thì nó **luôn thắng** và **âm thầm
  che** Base URL + API prefix người dùng chỉnh sau đó, nên URL webhook không bao giờ khớp config.
  Thêm `resolvePublicBase(baseUrl, apiPrefix, override)`: **Base URL + API prefix là source of truth**
  (sửa là public URL đổi theo ngay); override `publicBaseUrl` **chỉ thắng khi trỏ tới host thật sự
  KHÁC** (ingress riêng biệt) — cùng host với Base URL thì bị coi là stale và bỏ qua. (`app/page.tsx`.)

### Added

- **Git workspace (kiểu SourceTree) — chỉ chạy local.** Thêm mode thứ ba trên appbar
  (**API Explorer · Webhooks · Git**) để thao tác Git trên các repo omicx ngay trong api-tester:
  auto-detect mọi repo git anh em dưới thư mục omicx (dropdown chọn repo), xem **status** (branch,
  ahead/behind, upstream), **stage/unstage từng file** (Staged / Chưa stage / Chưa theo dõi, có
  "Stage all"/"Unstage all"), **discard** file working-tree, xem **diff từng file** (tô màu +/−),
  **commit** phần đã stage (kèm message), **pull `--ff-only`**, **push** (tự `-u origin` khi branch
  chưa có upstream), **checkout** + **tạo branch mới**. Cảnh báo (không chặn) khi commit vào branch
  ≠ `dev` trên repo `cloud-saas-*` (theo quy ước branch_guard). **An ninh:** toàn bộ chạy server-side
  qua `execFile('git', [...])` (không shell → không command-injection); mọi repo path phải nằm trong
  Git root đã cấu hình (chống path traversal); tính năng **tắt mặc định**, chỉ bật khi đặt
  `GIT_TOOL_ENABLED=true` — bản deploy/k8s không set nên feature không tồn tại ở đó (chống RCE). Root
  auto-detect chỉnh qua `GIT_TOOL_ROOT`. (`app/api/git/route.ts`, `lib/gitCore.ts`, `lib/git.ts`,
  `components/GitWorkspace.tsx`, `app/page.tsx`, `.env.example`.)
- **Webhooks: URL webhook “quick” tự sinh theo trình duyệt (kiểu webhook.site)** — thêm khối
  **“URL webhook của bạn”** ở đầu workspace Webhooks: trình duyệt tự gen 1 UUID (`crypto.randomUUID`),
  cache ở `localStorage` (`omicx.tool.webhook.quickId`), và hiển thị full URL copy được ngay —
  **không cần đăng nhập tool-service, không cần bấm “Create”**. Link tự sinh ở request đầu tiên (nhờ
  backend auto-create trên `ANY /tools/hook/:token` khi token là UUID hợp lệ). Nút **Copy URL**,
  **Xem live** (subscribe WS theo id để xem request đổ về ngay, kể cả khi link chưa tồn tại server-side),
  **↻ Id mới** (đổi id + theo dõi id mới). Thêm field cấu hình **Public base URL** (persist theo
  service, mặc định suy từ Base URL + API prefix) để URL khớp đúng ingress công khai (vd
  `https://socket.xyz.com`) khi domain nhận webhook khác domain quản lý; URL =
  `{publicBaseUrl}/tools/hook/{id}`. **Fix:** lịch sử capture đổi từ `GET .../requests` (đã bị backend
  bỏ) sang `POST .../requests/search` theo search-envelope ADR-0007 (`{pagination:{page,size}}`,
  1-based). **Fix:** default WS port `8091` → `9090` cho khớp `WEBHOOK_WS_PORT` mới của tool-service.
  (`components/WebhookReceiver.tsx`, `app/page.tsx`, `lib/persist.ts`.)
- **Deployment artifacts (Docker + k8s)** — the "deploy later" path is now real. Added a
  multi-stage `Dockerfile` building the Next.js standalone output (`node:20-alpine`, runs as
  the built-in non-root `node` user, serves on `:8080` via `PORT`/`HOSTNAME=0.0.0.0`, copies
  `openapi/` for runtime spec reads), a `.dockerignore`, and reference k8s manifests under
  `k8s/` (`deployment.yaml` Deployment+Service, `ingress.yaml` VPN-only template, `README.md`).
  New `app/api/health` route returns `200 ok` as the readiness/liveness probe target (distinct
  from the UI's backend-health concept). Image target `<your-registry>/ci/api-tester`.
  **Internal, VPN-only** — never exposed publicly (the tool mints JWTs + holds API keys).
- **Copy button on config inputs** — every field in the Settings drawer (the four
  global variables, base URL, API prefix, and the per-service token/tool key/secret
  overrides) shows an inline **Copy** button whenever it holds a value, copying the
  underlying value to the clipboard — including password fields, where the value is
  otherwise masked. Reusable `CopyButton` / `InputWithCopy` helpers in `SettingsDrawer`.
- **admin-service** wired as a drivable service — spec synced to `openapi/admin-service.yaml`
  (75 paths), registered in `AVAILABLE_SERVICES` / `SERVICE_CATALOG` (`authMode: jwt-admin`,
  global var `JWT_TOKEN_ADMIN`) and `SERVICE_ENV` (`ADMIN_SERVICE_BASE_URL`, fallback
  `http://localhost:8080/admin-svc`). Spec paths already carry `/api` (API prefix stays empty).
- **Per-service API prefix** — each service gains an optional **API prefix** in Settings
  (e.g. `/api`), **reconciled against each openapi path**: prepended to every request path
  (proxy, curl export, and the `/tools/agent-token` call) **only when the path does not
  already start with it** (segment-aware — `/api` won't match `/apix`), so a spec that
  already carries the prefix is never doubled. This handles both conventions — ai-service's
  spec bakes `/api` in (`/api/ai/jobs`, left as-is), tool-service's omits it
  (`/tools/encrypt` → `/api/tools/encrypt`). Central join logic lives in `joinPath()`
  (`lib/proxyCore.ts`). The **gateway routing prefix** (e.g. `/ai-svc`) is NOT this field —
  it belongs in the Base URL. The health dot applies the API prefix to an openapi-declared
  health path but falls back to the root `/health` (no prefix) when the spec declares none,
  so ai-service (Base URL `…/ai-svc`) lights up via `…/ai-svc/health`. Persisted per service
  in `.apitester-config.json`.
- **ai-service** wired as a drivable service — spec synced to `openapi/ai-service.yaml`,
  registered in `AVAILABLE_SERVICES` / `SERVICE_CATALOG` (`authMode: jwt-agent`, global var
  `JWT_TOKEN_AGENT`) and `SERVICE_ENV` (`AI_SERVICE_BASE_URL`). Base URL fallback left blank —
  set it in Settings (spec dev server hint: `https://api-dev.omicx.one/ai-svc`).
- **Generate agent/admin JWT from a tenant** — `JWT_TOKEN_AGENT` and `JWT_TOKEN_ADMIN`
  in the Settings drawer gain a **Tạo / Cập nhật** button that opens an inline input for a
  `tenantId` or domain and mints the token via tool-service's `POST /tools/agent-token`
  (new server route `app/api/agent-token`, which reads the tool-service base URL + `X-KEY`/
  `X-VALUE` from the store server-side). No email/phone → the tenant's business-owner agent.
  On success the returned `accessToken` overwrites the variable and is persisted; on failure
  the upstream message is shown inline. (`JWT_TOKEN_USER` generation is deferred.)
- **Copy as curl** — Explore endpoints gain a "Copy as curl" button that builds the
  equivalent `curl` command (targeting the real backend) and copies it to the
  clipboard. Headers are generated server-side by the proxy's own logic, extracted
  to `lib/proxyCore.ts` and served via `/api/curl`, so the command matches the real
  request — including the `tool`-mode `X-KEY` / `X-VALUE` static secrets. The proxy route
  now imports `proxyCore` instead of duplicating the header/URL logic.
- **Global variables + JWT auth modes** — the Settings drawer now holds four shared
  global variables (`API_KEY`, `JWT_TOKEN_USER`, `JWT_TOKEN_AGENT`, `JWT_TOKEN_ADMIN`)
  applied to every service unless it sets a per-service token override. Auth model
  expanded to `apikey | tool | jwt-user | jwt-agent | jwt-admin`; the proxy sends
  `X-Api-Key` (apikey) or `Authorization: Bearer <token>` (jwt-*), auto-prepending
  `Bearer ` only when missing. Tokens are stored **without** the `Bearer ` prefix.
  - Store gains a reserved `__global__` entry (`lib/persist.ts` `GlobalVars`,
    `saveGlobalVars`); `/api/local-config` now returns `{ services, global }`.
  - `resolveAuth` / `authReady` (`lib/request.ts`) resolve override → global var.
- **`/sync-api-tester` command** — copies one/many/`all` services' `openapi.yaml` into
  `openapi/<slug>.yaml` and registers each (`AVAILABLE_SERVICES`, `SERVICE_CATALOG`,
  `<SLUG>_BASE_URL`). See `.claude/commands/sync-api-tester.md`.
- **On-disk config persistence** — connection settings (per-service base URL +
  credentials) are now saved to a local file `.apitester-config.json` (gitignored)
  and auto-loaded on restart, so a browser/server restart re-maps them without
  re-typing. Reconfiguring overwrites the stored values; clearing a field removes it.
  - New server store `lib/localStore.ts` + route `app/api/local-config` (GET/PUT);
    client helper `lib/persist.ts`. Path overridable via `APITESTER_CONFIG_PATH`.

### Changed

- Credentials and base-URL overrides moved from browser storage
  (sessionStorage / localStorage) to the on-disk store above — survives browser
  changes and incognito. `lib/creds.ts` now only carries the `ServiceCreds` type
  (`token?` override + tool key/secret); the completeness check moved to
  `authReady` in `lib/request.ts`.

- **tool-service** support — now a real, drivable service alongside public-service,
  configured the same way (base URL + credentials in Settings).
  - Endpoint catalog from `openapi/tool-service.yaml` (`/tools/health` public;
    encrypt / decrypt / agent-token / tenant-purge / platform-user-purge require auth).
  - `TOOL_SERVICE_BASE_URL` config (default `http://localhost:8088/api`).
  - Per-service auth-mode abstraction (`apikey` | `tool`) and per-service credentials.
  - Proxy sends `X-KEY` + `X-VALUE` verbatim for tool mode — both are static shared
    secrets that tool-service compares constant-time (no time token, no prefix).
