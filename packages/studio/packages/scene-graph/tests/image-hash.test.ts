import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { computeImageHash } from '#scene-graph/images';

test('content addresses use standard SHA-1 for native and browser agreement', () => {
  for (const bytes of [new Uint8Array(), new TextEncoder().encode('abc'),
    new Uint8Array([0, 1, 127, 128, 255]), new Uint8Array(64_000).fill(37)]) {
    expect(computeImageHash(bytes)).toBe(createHash('sha1').update(bytes).digest('hex'));
  }
});
