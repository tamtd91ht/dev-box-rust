// Tab Ảnh ↔ trợ lý AI của Dev Box (app/api/ai — `claude -p` trên máy, KHÔNG có
// công cụ). Trợ lý làm phần engine sinh ảnh không làm được: HIỂU ảnh và yêu cầu
// tiếng Việt mơ hồ, rồi chọn công cụ + viết mô tả tiếng Anh cho model; và NHÌN
// kết quả để chỉ ra lỗi. Người dùng vẫn là người bấm chạy — trợ lý chỉ điền sẵn.
//
// Dùng chung hàng đợi với khung chat trợ lý: app một người dùng, mỗi lúc một câu
// hỏi — hỏi ở đây sẽ dừng câu đang trả lời dở bên khung chat (và ngược lại).

import { apiFetch } from './apiFetch';
import { AUTO_MAX_STEPS, TOOLS, type AutoStep, type ToolId } from './image';
import { gridUrl, previewUrl } from './imageClient';

export interface Plan {
  tool: ToolId | 'crop' | 'rotate' | 'resize' | 'adjust' | 'none';
  /** Mô tả tiếng Anh cho model (inpaint / harmonize / edit). */
  prompt: string;
  /** Cần tô vùng nào — một câu tiếng Việt cho người dùng; '' = không cần tô. */
  mask: string;
  adjust?: { brightness?: number; contrast?: number; saturation?: number; warmth?: number; sharpen?: number };
  /** Vì sao chọn cách này / điều cần lưu ý — một hai câu tiếng Việt. */
  why: string;
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await apiFetch('/api/ai', { method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000 });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!j.ok) throw new Error(String(j.error ?? `HTTP ${r.status}`));
  return j;
}

/** Ảnh phiên bản `v` thu về cạnh dài 1024, dạng đính kèm cho trợ lý. */
async function attach(doc: string, v: number, name: string, grid = false, crop?: number[]) {
  const url = crop ? `${previewUrl(doc, v, 1024)}&crop=${crop.join(',')}` : grid ? gridUrl(doc, v, 1024) : previewUrl(doc, v, 1024);
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error('Không lấy được ảnh để gửi trợ lý.');
  const blob = await res.blob();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { kind: 'image' as const, name, mediaType: blob.type === 'image/png' ? 'image/png' : 'image/jpeg', data: btoa(bin) };
}

/** Hỏi trợ lý, chờ trả lời đầy đủ. `signal` để người dùng bấm Dừng. */
async function ask(question: string, attachments: unknown[], signal: AbortSignal): Promise<string> {
  const { id } = (await post({ action: 'ask', question, attachments, screen: 'Ảnh — trình chỉnh sửa ảnh' })) as { id?: string };
  if (!id) throw new Error('Trợ lý không nhận câu hỏi.');
  let text = '';
  let from = 0;
  for (;;) {
    if (signal.aborted) { void post({ action: 'stop', id }).catch(() => {}); throw new Error('Đã dừng.'); }
    await new Promise((r) => setTimeout(r, 600));
    const { result } = (await post({ action: 'poll', id, from })) as { result: { text: string; next: number; done: boolean; error: string | null } };
    text += result.text;
    from = result.next;
    if (result.error) throw new Error(result.error);
    if (result.done) return text;
  }
}

/** Mô tả tiếng Việt → một dòng tiếng Anh cho model sinh ảnh (chúng gần như chỉ
 *  hiểu tiếng Anh; gõ tiếng Việt thì kết quả lệch hẳn ý). */
