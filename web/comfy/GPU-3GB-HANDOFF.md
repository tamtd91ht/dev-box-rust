# Tab Ảnh trên máy NVIDIA 3 GB VRAM — số đo và những gì đã chốt

Đo 2026-12-01 trên **GTX 1050 3 GB, driver 560.94, Windows 10** (Windows + app
đang mở đã chiếm ~830 MB VRAM, nên engine thực có ~2,2 GB). Bản đầu của file này
viết trên máy không có GPU và toàn là dự đoán; các mục dưới đây là số ĐO THẬT.

Đọc trước: `lib/image.ts` (danh mục model/gói, `gpuTier`), `lib/imageEngine.ts`
(vòng đời engine), `lib/imageWorkflows.ts` (graph từng công cụ),
`lib/imageServer.ts` (job, "Làm giúp"), `comfy/custom_nodes/devbox_nodes/__init__.py`,
`scripts/image-engine-setup.cjs`, `scripts/check-image.ts`, `scripts/check-image-auto.ts`.

## 1. Bản torch CUDA — đã sửa

`cu130` KHÔNG chạy trên máy này: `torch.cuda.is_available()` = False, cảnh báo
`cudaGetDeviceCount() returned cudaErrorNotSupported, likely using older driver`.
`cu126` (torch 2.14.1) chạy được.

`scripts/image-engine-setup.cjs` giờ:
- chọn index theo tên card (`OLD_CARD`: GTX 10xx/9xx/7xx/6xx, GT, MX1xx–3xx,
  Quadro P/M/K, Titan X/Xp/Z, Tesla K/M/P → cu126; còn lại → cu130). GTX 16xx là
  Turing nên đi cu130;
- sau khi cài chạy một conv CUDA thật (`cudaSmoke`), hỏng thì thử index còn lại,
  vẫn hỏng thì cài torch CPU và ghi `torchNote` vào `.devbox-engine.json`;
- thử lại cả bản ĐANG cài → máy lỡ cài cu130 tự sửa khi bấm "Cài lại";
- in phiên bản driver vào log cài.

## 2. Số đo (ảnh thử 900×600, model đã nạp sẵn trừ khi ghi khác)

| Công cụ | Trước (cấu hình "GPU lớn") | Sau (tầng GPU nhỏ) | Đỉnh VRAM cả máy | CPU (máy cũ) |
|---|---|---|---|---|
| Xoá vật thể (LaMa) | 4,1 s | 3,1 s | 612 MB | ~6 s |
| Tách nền (BiRefNet 1024²) | 5,6 s | 5,6 s | 2868 MB | ~50 s |
| Làm nét ×2 Nhanh | 2,5 s | 2,5 s | 628 MB | ~11 s |
| Làm nét ×2 Đẹp nhất | — | 24,9 s | — | ~165 s |
| Vẽ lại vùng chọn (SD 1.5) | 132 s | 34 s | 2358 MB | ~110 s |
| Hài hoà | 130 s | 32 s | 2550 MB | ~170 s |
| Bấm chọn (SAM 3.1, điểm) | 10–17 s | 5,6–6,5 s | 2040 MB | ~45 s |
| Chọn theo tên | 23 s | 13 s | 2456 MB | — |
| Sửa theo câu lệnh (Qwen) | khoá | khoá — dùng "Làm giúp" | — | — |

Ảnh 4000×3000 (vùng tô ~900 px): xoá 36 s, vẽ lại 55 s, hài hoà 38 s, tách nền
6 s, chọn theo tên 21 s. Trước khi sửa `_dilate` (mục 3) là 215 s và 268 s.

Không công cụ nào hết VRAM trong chuỗi đổi công cụ liên tục
(chọn → xoá → vẽ → tách nền → chọn → xoá → làm nét → vẽ).

## 3. Những gì đã chốt trong code

