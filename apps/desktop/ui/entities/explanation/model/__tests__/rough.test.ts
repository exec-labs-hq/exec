import { describe, expect, test } from 'vitest';
import type { Point } from '../board.js';
import { hashSeed, roughen } from '../rough.js';

const WIDE = 16 / 10;
const line: Point[] = [[0.1, 0.5], [0.9, 0.5]];

describe('roughen', () => {
  test('is deterministic for the same points, seed and aspect', () => {
    expect(roughen(line, 'step-1:0', WIDE)).toEqual(roughen(line, 'step-1:0', WIDE));
  });

  test('a different seed gives a different wobble', () => {
    expect(roughen(line, 'step-1:0', WIDE)).not.toEqual(roughen(line, 'step-1:1', WIDE));
  });

  test('keeps every named vertex exactly, so marks land where they were aimed', () => {
    const polyline: Point[] = [[0.1, 0.1], [0.5, 0.2], [0.8, 0.9]];
    const out = roughen(polyline, 's', WIDE);
    expect(out[0]).toEqual(polyline[0]);
    expect(out[out.length - 1]).toEqual(polyline[2]);
    for (const vertex of polyline) expect(out).toContainEqual(vertex);
  });

  test('adds points to a long segment and none to a short one', () => {
    expect(roughen(line, 's', WIDE).length).toBeGreaterThan(line.length);
    expect(roughen([[0.5, 0.5], [0.51, 0.5]], 's', WIDE)).toHaveLength(2);
  });

  test('never drifts more than the wobble from the straight line, in pixels', () => {
    const out = roughen([[0.05, 0.4], [0.95, 0.6]], 'drift', WIDE);
    const [ax, ay] = [0.05 * WIDE, 0.4];
    const [bx, by] = [0.95 * WIDE, 0.6];
    const len = Math.hypot(bx - ax, by - ay);
    for (const [x, y] of out) {
      const distance = Math.abs((by - ay) * (x * WIDE) - (bx - ax) * y + bx * ay - by * ax) / len;
      expect(distance).toBeLessThanOrEqual(0.0035 + 1e-9);
    }
  });

  test('handles empty, single and repeated points without NaN', () => {
    expect(roughen([], 's', WIDE)).toEqual([]);
    expect(roughen([[0.2, 0.2]], 's', WIDE)).toEqual([[0.2, 0.2]]);
    const same = roughen([[0.2, 0.2], [0.2, 0.2]], 's', WIDE);
    for (const [x, y] of same) expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
  });

  test('the hash is stable and spreads similar names apart', () => {
    expect(hashSeed('a')).toBe(hashSeed('a'));
    expect(hashSeed('s1:0')).not.toBe(hashSeed('s1:1'));
    expect(hashSeed('')).toBe(0x811c9dc5);
  });
});