export async function toEnglish(text: string, signal: AbortSignal): Promise<string> {
  const out = await ask(`Dịch mô tả sau sang tiếng Anh để làm prompt cho model sinh ảnh. Giữ đúng ý, cụ thể, không thêm chi tiết mới. Trả lời CHỈ một dòng tiếng Anh, không ngoặc kép, không giải thích:

${text}`, [], signal);
  const line = out.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
  const clean = line.replace(/^["'`]+|["'`]+$/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').trim();
  if (!clean || /[^\x00-\x7f]/.test(clean)) throw new Error('trợ lý không trả về bản dịch dùng được');
  return clean.slice(0, 1500);
}

/** Trợ lý xem ảnh + yêu cầu, đề xuất công cụ và tham số. */
export async function planEdit(doc: string, v: number, wish: string, ready: Record<string, boolean>, signal: AbortSignal): Promise<Plan> {
  const tools = [
    ...TOOLS.map((t) => `- ${t.id}: ${t.label} — ${t.desc} ${t.mask === 'required' ? '[cần tô vùng]' : t.mask === 'optional' ? '[tô vùng tuỳ chọn]' : ''}${t.prompt !== 'none' ? ' [cần mô tả tiếng Anh]' : ''}${ready[t.id] ? '' : ' (CHƯA DÙNG ĐƯỢC trên máy này)'}`),
    '- crop / rotate / resize: cắt, xoay, đổi cỡ — người dùng tự kéo trên ảnh',
    '- adjust: chỉnh màu — trả kèm "adjust" với brightness, contrast, saturation, warmth, sharpen (mỗi giá trị −100..100, 0 = không đổi)',
    '- none: không công cụ nào làm được điều này',
  ].join('\n');
  const q = `Tôi đang sửa bức ảnh đính kèm trong tab Ảnh của Dev Box và muốn: "${wish.replace(/"/g, "'")}".

Các công cụ có sẵn:
${tools}

Hãy NHÌN ảnh rồi chọn MỘT công cụ hợp nhất cho bước tiếp theo (ưu tiên công cụ dùng được trên máy này; việc chỉ cần chỉnh màu thì chọn adjust chứ đừng dùng AI). Trả lời CHỈ bằng đúng một khối JSON, không thêm chữ nào khác:
{"tool":"…","prompt":"mô tả TIẾNG ANH cụ thể cho model, bám theo ánh sáng / chất liệu / phong cách đang có trong ảnh; rỗng nếu công cụ không cần","mask":"một câu tiếng Việt nói rõ cần tô lên đâu trong ảnh; rỗng nếu không cần tô","adjust":{},"why":"một hai câu tiếng Việt: vì sao chọn vậy, cần lưu ý gì"}`;
  const text = await ask(q, [await attach(doc, v, 'anh-dang-sua.jpg')], signal);
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`Trợ lý trả lời không đúng dạng: ${text.slice(0, 200)}`);
  let p: Partial<Plan>;
  try { p = JSON.parse(m[0]) as Partial<Plan>; } catch { throw new Error(`Trợ lý trả lời không đúng dạng: ${text.slice(0, 200)}`); }
  const known = new Set<string>([...TOOLS.map((t) => t.id), 'crop', 'rotate', 'resize', 'adjust', 'none']);
  return {
    tool: (known.has(String(p.tool)) ? p.tool : 'none') as Plan['tool'],
    prompt: typeof p.prompt === 'string' ? p.prompt.slice(0, 1500) : '',
    mask: typeof p.mask === 'string' ? p.mask.slice(0, 300) : '',
    adjust: p.adjust && typeof p.adjust === 'object' ? p.adjust : undefined,
    why: typeof p.why === 'string' ? p.why.slice(0, 600) : '',
  };
}

export interface AutoPlan {
  steps: AutoStep[];
  /** Một hai câu tiếng Việt: sẽ làm gì — hoặc vì sao không làm được (steps rỗng). */
  why: string;
}

/** Phần mô tả công cụ + luật chỉ vùng của câu hỏi "Làm giúp". Tách riêng để
 *  scripts/check-image-auto.ts hỏi trợ lý bằng ĐÚNG câu chữ app dùng. */