- **Tầng "GPU nhỏ"** = CUDA dưới 6 GB VRAM (`gpuTier` / `SMALL_GPU_VRAM_MB` trong
  `lib/image.ts`). `npm run check:image` có assert giữ các số này.
  - `sd15()`: vùng vẽ **512** (GPU lớn 768), **20 bước** (GPU lớn 28). Ở 768
    model không nằm trọn trong VRAM, mỗi bước ~4 s.
  - **Không dùng bản LCM cho GPU nhỏ.** Đã thử: 14 s thay vì 33 s, nhưng vẽ sai
    ý rõ rệt (xin "chậu cây" ra cái chậu rỗng, còn sót viền vật cũ). Bản thường
    20 bước ra đúng. LCM chỉ còn dùng cho CPU.
  - `remove()`: vùng cắt **1024** (GPU lớn 1536). LaMa ở 1024² đỉnh 881 MB.
  - `select()`: **1 vòng tinh chỉnh** (GPU lớn 2) — 10,7 s so với 15,5 s.
- **`DevBoxLama`**: gọi `mm.free_memory(...)` trước khi đưa model lên GPU
  (`LAMA_BYTES_PER_PIXEL = 800`, đo ~650), hết VRAM thì chạy lại bằng CPU, ghi
  đỉnh VRAM vào log engine.
- **`_dilate` tách trục** (ngang rồi dọc, kết quả giống hệt kernel vuông): bước
  dán của ảnh lớn từng mất hơn 3 phút vì kernel 141×141. Lỗi này có cả trên CPU.
- **Nhả model khi đổi công cụ** (`FREE_ON_SWITCH` trong `lib/imageServer.ts`):
  bật cho CPU và GPU nhỏ. Đo cả hai kiểu — không nhả cũng không hết VRAM, nhưng
  lượt vẽ sau đó chậm hơn (47,7 s so với 35,3 s).
- **Cờ `--reserve-vram`: không cần.** ComfyUI trên Windows đã tự dành 600 MB
  (`EXTRA_RESERVED_VRAM` trong `comfy/model_management.py`).
- **Lấy ảnh kết quả**: tin "xong" trên WebSocket có khi tới trước lúc engine ghi
  `/history` → `runGraph` hỏi lại tối đa 6 s thay vì báo "không trả ảnh".

## 4. "Sửa theo câu lệnh" trên máy 3 GB = "Làm giúp"

Qwen-Image-Edit (31 GB) vẫn khoá bằng `EDIT_MIN_VRAM_MB` — đúng, đừng hạ.
Thay vào đó ô **Trợ lý › Làm giúp** (Ctrl+Enter):

1. Trợ lý (Claude, `lib/imageAssist.ts` → `autoPlanQuestion`) nhìn ảnh + đọc yêu
   cầu tiếng Việt, trả về tối đa 4 bước (`AutoStep` trong `lib/image.ts`):
   công cụ, tên vật thể tiếng Anh, một điểm trên vật thể, khung phụ cho bóng đổ,
   mô tả tiếng Anh cho model vẽ.
2. Server (`runAutoStart` / `executeAuto` trong `lib/imageServer.ts`) lọc lại kế
   hoạch, tự tìm vùng — SAM theo tên → theo điểm → khung chữ nhật — nới mask theo
   cỡ vật thể, rồi chạy các công cụ nối nhau trong MỘT job. Mỗi bước là một
   phiên bản trong lịch sử.
3. Xong thì trợ lý tự so ảnh trước / sau và nhận xét.

Đo trên máy này (`npm run check:image-auto`, ảnh thử 960×640, kể cả ~15 s khởi
động engine):

| Yêu cầu | Kế hoạch trợ lý lập | Tổng |
|---|---|---|
| "bỏ quả bóng đỏ đi" | remove + khoanh bóng đổ | 32 s |
| "đổi hộp xanh thành một chậu cây xanh" | inpaint | 89 s (28 bước) |
| "bỏ quả bóng đỏ, đổi tam giác vàng thành một quả cam, rồi làm ảnh ấm hơn" | remove → inpaint → adjust | 73 s |

