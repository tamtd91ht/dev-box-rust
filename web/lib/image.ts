// Tab Ảnh — kiểu dữ liệu + danh mục công cụ / model dùng chung client ↔ server.
// File này KHÔNG import gì của Node: renderer cũng nạp nó.
//
// Bức tranh chung:
//   · Engine = ComfyUI chạy ngầm (lib/imageEngine.ts), CHỈ bật khi một công cụ AI
//     được bấm, tự tắt khi rảnh.
//   · Mỗi máy tự dò phần cứng: có GPU NVIDIA → torch CUDA + mở khoá công cụ nặng;
//     không có → CPU, công cụ nhẹ vẫn chạy, công cụ nặng hiện mờ kèm lý do.
//   · Mọi phiên bản ảnh nằm trên đĩa phía server (data/image-work); renderer chỉ
//     hiển thị + vẽ mask. Chỉnh cơ bản (cắt, xoay, màu) làm bằng sharp, không
//     cần engine.

/** 'relight' không có nút ở cột trái: "Làm giúp" tự chạy nó sau bước ghép chủ thể. */
/** 'repose' cũng vậy: "Làm giúp" dùng nó để vẽ lại người trong ảnh kèm ở tư thế đứng trước khi ghép. */
export type ToolId = 'remove' | 'cutout' | 'upscale' | 'inpaint' | 'harmonize' | 'edit' | 'select' | 'relight' | 'repose';
export type PackId = 'basic' | 'inpaint' | 'select' | 'edit' | 'relight' | 'repose';
export type Device = 'cuda' | 'cpu';

export interface GpuInfo { name: string; vramMb: number }

// ── Model ────────────────────────────────────────────────────────────────────

export interface ModelDef {
  /** Tên file trong thư mục model của ComfyUI — workflow gọi đúng tên này. */
  file: string;
  /** Thư mục con trong data/comfyui/models. */
  dir: string;
  url: string;
  bytes: number;
  label: string;
  license: string;
}

