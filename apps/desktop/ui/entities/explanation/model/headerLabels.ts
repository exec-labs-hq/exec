import { containerAt, rectsOf, STACK_GAP, type Held, type Rect4 } from './containment.js';
import type { LayoutSize } from './layout.js';
import type { Mark } from './scene.js';
import { measure, metricsFor } from './textMetrics.js';

/** A header chip may be this much wider than its box on each side, so a long title wraps to two lines. */
const OVERHANG = 8;

const hit = (a: Held, b: Held): boolean =>
  Math.abs(a.cx - b.cx) < (a.w + b.w) / 2 && Math.abs(a.cy - b.cy) < (a.h + b.h) / 2;

/**
 * Labels anchored outside every box, above one box's columns, sit just above that box instead of
 * being pushed inside or around it. Wide titles wrap to the box width. When there is no room above
 * (board top, another header) the label is left to the general placement.
 */
export function aboveBoxHeaders(marks: readonly Mark[], size: LayoutSize, onScreen: boolean, skip: ReadonlyMap<number, Held>): Map<number, Held> {
  const out = new Map<number, Held>();
  if (onScreen) return out;
  const rects = rectsOf(marks, size);
  const metrics = metricsFor('label', size);
  const ceilings = new Map<Rect4, number>();
  const order = marks.flatMap((m, index) => (m.primitive.kind === 'text' && m.primitive.style === 'label' && !skip.has(index) ? [index] : []));
  order.sort((a, b) => ((marks[b]?.primitive as { at: readonly number[] }).at[1] ?? 0) - ((marks[a]?.primitive as { at: readonly number[] }).at[1] ?? 0));
  for (const index of order) {
    const p = marks[index]?.primitive;
    if (p?.kind !== 'text') continue;
    const [ax, ay] = [p.at[0] * size.width, p.at[1] * size.height];
    if (containerAt(rects, ax, ay)) continue;
    const below = rects.filter((r) => ax >= r.x && ax <= r.x + r.w && r.y >= ay).sort((a, b) => a.y - b.y)[0];
    if (!below) continue;
    const limit = Math.min(size.width, below.w + 2 * OVERHANG);
    const box = measure(p.text, metrics, limit);
    const bottom = ceilings.get(below) ?? below.y - STACK_GAP;
    if (bottom - box.height < 0) continue;
    const lo = Math.max(below.x - OVERHANG, 0) + box.width / 2;
    const hi = Math.min(below.x + below.w + OVERHANG, size.width) - box.width / 2;
    const cx = Math.min(Math.max(ax, lo), Math.max(lo, hi));
    const held: Held = { cx, cy: bottom - box.height / 2, w: box.width, h: box.height, maxWidth: limit };
    if ([...out.values()].some((other) => hit(held, other))) continue;
    ceilings.set(below, bottom - box.height - STACK_GAP);
    out.set(index, held);
  }
  return out;
}
