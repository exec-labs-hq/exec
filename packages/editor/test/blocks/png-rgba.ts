import { deflateSync, inflateSync } from 'node:zlib';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface RgbaDiffResult {
  readonly differingPixels: number;
  readonly totalPixels: number;
  readonly ratio: number;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function channelsForColorType(colorType: number): number {
  if (colorType === 0) return 1;
  if (colorType === 2) return 3;
  if (colorType === 3) return 1;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  throw new Error(`Unsupported PNG color type: ${colorType}`);
}

export function decodePngRgba(bytes: Buffer): DecodedPng {
  if (bytes.byteLength < 33 || !bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Invalid PNG signature.');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let palette: Buffer | undefined;
  let trns: Buffer | undefined;
  const idatParts: Buffer[] = [];
  let sawIend = false;

  while (offset + 12 <= bytes.byteLength) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.byteLength) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const chunk = bytes.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Invalid IHDR length.');
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8] ?? 0;
      colorType = chunk[9] ?? -1;
      const compression = chunk[10] ?? 0;
      const filter = chunk[11] ?? 0;
      const interlace = chunk[12] ?? 0;
      if (width <= 0 || height <= 0 || compression !== 0 || filter !== 0 || interlace !== 0) {
        throw new Error('Unsupported PNG IHDR parameters.');
      }
      if (bitDepth !== 8 && bitDepth !== 16) {
        throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
      }
    } else if (type === 'PLTE') {
      palette = Buffer.from(chunk);
    } else if (type === 'tRNS') {
      trns = Buffer.from(chunk);
    } else if (type === 'IDAT') {
      idatParts.push(chunk);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (width <= 0 || height <= 0 || !sawIend || idatParts.length === 0) {
    throw new Error('Incomplete PNG stream.');
  }

  const channels = channelsForColorType(colorType);
  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  const expectedRaw = height * (1 + stride);
  if (expectedRaw > MAX_DECOMPRESSED_BYTES) {
    throw new Error('PNG dimensions exceed safe decode cap.');
  }

  const raw = inflateSync(Buffer.concat(idatParts), { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  if (raw.byteLength < expectedRaw) {
    throw new Error('Decompressed PNG scanlines shorter than expected.');
  }

  const curRow = new Uint8Array(stride);
  const prevRow = new Uint8Array(stride);
  const rgba = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    const rowBase = y * (1 + stride);
    const filterType = raw[rowBase] ?? 0;
    for (let i = 0; i < stride; i += 1) {
      const xByte = raw[rowBase + 1 + i] ?? 0;
      const a = i >= bpp ? (curRow[i - bpp] ?? 0) : 0;
      const b = prevRow[i] ?? 0;
      const c = i >= bpp ? (prevRow[i - bpp] ?? 0) : 0;
      if (filterType === 0) curRow[i] = xByte;
      else if (filterType === 1) curRow[i] = (xByte + a) & 0xff;
      else if (filterType === 2) curRow[i] = (xByte + b) & 0xff;
      else if (filterType === 3) curRow[i] = (xByte + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) curRow[i] = (xByte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Invalid PNG scanline filter: ${filterType}`);
    }

    for (let x = 0; x < width; x += 1) {
      const srcOff = x * bpp;
      const dstOff = (y * width + x) * 4;
      if (colorType === 6) {
        rgba[dstOff] = curRow[srcOff] ?? 0;
        rgba[dstOff + 1] = curRow[srcOff + bytesPerSample] ?? 0;
        rgba[dstOff + 2] = curRow[srcOff + 2 * bytesPerSample] ?? 0;
        rgba[dstOff + 3] = curRow[srcOff + 3 * bytesPerSample] ?? 255;
      } else if (colorType === 2) {
        rgba[dstOff] = curRow[srcOff] ?? 0;
        rgba[dstOff + 1] = curRow[srcOff + bytesPerSample] ?? 0;
        rgba[dstOff + 2] = curRow[srcOff + 2 * bytesPerSample] ?? 0;
        rgba[dstOff + 3] = 255;
      } else if (colorType === 3) {
        const idx = curRow[srcOff] ?? 0;
        if (!palette || idx * 3 + 2 >= palette.byteLength) {
          throw new Error('Invalid indexed PNG palette entry.');
        }
        rgba[dstOff] = palette[idx * 3] ?? 0;
        rgba[dstOff + 1] = palette[idx * 3 + 1] ?? 0;
        rgba[dstOff + 2] = palette[idx * 3 + 2] ?? 0;
        rgba[dstOff + 3] = trns && idx < trns.byteLength ? (trns[idx] ?? 255) : 255;
      } else if (colorType === 4) {
        const g = curRow[srcOff] ?? 0;
        rgba[dstOff] = g;
        rgba[dstOff + 1] = g;
        rgba[dstOff + 2] = g;
        rgba[dstOff + 3] = curRow[srcOff + bytesPerSample] ?? 255;
      } else {
        const g = curRow[srcOff] ?? 0;
        rgba[dstOff] = g;
        rgba[dstOff + 1] = g;
        rgba[dstOff + 2] = g;
        rgba[dstOff + 3] = 255;
      }
    }
    prevRow.set(curRow);
  }

  return { width, height, rgba };
}

export function diffRgbaRatio(
  actual: DecodedPng,
  expected: DecodedPng,
  channelTolerance = 4,
): RgbaDiffResult {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(
      `PNG size mismatch: actual ${actual.width}x${actual.height} vs expected ${expected.width}x${expected.height}`,
    );
  }
  const totalPixels = actual.width * actual.height;
  let differingPixels = 0;
  for (let i = 0; i < totalPixels; i += 1) {
    const off = i * 4;
    const dr = Math.abs((actual.rgba[off] ?? 0) - (expected.rgba[off] ?? 0));
    const dg = Math.abs((actual.rgba[off + 1] ?? 0) - (expected.rgba[off + 1] ?? 0));
    const db = Math.abs((actual.rgba[off + 2] ?? 0) - (expected.rgba[off + 2] ?? 0));
    const da = Math.abs((actual.rgba[off + 3] ?? 0) - (expected.rgba[off + 3] ?? 0));
    if (dr > channelTolerance || dg > channelTolerance || db > channelTolerance || da > channelTolerance) {
      differingPixels += 1;
    }
  }
  return {
    differingPixels,
    totalPixels,
    ratio: totalPixels > 0 ? differingPixels / totalPixels : 0,
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.byteLength; i += 1) {
    c = (CRC_TABLE[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(12 + data.byteLength);
  out.writeUInt32BE(data.byteLength, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.byteLength)), 8 + data.byteLength);
  return out;
}

export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * (1 + stride);
    raw[rowOff] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, rowOff + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_MAGIC,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}