// Mọi URL + dung lượng đã kiểm bằng HEAD (2026-11-30). Chỉ chọn model giấy phép
// cho dùng thương mại (không có Flux dev / RMBG) vì chưa biết ảnh dùng vào đâu.
export const MODELS = {
  lama: {
    file: 'big-lama.pt', dir: 'inpaint', bytes: 205_669_692, label: 'LaMa — xoá vật thể', license: 'Apache-2.0',
    url: 'https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt',
  },
  birefnet: {
    file: 'birefnet.safetensors', dir: 'background_removal', bytes: 444_473_596, label: 'BiRefNet — tách nền', license: 'MIT',
    url: 'https://huggingface.co/Comfy-Org/BiRefNet/resolve/main/background_removal/birefnet.safetensors',
  },
  esrgan: {
    file: 'RealESRGAN_x4plus.safetensors', dir: 'upscale_models', bytes: 66_857_836, label: 'Real-ESRGAN ×4 — làm nét', license: 'BSD-3-Clause',
    url: 'https://huggingface.co/Comfy-Org/Real-ESRGAN_repackaged/resolve/main/RealESRGAN_x4plus.safetensors',
  },
  // Bản NHANH cho máy CPU: mạng "compact" 5 MB, nhanh hơn bản trên hàng chục lần,
  // chi tiết kém hơn một chút. Bản trên vẫn là lựa chọn "đẹp nhất".
  esrganFast: {
    file: 'realesr-general-x4v3.pth', dir: 'upscale_models', bytes: 4_885_111, label: 'Real-ESRGAN general v3 — làm nét nhanh', license: 'BSD-3-Clause',
    url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth',
  },
  sd15Inpaint: {
    file: 'DreamShaper_8_INPAINTING.inpainting.safetensors', dir: 'checkpoints', bytes: 2_132_703_862,
    label: 'DreamShaper 8 Inpainting (SD 1.5)', license: 'CreativeML OpenRAIL-M',
    url: 'https://huggingface.co/Lykon/DreamShaper/resolve/main/DreamShaper_8_INPAINTING.inpainting.safetensors',
  },
  // Bản CPU: LCM đã GỘP SẴN vào trọng số (vẽ trong 6 bước). Không dùng bản
  // thường + LCM LoRA: ComfyUI vá LoRA trên CPU phải giữ thêm bản sao trọng số
  // gốc (~1,7 GB) — máy 16 GB đang mở Zalo hết RAM ngay ở bước vẽ đầu tiên.
  sd15InpaintLcm: {
    file: 'DreamShaper8_LCM_INPAINTING.inpainting.safetensors', dir: 'checkpoints', bytes: 2_132_703_862,
    label: 'DreamShaper 8 LCM Inpainting (SD 1.5, 6 bước)', license: 'CreativeML OpenRAIL-M',
    url: 'https://huggingface.co/Lykon/DreamShaper/resolve/main/DreamShaper8_LCM_INPAINTING.inpainting.safetensors',
  },
  sam3: {
    file: 'sam3.1_multiplex_fp16.safetensors', dir: 'checkpoints', bytes: 1_745_546_848, label: 'SAM 3.1 — chọn vật thể', license: 'SAM License',
    url: 'https://huggingface.co/Comfy-Org/sam3.1/resolve/main/checkpoints/sam3.1_multiplex_fp16.safetensors',
  },
  // IC-Light (SD 1.5, bản fbc = điều kiện theo cả chủ thể lẫn nền): vẽ lại ánh sáng
  // chủ thể ghép cho hợp cảnh. File là PHẦN CỘNG THÊM vào UNet SD 1.5 thường (không
  // phải bản inpainting) → cần thêm sd15Base. Apache-2.0 (github lllyasviel/IC-Light).
  icLightFbc: {
    file: 'iclight_sd15_fbc.safetensors', dir: 'diffusion_models', bytes: 1_719_171_352,
    label: 'IC-Light fbc — ánh sáng theo nền', license: 'Apache-2.0',
    url: 'https://huggingface.co/lllyasviel/ic-light/resolve/main/iclight_sd15_fbc.safetensors',
  },
  sd15Base: {
    file: 'DreamShaper_8_pruned.safetensors', dir: 'checkpoints', bytes: 2_132_625_894,
    label: 'DreamShaper 8 (SD 1.5) — nền cho IC-Light', license: 'CreativeML OpenRAIL-M',
    url: 'https://huggingface.co/Lykon/DreamShaper/resolve/main/DreamShaper_8_pruned.safetensors',
  },
  // ControlNet OpenPose (SD 1.5, fp16): vẽ người theo khung xương — "Làm giúp" dùng để đổi
  // người ngồi trong ảnh kèm thành dáng ĐỨNG trước khi ghép vào ảnh gia đình. Dùng chung
  // sd15Base với IC-Light. Giấy phép: ControlNet 1.1 (lllyasviel) — OpenRAIL.
  controlOpenpose: {
    file: 'control_v11p_sd15_openpose_fp16.safetensors', dir: 'controlnet', bytes: 722_601_100,
    label: 'ControlNet OpenPose (SD 1.5) — vẽ theo tư thế', license: 'OpenRAIL',
    url: 'https://huggingface.co/comfyanonymous/ControlNet-v1-1_fp16_safetensors/resolve/main/control_v11p_sd15_openpose_fp16.safetensors',
  },
  qwenEdit: {
    file: 'qwen_image_edit_2511_fp8mixed.safetensors', dir: 'diffusion_models', bytes: 20_533_762_817,
    label: 'Qwen-Image-Edit 2511', license: 'Apache-2.0',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-Edit_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_edit_2511_fp8mixed.safetensors',
  },
  qwenText: {
    file: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', dir: 'text_encoders', bytes: 9_384_670_680,
    label: 'Qwen 2.5 VL 7B — bộ hiểu câu lệnh', license: 'Apache-2.0',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors',
  },
  qwenVae: {
    file: 'qwen_image_vae.safetensors', dir: 'vae', bytes: 253_806_246, label: 'Qwen Image VAE', license: 'Apache-2.0',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/vae/qwen_image_vae.safetensors',
  },
  qwenLightning: {
    file: 'Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors', dir: 'loras', bytes: 849_608_296,
    label: 'Lightning LoRA — sửa trong 4 bước', license: 'Apache-2.0',
    url: 'https://huggingface.co/lightx2v/Qwen-Image-Edit-2511-Lightning/resolve/main/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors',
  },
} as const satisfies Record<string, ModelDef>;

