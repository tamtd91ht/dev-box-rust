// scripts/check-kafka-scan.ts — kiểm lượt đọc message (lib/kafkaClient: scanRanges) với cluster giả, không cần Kafka.
//
//   npm run check:kafka-scan
//
// Luật cần giữ: partition đổi leader → làm mới metadata rồi đọc tiếp, không mất/không trùng message; mỗi kiểu dừng
// sớm phải nói đúng lý do; không đọc được gì thì ném lỗi thật; đọc hết thì không báo thiếu.

import { scanRanges, type ConsumeOpts } from '../lib/kafkaClient';

let failures = 0;
const check = (cond: boolean, m: string): void => {
  if (cond) console.log(`✓ ${m}`);
  else {
    failures += 1;
    console.error(`✗ ${m}`);
  }
};

interface FakeOpts {
  /** Leader trong metadata đang cache / leader thật. */
  cached: number[];
  real: number[];
  high: number;
  batch?: number;
  /** Số lần fetch thành công trước khi leader thật đổi sang `movedTo`. */
  moveAfter?: number;
  movedTo?: number[];
  delayMs?: number;
}

function fakeCluster(o: FakeOpts) {
  let cached = o.cached;
  let real = o.real;
  let fetches = 0;
  const stats = { refreshes: 0 };
  const cluster = {
    addTargetTopic: async () => {},
    refreshMetadataIfNecessary: async () => {},
    refreshMetadata: async () => { stats.refreshes += 1; cached = real; },
    findTopicPartitionMetadata: () => cached.map((leader, partitionId) => ({ partitionId, leader })),
    findBroker: async ({ nodeId }: { nodeId: number }) => ({
      fetch: async (req: { topics: Array<{ topic: string; partitions: Array<{ partition: number; fetchOffset: string }> }> }) => {
        if (o.delayMs) await new Promise((r) => { setTimeout(r, o.delayMs); });
        if (o.movedTo && fetches >= (o.moveAfter ?? 0)) real = o.movedTo;
        const t = req.topics[0];
        // Như kafkajs thật: một partition lỗi là cả lượt fetch ném.
        if (t.partitions.some((p) => real[p.partition] !== nodeId)) throw new Error('This server is not the leader for that topic-partition');
        fetches += 1;
        return {
          responses: [{
            topicName: t.topic,
            partitions: t.partitions.map((p) => {
              const from = Number(p.fetchOffset);
              const n = Math.max(0, Math.min(o.batch ?? 5, o.high - from));
              return {
                partition: p.partition, errorCode: 0, highWatermark: String(o.high), lastStableOffset: String(o.high),
                messages: Array.from({ length: n }, (_, i) => ({ offset: String(from + i), timestamp: '1', key: null, value: Buffer.from('v') })),
              };
            }),
          }],
        };
      },
    }),
  };
  return { cluster, stats };
}

const opts = (x: Partial<ConsumeOpts> = {}): ConsumeOpts => ({ filter: null, maxMatches: 1000, maxScan: 1000, timeoutMs: 5000, ...x });
const range = (partition: number, end = 20) => ({ partition, start: 0, end });
const unique = (ms: Array<{ partition: number; offset: string }>) => new Set(ms.map((m) => `${m.partition}@${m.offset}`)).size;

async function main(): Promise<void> {
  {
    const { cluster, stats } = fakeCluster({ cached: [1, 2], real: [1, 2], high: 20 });
    const r = await scanRanges(cluster, 't', [range(0), range(1)], opts());
    check(r.messages.length === 40 && !r.truncated && stats.refreshes === 0, 'bình thường: đọc đủ, không báo thiếu');
  }
  {
    const { cluster, stats } = fakeCluster({ cached: [1, 2], real: [1, 1], high: 20 });
    const r = await scanRanges(cluster, 't', [range(0), range(1)], opts());
    check(r.messages.length === 40 && !r.truncated && stats.refreshes === 1, 'metadata cũ: làm mới rồi đọc đủ');
  }
  for (const chunk of [undefined, 7]) {
    const { cluster } = fakeCluster({ cached: [1], real: [1], high: 20, moveAfter: 2, movedTo: [2] });
    const r = await scanRanges(cluster, 't', [range(0)], opts({ chunk }));
    check(r.messages.length === 20 && unique(r.messages) === 20 && !r.truncated, `đổi leader giữa chừng (chunk=${chunk ?? 'không'}): không mất, không trùng`);
  }
  {
    const { cluster } = fakeCluster({ cached: [1, -1], real: [1, -1], high: 20 });
    const r = await scanRanges(cluster, 't', [range(0), range(1)], opts());
    check(r.messages.length === 20 && r.truncatedReason === 'error' && r.missingPartitions?.join() === '1' && !!r.readError, 'một partition mất leader: trả phần còn lại + lý do');
  }
  {
    const { cluster } = fakeCluster({ cached: [-1], real: [-1], high: 20 });
    const e = await scanRanges(cluster, 't', [range(0)], opts()).then(() => null, (x: Error) => x);
    check(!!e && e.message.includes('leader'), 'không đọc được gì: ném lỗi thật');
  }
  {
    const { cluster } = fakeCluster({ cached: [1], real: [1], high: 20 });
    check((await scanRanges(cluster, 't', [range(0)], opts({ maxMatches: 8 }))).truncatedReason === 'matches', 'đủ kết quả → matches');
    check((await scanRanges(cluster, 't', [range(0)], opts({ maxScan: 8 }))).truncatedReason === 'scanned', 'đủ số quét → scanned');
    check(!(await scanRanges(cluster, 't', [range(0)], opts({ maxMatches: 20 }))).truncated, 'kết quả vừa khít giới hạn mà đã đọc hết → không báo thiếu');
  }
  {
    const { cluster } = fakeCluster({ cached: [1], real: [1], high: 1000, delayMs: 20 });
    check((await scanRanges(cluster, 't', [range(0, 1000)], opts({ timeoutMs: 50 }))).truncatedReason === 'timeout', 'hết giờ → timeout');
  }
  if (failures) { console.error(`\n${failures} lỗi`); process.exit(1); }
  console.log('\nOK');
  process.exit(0);
}

void main();
