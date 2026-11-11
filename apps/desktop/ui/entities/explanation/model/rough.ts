import type { Point } from './board.js';
import { add, fromSpace, length, normal, scale, sub, toSpace } from './geometry.js';

/** Distance between wobble points and the largest sideways drift, in fractions of surface height. */
const SEGMENT = 0.03;
const WOBBLE = 0.0035;

/** FNV-1a: a stable 32-bit hash, so the same mark wobbles the same way on every run and replay. */
export function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32: a tiny seeded generator returning numbers in `[0, 1)`. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Gives a stroke a hand-drawn wobble. The vertices the lesson named are kept exactly, because
 * a mark must land where the agent aimed it. Only the points between them drift, sideways,
 * by at most `WOBBLE`. The result depends only on the points, the seed and the aspect.
 */
export function roughen(points: readonly Point[], seed: string, aspect: number): readonly Point[] {
  const next = random(hashSeed(seed));
  const [head, ...rest] = points;
  if (head === undefined) return [];
  const out: Point[] = [head];
  let previous = head;
  for (const current of rest) {
    const a = toSpace(previous, aspect);
    const along = sub(toSpace(current, aspect), a);
    const steps = Math.max(1, Math.ceil(length(along) / SEGMENT));
    const side = normal(along, 'left');
    for (let step = 1; step < steps; step += 1) {
      const base = add(a, scale(along, step / steps));
      out.push(fromSpace(add(base, scale(side, (next() * 2 - 1) * WOBBLE)), aspect));
    }
    out.push(current);
    previous = current;
  }
  return out;
}