export type ModelKey = keyof typeof MODELS;

export interface PackDef {
  id: PackId;
  label: string;
  desc: string;
  models: ModelKey[];
  /** Máy chạy CPU tải bộ này thay cho `models` (model nhẹ / ít bước hơn). */
  cpuModels?: ModelKey[];
  /** Chỉ dùng được khi có GPU NVIDIA với ít nhất chừng này VRAM. */
  minVramMb?: number;
}

/** Qwen-Image-Edit: 20 GB trọng số, ComfyUI nạp dần theo VRAM — dưới mức này thì
 *  chạy được cũng chậm tới mức vô dụng. CHƯA đo trên máy thật (xem CHANGELOG). */
export const EDIT_MIN_VRAM_MB = 10_000;

/** Dưới mức này là "GPU nhỏ": vẫn nhanh hơn CPU nhiều lần nhưng không đủ chỗ
 *  giữ hai model cùng lúc hay chạy vùng cắt cỡ lớn. Chốt bằng số đo trên GTX
 *  1050 3 GB (comfy/GPU-3GB-HANDOFF.md). */
export const SMALL_GPU_VRAM_MB = 6_000;
export type GpuTier = 'cpu' | 'small' | 'big';
export const gpuTier = (device: Device, vramMb: number): GpuTier =>
  device !== 'cuda' ? 'cpu' : vramMb > 0 && vramMb < SMALL_GPU_VRAM_MB ? 'small' : 'big';

export const PACKS: PackDef[] = [
  { id: 'basic', label: 'Cơ bản', desc: 'Xoá vật thể, tách nền, làm nét. Chạy tốt cả trên CPU.', models: ['lama', 'birefnet', 'esrgan', 'esrganFast'] },
  { id: 'inpaint', label: 'Vẽ lại vùng chọn', desc: 'Tô một vùng rồi mô tả thứ muốn có ở đó; hài hoà vùng ghép.', models: ['sd15Inpaint'], cpuModels: ['sd15InpaintLcm'] },
  { id: 'select', label: 'Chọn vật thể', desc: 'Bấm vào vật thể (hoặc gõ tên) để tự tạo vùng chọn.', models: ['sam3'] },
  // Chỉ GPU: lấy mẫu SD 1.5 đủ bước trên CPU mất vài phút một lượt. Đo trên GTX 1050 3 GB.
  { id: 'relight', label: 'Ánh sáng theo cảnh', models: ['icLightFbc', 'sd15Base'], minVramMb: 3_000,
    desc: 'ĐANG TẠM TẮT — chưa đạt chất lượng, tải về chưa dùng được. Khi "Làm giúp" ghép người từ ảnh kèm: chỉnh ánh sáng của người đó cho hợp cảnh (IC-Light), giữ nguyên nét mặt.' },
  { id: 'repose', label: 'Đổi tư thế người ghép', models: ['controlOpenpose', 'sd15Base'], minVramMb: 3_000,
    desc: 'Khi "Làm giúp" ghép người từ ảnh kèm mà người đó đang ngồi / khác tư thế: vẽ lại người đó ĐỨNG (SD 1.5 + ControlNet OpenPose) rồi dán lại đúng khuôn mặt thật. Quần áo và dáng người do AI vẽ lại theo mô tả — có thể khác đồ thật.' },
  {
    id: 'edit', label: 'Sửa theo câu lệnh', models: ['qwenEdit', 'qwenText', 'qwenVae', 'qwenLightning'], minVramMb: EDIT_MIN_VRAM_MB,
    desc: 'Mô tả điều muốn đổi, không cần tô vùng. Cũng nâng chất lượng "Vẽ lại vùng chọn". Cần GPU NVIDIA.',
  },
];