export function autoPlanQuestion(wish: string, w: number, h: number, ready: Record<string, boolean>, refCount: number | boolean = 0): string {
  const nRef = Number(refCount);
  const hasRef = nRef > 0;
  const off = (id: string) => (ready[id] ? '' : ' (CHƯA DÙNG ĐƯỢC trên máy này — đừng dùng)');
  const noRef = hasRef ? '' : ' (KHÔNG có ảnh kèm trong lượt này — đừng dùng)';
  return `Tôi đang sửa bức ảnh "anh-dang-sua" đính kèm (${w}×${h} px) trong tab Ảnh của Dev Box${nRef > 1 ? `, và đưa thêm ${nRef} ẢNH KÈM "anh-kem-1" … "anh-kem-${nRef}" (đều có kẻ lưới) để lấy người / vật / nền từ đó — mỗi bước insert / background "attached" PHẢI ghi "refNo": số thứ tự ảnh kèm nó dùng (1…${nRef}); ghép nhiều người = nhiều bước insert, mỗi bước một refNo, chỗ đặt (box) không chồng nhau trừ khi cố ý đứng sau` : hasRef ? ', và đưa thêm ẢNH KÈM "anh-kem" (ảnh thứ hai) để lấy người / vật / nền từ đó' : ''}. Tôi muốn: "${wish.replace(/"/g, "'")}".

Ảnh "anh-luoi" là CHÍNH ảnh đang sửa có kẻ thêm lưới toạ độ: vạch dọc x=.1 … x=.9 (x tính từ mép trái), vạch ngang y=.1 … y=.9 (y tính từ mép trên). Mọi toạ độ bạn trả về phải ĐỌC từ lưới này, đừng ước lượng bằng mắt; lưới không có trong ảnh thật.

Bạn LẬP KẾ HOẠCH, rồi một engine sẽ TỰ CHẠY từng bước — không có người tô vùng hay sửa mô tả giúp bạn. Các bước dùng được:
- remove: xoá hẳn một vật thể / NGƯỜI có sẵn, nền được dựng lại từ xung quanh. Cần vùng. Xoá vật lớn (người) thì kèm "prompt" tiếng Anh tả phần NỀN phía sau nó (vd "empty wooden shelves", "wooden floor") để vẽ lại nền cho thật.${off('remove')}
- inpaint: vẽ lại một vùng theo mô tả TIẾNG ANH — thay vật này bằng vật khác, đổi màu / chất liệu, thêm vật mới. Cần vùng + "prompt". Model là Stable Diffusion 1.5 chạy ở ~512px: prompt ngắn, cụ thể (vật gì, màu, chất liệu, ánh sáng khớp ảnh); nó KHÔNG viết được chữ và vẽ kém mặt người / bàn tay cận cảnh.${ready.cloud ? ' NGƯỜI DÙNG ĐÃ BẬT OpenAI: remove và inpaint do OpenAI (gpt-image) vẽ — vẽ tốt mặt người, tóc, quần áo, vùng lớn; prompt inpaint tiếng Anh tả rõ kết quả muốn có (vd "the same child without the hat, short black hair, same face"); KHÔNG thêm bước harmonize sau remove / inpaint (bị bỏ qua, model trên máy sẽ làm xấu).' : ''}${off('inpaint')}
- harmonize: làm một vùng liền với xung quanh (ánh sáng, tông, mép ghép), giữ hình khối. Cần vùng; "strength" 0.15–0.75 (mặc định 0.4); "prompt" tuỳ chọn.${off('harmonize')}
- cutout: tách nền CẢ ảnh, giữ chủ thể. "background": "transparent" | "white" | "black" | "blur" | "#rrggbb".${off('cutout')}
- upscale: làm nét + phóng to cả ảnh. "scale": 2 hoặc 4.${off('upscale')}
- insert: GHÉP chủ thể chính (người / con vật / đồ vật) của ẢNH KÈM vào ảnh đang sửa. Engine tự tách chủ thể khỏi nền của ảnh kèm, giữ nguyên tỉ lệ và KHÔNG vẽ lại nó (mặt người giữ nguyên). Cần "box": [x0, y0, x1, y1] (0..1) trên ẢNH ĐANG SỬA — khung mà chủ thể sẽ nằm gọn bên trong, canh giữa theo chiều ngang và CHẠM ĐÁY khung. Chọn khung đúng phối cảnh: chiều cao khung = chiều cao chủ thể nên có ở vị trí đó (so với người, cửa, xe… đã có trong ảnh), đáy khung = chỗ chân chạm đất — chỗ đó phải là SÀN / MẶT ĐẤT TRỐNG nhìn thấy được, không phải trên đồ vật (đồ chơi, chảo, hộp, bàn ghế, giường): đặt người đứng đè lên đồ vật trông như lơ lửng / giẫm lên đồ (gặp 2026-12-21: bé đứng trên bếp + chảo đồ chơi). Không có sàn trống đủ chỗ thì kéo khung lên chỗ sàn trống phía sau đồ vật (người nhỏ lại theo phối cảnh) hoặc nói rõ trong "why". Khung cũng KHÔNG được đè lên MẶT / THÂN người đang có trong ảnh (trừ khi "behind": true): người ghép đứng trước che mất người khác trông như dán đè (gặp 2026-12-22: bé ghép che nửa bạn áo đỏ) — chọn khoảng trống giữa / bên cạnh họ, thu nhỏ theo phối cảnh nếu chỗ trống ở xa, hoặc dùng "behind"; ảnh kèm chỉ có nửa người thì cho đáy khung = mép dưới ảnh (y1 = 1). "refCut": [[xa, ya], [xb, yb]] — BẮT BUỘC khi trong ẢNH KÈM thân chủ thể bị VẬT CHE ngang (mép bàn, quầy, lan can, xe…) hoặc bị khung ảnh cắt: hai điểm ĐỌC TỪ LƯỚI CỦA ẢNH KÈM ("anh-kem" cũng có kẻ lưới) nằm trên đường che đó, một điểm phía trái một điểm phía phải của chủ thể (đường được phép xiên theo mép bàn). Mọi thứ DƯỚI đường bị bỏ (cả đồ vật đặt trên bàn trước người), phần còn lại được neo cho đường cắt trùng mép dưới ảnh đang sửa — nên khi có refCut thì chọn box chạm mép dưới (y1 = 1), cỡ theo người cùng khoảng cách đã có trong ảnh. Thấy đủ người tới chân thì bỏ refCut. Ảnh kèm CẮT NGANG người (chỉ nửa người) mà chỗ ghép cần người ĐỨNG ĐỦ CHÂN (đứng cạnh người khác giữa ảnh, chân chạm sàn) thì dùng "repose" thay vì refCut — engine vẽ lại đủ chân rồi dán mặt thật; chỉ dùng refCut khi chỗ ghép chấp nhận nửa người dính mép dưới ảnh. "flip": true nếu hướng nhìn / hướng sáng của chủ thể ngược với cảnh. "shadow": true khi chủ thể đứng trên mặt đất và thấy cả chân. "prompt": mô tả tiếng Anh NGẮN về cảnh quanh chỗ ghép (để hoà mép). "refPoint": [x, y] ĐỌC TỪ LƯỚI CỦA ẢNH KÈM, một điểm nằm giữa thân người / vật cần lấy — BẮT BUỘC khi ảnh kèm có nhiều người mà yêu cầu chỉ muốn một (hoặc một phần) trong số đó; muốn lấy cả nhóm thì bỏ. "behind": true khi ghép vào HÀNG SAU / sau lưng người khác (ảnh gia đình, ảnh nhóm): người có sẵn đứng gần máy hơn sẽ che người ghép đúng chỗ như chụp thật — box đặt như người đó đứng thật ở hàng sau (đáy box = chỗ chân họ chạm sàn dù bị che, đỉnh đầu ngang / cao hơn hàng trước một chút, cỡ đầu bằng người hàng sau), bỏ refCut nếu ảnh kèm thấy đủ chân. "repose": true khi người cần lấy trong ảnh kèm có TƯ THẾ KHÁC với chỗ ghép (vd đang NGỒI mà mọi người trong ảnh đang sửa đều ĐỨNG, hoặc yêu cầu nói "cho đứng như mọi người")${ready.repose || ready.cloud ? ` — engine sẽ vẽ lại người đó ĐỨNG thẳng nhìn thẳng (thấy đủ tới chân${ready.cloud ? ', bằng OpenAI theo đúng ảnh kèm' : ', quần áo vẽ lại theo "look" nên có thể khác đồ thật'}) rồi dán lại mặt thật; khi đó cần thêm "look": mô tả tiếng Anh người đó CHỈ gồm tuổi, giới, dáng người, tóc, KHÔNG có màu nào khác ngoài màu tóc (vd "young woman, about 30, slim, long black hair") — KHÔNG ghi quần áo, mũ ở đây (màu ở đây lan sang cả bộ đồ); "wearTop": áo + màu, có mũ thì ghi kèm (vd "white short-sleeve blouse, straw hat"); "wearBottom": quần / váy + màu + giày (vd "blue jeans, white sneakers"); KHÔNG ghi hướng nhìn / cúi đầu — đầu luôn vẽ nhìn thẳng) và "refFace": [x0, y0, x1, y1] ĐỌC TỪ LƯỚI CỦA ẢNH KÈM = khung ôm khuôn mặt người đó; "faceRefNo": k (1..3) khi có ảnh kèm KHÁC chụp CÙNG người đó rõ mặt / nhìn thẳng hơn ảnh lấy dáng (vd ảnh 1 toàn thân mặt cúi, ảnh 2 chân dung) — mặt lấy từ ảnh k, refFace khi đó đọc trên lưới ảnh k; được dùng cả với refNo 0 (người trong ảnh đang sửa + ảnh chân dung kèm theo); CHỈ khi chắc là cùng một người — không bao giờ lấy mặt người khác; "pose": "wave" (đứng vẫy một tay) / "arms-up" (đứng giơ hai tay) khi yêu cầu muốn vậy, bỏ = đứng tay buông;${ready.cloud ? ' "poseText": mô tả tiếng Anh NGẮN khi yêu cầu muốn tư thế KHÁC đứng (vd "sitting cross-legged on the floor", "running", "sitting on a chair, hands on knees") — OpenAI vẽ theo đó, mặt do OpenAI vẽ theo ảnh kèm (không dán mặt thật); box khi đó theo dáng đó (người ngồi thấp hơn, đáy box = chỗ mông / chân chạm sàn);' : ''} "faceDown": true khi mặt người đó trong ảnh kèm CÚI / nhìn xuống (khung xương cúi đầu theo để mặt thật dán khớp); "faceTurn": "left" / "right" khi mặt người đó trong ảnh kèm QUAY NGHIÊNG rõ (thấy rõ một bên má / chỉ một tai) — hướng mũi chỉ tới, tính theo NGƯỜI XEM ảnh (mũi chỉ về bên trái ảnh = "left"); nhìn gần thẳng thì bỏ; mặt người đó trong ảnh kèm NGHIÊNG rõ, NHỎ (dưới ~1/10 bề ngang ảnh), MỜ hoặc bị che một phần thì vẫn làm nhưng PHẢI nói trong "why" rằng mặt dán lên sẽ dễ lộ là ghép và gợi ý đưa ảnh chụp người đó NHÌN THẲNG, rõ mặt để kết quả tự nhiên hơn; box chọn như cho người đứng thấy đủ chân (đáy box = chỗ chân chạm sàn, cao bằng những người đứng cạnh), bỏ refCut` : ' — máy này CHƯA có gói "Đổi tư thế" và người dùng không cho dùng OpenAI: KHÔNG đặt repose; nói trong "why" rằng người đó sẽ giữ nguyên tư thế (vd ngồi) và gợi ý tải gói "Đổi tư thế" hoặc tick "dùng OpenAI"'}. "relightPrompt": mô tả tiếng Anh NGẮN của chính chủ thể được ghép (vd "three little girls in yellow shirts")${ready.relight ? ' — engine sẽ tự chỉnh ánh sáng / tông của chủ thể cho hợp cảnh, nên KHÔNG cần thêm bước adjust chỉ để khớp tông người ghép' : ''}.${off('cutout')}${noRef}
- background: THAY NỀN, giữ nguyên chủ thể chính của ảnh đang sửa. Hoặc "prompt": mô tả tiếng Anh NỀN MỚI (chỉ tả nền: nơi chốn, ánh sáng, độ mờ — đừng nhắc tới chủ thể), hoặc "source": "attached" để lấy ẢNH KÈM làm nền mới${hasRef ? '' : ' (lượt này không có ảnh kèm — chỉ dùng "prompt")'}. Nền vẽ ra hơi mềm, hợp kiểu nền mờ sau chủ thể.${ready.cutout && ready.inpaint ? '' : ' (CHƯA DÙNG ĐƯỢC trên máy này — đừng dùng)'}
- text: VIẾT CHỮ lên ảnh (lời chúc, tiêu đề, chú thích — có dấu tiếng Việt). "text": nội dung (xuống dòng bằng \n), "box": [x0, y0, x1, y1] ĐỌC TỪ LƯỚI = vùng đặt chữ (chọn chỗ trống, không đè mặt người; cỡ chữ tự vừa khung), "color": "#rrggbb" (mặc định trắng, có viền tương phản), "font": "bold" | "normal" | "serif".
- crop: CẮT KHUNG ảnh. "box": [x0, y0, x1, y1] (0..1, ĐỌC TỪ LƯỚI) = phần giữ lại. Dùng khi muốn tách một ảnh thành nhiều khung (mỗi người một ảnh), bỏ bớt rìa, đổi bố cục.
- adjust: chỉnh màu cả ảnh. "adjust": {"brightness","contrast","saturation","warmth","sharpen"}, mỗi giá trị −100..100.
- reshape: CHỈNH VÓC DÁNG một người CÓ SẴN trong ảnh (thon / đầy hơn), kiểu liquify — không vẽ lại nên mặt giữ nguyên; KHÔNG đổi được tư thế. Cần "point" (ĐỌC TỪ LƯỚI, giữa thân người đó — tránh thẻ tên / logo / hình in trên áo, đặt vào phần vải trơn) và "target" (vd "girl in blue dress"), "amount": dương = thon lại, âm = đầy ra (0.05 nhẹ, 0.12 vừa, 0.2 rõ; tối đa 0.3 / −0.2), "band": [y0, y1] (ĐỌC TỪ LƯỚI) = dải chiều cao phần cần chỉnh: cả người trừ đầu (bỏ "band"), eo / bụng, đùi + chân, cánh tay; chỉ đặt band phủ MẶT khi yêu cầu nói rõ chỉnh mặt. Muốn chỉnh nhiều phần khác mức thì dùng nhiều bước reshape.

Cách CHỈ VÙNG cho remove / inpaint / harmonize${ready.select ? '' : ' (máy này CHƯA có công cụ tìm vật thể — chỉ dùng được "box")'}:
- "target": tên vật thể CÓ SẴN trong ảnh, tiếng Anh, 1–4 từ, kiểu danh từ ("red car", "dog", "power lines"). Engine tìm MỌI vật mang tên đó.
- "point": [x, y] một điểm nằm chắc chắn TRÊN vật thể đó (giữa thân nó), toạ độ 0..1 — x tính từ mép trái, y từ mép trên.
- "single": true khi ảnh có nhiều vật cùng loại mà chỉ sửa MỘT (engine sẽ chọn theo "point").
- "extra": [[x0, y0, x1, y1], …] (chỉ cho remove, tối đa 3 khung, 0..1) — phần dính liền vật thể mà KHÔNG thuộc về nó nhưng phải mất theo: bóng đổ trên sàn, hình phản chiếu. Khung ôm sát phần đó. Không có thì bỏ trống.
- "box": [x0, y0, x1, y1] (0..1) khi phải vẽ THÊM vào chỗ chưa có vật thể nào, hoặc vùng cần sửa không phải một vật thể rõ ràng. Khung vừa đủ, đừng trùm cả ảnh.
Sửa vật có sẵn thì luôn cho CẢ "target" lẫn "point".

Ghép người rồi thường nên thêm MỘT bước adjust nhẹ nếu tông cả ảnh cần thống nhất; đừng dùng inpaint để "vẽ" một người cụ thể — muốn có đúng người trong ảnh kèm thì chỉ có insert.

Luật: ít bước nhất có thể, tối đa ${AUTO_MAX_STEPS}; việc chỉ cần chỉnh màu thì dùng adjust chứ đừng vẽ lại; thay / đổi một vật = MỘT bước inpaint trên chính vật đó (không cần remove trước). Vóc dáng (thon / đầy) dùng reshape. Đổi tư thế CHỈ được qua insert + "repose" (người → ĐỨNG thẳng). Người CÓ SẴN trong ảnh đang sửa cũng đổi được: "refNo": 0 = lấy người đó từ CHÍNH ảnh đang sửa (bản gốc; refPoint / refFace ĐỌC TỪ LƯỚI ẢNH ĐANG SỬA), thường đi sau một bước remove người đó (để không còn bản ngồi) — được dùng cả khi KHÔNG có ảnh kèm. MỖI BƯỚC có thể có "from": 0 = làm trên ảnh gốc, k = làm trên kết quả bước k (bỏ trống = kết quả bước ngay trước) — dùng để ra NHIỀU ẢNH từ một ảnh: vd "mỗi bạn một ảnh, đứng" = remove cả hai bạn (bước 1) → insert repose refNo 0 bạn A (from 1) → insert repose refNo 0 bạn B (from 1); "tách mỗi người một ảnh" giữ tư thế = crop từng người, mỗi crop "from": 0. Mỗi lượt đổi tư thế mất ~5–8 phút trên máy này, nên chỉ làm khi được yêu cầu. KHÔNG BAO GIỜ ghép khuôn mặt của người này lên người khác. Nếu các công cụ trên không làm được yêu cầu (đổi tư thế khác ngoài đứng thẳng, vẽ người không có trong ảnh nào…) thì trả "steps": [] và nói rõ lý do trong "why". Trước khi từ chối, thử ghép các công cụ trên (remove / inpaint / insert repose refNo 0 / crop / from) — phần lớn yêu cầu làm được bằng cách ghép chúng.

Hãy NHÌN ảnh rồi trả lời CHỈ bằng đúng một khối JSON, không thêm chữ nào khác:
{"steps":[{"tool":"…","target":"…","point":[0.5,0.5],"single":false,"extra":[],"box":null,"flip":false,"shadow":false,"source":null,"prompt":"…","label":"một câu tiếng Việt: bước này làm gì"}],"why":"một hai câu tiếng Việt: sẽ làm gì, cần lưu ý gì"}`;
}

