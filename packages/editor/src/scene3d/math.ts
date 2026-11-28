import type { Quat4, Scene3DEase, Vec3 } from './types.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface InstancedTransform3D {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

function clamp01(t: number): number {
  if (!Number.isFinite(t) || t <= 0) return 0;
  return t >= 1 ? 1 : t;
}

export function applyScene3DEase(ease: Scene3DEase, t: number): number {
  const u = clamp01(t);
  switch (ease) {
    case 'step':
      return u < 1 ? 0 : 1;
    case 'ease-in':
      return u * u * u;
    case 'ease-out': {
      const inv = 1 - u;
      return 1 - inv * inv * inv;
    }
    case 'ease-in-out':
      return u < 0.5 ? 4 * u * u * u : 1 - ((-2 * u + 2) ** 3) / 2;
    case 'linear':
    default:
      return u;
  }
}

export function normalizeQuat(q: Quat4): Quat4 {
  const [x, y, z, w] = q;
  const len = Math.hypot(x, y, z, w);
  if (!Number.isFinite(len) || len <= 1e-12) return [0, 0, 0, 1];
  return [cleanZero(x / len), cleanZero(y / len), cleanZero(z / len), cleanZero(w / len)];
}

export function eulerXYZDegToQuat(deg: Vec3): Quat4 {
  const hx = deg[0] * DEG_TO_RAD * 0.5;
  const hy = deg[1] * DEG_TO_RAD * 0.5;
  const hz = deg[2] * DEG_TO_RAD * 0.5;
  const c1 = Math.cos(hx), c2 = Math.cos(hy), c3 = Math.cos(hz);
  const s1 = Math.sin(hx), s2 = Math.sin(hy), s3 = Math.sin(hz);
  return normalizeQuat([
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ]);
}

export function quatToEulerXYZDeg(q: Quat4): Vec3 {
  const [x, y, z, w] = normalizeQuat(q);
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;

  const m11 = 1 - (yy + zz);
  const m12 = xy - wz;
  const m13 = Math.min(1, Math.max(-1, xz + wy));
  const m22 = 1 - (xx + zz);
  const m23 = yz - wx;
  const m32 = yz + wx;
  const m33 = 1 - (xx + yy);

  const ry = Math.asin(m13);
  const unlocked = Math.abs(m13) < 0.9999999;
  const rx = unlocked ? Math.atan2(-m23, m33) : Math.atan2(m32, m22);
  const rz = unlocked ? Math.atan2(-m12, m11) : 0;
  return [cleanZero(rx * RAD_TO_DEG), cleanZero(ry * RAD_TO_DEG), cleanZero(rz * RAD_TO_DEG)];
}

export function slerpQuat(a: Quat4, b: Quat4, t: number): Quat4 {
  const qa = normalizeQuat(a);
  let qb = normalizeQuat(b);
  const u = clamp01(t);

  let dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  if (dot < 0) {
    dot = -dot;
    qb = [cleanZero(-qb[0]), cleanZero(-qb[1]), cleanZero(-qb[2]), cleanZero(-qb[3])];
  }
  if (u <= 0) return qa;
  if (u >= 1) return qb;

  if (dot > 0.9995) {
    return normalizeQuat([
      qa[0] + (qb[0] - qa[0]) * u,
      qa[1] + (qb[1] - qa[1]) * u,
      qa[2] + (qb[2] - qa[2]) * u,
      qa[3] + (qb[3] - qa[3]) * u,
    ]);
  }

  const theta0 = Math.acos(Math.min(1, dot));
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.sin((1 - u) * theta0) / sinTheta0;
  const s1 = Math.sin(u * theta0) / sinTheta0;
  return normalizeQuat([
    s0 * qa[0] + s1 * qb[0],
    s0 * qa[1] + s1 * qb[1],
    s0 * qa[2] + s1 * qb[2],
    s0 * qa[3] + s1 * qb[3],
  ]);
}

export function lerpNumber(a: number, b: number, t: number): number {
  return cleanZero(a + (b - a) * t);
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    cleanZero(a[0] + (b[0] - a[0]) * t),
    cleanZero(a[1] + (b[1] - a[1]) * t),
    cleanZero(a[2] + (b[2] - a[2]) * t),
  ];
}

function parseHexSrgb(hex: string): Vec3 {
  const raw = hex.startsWith('#') ? hex.slice(1).trim() : hex.trim();
  if (/^[0-9a-f]{3,4}$/i.test(raw)) {
    return [parseInt(raw[0]! + raw[0]!, 16) / 255, parseInt(raw[1]! + raw[1]!, 16) / 255, parseInt(raw[2]! + raw[2]!, 16) / 255];
  }
  if (/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(raw)) {
    return [parseInt(raw.slice(0, 2), 16) / 255, parseInt(raw.slice(2, 4), 16) / 255, parseInt(raw.slice(4, 6), 16) / 255];
  }
  return [0, 0, 0];
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const u = clamp01(c);
  return u <= 0.0031308 ? u * 12.92 : 1.055 * (u ** (1 / 2.4)) - 0.055;
}

export function lerpHexColor(a: string, b: string, t: number): string {
  const u = clamp01(t);
  const ca = parseHexSrgb(a);
  const cb = parseHexSrgb(b);
  const rgb = [0, 1, 2].map((i) => {
    const lin = lerpNumber(srgbToLinear(ca[i]!), srgbToLinear(cb[i]!), u);
    return Math.max(0, Math.min(255, Math.round(linearToSrgb(lin) * 255))).toString(16).padStart(2, '0');
  });
  return `#${rgb[0]}${rgb[1]}${rgb[2]}`;
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sampleInstancedTransforms(
  count: number,
  spread: Vec3,
  instanceScale: number,
  seed: number,
): Array<{ position: Vec3; rotation: Vec3; scale: Vec3 }> {
  const n = Math.max(0, Math.floor(count));
  const rng = mulberry32(seed);
  const baseScale = instanceScale > 0 && Number.isFinite(instanceScale) ? instanceScale : 1;
  const transforms: InstancedTransform3D[] = [];
  for (let i = 0; i < n; i += 1) {
    const pos: Vec3 = [cleanZero((rng() - 0.5) * spread[0]), cleanZero((rng() - 0.5) * spread[1]), cleanZero((rng() - 0.5) * spread[2])];
    const rot: Vec3 = [cleanZero(rng() * 360), cleanZero(rng() * 360), cleanZero(rng() * 360)];
    const s = Math.max(1e-4, baseScale * (0.5 + rng()));
    transforms.push({ position: pos, rotation: rot, scale: [s, s, s] });
  }
  return transforms;
}
