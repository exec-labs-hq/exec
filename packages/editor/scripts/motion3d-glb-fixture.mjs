import { deflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(typeAscii, data) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4), crcBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function buildScreenTexturePng(width = 128, height = 80) {
  const stride = width * 4 + 1, raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride, v = y / (height - 1);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      const u = x / (width - 1), dx = u - 0.34, dy = v - 0.42;
      const glow = Math.exp(-(dx * dx * 9 + dy * dy * 11));
      let r = 11 + glow * 38 + (1 - v) * 8;
      let g = 16 + glow * 112 + u * 14;
      let b = 28 + glow * 205 + (1 - u * 0.4) * 24;
      if (y >= 6 && y <= 10 && x >= 10 && x <= width - 10) {
        const pill = x < 34 ? 1 : x > width - 26 ? 0.75 : 0.25;
        r += 42 * pill; g += 96 * pill; b += 135 * pill;
      }
      if (x >= 12 && x <= 74 && y >= 18 && y <= 62) {
        const edge = x === 12 || x === 74 || y === 18 || y === 62;
        r = edge ? 88 : r * 0.75 + 18; g = edge ? 175 : g * 0.75 + 34; b = edge ? 250 : b * 0.75 + 62;
        const barIdx = Math.floor((x - 18) / 7), barPhase = (x - 18) % 7;
        if (x >= 18 && x <= 68 && barPhase < 4) {
          const topY = Math.round(56 - (0.28 + 0.56 * (0.5 + 0.5 * Math.sin(barIdx * 0.95 + 0.6))) * 30);
          if (y >= topY && y <= 56) { r = 92; g = 214; b = 255; }
        }
      }
      if (x >= 82 && x <= 116 && ((y >= 18 && y <= 37) || (y >= 43 && y <= 62))) {
        const hi = y < 40;
        r = hi ? 46 : 26; g = hi ? 124 : 58; b = hi ? 236 : 118;
        if (y === 24 || y === 50) { r += 75; g += 95; b += 80; }
      }
      const px = rowOff + 1 + x * 4;
      raw[px] = Math.min(255, Math.max(0, Math.round(r)));
      raw[px + 1] = Math.min(255, Math.max(0, Math.round(g)));
      raw[px + 2] = Math.min(255, Math.max(0, Math.round(b)));
      raw[px + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

function createRoundedSlabPart(w, h, depth, radius, bevel, segsPerCorner = 5) {
  const pos = [], norm = [], uv = [], idx = [], ring = [];
  const hw = Math.max(0.01, w * 0.5 - radius), hh = Math.max(0.01, h * 0.5 - radius);
  for (const [cx, cy, a0] of [[hw, hh, 0], [-hw, hh, Math.PI * 0.5], [-hw, -hh, Math.PI], [hw, -hh, Math.PI * 1.5]]) {
    for (let s = 0; s <= segsPerCorner; s += 1) {
      const a = a0 + (s / segsPerCorner) * (Math.PI * 0.5), nx = Math.cos(a), ny = Math.sin(a);
      ring.push([cx + nx * radius, cy + ny * radius, nx, ny]);
    }
  }
  const n = ring.length, hz = depth * 0.5, innerZ = Math.max(0.002, hz - bevel), inset = Math.max(0.86, 1 - bevel / Math.max(w, h));
  const profiles = [[inset, hz, 0.94, 0.34], [1, innerZ, 0.35, 0.94], [1, -innerZ, -0.35, 0.94], [inset, -hz, -0.94, 0.34]];
  const pushVert = (x, y, z, vx, vy, vz) => {
    const l = Math.hypot(vx, vy, vz) || 1;
    pos.push(x, y, z); norm.push(vx / l, vy / l, vz / l); uv.push(x / w + 0.5, 0.5 - y / h);
    return pos.length / 3 - 1;
  };
  const frontCenter = pushVert(0, 0, hz, 0, 0, 1), backCenter = pushVert(0, 0, -hz, 0, 0, -1), rings = [];
  for (const [scaleXY, pz, nz, nr] of profiles) {
    rings.push(ring.map(([rx, ry, nx, ny]) => pushVert(rx * scaleXY, ry * scaleXY, pz, nx * nr, ny * nr, nz)));
  }
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    idx.push(frontCenter, rings[0][i], rings[0][j], backCenter, rings[3][j], rings[3][i]);
    for (let r = 0; r < 3; r += 1) idx.push(rings[r][i], rings[r + 1][i], rings[r + 1][j], rings[r][i], rings[r + 1][j], rings[r][j]);
  }
  return { pos, norm, uv, idx };
}

function createQuadPart(w, h, z) {
  const hw = w * 0.5, hh = h * 0.5;
  return { pos: [-hw, -hh, z, hw, -hh, z, hw, hh, z, -hw, hh, z], norm: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], uv: [0, 1, 1, 1, 1, 0, 0, 0], idx: [0, 1, 2, 0, 2, 3] };
}

function transformPart(part, tx, ty, tz, rxDeg = 0) {
  const rad = (rxDeg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad), outPos = [], outNorm = [];
  for (let i = 0; i < part.pos.length; i += 3) {
    const x = part.pos[i], y = part.pos[i + 1], z = part.pos[i + 2], nx = part.norm[i], ny = part.norm[i + 1], nz = part.norm[i + 2];
    outPos.push(x + tx, y * c - z * s + ty, y * s + z * c + tz);
    outNorm.push(nx, ny * c - nz * s, ny * s + nz * c);
  }
  return { pos: outPos, norm: outNorm, uv: part.uv.slice(), idx: part.idx.slice() };
}