/** Đọc câu trả lời của trợ lý thành kế hoạch. Server (runAutoStart) mới là nơi lọc chặt từng trường. */
export function parseAutoPlan(text: string): AutoPlan {
  const m = text.match(/\{[\s\S]*\}/);
  let p: { steps?: unknown; why?: unknown } | null = null;
  try { p = m ? JSON.parse(m[0]) as { steps?: unknown; why?: unknown } : null; } catch { /* báo lỗi bên dưới */ }
  if (!p) throw new Error(`Trợ lý trả lời không đúng dạng: ${text.slice(0, 200)}`);
  const steps = (Array.isArray(p.steps) ? p.steps : []).filter((x): x is AutoStep => !!x && typeof x === 'object' && typeof (x as AutoStep).tool === 'string');
  return { steps: steps.slice(0, AUTO_MAX_STEPS), why: typeof p.why === 'string' ? p.why.slice(0, 600) : '' };
}

/** "Làm giúp": trợ lý xem ảnh + yêu cầu, viết chuỗi bước cho engine tự chạy. */
export async function planAuto(
  doc: string, v: number, w: number, h: number, wish: string, ready: Record<string, boolean>, signal: AbortSignal,
  refs: { doc: string; v: number }[] = [],
): Promise<AutoPlan> {
  const files = [await attach(doc, v, 'anh-dang-sua.jpg'), await attach(doc, v, 'anh-luoi.jpg', true)];
  for (const [i, r] of refs.entries()) files.push(await attach(r.doc, r.v, refs.length > 1 ? `anh-kem-${i + 1}.jpg` : 'anh-kem.jpg', true));
  return parseAutoPlan(await ask(autoPlanQuestion(wish, w, h, ready, refs.length), files, signal));
}