/** Model một gói cần trên máy chạy bằng `device`. */
export const packModels = (p: PackDef, device: Device): ModelKey[] => (device === 'cpu' && p.cpuModels ? p.cpuModels : p.models);
export const packBytes = (p: PackDef, device: Device) => packModels(p, device).reduce((n, k) => n + MODELS[k].bytes, 0);

// ── Công cụ ──────────────────────────────────────────────────────────────────

export interface ToolDef {
  id: ToolId;
  label: string;
  icon: string;
  desc: string;
  /** Gói model phải có. */
  pack: PackId;
  mask: 'required' | 'optional' | 'none';
  prompt: 'required' | 'optional' | 'none';
  promptHint?: string;
}

export const TOOLS: ToolDef[] = [
  { id: 'remove', label: 'Xoá vật thể', icon: '🩹', pack: 'basic', mask: 'required', prompt: 'none',
    desc: 'Tô lên thứ muốn bỏ — nền được dựng lại từ xung quanh.' },
  { id: 'cutout', label: 'Tách nền', icon: '✂️', pack: 'basic', mask: 'none', prompt: 'none',
    desc: 'Giữ chủ thể, bỏ nền (trong suốt, màu, hoặc làm mờ nền).' },
  { id: 'upscale', label: 'Làm nét', icon: '🔎', pack: 'basic', mask: 'none', prompt: 'none',
    desc: 'Phóng to ×2 / ×4 và dựng lại chi tiết.' },
  { id: 'inpaint', label: 'Vẽ lại vùng chọn', icon: '🖌', pack: 'inpaint', mask: 'required', prompt: 'required',
    promptHint: 'Thứ muốn có ở vùng tô, vd: a red leather armchair, soft window light',
    desc: 'Tô một vùng rồi mô tả thứ muốn xuất hiện ở đó.' },
  { id: 'harmonize', label: 'Hài hoà', icon: '🌗', pack: 'inpaint', mask: 'required', prompt: 'optional',
    promptHint: '(tuỳ chọn) mô tả vùng này, vd: a ceramic vase on a wooden table',
    desc: 'Làm vùng tô liền với xung quanh: ánh sáng, tông màu, mép ghép.' },
  { id: 'edit', label: 'Sửa theo câu lệnh', icon: '✨', pack: 'edit', mask: 'optional', prompt: 'required',
    promptHint: 'Điều muốn đổi, vd: make it golden hour, keep the person unchanged',
    desc: 'Mô tả thay đổi; tô vùng nếu chỉ muốn sửa một chỗ.' },
];

// ── Tham số một lượt chạy ────────────────────────────────────────────────────

export interface RunOptions {
  /** remove: cạnh dài vùng LaMa xử lý (px). Bỏ = theo tầng GPU (1024 / 1536). */
  lamaTarget?: number;
  /** remove/inpaint/harmonize/edit: mức nới vùng ngữ cảnh quanh mask (1.2–3). */
  context?: number;
  /** inpaint/harmonize/edit */
  seed?: number;
  /** harmonize: 0.2 (giữ gần nguyên) … 0.7 (vẽ lại nhiều). */
  strength?: number;
  /** upscale: 2 | 4 */
  scale?: 2 | 4;
  /** upscale: 'fast' = model compact (hợp CPU), 'best' = Real-ESRGAN đầy đủ. */
  quality?: 'fast' | 'best';
  /** upscale ×2, do server tự đặt cho ảnh lớn: thu ảnh vào còn ½ rồi mới ×4 (nhanh ~4×)
   *  thay vì ×4 rồi thu ½. Người dùng không đặt được. */
  halfInput?: boolean;
  /** Chỉ server đặt (bước vẽ lại nền sau khi xoá): thêm vào negative prompt của SD 1.5. */
  avoid?: string;
  /** Chỉ server đặt (select): ngưỡng tin cậy SAM, mặc định 0.5 — thấp hơn để bắt đủ mọi người. */
  threshold?: number;
  /** Chỉ server đặt (select theo tên): số vật tối đa SAM trả — mặc định 1 (cú pháp "tên:N" của
   *  SAM3 CLIP; CLIPTextEncode thường chỉ cho MỘT vật, kể cả khi ảnh có nhiều người). */
  maxDetections?: number;
  /** Chỉ server đặt (select): trả ẢNH NHÃN — vật thứ i có mức xám (i+1)*10 — thay vì mask gộp. */
  labels?: boolean;
  /** Chỉ server đặt (repose): cỡ ảnh vẽ [rộng, cao], bội của 8. */
  size?: [number, number];
  /** cutout: nền sau khi tách. */
  background?: 'transparent' | 'white' | 'black' | 'blur' | string;
  /** edit: chỉ lấy phần thực sự đổi, phần còn lại giữ pixel gốc. */
  keepUnchanged?: boolean;
  /** select: điểm bấm (toạ độ pixel ảnh) + / − và/hoặc tên vật thể. */
  points?: { x: number; y: number; neg?: boolean }[];
  text?: string;
}

