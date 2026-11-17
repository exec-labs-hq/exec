const headerPixels = new WeakMap<Uint8Array, number>()

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16)
  )
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 0x1000000) +
    (((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0))
  )
}

function parsePngPixels(bytes: Uint8Array): number {
  const len = bytes.byteLength
  let offset = 8
  for (let chunks = 0; chunks < 4 && offset + 8 <= len; chunks++) {
    const chunkLen = readU32BE(bytes, offset)
    if (
      bytes[offset + 4] === 0x49 &&
      bytes[offset + 5] === 0x48 &&
      bytes[offset + 6] === 0x44 &&
      bytes[offset + 7] === 0x52
    ) {
      if (chunkLen < 8 || offset + 16 > len) return 0
      return readU32BE(bytes, offset + 8) * readU32BE(bytes, offset + 12)
    }
    offset += 12 + chunkLen
  }
  return 0
}

function parseWebpPixels(bytes: Uint8Array): number {
  const len = bytes.byteLength
  const tag = String.fromCharCode(
    bytes[12] ?? 0,
    bytes[13] ?? 0,
    bytes[14] ?? 0,
    bytes[15] ?? 0
  )
  if (tag === 'VP8X' && len >= 30) {
    return (readU24LE(bytes, 24) + 1) * (readU24LE(bytes, 27) + 1)
  }
  if (
    tag === 'VP8 ' &&
    len >= 30 &&
    ((bytes[20] ?? 1) & 1) === 0 &&
    bytes[23] === 0x9d &&
    bytes[24] === 0x01 &&
    bytes[25] === 0x2a
  ) {
    return (readU16LE(bytes, 26) & 0x3fff) * (readU16LE(bytes, 28) & 0x3fff)
  }
  if (tag === 'VP8L' && len >= 25 && bytes[20] === 0x2f) {
    const b1 = bytes[21] ?? 0
    const b2 = bytes[22] ?? 0
    const b3 = bytes[23] ?? 0
    const b4 = bytes[24] ?? 0
    const width = 1 + (b1 | ((b2 & 0x3f) << 8))
    const height = 1 + ((b2 >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10))
    return width * height
  }
  return 0
}

function parseJpegPixels(bytes: Uint8Array): number {
  const len = bytes.byteLength
  let offset = 2
  while (offset < len) {
    if (bytes[offset] !== 0xff) break
    while (offset < len && bytes[offset] === 0xff) offset++
    const marker = bytes[offset]
    offset++
    if (marker === undefined || marker === 0x00 || marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (offset + 2 > len) break
    const segLen = readU16BE(bytes, offset)
    if (segLen < 2) break
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    if (isSof && segLen >= 7 && offset + 7 <= len) {
      return readU16BE(bytes, offset + 5) * readU16BE(bytes, offset + 3)
    }
    if (offset + segLen > len) break
    offset += segLen
  }
  return 0
}

function parsePixels(bytes: Uint8Array): number {
  const len = bytes.byteLength
  if (
    len >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return parsePngPixels(bytes)
  }
  if (
    len >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return readU16LE(bytes, 6) * readU16LE(bytes, 8)
  }
  if (
    len >= 16 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return parseWebpPixels(bytes)
  }
  if (len >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return parseJpegPixels(bytes)
  }
  return 0
}

/** Fast, memoized header pixel count for canonical encoded image buffers (0 when unknown). */
export function getEncodedImagePixels(bytes: Uint8Array): number {
  const cached = headerPixels.get(bytes)
  if (cached !== undefined) return cached
  const pixels = parsePixels(bytes)
  headerPixels.set(bytes, pixels)
  return pixels
}