export interface AutoVerdict {
  ok: boolean;
  /** Nhận xét ngắn tiếng Việt cho người dùng. */
  review: string;
  /** Điểm 1–10 trợ lý chấm (10 = không nhận ra đã sửa); không có thì null. */
  score: number | null;
  /** Kế hoạch ĐÃ SỬA để chạy lại từ ảnh gốc — rỗng khi đạt, hoặc khi sửa bằng công cụ này không được. */
  steps: AutoStep[];
}

/** Câu hỏi "kiểm kết quả Làm giúp": trợ lý so trước / sau, chưa đạt thì viết lại kế hoạch. */
export function autoReviewQuestion(wish: string, ran: AutoStep[], refCount: number | boolean, notes?: string | null, nClose = 0): string {
  const nRef = Number(refCount);
  return `Tôi nhờ bạn sửa ảnh theo yêu cầu: "${wish.replace(/"/g, "'")}". Kế hoạch bạn lập và engine ĐÃ CHẠY:
${JSON.stringify(ran)}
${notes ? `
Số đo của engine khi chạy (dữ liệu máy đo, không phải yêu cầu): ${notes.replace(/[`$]/g, '').slice(0, 800)}
Nếu một bước "Chỉnh vóc dáng" có vùng người cao dưới ~25% ảnh hoặc gần như không có điểm ảnh thay đổi, hay bước xoá có vùng phủ quá nhỏ so với vật cần xoá, thì nó đã chọn NHẦM vật (thẻ tên, logo, chi tiết áo): khi sửa kế hoạch hãy ĐỔI "point" sang chỗ khác trên thân (phần vải trơn) và sửa "target", đừng chỉ tăng mức.
` : ''}
Ảnh đính kèm: "truoc" = ảnh gốc, "sau" = kết quả, "sau-luoi" = kết quả có kẻ lưới toạ độ (vạch x=.1 … x=.9 từ trái, y=.1 … y=.9 từ trên)${nRef > 1 ? `, "anh-kem-1" … "anh-kem-${nRef}" = các ảnh kèm tôi đưa (có kẻ lưới cùng kiểu; bước dùng ảnh nào ghi ở "refNo")` : nRef ? ', "anh-kem" = ảnh kèm tôi đưa (có kẻ lưới cùng kiểu)' : ''}${nClose ? `, ${Array.from({ length: nClose }, (_, i) => `"truoc-can-${i + 1}" / "sau-can-${i + 1}"`).join(', ')} = ẢNH CẬN CẢNH cùng một vùng trước / sau, cắt ở độ phân giải gốc quanh chỗ thay đổi nhiều nhất — soi chất lượng ở đây` : ''}.

So "truoc" với "sau" và chấm xem yêu cầu đã ĐẠT chưa. Soi kỹ: vật ghép có đứng đúng chỗ không (chân chạm mặt đất / mặt sàn chứ không lơ lửng, không chìm), cỡ có hợp phối cảnh so với người và vật quanh đó không, vật cần xoá đã mất hẳn chưa, nền mới có đúng ý không.
${QUALITY_BAR}

Trả lời CHỈ bằng đúng một khối JSON:
{"ok":true hoặc false,"score":điểm 1–10 (10 = không nhận ra đã sửa),"review":"tối đa 3 câu tiếng Việt: đạt / chưa đạt vì sao, lỗi cụ thể nằm ở đâu (vd mắt bé bên trái to tròn như hoạt hình)","steps":[…]}
- Đạt (điểm ≥ 8): "ok": true, "steps": []. Điểm ≤ 7 là CHƯA ĐẠT.
- Chưa đạt và SỬA ĐƯỢC bằng cách đổi tham số: "ok": false và "steps" = TOÀN BỘ kế hoạch đã sửa (cùng định dạng như trên), sẽ được chạy lại TỪ ẢNH GỐC "truoc". Toạ độ mới phải ĐỌC từ lưới — ví dụ vật ghép đang lơ lửng thì dời đáy "box" xuống đúng vạch nơi mặt đất nằm; người ghép chỉ có nửa trên mà lơ lửng giữa ảnh thì thêm "refCut" (đường vật che trên ảnh kèm) và cho box chạm mép dưới.
- Chưa đạt nhưng các công cụ này không sửa nổi: "ok": false, "steps": [].`;
}

export function parseAutoVerdict(text: string): AutoVerdict {
  const m = text.match(/\{[\s\S]*\}/);
  let p: { ok?: unknown; review?: unknown; steps?: unknown; score?: unknown } | null = null;
  try { p = m ? JSON.parse(m[0]) as { ok?: unknown; review?: unknown; steps?: unknown; score?: unknown } : null; } catch { /* dưới */ }
  // Không đọc được thì coi như ĐẠT: thà dừng còn hơn chạy lại theo một câu trả lời hỏng.
  if (!p) return { ok: true, score: null, review: text.trim().slice(0, 600), steps: [] };
  const steps = (Array.isArray(p.steps) ? p.steps : []).filter((x): x is AutoStep => !!x && typeof x === 'object' && typeof (x as AutoStep).tool === 'string');
  const sc = Number(p.score);
  const score = Number.isFinite(sc) && sc >= 1 && sc <= 10 ? Math.round(sc) : null;
  // Điểm ≤ 7 là chưa đạt dù trợ lý ghi "ok": true (hay chấm nương tay).
  return { ok: p.ok !== false && (score === null || score >= 8), score, review: typeof p.review === 'string' ? p.review.slice(0, 600) : '', steps: steps.slice(0, AUTO_MAX_STEPS) };
}

/** Ảnh CẬN CẢNH trước / sau của tối đa 2 vùng thay đổi nhiều nhất (cắt ở độ phân giải gốc). Ảnh
 *  cả khung 1024 px làm mặt người còn vài chục điểm ảnh — trợ lý không thấy mặt méo / mắt hoạt
 *  hình / nhoè nên chấm "đạt" cho kết quả xấu (người dùng phàn nàn 2026-12-22). */
async function closeups(doc: string, before: number, after: number): Promise<{ n: number; files: Awaited<ReturnType<typeof attach>>[] }> {
  let regs: number[][] = [];
  try {
    const r = await apiFetch('/api/image', { method: 'POST', body: JSON.stringify({ action: 'regions', doc, before, after }), timeoutMs: 60_000 });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: number[][] };
    if (j.ok && Array.isArray(j.result)) regs = j.result;
  } catch { /* không có ảnh cận cảnh thì vẫn kiểm bằng ảnh cả khung */ }
  const files: Awaited<ReturnType<typeof attach>>[] = [];
  for (const [i, c] of regs.slice(0, 2).entries()) {
    files.push(await attach(doc, before, `truoc-can-${i + 1}.jpg`, false, c), await attach(doc, after, `sau-can-${i + 1}.jpg`, false, c));
  }
  return { n: regs.slice(0, 2).length, files };
}

/** Tiêu chí CHẤT LƯỢNG dùng chung cho mọi lần kiểm — chấm như khách khó tính, không như kỹ thuật viên. */
const QUALITY_BAR = `Chấm KHẮT KHE như người dùng thật xem ảnh của gia đình mình, không châm chước vì "AI làm vậy là được rồi". Soi các ảnh cận cảnh trước:
- Mặt người: méo, lệch, hai mắt không cân, mắt to / tròn kiểu hoạt hình, da nhựa / bóng như búp bê, mặt KHÁC người thật trong ảnh gốc, nét mặt đổi → CHƯA ĐẠT.
- Độ nét: vùng sửa mờ / nhoè hơn hẳn phần còn lại, hoặc nhiễu / vệt lạ → CHƯA ĐẠT.
- Ghép: viền cắt lộ, quầng sáng / tối quanh người, lệch tông màu hay hướng sáng so với cảnh, không có bóng chân, lơ lửng, sai cỡ phối cảnh, đứng đè lên người / đồ vật khác → CHƯA ĐẠT.
- Giải phẫu: tay / ngón tay / chân thừa, thiếu, dính nhau, khớp gập sai → CHƯA ĐẠT.
- Xoá: còn bóng mờ / viền của vật đã xoá, chỗ lấp lặp hoa văn rõ, mọc thêm người / đồ vật lạ → CHƯA ĐẠT.
Chỉ "ok": true khi người xem bình thường KHÔNG nhận ra ảnh đã bị sửa và yêu cầu được làm đủ.`;

/** Trợ lý kiểm kết quả "Làm giúp"; chưa đạt thì trả kế hoạch đã sửa để chạy lại. */
export async function reviewAutoRun(
  doc: string, before: number, after: number, wish: string, ran: AutoStep[], signal: AbortSignal, refs: { doc: string; v: number }[] = [], notes?: string | null,
): Promise<AutoVerdict> {
  const files = [await attach(doc, before, 'truoc.jpg'), await attach(doc, after, 'sau.jpg'), await attach(doc, after, 'sau-luoi.jpg', true)];
  const close = await closeups(doc, before, after);
  files.push(...close.files);
  for (const [i, r] of refs.entries()) files.push(await attach(r.doc, r.v, refs.length > 1 ? `anh-kem-${i + 1}.jpg` : 'anh-kem.jpg', true));
  return parseAutoVerdict(await ask(autoReviewQuestion(wish, ran, refs.length, notes, close.n), files, signal));
}

/** Trợ lý so ảnh trước / sau một bước sửa và nhận xét. Trả chữ Markdown ngắn. */
export async function reviewEdit(doc: string, before: number, after: number, what: string, signal: AbortSignal): Promise<string> {
  const close = await closeups(doc, before, after);
  const q = `Ảnh đính kèm: "truoc" là trước, "sau" là sau khi tôi chạy bước "${what.replace(/"/g, "'")}" trong tab Ảnh của Dev Box${close.n ? `; "truoc-can-N" / "sau-can-N" = ảnh CẬN CẢNH cùng vùng trước / sau ở độ phân giải gốc quanh chỗ thay đổi` : ''}.
${QUALITY_BAR}
So các ảnh và trả lời thật ngắn bằng tiếng Việt (tối đa 5 dòng, không tiêu đề):
- Dòng đầu: "Đạt (điểm/10)" hoặc "Chưa đạt (điểm/10)" + lý do trong một câu.
- Nếu thấy lỗi (viền ghép lộ, lệch tông / ánh sáng, chi tiết méo, vật thể chưa mất hẳn, chỗ bị nhoè): nói rõ lỗi nằm Ở ĐÂU trong ảnh.
- Một gợi ý cụ thể cho bước tiếp (tô rộng hơn chỗ nào, sửa mô tả ra sao, dùng công cụ nào).`;
  return (await ask(q, [await attach(doc, before, 'truoc.jpg'), await attach(doc, after, 'sau.jpg'), ...close.files], signal)).trim();
}