Trợ lý trả kế hoạch trong 5–7 s, toạ độ điểm chỉ đúng vật thể ở cả ba lần.

### Ghép người từ ảnh kèm, thay nền (đo trên ẢNH CHỤP THẬT 1400×933)

Hai việc người dùng làm nhiều nhất. Ô Trợ lý có nút **＋ Ảnh kèm** (hoặc dán ảnh
vào ô yêu cầu) để đưa ảnh thứ hai; trợ lý nhận cả hai ảnh.

- **`insert`** (`autoInsert`): BiRefNet tách chủ thể khỏi ảnh kèm → đặt vào khung
  trợ lý chỉ (giữ tỉ lệ, canh đáy-giữa, lật ngang nếu cần) → khớp tông nhẹ theo
  vùng xung quanh → bóng tiếp đất nếu chủ thể đứng trên mặt đất. **Không vẽ lại
  bên trong chủ thể** — SD 1.5 sẽ đổi mặt người; chỉ "hoà mép" trên một dải hẹp
  quanh viền, và chỉ khi chủ thể đủ lớn (√diện tích ≥ 160 px).
- **`background`** (`autoBackground`): tách chủ thể, rồi hoặc vẽ nền mới theo
  mô tả (inpaint trên vùng ngoài chủ thể), hoặc lấy ảnh kèm làm nền.
- **Lưới toạ độ.** Lượt thử đầu trợ lý đặt người LƠ LỬNG giữa tán cây (ước lượng
  toạ độ bằng mắt lệch ~0,2 chiều cao ảnh). Gửi kèm bản ảnh có kẻ vạch 0.1 ghi số
  (`versionImage(..., { grid: true })`, `?grid=1`) thì nó đặt đúng mặt bờ kè
  ngay lượt đầu. Đừng bỏ ảnh lưới khỏi câu hỏi.
- **Vòng tự kiểm.** Xong thì trợ lý so trước / sau (kèm bản có lưới) và trả
  `{ok, review, steps}`; chưa đạt mà sửa được thì chạy lại MỘT lần từ ảnh gốc
  với kế hoạch đã sửa (`reviewAutoRun`, `AUTO_ROUNDS = 2`).

| Yêu cầu | Kế hoạch | Engine | Kết quả (đã xem ảnh) |
|---|---|---|---|
| "ghép người này vào ảnh, cho đứng trên bờ kè bên phải" | insert + bóng | 15 s | đứng đúng mặt kè, cỡ khớp người đi bộ sẵn có |
| "ghép cô gái này vào góc dưới bên phải, kiểu cận cảnh" | insert (lật ngang) → hoà mép → adjust | 53 s | mặt giữ nguyên; viền tóc hơi ngả xanh |
| "đổi nền thành rừng thông có sương mù buổi sáng" | background → adjust | 54 s | nền mới liền, người giữ nguyên; tóc bay bị gọn lại chút |

Trợ lý lập kế hoạch 7–16 s (hai ba ảnh đính kèm), kiểm kết quả 6–12 s.

## 5. Cách đo

```
npm run image:setup                      # cài engine (tự chọn cu126 / cu130)
npm run check:image                      # đối chiếu mọi graph với /object_info
npm run check:image -- --run             # chạy thật, in thời gian + đỉnh VRAM từng công cụ
npm run check:image -- --run --only=inpaint,select --keep=<thư mục>
npm run check:image-auto                 # "Làm giúp" trọn luồng: trợ lý → engine
npm run check:image-auto -- --image=<file> --wish="…" --keep=<thư mục>
npm run check:image-auto -- --image=<cảnh> --ref=<ảnh người> --wish="ghép người này vào…"
npm run check:image-auto -- --plan='{"steps":[…]}'   # bỏ qua trợ lý, chỉ thử engine
```

