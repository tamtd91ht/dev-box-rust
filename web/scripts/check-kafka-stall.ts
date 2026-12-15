// scripts/check-kafka-stall.ts — kiểm "group đứng im" của lượt quét lag (lib/kafkaClient: trackPartition +
// resolveStall + retentionLostOf) — nguồn của watch stalledGroups / maxStalledSec / retentionLostGroups và Monitor.
//
//   npm run check:kafka-stall
//
// Luật cần giữ (port từ vhs-infrastructure-monitor): chỉ báo đứng im khi ĐÃ ĐỌC được message thật đang chờ;
// lag ảo (chỉ control record) / không đọc được / hết ngân sách Fetch → không báo; kết quả đọc gắn với offset nên
// vòng sau dùng lại, lag ảo chỉ đọc lại khi high-watermark đổi; báo riêng tuổi message và offset không nhích bao lâu;
// offset commit dưới log-start = mất message do retention.

import { dumpStalls, loadStalls, resolveStall, retentionLostOf, trackPartition, type PendingProbe, type StallCandidate, type StallState } from '../lib/kafkaClient';

type PartitionStall = Parameters<typeof trackPartition>[0] & object;

let failures = 0;
const check = (cond: boolean, m: string): void => {
  if (cond) console.log(`✓ ${m}`);
  else {
    failures += 1;
    console.error(`✗ ${m}`);
  }
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const STALL_MIN = 2 * MIN;
const t0 = Date.UTC(2026, 10, 17, 0);

/** Một partition qua nhiều vòng: offset 100, high 101 (lag 1). Trả ứng viên của vòng cuối. */
function sweeps(times: number[], high = 101, start?: PartitionStall): { state: PartitionStall; cand: StallCandidate | null } {
  let state = start;
  let cand: StallCandidate | null = null;
  for (const at of times) {
    const { next, waited } = trackPartition(state, 100, high, at);
    state = next;
    cand = waited !== null && (waited >= STALL_MIN || next.seen) ? { topic: 't', partition: 0, offset: 100, lag: high - 100, high, coarseWaitMs: waited, state: next } : null;
  }
  return { state: state!, cand };
}

const reader = (r: PendingProbe) => {
  const calls: number[] = [];
  return { calls, read: async (_t: string, _p: number, offset: number) => (calls.push(offset), r) };
};

async function main(): Promise<void> {
  // ── Lag ảo trên topic ít traffic: offset đứng yên 16 giờ nhưng chỉ còn control record ──
  {
    const { state, cand } = sweeps([t0, t0 + 16 * HOUR]);
    check(cand !== null && cand.coarseWaitMs === 16 * HOUR, 'cửa lọc: offset đứng yên 16 giờ, lag 1 → ứng viên');
    const r = reader({ kind: 'none' });
    const s = await resolveStall(r.read, [cand!], t0 + 16 * HOUR, { left: 40 }, STALL_MIN);
    check(s === null, 'lag ảo (chỉ control record) → KHÔNG báo đứng im');
    check(state.seen?.kind === 'none', 'nhớ: partition này là lag ảo ở high-watermark 101');
    const again = sweeps([t0 + 16 * HOUR + 5 * MIN], 101, state);
    check(again.cand === null, 'vòng sau, high-watermark không đổi → không đọc lại, không phải ứng viên');
    const moved = sweeps([t0 + 17 * HOUR], 102, state);
    check(moved.cand !== null && !moved.cand.state.seen, 'có message mới (high 101 → 102) mà offset vẫn đứng → đọc lại');
  }

  // ── Hết ngân sách / không đọc được: luật cũ báo luôn "đứng 16 giờ" theo cửa lọc ──
  {
    const { cand } = sweeps([t0, t0 + 16 * HOUR]);
    const r = reader({ kind: 'record', timestamp: t0 });
    const s = await resolveStall(r.read, [cand!], t0 + 16 * HOUR, { left: 0 }, STALL_MIN);
    check(s === null && r.calls.length === 0, 'hết ngân sách Fetch → chưa xác minh → vòng này KHÔNG báo (không lấy số của cửa lọc)');
    const u = reader({ kind: 'unknown' });
    check((await resolveStall(u.read, [cand!], t0 + 16 * HOUR, { left: 40 }, STALL_MIN)) === null, 'không đọc được message → KHÔNG báo');
    check(!cand!.state.seen, 'không đọc được → không nhớ gì, vòng sau thử lại');
  }

  // ── Đứng im thật ──
  {
    const { cand } = sweeps([t0, t0 + 10 * MIN]);
    const r = reader({ kind: 'record', timestamp: t0 - 16 * HOUR });
    const s = await resolveStall(r.read, [cand!], t0 + 10 * MIN, { left: 40 }, STALL_MIN);
    check(s?.sec === Math.round((16 * HOUR + 10 * MIN) / 1000) && s.at === 't:0' && s.since === t0 - 16 * HOUR, `message thật chờ từ 16 giờ trước → ${s?.sec}s (tuổi thật), kèm lúc message được ghi`);
    const next = sweeps([t0 + 15 * MIN], 101, cand!.state);
    const r2 = reader({ kind: 'record', timestamp: 0 });
    const s2 = await resolveStall(r2.read, [next.cand!], t0 + 15 * MIN, { left: 0 }, STALL_MIN);
    check(r2.calls.length === 0 && s2?.sec === Math.round((16 * HOUR + 15 * MIN) / 1000), 'vòng sau dùng lại timestamp đã đọc — không tốn Fetch, vẫn báo khi hết ngân sách');
    const nudged = trackPartition(next.state, 101, 102, t0 + 20 * MIN);
    check(!nudged.next.seen && nudged.waited === null, 'offset nhích → quên kết quả đọc, tính lại từ đầu');
  }
  {
    const { cand } = sweeps([t0, t0 + 30 * MIN]);
    const s = await resolveStall(reader({ kind: 'record', timestamp: null }).read, [cand!], t0 + 30 * MIN, { left: 40 }, STALL_MIN);
    check(s?.sec === 30 * 60 && s.since === undefined, 'message thật nhưng không có timestamp → dùng thời gian offset đứng yên (cận dưới)');
  }
  {
    const { cand } = sweeps([t0, t0 + 10 * MIN]);
    const s = await resolveStall(reader({ kind: 'record', timestamp: t0 + 9 * MIN }).read, [cand!], t0 + 10 * MIN, { left: 40 }, STALL_MIN);
    check(s === null, 'message đầu mới 1 phút (consumer chỉ chậm) → không đứng im');
  }
  {
    const { cand } = sweeps([t0, t0 + 10 * MIN]);
    const s = await resolveStall(reader({ kind: 'record', timestamp: t0 + 10 * MIN + 3 * 365 * 24 * HOUR }).read, [cand!], t0 + 10 * MIN, { left: 40 }, STALL_MIN);
    check(s === null, 'đồng hồ producer lệch (timestamp ở tương lai) → không kết luận');
  }

  // ── Ngân sách: partition đã đọc không tốn lượt ──
  {
    const old = sweeps([t0, t0 + HOUR]).cand!;
    old.state.seen = { kind: 'none', high: 101 };
    const fresh = { ...sweeps([t0, t0 + HOUR]).cand!, partition: 1 };
    const r = reader({ kind: 'record', timestamp: t0 });
    const budget = { left: 1 };
    const s = await resolveStall(r.read, [old, fresh], t0 + HOUR, budget, STALL_MIN);
    check(r.calls.length === 1 && budget.left === 0 && s?.at === 't:1', 'partition lag ảo đã biết không ăn ngân sách; lượt Fetch dành cho partition mới');
  }

  // ── Hai con số khác nghĩa: tuổi message (gồm tồn đọng) ≠ offset không nhích bao lâu ──
  {
    const { cand } = sweeps([t0, t0 + 10 * MIN]);
    const s = await resolveStall(reader({ kind: 'record', timestamp: t0 + 10 * MIN - 5 * HOUR }).read, [cand!], t0 + 10 * MIN, { left: 40 }, STALL_MIN);
    check(s?.sec === 5 * 3600 && s.idleSec === 10 * 60, `tồn đọng cũ: tuổi message ${s?.sec}s, offset không nhích ${s?.idleSec}s — báo cả hai`);
    const later = sweeps([t0 + 70 * MIN], 101, cand!.state);
    const r2 = reader({ kind: 'record', timestamp: 0 });
    const s2 = await resolveStall(r2.read, [later.cand!], t0 + 70 * MIN, { left: 40 }, STALL_MIN);
    check(r2.calls.length === 0 && s2?.sec === 6 * 3600 && s2.idleSec === 70 * 60, 'vòng sau offset vẫn đứng → tuổi 6 giờ, offset không nhích 70 phút');
  }

  // ── Đóng / mở lại app: mốc đứng yên phải sống qua restart (trước đây vòng đầu không thấy đứng im → "hồi phục" giả) ──
  {
    const before = sweeps([t0, t0 + 2 * HOUR]);
    await resolveStall(reader({ kind: 'record', timestamp: t0 - 30 * HOUR }).read, [before.cand!], t0 + 2 * HOUR, { left: 40 }, STALL_MIN);
    const live: StallState = new Map([
      ['g-dung', new Map([['t:0', before.state]])],
      ['g-moi', new Map([['t:1', { offset: 5, waitingSince: t0 + 2 * HOUR - MIN }]])],
      ['g-chay', new Map([['t:2', { offset: 9, waitingSince: null }]])],
    ]);
    const saved = JSON.parse(JSON.stringify(dumpStalls(live, t0 + 2 * HOUR, STALL_MIN))) as unknown;
    check(JSON.stringify(Object.keys(saved as object)) === '["g-dung"]', 'chỉ lưu mốc đã qua cửa lọc (bỏ partition không lag / mới đứng)');
    check(sweeps([t0 + 2 * HOUR + 5 * MIN]).cand === null, 'không có mốc đã lưu: vòng đầu sau restart không thấy đứng im (nguồn của "hồi phục" giả)');
    const restored = loadStalls(saved, t0 + 2 * HOUR + 5 * MIN).get('g-dung')!.get('t:0')!;
    const after = sweeps([t0 + 2 * HOUR + 5 * MIN], 101, restored);
    const r = reader({ kind: 'unknown' });
    const s = await resolveStall(r.read, [after.cand!], t0 + 2 * HOUR + 5 * MIN, { left: 40 }, STALL_MIN);
    check(s?.sec === Math.round((32 * HOUR + 5 * MIN) / 1000) && s.idleSec === Math.round((2 * HOUR + 5 * MIN) / 1000) && r.calls.length === 0, 'có mốc đã lưu: vòng đầu sau restart vẫn báo đứng im (tuổi 32h05, offset đứng 2h05), không đọc lại message');
    const moved = trackPartition(restored, 150, 200, t0 + 3 * HOUR);
    check(moved.waited === null && moved.next.waitingSince === t0 + 3 * HOUR && !moved.next.seen, 'offset nhích trong lúc tắt → bỏ mốc cũ, tính lại');
    const bad = loadStalls({ a: 'x', b: { 't:0': [1, 'x'], 't:1': [1, t0 + 99 * HOUR], 't:2': [7, t0, { kind: 'lạ' }] }, c: [1] }, t0 + HOUR);
    check(bad.size === 1 && bad.get('b')!.size === 1 && bad.get('b')!.get('t:2')!.offset === 7 && !bad.get('b')!.get('t:2')!.seen && loadStalls(null).size === 0, 'bản lưu hỏng: bỏ dòng sai, giữ dòng đúng');
  }

  // ── Mất message do retention ──
  check(retentionLostOf(100, 250) === 150, 'offset commit 100, log-start 250 → mất 150 message');
  check(retentionLostOf(300, 250) === 0, 'offset commit trên log-start → không mất');
  check(retentionLostOf(100, undefined) === 0, 'không đọc được log-start → không kết luận mất');

  if (failures) {
    console.error(`\n${failures} kiểm tra thất bại`);
    process.exit(1);
  }
  console.log('\nTất cả kiểm tra đều đạt');
}

void main();