// ── "Làm giúp": trợ lý lập kế hoạch, engine chạy ─────────────────────────────
//
// Sửa-theo-câu-lệnh cho máy KHÔNG chạy nổi Qwen-Image-Edit (cần ≥ 10 GB VRAM):
// trợ lý (Claude) nhìn ảnh + đọc yêu cầu rồi viết ra chuỗi bước dưới đây; server
// tự tìm vùng (SAM theo tên / theo điểm, hoặc khung chữ nhật) và chạy các công
// cụ nhỏ nối nhau. Trợ lý làm phần "hiểu", engine làm phần "vẽ".

export type AutoTool = 'remove' | 'inpaint' | 'harmonize' | 'cutout' | 'upscale' | 'adjust' | 'insert' | 'background' | 'reshape' | 'crop' | 'text';

/** Nhãn của hai bước chỉ "Làm giúp" mới có (không phải công cụ trong cột trái). */
export const AUTO_LABELS: Partial<Record<AutoTool, string>> = { adjust: 'Chỉnh màu', insert: 'Ghép chủ thể', background: 'Thay nền', reshape: 'Chỉnh vóc dáng', crop: 'Cắt khung', text: 'Thêm chữ' };

export interface AutoStep {
  tool: AutoTool;
  /** remove/inpaint/harmonize — vật thể CÓ SẴN trong ảnh cần chọn: cụm danh từ tiếng Anh ngắn cho SAM. */
  target?: string;
  /** Một điểm nằm TRÊN vật thể đó, toạ độ 0..1 (x từ trái, y từ trên) — khi tên không đủ phân biệt. */
  point?: [number, number];
  /** Chỉ chọn đúng vật ở `point` (ảnh có nhiều vật cùng loại) thay vì mọi vật mang tên `target`. */
  single?: boolean;
  /** Vùng chữ nhật 0..1 [x0, y0, x1, y1] — khi cần vẽ thêm vào chỗ chưa có vật thể nào. */
  box?: [number, number, number, number];
  /** remove: vùng phụ dính liền vật thể phải xoá kèm (bóng đổ, phản chiếu) — tối đa 3 khung 0..1, GỘP với vùng tìm được. */
  extra?: [number, number, number, number][];
  /** inpaint/harmonize: mô tả tiếng Anh thứ cần có trong vùng. */
  prompt?: string;
  /** harmonize: 0.15..0.75 */
  strength?: number;
  /** adjust: mỗi giá trị −100..100 */
  /** text: chữ cần viết (xuống dòng bằng \n), màu chữ, có viền tương phản hay không. */
  text?: string;
  color?: string;
  /** text: 'bold' (mặc định) | 'normal'; 'serif' cho kiểu chữ có chân. */
  font?: string;
  adjust?: { brightness?: number; contrast?: number; saturation?: number; warmth?: number; sharpen?: number };
  /** cutout */
  background?: string;
  /** upscale */
  scale?: 2 | 4;
  /** insert: lật ngang chủ thể trước khi ghép (hướng nhìn / hướng sáng ngược với cảnh). */
  flip?: boolean;
  /** insert: đường (hai điểm 0..1 trên ẢNH KÈM, trái → phải) nơi thân chủ thể bị vật che (mép bàn…) hoặc bị
   *  khung cắt. Mọi thứ DƯỚI đường bị bỏ; chủ thể được neo cho đường này trùng mép dưới ảnh đang sửa. */
  refCut?: [[number, number], [number, number]];
  /** insert: một điểm (0..1, trên ẢNH KÈM) nằm trên ĐÚNG người / vật cần lấy khi ảnh kèm có nhiều người —
   *  không có thì lấy cả nhóm chủ thể chính. */
  refPoint?: [number, number];
  /** insert: mô tả tiếng Anh NGẮN của chủ thể được ghép (vd "three little girls in yellow shirts") — cho bước
   *  "Ánh sáng theo cảnh" (IC-Light), chạy tự động khi máy có gói đó. */
  relightPrompt?: string;
  /** insert: người trong ảnh kèm đang ngồi / khác tư thế → vẽ lại ĐỨNG trước khi ghép (gói "Đổi tư thế"
   *  trên máy, hoặc OpenAI khi người dùng cho phép gửi ảnh kèm ra ngoài). */
  repose?: boolean;
  /** insert + repose: mô tả tiếng Anh người đó (tuổi, giới, tóc, quần áo + màu) để vẽ lại cơ thể. */
  look?: string;
  /** insert / background "attached": dùng ẢNH KÈM thứ mấy (1..3) khi người dùng đưa nhiều ảnh kèm.
   *  insert + repose: 0 = lấy người từ chính ẢNH ĐANG SỬA (bản gốc lúc bấm "Làm giúp"). */
  refNo?: number;
  /** Bước này làm trên ảnh nào: 0 = ảnh gốc, k = kết quả bước k (1-based). Bỏ = kết quả bước
   *  ngay trước. Dùng để ra NHIỀU ảnh từ một ảnh (vd mỗi người một ảnh). */
  from?: number;
  /** insert: người ghép đứng SAU (hàng sau) — người có sẵn trong ảnh mà chân thấp hơn chân người
   *  ghép (gần máy hơn) được giữ ở trước, che người ghép như chụp thật. */
  behind?: boolean;
  /** insert + repose: ÁO / QUẦN (váy, giày) tiếng Anh kèm màu — mỗi món một cụm có trọng số riêng
   *  trong câu vẽ (gộp chung trong "look" thì SD 1.5 tráo màu giữa các món, đo 2026-12-21). */
  wearTop?: string;
  wearBottom?: string;
  /** insert + repose: khung mặt [x0, y0, x1, y1] (0..1) trên ẢNH KÈM của đúng người cần lấy. */
  refFace?: [number, number, number, number];
  /** insert + repose: lấy MẶT từ ảnh kèm thứ mấy (1..3) — cùng người đó, ảnh rõ mặt / nhìn thẳng hơn
   *  ảnh lấy dáng (vd ảnh toàn thân mặt cúi + ảnh chân dung). Khi có, `refFace` đọc trên ảnh NÀY. */
  faceRefNo?: number;
  /** Mặt người đó trong ảnh kèm quay về phía nào (theo người xem); khung xương xoay đầu theo. */
  faceTurn?: 'left' | 'right';
  /** Mặt người đó trong ảnh kèm CÚI (nhìn xuống): khung xương hạ mũi + mắt để đầu vẽ cúi theo. */
  faceDown?: boolean;
  /** insert + repose: dáng tay khi đứng — buông (mặc định), vẫy một tay, giơ hai tay. */
  pose?: 'stand' | 'wave' | 'arms-up';
  /** Chỉ đường OpenAI: tư thế tự do bằng tiếng Anh (ngồi xếp bằng, chạy, ôm nhau…) — khung xương trên máy không có. */
  poseText?: string;
  /** insert: vẽ bóng tiếp đất dưới chân (chủ thể đứng trên mặt đất, thấy chân). */
  shadow?: boolean;
  /** reshape: dải chiều cao [y0, y1] (0..1 trên ảnh đang sửa) của phần người cần chỉnh — cả người, eo, chân, mặt… */
  band?: [number, number];
  /** reshape: dương = thon lại, âm = đầy ra. 0.05 nhẹ … 0.25 rõ; kẹp −0.2..0.3. */
  amount?: number;
  /** background: 'attached' = lấy ẢNH KÈM làm nền mới thay vì vẽ theo `prompt`. */
  source?: 'attached';
  /** Một câu tiếng Việt: bước này làm gì. */
  label?: string;
}

