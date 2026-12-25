// scripts/check-kafka-codecs.ts — kiểm giải nén LZ4 / Snappy / ZSTD (lib/kafkaCodecs), không cần Kafka.
//
//   npm run check:kafka-codecs
//
// Mẫu nén do thư viện độc lập tạo ra (lz4-napi, snappyjs, zlib của Node), không phải do code ở đây.

import * as zlib from 'zlib';
import { lz4Decompress, registerKafkaCodecs, snappyDecompress } from '../lib/kafkaCodecs';
/* eslint-disable @typescript-eslint/no-var-requires */
const compression = require('kafkajs/src/protocol/message/compression');
const Encoder = require('kafkajs/src/protocol/encoder');
const Decoder = require('kafkajs/src/protocol/decoder');
const { RecordBatch } = require('kafkajs/src/protocol/recordBatch/v0');
const RecordBatchDecoder = require('kafkajs/src/protocol/recordBatch/v0/decoder');
const Record = require('kafkajs/src/protocol/recordBatch/record/v0');
/* eslint-enable @typescript-eslint/no-var-requires */

let failures = 0;
const check = (cond: boolean, m: string): void => {
  if (cond) console.log(`✓ ${m}`);
  else {
    failures += 1;
    console.error(`✗ ${m}`);
  }
};
const throws = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };

const TEXT = Buffer.from(`{"topic":"vertx","v":"${'ab'.repeat(40)}${'","t":"tiếng Việt"}'.repeat(3)}`);
const LZ4 = Buffer.from('BCJNGGBAgkAAAAD/CXsidG9waWMiOiJ2ZXJ0eCIsInYiOiJhYgIAO/8IIiwidCI6InRp4bq/bmcgVmnhu4d0In0XABVg4buHdCJ9AAAAAA==', 'base64');
const SNAPPY = Buffer.from('qwFceyJ0b3BpYyI6InZlcnR4IiwidiI6ImFi/gIANgIAWCIsInQiOiJ0aeG6v25nIFZp4buHdCJ9thcA', 'base64');

/** LZ4 frame hợp lệ với một khối không nén — đủ để dựng batch cho ca đi qua kafkajs. */
function storedLz4(data: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32LE((data.length | 0x80000000) >>> 0);
  return Buffer.concat([Buffer.from([0x04, 0x22, 0x4d, 0x18, 0x60, 0x40, 0x82]), size, data, Buffer.alloc(4)]);
}

async function main(): Promise<void> {
  check(lz4Decompress(LZ4).equals(TEXT), 'LZ4 frame');
  check(lz4Decompress(Buffer.concat([LZ4, LZ4])).equals(Buffer.concat([TEXT, TEXT])), 'hai LZ4 frame nối nhau');
  check(snappyDecompress(SNAPPY).equals(TEXT), 'Snappy một khối (librdkafka)');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(SNAPPY.length);
  const head = Buffer.from([0x82, 0x53, 0x4e, 0x41, 0x50, 0x50, 0x59, 0, 0, 0, 0, 1, 0, 0, 0, 1]);
  check(snappyDecompress(Buffer.concat([head, len, SNAPPY, len, SNAPPY])).equals(Buffer.concat([TEXT, TEXT])), 'Snappy khung xerial (client Java)');
  check(throws(() => lz4Decompress(LZ4.subarray(0, 40))), 'LZ4 bị cụt → lỗi');
  check(throws(() => snappyDecompress(SNAPPY.subarray(0, 30))), 'Snappy bị cụt → lỗi');

  registerKafkaCodecs(compression);
  const { Types } = compression;
  const zstd = (zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync;
  if (zstd) check((await compression.lookupCodec(Types.ZSTD).decompress(zstd(TEXT))).equals(TEXT), 'ZSTD');
  else console.log('- bỏ qua ZSTD: Node này chưa có zstd');

  // Trọn đường của kafkajs: dựng RecordBatch nén LZ4 rồi giải bằng decoder thật.
  const registered = compression.Codecs[Types.LZ4];
  compression.Codecs[Types.LZ4] = () => ({ compress: async (e: { buffer: Buffer }) => storedLz4(e.buffer) });
  const batch = await RecordBatch({ compression: Types.LZ4, records: [Record({ key: 'k', value: TEXT, timestamp: Date.now() })] });
  compression.Codecs[Types.LZ4] = registered;
  const decoded = await RecordBatchDecoder(new Decoder(new Encoder().writeEncoder(batch).buffer));
  check(decoded.records.length === 1 && decoded.records[0].value.equals(TEXT), 'kafkajs đọc được RecordBatch nén LZ4');

  if (failures) { console.error(`\n${failures} lỗi`); process.exit(1); }
  console.log('\nOK');
}

main().catch((e) => { console.error(e); process.exit(1); });