function mergeParts(parts) {
  const pos = [], norm = [], uv = [], idx = [];
  for (const p of parts) {
    const base = pos.length / 3;
    pos.push(...p.pos); norm.push(...p.norm); uv.push(...p.uv);
    for (const k of p.idx) idx.push(base + k);
  }
  return { pos, norm, uv, idx };
}

export function buildProductOrbitGlb() {
  const pngBytes = buildScreenTexturePng(128, 80);
  const chassis = mergeParts([
    createRoundedSlabPart(1.64, 1.04, 0.082, 0.095, 0.018, 5),
    transformPart(createRoundedSlabPart(0.28, 0.16, 0.024, 0.035, 0.006, 3), -0.52, 0.28, -0.046),
  ]);
  const bezel = transformPart(createRoundedSlabPart(1.54, 0.95, 0.012, 0.065, 0.003, 4), 0, 0, 0.04);
  const screen = createQuadPart(1.44, 0.86, 0.048);
  const stand = mergeParts([
    transformPart(createRoundedSlabPart(0.26, 0.62, 0.055, 0.04, 0.01, 3), 0, -0.38, -0.14, 18),
    transformPart(createRoundedSlabPart(0.76, 0.48, 0.036, 0.08, 0.01, 4), 0, -0.66, -0.08, 90),
  ]);
  const chunks = [], bufferViews = [], accessors = [], meshPrims = [];
  let byteOffset = 0;
  const pushBytes = (buf, target) => {
    const pad = (4 - (buf.length % 4)) % 4, viewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: buf.length, ...(target ? { target } : {}) });
    chunks.push(buf); if (pad > 0) chunks.push(Buffer.alloc(pad));
    byteOffset += buf.length + pad;
    return viewIdx;
  };
  for (const [material, part] of [[0, chassis], [1, bezel], [2, screen], [3, stand]]) {
    const posArr = new Float32Array(part.pos), normArr = new Float32Array(part.norm), uvArr = new Float32Array(part.uv), idxArr = new Uint16Array(part.idx);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < posArr.length; i += 3) {
      for (let a = 0; a < 3; a += 1) { if (posArr[i + a] < min[a]) min[a] = posArr[i + a]; if (posArr[i + a] > max[a]) max[a] = posArr[i + a]; }
    }
    const posAcc = accessors.push({ bufferView: pushBytes(Buffer.from(posArr.buffer), 34962), componentType: 5126, count: posArr.length / 3, type: 'VEC3', min, max }) - 1;
    const normAcc = accessors.push({ bufferView: pushBytes(Buffer.from(normArr.buffer), 34962), componentType: 5126, count: normArr.length / 3, type: 'VEC3' }) - 1;
    const uvAcc = accessors.push({ bufferView: pushBytes(Buffer.from(uvArr.buffer), 34962), componentType: 5126, count: uvArr.length / 2, type: 'VEC2' }) - 1;
    const idxAcc = accessors.push({ bufferView: pushBytes(Buffer.from(idxArr.buffer), 34963), componentType: 5123, count: idxArr.length, type: 'SCALAR' }) - 1;
    meshPrims.push({ attributes: { POSITION: posAcc, NORMAL: normAcc, TEXCOORD_0: uvAcc }, indices: idxAcc, material, mode: 4 });
  }
  const imgView = pushBytes(pngBytes, undefined), binChunk = Buffer.concat(chunks);
  const gltf = {
    asset: { version: '2.0', generator: 'exec-motion3d-fixture-v1' },
    scene: 0,
    scenes: [{ name: 'ProductOrbitRig', nodes: [0] }],
    nodes: [
      { name: 'DeviceAssembly', children: [1, 2] },
      { name: 'DisplaySlab', mesh: 0, translation: [0, 0.08, 0.02], rotation: [-0.09584575, 0, 0, 0.9953962] },
      { name: 'PedestalStand', mesh: 1 },
    ],
    meshes: [
      { name: 'SlabMesh', primitives: [meshPrims[0], meshPrims[1], meshPrims[2]] },
      { name: 'StandMesh', primitives: [meshPrims[3]] },
    ],
    materials: [
      { name: 'AnodizedTitanium', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.22, 0.27, 1], metallicFactor: 0.88, roughnessFactor: 0.24 } },
      { name: 'ObsidianBezel', pbrMetallicRoughness: { baseColorFactor: [0.03, 0.035, 0.05, 1], metallicFactor: 0.12, roughnessFactor: 0.08 } },
      { name: 'LuminousScreen', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.04, roughnessFactor: 0.14 }, emissiveTexture: { index: 0 }, emissiveFactor: [0.78, 0.86, 1.0] },
      { name: 'BrushedStand', pbrMetallicRoughness: { baseColorFactor: [0.3, 0.33, 0.39, 1], metallicFactor: 0.82, roughnessFactor: 0.3 } },
    ],
    textures: [{ sampler: 0, source: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: imgView, mimeType: 'image/png' }],
    buffers: [{ byteLength: binChunk.length }],
    bufferViews,
    accessors,
  };
  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8'), jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = jsonPad > 0 ? Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonRaw;
  const header = Buffer.alloc(20), binHeader = Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + jsonChunk.length + binChunk.length, 8);
  header.writeUInt32LE(jsonChunk.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  binHeader.writeUInt32LE(binChunk.length, 0); binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonChunk, binHeader, binChunk]);
}
