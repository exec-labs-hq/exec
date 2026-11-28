import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validateGlbBytes } from '../../src/index.js';

interface Vector { name: string; gltf: Record<string, unknown>; bin: number; expect: string }
const vectors = JSON.parse(readFileSync(new URL('./glb-parity-vectors.json', import.meta.url), 'utf8')) as Vector[];

/** Mirrors `build_glb` in the Rust glb_validate tests so both validators see identical bytes. */
export function buildGlb(gltf: unknown, binLen: number): Uint8Array {
  let json = Buffer.from(JSON.stringify(gltf));
  while (json.length % 4) json = Buffer.concat([json, Buffer.from(' ')]);
  const bin = Buffer.alloc(binLen);
  const total = 12 + 8 + json.length + (binLen ? 8 + binLen : 0);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
  out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20);
  if (binLen) { const o = 20 + json.length; out.writeUInt32LE(binLen, o); out.writeUInt32LE(0x004e4942, o + 4); bin.copy(out, o + 8); }
  return new Uint8Array(out);
}

for (const v of vectors) {
  test(`glb hardening: ${v.name}`, () => {
    const res = validateGlbBytes(buildGlb(v.gltf, v.bin));
    if (v.expect === 'ok') assert.equal(res.ok, true);
    else { assert.equal(res.ok, false); assert.equal(res.ok ? '' : res.code, v.expect); }
  });
}

test('glb hardening: validator never throws on a cross-realm Uint8Array', () => {
  const bytes = buildGlb(vectors[0]!.gltf, 44);
  assert.equal(validateGlbBytes(new Uint8Array(bytes.buffer.slice(0) as ArrayBuffer)).ok, true);
});