export const AUTO_MAX_STEPS = 6;

export type BasicOp =
  | { type: 'crop'; x: number; y: number; w: number; h: number }
  | { type: 'rotate'; deg: number }
  | { type: 'flip'; axis: 'h' | 'v' }
  | { type: 'resize'; w: number; h: number }
  /** Mọi giá trị −100..100, 0 = không đổi. */
  | { type: 'adjust'; brightness?: number; contrast?: number; saturation?: number; warmth?: number; sharpen?: number };

// ── Trạng thái trả về renderer ───────────────────────────────────────────────

export type EnginePhase = 'absent' | 'installing' | 'stopped' | 'starting' | 'running' | 'error';

export interface PackView {
  id: PackId;
  label: string;
  desc: string;
  bytes: number;
  /** Đủ mọi file. */
  ready: boolean;
  /** Lý do KHÔNG dùng được trên máy này (thiếu GPU…), null = dùng được. */
  locked: string | null;
  download: { done: number; total: number; file: string; bytesPerSec: number } | null;
  error: string | null;
  models: { label: string; bytes: number; license: string; have: boolean }[];
}

export interface InstallView {
  /** Bước trình cài đang làm (dòng "▶ …" gần nhất), vd "Cài torch (cu126)…". */
  step: string | null;
  /** Số bước đã bắt đầu (đếm dòng "▶"). */
  stepNo: number;
  startedAt: number;
  stepStartedAt: number;
  /** null khi đang chạy. */
  endedAt: number | null;
  ok: boolean | null;
}