Log engine: hộp thoại Engine › Nhật ký (có dòng `[devbox] LaMa WxH — đỉnh VRAM`).

## 6. Chưa làm / chưa đo

> Cập nhật 2026-12-18 (đo trên cùng máy GTX 1050):
> - **Thay nền bằng ảnh kèm** đã chạy thật lần đầu: hỏng, ra ảnh y hệt gốc (mất alpha, bẫy sharp ở mục 7). Đã sửa;
>   80 s cho ảnh 2560×1920.
> - **Làm nét ×2 ảnh 12 MP**: cách cũ (×4 rồi thu ½) chạy quá 10 phút chưa xong. Giờ ảnh trên 4 MP thu vào ½ rồi
>   ×4: 283 s, đỉnh VRAM 2942 MB.
> - **Ghép người bị vật che** (mép bàn): trợ lý chỉ `refCut` trên ảnh kèm có lưới. Đoán bằng hình dạng matte đã thử
>   hai cách, đều trượt. Vòng tự sửa đã chạy thật lần đầu (trợ lý chấm "quá nhỏ", chạy lại với khung to hơn).
> - **IC-Light fbc** (gói "Ánh sáng theo cảnh"): chạy được (176 s cho ghép + ánh sáng + hoà mép, đỉnh VRAM 2824 MB),
>   nhưng làm da nhợt (R +31, G +21 trong chủ thể). Đang TẮT, bật lại để đo: `DEVBOX_RELIGHT=1`.
> - **Khởi động engine chậm trên ổ HDD**: máy này để repo ở E: (HDD). Khi cache file của Windows còn, engine lên
>   trong ~15 s; cache bị đẩy ra (thiếu RAM) thì nạp `.venv` mất 206 s, đĩa bận thì hơn 300 s (mức cũ, engine bị
>   giết). Giờ chờ tối đa 900 s, sau 60 s báo rõ đang chậm. Lượt "Hỏng" không rõ lý do có lẽ cũng là lỗi này.
>   Engine trên SSD sẽ hết hẳn, nhưng chưa làm.

- **Giao diện "Làm giúp" (nút, ô Ảnh kèm, vòng tự sửa) chưa được bấm thử trong
  app thật** — mới kiểm bằng `check:image-auto` (đúng đường server + đúng câu
  hỏi trợ lý), type-check và build production.
- Ghép / thay nền mới thử 3 ảnh chụp thật. Chưa thử: ảnh kèm có nhiều người (BiRefNet
  lấy "chủ thể chính", không chọn được một người trong nhóm), ảnh kèm nền rối,
  thay nền bằng ảnh kèm (đã chạy thật 2026-12-18, xem cập nhật đầu mục).
- Vòng tự sửa chưa từng phải kích hoạt trong các lượt thử (trợ lý đều chấm đạt)
  → nhánh "chạy lại với kế hoạch đã sửa" chưa có lượt chạy thật nào.
- Viền tóc chủ thể ghép còn ngả màu nền cũ; nền vẽ mới hơi mềm (vẽ ở ~512 rồi
  phóng lên).
- Xoá / vẽ lại theo tên (SAM) mới thử trên ảnh dựng bằng SVG. SAM theo tên với
  cụm từ dài hoặc vật nhỏ có thể trượt — khi đó server lùi về điểm trợ lý chỉ,
  rồi khung chữ nhật.
- ~~Làm nét ảnh trên ~12 MP chưa đo~~ — đã đo và sửa, xem cập nhật đầu mục.
- Tầng "GPU nhỏ" đặt ngưỡng 6 GB nhưng chỉ đo ở 3 GB. Card 4 GB có thể chạy được
  768; chưa có máy để thử.
- InstructPix2Pix (7,7 GB) không làm — "Làm giúp" đã phủ nhu cầu đó.

## 7. Bẫy đã gặp

