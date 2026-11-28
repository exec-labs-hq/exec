export interface ImageDims { width: number; height: number }

/** Reads PNG IHDR dimensions, or null when the header is not a well-formed PNG. */
export function parsePngDimensions(slice: Uint8Array): ImageDims | null {
  if (slice.byteLength < 33) return null;
  const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  if (dv.getUint32(0, false) !== 0x89504e47 || dv.getUint32(4, false) !== 0x0d0a1a0a) return null;
  if (dv.getUint32(8, false) !== 13 || dv.getUint32(12, false) !== 0x49484452) return null;
  return { width: dv.getUint32(16, false), height: dv.getUint32(20, false) };
}

/** Reads baseline/progressive JPEG SOF dimensions, or null when none is found. */
export function parseJpegDimensions(slice: Uint8Array): ImageDims | null {
  if (slice.byteLength < 11) return null;
  const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  if (dv.getUint16(0, false) !== 0xffd8) return null;
  let pos = 2;
  while (pos < slice.byteLength) {
    if (dv.getUint8(pos) !== 0xff) return null;
    while (pos < slice.byteLength && dv.getUint8(pos) === 0xff) pos += 1;
    if (pos >= slice.byteLength) return null;
    const marker = dv.getUint8(pos);
    pos += 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda || pos + 2 > slice.byteLength) return null;
    const segLen = dv.getUint16(pos, false);
    if (segLen < 2 || pos + segLen > slice.byteLength) return null;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return segLen < 7 ? null : { height: dv.getUint16(pos + 3, false), width: dv.getUint16(pos + 5, false) };
    }
    pos += segLen;
  }
  return null;
}