export interface EngineView {
  phase: EnginePhase;
  error: string | null;
  device: Device;
  gpu: GpuInfo | null;
  /** Phiên bản ComfyUI đã cài. */
  tag: string | null;
  /** Vài chục dòng log cuối (cài đặt / khởi động). */
  log: string[];
  /** Lượt cài gần nhất (kể cả đang chạy) — null khi server chưa cài lần nào từ lúc bật. */
  install: InstallView | null;
  packs: PackView[];
  tools: { id: ToolId; ready: boolean; reason: string | null }[];
  busy: boolean;
  idleStopMin: number;
}

export interface VersionView {
  v: number;
  label: string;
  w: number;
  h: number;
  alpha: boolean;
}

export interface DocView {
  id: string;
  name: string;
  /** Đường dẫn file gốc trên đĩa ('' = ảnh dán / kéo từ trình duyệt). */
  path: string;
  versions: VersionView[];
}

export type JobStatus = 'queued' | 'starting' | 'running' | 'done' | 'error' | 'cancelled';

export interface JobView {
  id: string;
  status: JobStatus;
  /** Đang làm gì, cho người đọc: "Khởi động engine…", "Vẽ lại (bước 3/6)"… */
  stage: string;
  /** 0..1 của bước hiện tại; null = không đo được. */
  progress: number | null;
  /** Tăng mỗi lần có ảnh xem trước mới — renderer nạp lại khi số này đổi. */
  preview: number;
  error: string | null;
  seconds: number;
  /** Kết quả: phiên bản mới của tài liệu… */
  version: VersionView | null;
  /** …hoặc (công cụ select) một mask để nạp vào lớp tô. */
  mask: boolean;
  /** Mọi phiên bản job tạo ra, theo thứ tự — "Làm giúp" tạo mỗi bước một phiên bản. */
  versions: VersionView[];
  /** Ghi chú khi xong ("Làm giúp": đã chọn vùng nào, bằng cách nào). */
  note: string | null;
}

export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.gif', '.avif'] as const;
export const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|tiff?|gif|avif)$/i;

/** Giới hạn cứng: quá cỡ này sharp/engine ăn RAM tới mức treo máy 16 GB. */
export const MAX_PIXELS = 64_000_000;
export const MAX_UPLOAD_BYTES = 80 * 1024 * 1024;

export const fmtBytes = (n: number): string =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