- sharp: buffer raw 1 kênh đi qua pipeline ra 3 kênh trừ khi
  `.toColourspace('b-w')` trước `.raw()`; `removeAlpha().joinChannel()` trong
  cùng pipeline làm mất alpha.
- Engine dùng hết CPU/GPU làm server trả lời chậm → poll tiến độ phải chịu hụt.
- `SAM3_Detect`: mỗi `refine_iterations` chạy lại cả model.
- Dừng script đo giữa chừng để lại engine mồ côi (pid trong
  `data/comfyui/.devbox-run.json`) — lượt sau sẽ dùng lại đúng engine đang bận đó.
- Kiểm bản production: `NEXT_DIST_DIR=.next-verify npx next build`, đừng đè
  `.next` của app đang mở.
- `SAM3_Detect` theo tên chỉ trả **một** vật trừ khi chữ có dạng `"tên:N"` (bộ mã hoá chữ của
  SAM 3 đọc N = số vật tối đa, mặc định 1). Dùng `options.maxDetections` của bước `select`.
- `runTask({ tool: 'select' })` trả mask **thô 1 kênh** cỡ ảnh, không phải PNG — đừng `sharp(mask)`.

## 8. Mục còn yếu — làm tiếp từ đây (cập nhật 2026-12-21)

Ưu tiên của người dùng: **ghép người từ ảnh khác vào ảnh gia đình cho hài hoà**, xoá người,
chỉnh vóc dáng. Không bao giờ ghép mặt người này lên người khác (đã từ chối, trợ lý được dặn).

**HƯỚNG CHÍNH từ 2026-12-22 — "Vẽ bằng OpenAI":** người dùng không hài lòng với mọi bước vẽ trên máy và
chọn OpenAI cho MỌI bước vẽ (xoá, vẽ lại vùng, đổi tư thế; `cloudRegionEdit` trong lib/imageServer.ts).
Đo 2 ảnh: bé giã cối → đứng đạt. Bỏ mũ: tưởng đạt khi nhìn cả khung, nhưng trợ lý kiểm có ảnh cận
cảnh (2026-12-22) chỉ ra bé gái đeo khuyên tai thành bé trai tóc húi cua, mất khuyên tai, còn quai
mũ (5/10) → dặn thêm trong câu lệnh OpenAI + gộp phần trên mặt chạm vùng (`withTouchedFaces`) + model
ảnh số cao nhất (gpt-image-2.6). Đo lại: hết "hai mũi", vẫn 5/10 — mắt / trán bị mũ che phải đoán, ra
bé hơi khác. Hướng tiếp: cho OpenAI ảnh kèm chân dung cùng người (gửi 2 ảnh vào /images/edits) để
lấy mặt thật. Bài học: luôn soi ảnh cận cảnh. Xoá vùng rất lớn (2 bé ngồi, 28% + 16% ảnh) bằng
OpenAI đo 2026-12-22: sạch, kệ + sàn đúng, không người / đồ lạ; cả lượt tách 2 bé → 2 ảnh đứng 585 s
(trên máy: 1555 s). Bé 1 đứng che người bên cạnh (khung trợ lý chọn) → ĐÃ SỬA: người ghép đè > 8% người có sẵn thì
trượt ngang (đo: 26% → 3%). Hoà mép người ghép khi tick OpenAI: `cloudBlend` (dải viền + sàn dưới chân,
lõi người khoá) — đo: bóng chân tự nhiên, mặt không đổi. Engine log 2026-12-22: mọi lần thoát đều
"tắt chủ động", không thấy lần dừng ngoài ý muốn. Chưa đo: ghép người
từ ảnh kèm khác + OpenAI, bấm ô tick trong app. Bản trên máy giữ làm đường khi không tick.

