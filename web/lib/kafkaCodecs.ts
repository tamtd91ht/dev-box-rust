// Giải nén LZ4 / Snappy / ZSTD cho kafkajs — mặc định nó chỉ có GZIP, gặp topic nén
// kiểu khác là ném "LZ4 compression not implemented" và không đọc được message nào.
//
// Chỉ GIẢI nén: app gửi message luôn ở dạng không nén. LZ4 và Snappy viết thuần JS
// (không native addon, khỏi lo ABI khi đóng gói); ZSTD dùng zlib của Node (≥ 22.15).
// Dữ liệu đến từ broker nên mọi độ dài / offset đều được kiểm trước khi chép.

import * as zlib from 'zlib';

/** Trần cho MỘT batch sau giải nén — chặn dữ liệu hỏng / bom nén làm hết RAM. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

const LZ4_MAGIC = 0x184d2204;
/** Kích thước khối tối đa theo mã 4..7 trong byte BD. */
const LZ4_BLOCK_MAX: Record<number, number> = { 4: 65_536, 5: 262_144, 6: 1_048_576, 7: 4_194_304 };

/** Bộ đệm ra tự nở. Match được phép trỏ ngược về dữ liệu đã giải trước đó. */
class Output {
  buf: Buffer;
  len = 0;

  constructor(size: number) {
    this.buf = Buffer.allocUnsafe(Math.min(Math.max(size, 1024), MAX_OUTPUT_BYTES));
  }

  private reserve(n: number): void {
    const need = this.len + n;
    if (need > MAX_OUTPUT_BYTES) throw new Error('batch giải nén quá lớn');
    if (need <= this.buf.length) return;
    const next = Buffer.allocUnsafe(Math.min(Math.max(need, this.buf.length * 2), MAX_OUTPUT_BYTES));
    this.buf.copy(next, 0, 0, this.len);
    this.buf = next;
  }

  literal(src: Buffer, from: number, n: number, end: number): void {
    if (from + n > end) throw new Error('dữ liệu nén bị cụt');
    this.reserve(n);
    src.copy(this.buf, this.len, from, from + n);
    this.len += n;
  }

  match(offset: number, n: number, base: number): void {
    if (offset === 0 || offset > this.len - base) throw new Error('dữ liệu nén hỏng (offset ngoài vùng)');
    this.reserve(n);
    const { buf } = this;
    let to = this.len;
    let from = to - offset;
    this.len += n;
    if (offset >= n && n > 32) {
      buf.copyWithin(to, from, from + n);
      return;
    }
    // Vùng nguồn và đích chồng nhau là cách LZ biểu diễn chuỗi lặp — phải chép từng byte.
    while (to < this.len) buf[to++] = buf[from++];
  }

  done(): Buffer {
    return this.buf.subarray(0, this.len);
  }
}

function lz4Block(src: Buffer, start: number, end: number, out: Output, base: number): void {
  let i = start;
  const extended = (n: number): number => {
    let total = n;
    let b: number;
    do {
      if (i >= end) throw new Error('dữ liệu LZ4 bị cụt');
      b = src[i++];
      total += b;
    } while (b === 255);
    return total;
  };
  while (i < end) {
    const token = src[i++];
    let lit = token >> 4;
    if (lit === 15) lit = extended(lit);
    if (lit > 0) {
      out.literal(src, i, lit, end);
      i += lit;
    }
    if (i >= end) return; // chuỗi cuối chỉ có literal
    if (i + 2 > end) throw new Error('dữ liệu LZ4 bị cụt');
    const offset = src[i] | (src[i + 1] << 8);
    i += 2;
    let len = token & 15;
    if (len === 15) len = extended(len);
    out.match(offset, len + 4, base);
  }
}

/** LZ4 frame. Bỏ qua checksum: client Kafka cũ ghi header checksum sai, và batch đã có CRC riêng. */
export function lz4Decompress(src: Buffer): Buffer {
  const out = new Output(src.length * 4);
  let i = 0;
  const need = (n: number): void => { if (i + n > src.length) throw new Error('dữ liệu LZ4 bị cụt'); };
  do {
    need(7);
    if (src.readUInt32LE(i) !== LZ4_MAGIC) throw new Error('không phải LZ4 frame');
    const flg = src[i + 4];
    const blockMax = LZ4_BLOCK_MAX[(src[i + 5] >> 4) & 7];
    if (flg >> 6 !== 1 || !blockMax) throw new Error('header LZ4 không hợp lệ');
    if (flg & 0x01) throw new Error('LZ4 dùng dictionary — chưa hỗ trợ');
    const blockChecksum = (flg & 0x10) !== 0;
    const contentChecksum = (flg & 0x04) !== 0;
    i += 6 + (flg & 0x08 ? 8 : 0) + 1;
    const base = out.len;
    for (;;) {
      need(4);
      const word = src.readUInt32LE(i);
      i += 4;
      if (word === 0) break;
      const size = word & 0x7fffffff;
      if (size > blockMax) throw new Error('khối LZ4 lớn quá mức khai báo');
      need(size);
      if (word >>> 31) out.literal(src, i, size, i + size);
      else lz4Block(src, i, i + size, out, base);
      i += size + (blockChecksum ? 4 : 0);
    }
    if (contentChecksum) i += 4;
  } while (i < src.length);
  return out.done();
}

