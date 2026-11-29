import fs from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { setImmediate as yieldToEditor } from 'node:timers/promises';
import { crc32, createDeflate } from 'node:zlib';

export class BitmapFormatError extends Error {}

export function bitmapDimensions(bytes: Buffer) {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) throw new Error('The image is not a readable BMP.');
  const header = bytes.readUInt32LE(14);
  if (header !== 12 && (header < 40 || bytes.length < 54)) throw new Error('This BMP header is unsupported.');
  const width = header === 12 ? bytes.readUInt16LE(18) : bytes.readInt32LE(18);
  const height = header === 12 ? bytes.readUInt16LE(20) : Math.abs(bytes.readInt32LE(22));
  if (width <= 0 || height <= 0 || width * height > 20_000_000) throw new Error('BMP images must contain at most 20 million pixels.');
  return { width, height };
}

function pixelLayout(bytes: Buffer) {
  const { width, height } = bitmapDimensions(bytes);
  const header = bytes.readUInt32LE(14), core = header === 12;
  if (!core && header !== 40) throw new BitmapFormatError('Windows BMP preparation supports the 12-byte core and 40-byte information headers.');
  const bits = bytes.readUInt16LE(core ? 24 : 28);
  if (bytes.readUInt16LE(core ? 22 : 26) !== 1 || ![1, 4, 8, 24].includes(bits) || (!core && bytes.readUInt32LE(30) !== 0))
    throw new BitmapFormatError('Windows BMP preparation supports uncompressed 1-, 4-, 8- and 24-bit images.');
  const colorsUsed = core ? 0 : bytes.readUInt32LE(46);
  const colors = colorsUsed || (bits === 24 ? 0 : 2 ** bits);
  const paletteStart = 14 + header, entrySize = core ? 3 : 4;
  const offset = bytes.readUInt32LE(10), stride = Math.ceil(width * bits / 32) * 4;
  const end = offset + stride * height, fileSize = bytes.readUInt32LE(2);
  if ((bits !== 24 && colors > 2 ** bits) || offset < paletteStart + colors * entrySize || end > bytes.length ||
      (fileSize !== 0 && (fileSize < end || fileSize > bytes.length))) throw new BitmapFormatError('The BMP palette or pixel array is incomplete.');
  return { width, height, bits, offset, stride, colors, paletteStart, entrySize, topDown: !core && bytes.readInt32LE(22) < 0,
    xDensity: core ? 0 : bytes.readInt32LE(38), yDensity: core ? 0 : bytes.readInt32LE(42) };
}

async function* scanlines(bytes: Buffer, image: ReturnType<typeof pixelLayout>, signal: AbortSignal) {
  const { bits, width, height, offset, stride, topDown, colors, paletteStart, entrySize } = image;
  let batch = Buffer.allocUnsafe(65536), cursor = 0;
  for (let y = 0; y < height; y++) {
    const row = offset + (topDown ? y : height - 1 - y) * stride;
    batch[cursor++] = 0; // PNG scanline filter: none.
    for (let x = 0; x < width; x++) {
      let pixel = row + 3 * x;
      if (bits !== 24) {
        const bit = x * bits, index = (bytes[row + Math.floor(bit / 8)] >> (8 - bits - bit % 8)) & (2 ** bits - 1);
        if (index >= colors) throw new BitmapFormatError('The BMP uses a missing palette entry.');
        pixel = paletteStart + index * entrySize;
      }
      batch[cursor++] = bytes[pixel + 2]; batch[cursor++] = bytes[pixel + 1]; batch[cursor++] = bytes[pixel];
      // Leave room for a new row filter plus its first pixel. Yield between
      // batches even for a single unusually wide row so Stop stays responsive.
      if (cursor > batch.length - 4) {
        yield batch.subarray(0, cursor);
        await yieldToEditor(); signal.throwIfAborted();
        batch = Buffer.allocUnsafe(65536); cursor = 0;
      }
    }
  }
  if (cursor) yield batch.subarray(0, cursor);
}

/** Decode ordinary legacy figures in the isolated snapshot, using Node's bundled zlib. */
export async function writeBitmapPng(bytes: Buffer, output: string, limit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const image = pixelLayout(bytes), file = await fs.open(output, 'wx', 0o600);
  const write = async (data: Buffer) => {
    limit -= data.length;
    if (limit < 0) throw new BitmapFormatError('Prepared graphics exceed the build size limit.');
    await file.writeFile(data);
  };
  const chunk = async (kind: string, data: Buffer) => {
    const header = Buffer.alloc(8), checksum = Buffer.alloc(4);
    header.writeUInt32BE(data.length); header.write(kind, 4, 'ascii');
    checksum.writeUInt32BE(crc32(data, crc32(header.subarray(4))));
    await write(Buffer.concat([header, data, checksum]));
  };
  let complete = false;
  try {
    await write(Buffer.from('89504e470d0a1a0a', 'hex'));
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(image.width); ihdr.writeUInt32BE(image.height, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB.
    await chunk('IHDR', ihdr);
    if (image.xDensity > 0 && image.yDensity > 0) {
      const density = Buffer.alloc(9);
      density.writeUInt32BE(image.xDensity); density.writeUInt32BE(image.yDensity, 4); density[8] = 1;
      await chunk('pHYs', density);
    }
    await pipeline(scanlines(bytes, image, signal), createDeflate(), async compressed => {
      for await (const data of compressed) await chunk('IDAT', data);
    }, { signal });
    await chunk('IEND', Buffer.alloc(0));
    complete = true;
  } finally {
    await file.close();
    if (!complete) await fs.rm(output, { force: true });
  }
}