**Đổi tư thế (`repose`, ngồi → đứng):**
- **KẾT LUẬN 2026-12-22: dùng OpenAI (gpt-image-2).** Ảnh 2 bé ngồi → 2 ảnh đứng: thân, quần áo,
  tóc đúng; mặt sắc nét, giống — với điều kiện KHÔNG dán mặt thật lên (mặt gốc nhỏ / cúi → nhoè;
  đường OpenAI giờ trả luôn người OpenAI vẽ). Bản trên máy (SD 1.5) mặt / chi tiết vẫn méo — card 3 GB
  không gánh được. Ô tick OpenAI giờ hiện cả khi không có ảnh kèm (người lấy từ ảnh đang sửa).
  Chưa bấm thử ô tick trong app. Mỗi lần gửi ảnh ra OpenAI vẫn phải người dùng đồng ý.
- Hướng C (OpenAI `gpt-image-1`, ô tick dưới ảnh kèm): người dùng ĐỒNG Ý thử trên ảnh 2 bé
  (2026-12-22) nhưng khoá đang cấu hình không có model ảnh (HTTP 400 "gpt-image-1 does not exist",
  danh sách model chỉ có chat) → SAI: app gắn cứng tên cũ; khoá có `gpt-image-2`. Đã sửa (tự chọn
  model ảnh). Mỗi lần thử vẫn phải hỏi người dùng.
- Mặt cúi trong ảnh kèm vẫn lệch hướng với thân vẽ nhìn thẳng. Đã thử nghiêng đầu khung xương
  → SD vẽ người **quay lưng**, mặt dán lên gáy (đã bỏ, có chốt chặn). Chưa thử: điểm mặt
  OpenPose đầy đủ (70 điểm) hoặc chọn người nhìn thẳng trong ảnh kèm.
- Quần áo SD vẽ theo mô tả, có thể khác đồ thật. SD 1.5 không giữ được hai màu khác nhau cho
  áo và quần → `recolorWear` (lib/imageServer.ts) tô lại từng món theo màu trong `wearTop` /
  `wearBottom`, trong matte BiRefNet của người vừa vẽ; da / vải phân theo sắc độ gần mẫu da (cẳng
  tay) hay mẫu vải hơn. CHƯA làm được: vải trùng sắc độ da (be, kaki, vàng nhạt) — bỏ qua món đó
  (đo 2026-12-21: quần kaki không thành trắng); chốt "ô mẫu vải bị phân loại > 15% là da thì
  không tô" chặn ca loang lổ. Đã thử và bỏ: tìm gấu quần theo hàng ở hai ống chân (đoán sớm
  ~60 px), cấm SD màu áo lan xuống quần qua negative prompt (vẫn vẽ quần cát). Quần trùng màu da
  giờ được inpaint lại riêng vùng quần (đo 1 lần, ép chạy: kaki → trắng tốt; thêm ~5–6 phút). Áo
  trùng màu da cũng vẽ lại (trừ cẳng tay + bàn tay; đo 1 lần ép chạy: vàng nhạt → vàng tươi, SD
  có thể thêm chi tiết như logo). Mỗi món vẽ lại thêm vài phút trên GTX 1050. Vẽ lại
  ở 1,0 / 0,8 đổi kiểu áo (polo → áo bà ba), có lượt ra chân trần (đã chặn: da tăng > 10% → bỏ);
  0,65 giữ dáng nhưng không đổi đủ màu → bị bỏ. Chưa có mức vừa đúng màu vừa giữ dáng (2026-12-21).
  ĐÃ GIẢI (2026-12-21): SAM tìm áo / quần theo tên trên người vẽ rồi tô trong vùng đó — be / vàng
  nhạt tô đúng, giữ dáng (đo 1 lượt). Vẽ lại chỉ còn là đường lùi khi SAM không tìm được.
  SAM hay lấy thiếu một phần món đồ → nới theo màu vải liền kề (2026-12-21). Dáng "wave" đo 1 lượt:
  tay giơ lên nhưng chạm vành mũ hơn là vẫy → đã sửa (khuỷu ra ngoài): đo lại ra vẫy đúng; faceTurn
  trái ra đầu quay ¾ (2026-12-21, thân người vẽ; lượt bị dừng vì chạy chồng engine khác). Màu: bảng
  `CLOTH_RGB` ~35 tên + #rrggbb + dark / light…; món có hoạ tiết giữ bản SD vẽ (không tô). Đã thử và bỏ: vẽ theo VÙNG (ConditioningSetArea).
