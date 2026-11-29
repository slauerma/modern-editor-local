import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { writeBitmapPng } from '../src/main/bitmap-to-png.ts';
import { sampleBitmap } from './fixtures/sample-bitmap.ts';

async function folder(t: TestContext) {
  await fs.mkdir('.test-runs', { recursive: true });
  const dir = await fs.mkdtemp(path.resolve('.test-runs/bitmap-png-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function parsePng(bytes: Buffer) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const data: Buffer[] = [], density: number[] = [];
  let i = 8, width = 0, height = 0, ended = false;
  while (i < bytes.length) {
    const size = bytes.readUInt32BE(i), end = i + 8 + size;
    const type = bytes.toString('ascii', i + 4, i + 8), chunk = bytes.subarray(i + 8, end);
    assert.equal(bytes.readUInt32BE(end), crc32(bytes.subarray(i + 4, end)));
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0); height = chunk.readUInt32BE(4);
      assert.deepEqual([...chunk.subarray(8)], [8,2,0,0,0]);
    } else if (type === 'pHYs') density.push(chunk.readUInt32BE(0), chunk.readUInt32BE(4), chunk[8]);
    else if (type === 'IDAT') data.push(chunk);
    else { assert.equal(type, 'IEND'); assert.equal(end + 4, bytes.length); ended = true; }
    i = end + 4;
  }
  assert(ended);
  const rgb = inflateSync(Buffer.concat(data));
  assert.equal(rgb.length, (width * 3 + 1) * height);
  for (let y = 0; y < height; y++) assert.equal(rgb[(width * 3 + 1) * y], 0);
  const pixel = (x: number, y: number) => {
    const start = (width * 3 + 1) * y + 1 + x * 3;
    return [...rgb.subarray(start, start + 3)];
  };
  return { width, height, density, pixel };
}

test('Windows bitmap encoder retains exact RGB orientation, DPI and exclusive output ownership', async t => {
  const dir = await folder(t), out = path.join(dir, 'figure.png'), original = sampleBitmap();
  original.writeInt32LE(3780, 38); original.writeInt32LE(7559, 42);
  const convert = () => writeBitmapPng(original, out, 10000, new AbortController().signal);
  await convert();
  const before = await fs.readFile(out), image = parsePng(before);
  assert.deepEqual([image.width, image.height], [8,4]); assert.deepEqual(image.density, [3780,7559,1]);
  assert.deepEqual(image.pixel(0,0), [40,80,210]); assert.deepEqual(image.pixel(7,3), [230,160,70]);
  await assert.rejects(convert, { code: 'EEXIST' }); assert.deepEqual(await fs.readFile(out), before);
});

function paletteBitmap(bits: number, core = false) {
  const header = core ? 12 : 40, colors = 2, palette = 14 + header, stride = 4, width = 3, height = 2;
  const pixels = palette + colors * (core ? 3 : 4), bytes = Buffer.alloc(pixels + height * stride);
  bytes.write('BM'); bytes.writeUInt32LE(bytes.length, 2); bytes.writeUInt32LE(pixels, 10); bytes.writeUInt32LE(header, 14);
  if (core) { bytes.writeUInt16LE(width, 18); bytes.writeUInt16LE(height, 20); bytes.writeUInt16LE(1,22); bytes.writeUInt16LE(bits,24); }
  else { bytes.writeInt32LE(width,18); bytes.writeInt32LE(-height,22); bytes.writeUInt16LE(1,26); bytes.writeUInt16LE(bits,28); bytes.writeUInt32LE(colors,46); }
  bytes[palette + 2] = 255; bytes[palette + (core ? 3 : 4)] = 255; // Red and blue.
  const top = bits === 1 ? [0x40] : bits === 4 ? [0x01,0x00] : [0,1,0];
  const bottom = bits === 1 ? [0xa0] : bits === 4 ? [0x10,0x10] : [1,0,1];
  bytes.set(core ? bottom : top, pixels); bytes.set(core ? top : bottom, pixels + stride);
  return bytes;
}
test('indexed core and top-down information BMPs preserve packed samples, row padding and palette colors', async t => {
  const dir = await folder(t);
  for (const bits of [1,4,8]) {
    const out = path.join(dir, bits + '.png');
    await writeBitmapPng(paletteBitmap(bits, bits === 1), out, 10000, new AbortController().signal);
    const image = parsePng(await fs.readFile(out));
    assert.deepEqual(image.density, []);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++)
      assert.deepEqual(image.pixel(x, y), (x + y) % 2 ? [0,0,255] : [255,0,0]);
  }
});
test('wide 24-bit rows span encoder batches without losing pixels or admitting BMP padding', async t => {
  const out = path.join(await folder(t), 'wide.png'), width = 24001, stride = Math.ceil(width * 3 / 4) * 4;
  const bytes = Buffer.alloc(54 + stride * 2, 0xff);
  sampleBitmap().copy(bytes, 0, 0, 54);
  bytes.writeUInt32LE(bytes.length, 2); bytes.writeInt32LE(width, 18); bytes.writeInt32LE(-2, 22);
  bytes.writeUInt32LE(stride * 2, 34);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++)
    bytes.set([x % 251, y + 12, 210], 54 + stride * y + x * 3);
  await writeBitmapPng(bytes, out, 20000, new AbortController().signal);
  const image = parsePng(await fs.readFile(out));
  for (let y = 0; y < 2; y++) for (const x of [0,21844,21845,21846,width-1])
    assert.deepEqual(image.pixel(x,y), [210,y+12,x%251]);
});
test('unsupported and truncated BMPs, absent palette entries, cancellation and byte budgets preserve the destination', async t => {
  const out = path.join(await folder(t), 'unused.png'), signal = new AbortController().signal;
  const check = async (bmp: Buffer, reason: RegExp) => {
    await assert.rejects(writeBitmapPng(bmp, out, 10000, signal), reason);
    await assert.rejects(fs.stat(out), { code: 'ENOENT' });
  };
  const old = paletteBitmap(8);
  old.writeUInt32LE(1,30); await check(old, /uncompressed/);
  old.writeUInt32LE(0,30); await check(old.subarray(0,old.length-1), /incomplete/);
  old[old.readUInt32LE(10)] = 2; await check(old, /missing palette entry/);
  const v5 = sampleBitmap(); v5.writeUInt32LE(124,14); await check(v5, /information headers/);
  await assert.rejects(writeBitmapPng(sampleBitmap(), out, 30, signal), /size limit/);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(writeBitmapPng(sampleBitmap(), out, 10000, cancelled.signal), { name: 'AbortError' });
  await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});