function snappyBlock(src: Buffer, start: number, end: number, out: Output): void {
  let i = start;
  let expected = 0;
  for (let shift = 0; ; shift += 7) {
    if (i >= end || shift > 28) throw new Error('header Snappy không hợp lệ');
    const b = src[i++];
    expected += (b & 0x7f) * 2 ** shift;
    if (b < 128) break;
  }
  const base = out.len;
  const need = (n: number): void => { if (i + n > end) throw new Error('dữ liệu Snappy bị cụt'); };
  while (i < end) {
    const tag = src[i++];
    const kind = tag & 3;
    if (kind === 0) {
      let n = tag >> 2;
      if (n >= 60) {
        const bytes = n - 59;
        need(bytes);
        n = src.readUIntLE(i, bytes);
        i += bytes;
      }
      out.literal(src, i, n + 1, end);
      i += n + 1;
    } else if (kind === 1) {
      need(1);
      out.match(((tag >> 5) << 8) | src[i], ((tag >> 2) & 7) + 4, base);
      i += 1;
    } else {
      const bytes = kind === 2 ? 2 : 4;
      need(bytes);
      const offset = src.readUIntLE(i, bytes);
      i += bytes;
      out.match(offset, (tag >> 2) + 1, base);
    }
  }
  if (out.len - base !== expected) throw new Error('dữ liệu Snappy sai độ dài');
}

/** Client Java bọc Snappy trong khung "xerial" (nhiều khối); librdkafka gửi thẳng một khối. */
const XERIAL_MAGIC = Buffer.from([0x82, 0x53, 0x4e, 0x41, 0x50, 0x50, 0x59, 0x00]);

export function snappyDecompress(src: Buffer): Buffer {
  const out = new Output(src.length * 4);
  if (src.length < 16 || !src.subarray(0, 8).equals(XERIAL_MAGIC)) {
    snappyBlock(src, 0, src.length, out);
    return out.done();
  }
  let i = 16; // magic + version + compat
  while (i < src.length) {
    if (i + 4 > src.length) throw new Error('dữ liệu Snappy bị cụt');
    const size = src.readUInt32BE(i);
    i += 4;
    if (i + size > src.length) throw new Error('dữ liệu Snappy bị cụt');
    snappyBlock(src, i, i + size, out);
    i += size;
  }
  return out.done();
}

type ZstdDecompress = (
  buf: Buffer, opts: { maxOutputLength: number }, cb: (err: Error | null, out: Buffer) => void,
) => void;

export function zstdDecompress(src: Buffer): Promise<Buffer> {
  // @types/node của repo có thể chưa khai báo hàm này.
  const fn = (zlib as unknown as { zstdDecompress?: ZstdDecompress }).zstdDecompress;
  if (!fn) return Promise.reject(new Error('Topic nén ZSTD — cần Node 22.15 trở lên để đọc'));
  return new Promise((resolve, reject) => {
    fn(src, { maxOutputLength: MAX_OUTPUT_BYTES }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

const codec = (decompress: (b: Buffer) => Buffer | Promise<Buffer>) => () => ({
  compress: async () => { throw new Error('App không gửi message nén'); },
  decompress: async (b: Buffer) => decompress(b),
});

/** Gắn codec vào kafkajs. `compression` = module kafkajs/src/protocol/message/compression. */
export function registerKafkaCodecs(compression: {
  Types: { Snappy: number; LZ4: number; ZSTD: number };
  Codecs: Record<number, unknown>;
}): void {
  const { Types, Codecs } = compression;
  Codecs[Types.LZ4] = codec(lz4Decompress);
  Codecs[Types.Snappy] = codec(snappyDecompress);
  Codecs[Types.ZSTD] = codec(zstdDecompress);
}