- 262–300 s mỗi người: ControlNet 688 MB + UNet 1,6 GB không vừa 3 GB.
- Mặt "nhạt" khi đội mũ hoá ra là mặt bị phóng quá cỡ (SAM ôm vành mũ) — đã sửa: khung SAM
  lệch / to hơn cỡ dự kiến thì dùng khung theo khung xương. Còn lại: mặt ảnh kèm NGHIÊNG /
  ngước / cúi thì mắt, miệng không trùng mặt vẽ nhìn thẳng. `findEyes` (tìm mắt không cần model)
  canh theo hai mắt khi chắc, nhưng trên 2 ảnh kèm thật (mặt nghiêng mờ, mặt cúi) đều không tìm
  chắc được → vẫn canh tâm khung. Chưa thử: SAM "eye" trên ảnh kèm (chậm ~60 s).
- Mặt thật: có `refFace` thì thu khung về vùng da rồi dùng elip co 6% trong khung; mask cắt theo
  DA (`faceSkinMask`, 2026-12-21: hết vành mũ lẫn vào). Mặt ảnh kèm nhỏ / mờ / nghiêng 3/4 vẫn lộ
  rõ là ghép trên mặt vẽ nhìn thẳng — cần mặt ảnh kèm nhìn thẳng, hoặc cách khác hẳn (chưa có).
  Hoà nhẹ mặt sau khi dán (Hài hoà 0,3) — an toàn, gần như không đổi (2026-12-21). Trợ lý báo trước
  và gợi ý ảnh nhìn thẳng khi mặt ảnh kèm nghiêng / nhỏ / mờ / bị che. Có `faceRefNo` (mặt từ ảnh kèm
  chân dung khác của cùng người, 2026-12-21) — chưa đo ca thật. Đã thử viền mặt SAM (ảnh nhãn, lấy
  mặt trùng khung) 2026-12-21: lấy cả trán nên dán đè lên tóc mái, lộ viền — tệ hơn elip.
- Khung xương: đứng tay buông / vẫy một tay / giơ hai tay (`pose`), đầu xoay theo `faceTurn`.
  `faceTurn` qua khung xương + câu vẽ: ra đầu quay ¾ (đo 1 lượt). Vẫy tay: đúng sau khi sửa (đo 1
  lượt). Giơ hai tay chưa đo. Chưa có: ngồi, nghiêng người, chạy.
- Người có sẵn trong ảnh → đứng: `refNo: 0` (ảnh đang sửa làm ảnh kèm); nhiều ảnh từ một ảnh:
  `from` mỗi bước. Đo 1 lượt (2 bạn ngồi ghế xe → 2 ảnh đứng, 980 s): chạy trọn; mặt nhỏ / bị
  che trong ảnh gốc ra nhoè. Mặt dán chỉ lên da mặt người vẽ (không phủ mũ) — đã đo.

**Làm tiếp NGAY (phiên 2026-12-21 dừng giữa chừng) — ca người dùng gặp trong app:** ảnh
`F:/images/05127c85bb6c62323b7d.jpg`, yêu cầu "tách 2 bạn ra và vẽ lại với hình dáng đứng thay vì
ngồi"; bản của người dùng: `data/image-work/9332bb97-…` (v14–v20). Kế hoạch đã lưu trong scratchpad
(plan76 = cũ, plan77 = sau luật "chân trên sàn trống"). Lượt đo run76 (1555 s, kế hoạch cũ):
- Đã hết hai bộ mắt mũi (dời / nới mặt dán phủ kín lõi mặt vẽ — đo: 75% → 99%).
- Mặt dán đè tóc mái người vẽ → đã thêm giữ tóc phía trên đường mắt, CHƯA đo. Bé 1 không có ghi
  chú "hoà nhẹ" → `tgt` (da mặt vẽ) có lẽ null ở bé đó: xem vì sao `faceSkinMask` thất bại.
- plan77 (chân trên sàn trống) đo 2026-12-22: bé 1 đứng giữa sàn, không còn trên chảo.
- Xoá + người lạ: ĐÃ SỬA 2026-12-22 (xem "Ghép / xoá người").
- Mặt cúi dán lên đầu nhìn thẳng vẫn nhoè / lộ ghép; `faceRefNo` (ảnh chân dung kèm) là đường tốt.
  Đã thử và bỏ 2026-12-22: `faceDown` (chữ "head bowed" trong câu vẽ) — đầu vẽ vẫn nhìn thẳng.
  Chưa thử: hạ điểm mũi / mắt trong khung xương (nghiêng đầu kiểu cũ từng ra người quay lưng).

**Đứng sau (`behind`):** đã xét TỪNG người (node `DevBoxMaskLabels` → ảnh nhãn). Mới đo 1 ảnh;
chưa gặp ca người hàng sau có sẵn chạm vai hàng trước.

**Chọn theo tên:** `autoRegion` không "single" lấy tối đa 20 vật — đã đo "xoá tất cả các con bò
đồ chơi" (4/4 con, 190 s).

**Ghép / xoá người:**
- Xoá người đang chạm người bên cạnh: đã chừa người bên cạnh (`spareNeighbours`, đo 2026-12-21
  1 ảnh). Phần nền SAU chỗ chạm vẫn do SD đoán (ghế dựng lại hơi mờ, nhạt hơn ghế thật).
  Lỗ ≥ 10% ảnh: LaMa ở 512 + vẽ lại 0,6 + kiểm người mới (điểm thêm so với LaMa) + vẽ lại lần 2
  (2026-12-22, ảnh 2 bé ngồi: sạch, rõ kệ). SD có thể vẽ nốt người bị che / thêm đồ vật nhỏ.
  Thêm 2026-12-22: chặn cả bản vẽ lại có người > 25% lõi (người cạnh bị "kéo dài" thành bé quỳ)
  + lần 3 vẽ nhẹ 0,45 "empty floor". Đo: hết người lạ, nhưng vùng ~30% ảnh bị lấp bằng đồ vật lạ
  (túi vải, hộp gỗ). Chưa thử: LaMa lấp dần từ mép vào (nhiều lượt, lỗ co dần).
- Ảnh kèm chụp khác góc (từ trên xuống) không khớp được; ảnh kèm cắt ngang chân thì người ghép
  luôn dính mép dưới ảnh.
- Nhiều ảnh kèm (tối đa 3, `refNo`) đã chạy qua script; giao diện chọn nhiều ảnh chưa bấm thử.
- IC-Light vẫn tắt (`DEVBOX_RELIGHT=1` để đo).

**Chưa kiểm trong app desktop thật:** bật engine sớm khi bấm "Làm giúp", cảnh báo thiếu RAM
trên thanh tiến độ, ô tick OpenAI. Vòng tự kiểm chưa gặp một lượt chọn nhầm thật.

**Máy / engine:** RAM trống ~1 GB làm bước vẽ chậm 10–30 lần (staging bị đẩy xuống HDD); ổ C:
(SSD) chỉ còn ~8 GB nên chưa chuyển engine sang SSD. Lỗi "engine dừng giữa chừng" chưa rõ
nguyên nhân — lần tới đọc `data/comfyui/engine.log` (ghi rõ thoát chủ động hay ngoài ý muốn).

