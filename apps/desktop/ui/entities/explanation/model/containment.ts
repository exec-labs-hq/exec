import type { LayoutSize } from './layout.js';
import type { Mark } from './scene.js';
import { measure, metricsFor } from './textMetrics.js';

export interface Rect4 {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Where words end up, in pixels: centre, estimated box, and the width hint handed to the renderer. */
export interface Held {
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
  readonly maxWidth: number;
}

/** Space kept between contained words and the container edge, in pixels. */
export const CONTAIN_PAD = 4;
export const STACK_GAP = 4;
/** Narrowest text column worth wrapping into, in glyphs. */
const MIN_GLYPHS = 3;

/** Closed 4-point axis-aligned strokes (what a `rect` op expands to), in pixels. */
export function rectsOf(marks: readonly Mark[], size: LayoutSize): readonly Rect4[] {
  const out: Rect4[] = [];
  for (const { primitive: p } of marks) {
    if (p.kind !== 'stroke' || p.closed !== true || p.points.length !== 4) continue;
    const xs = [...new Set(p.points.map((q) => q[0]))];
    const ys = [...new Set(p.points.map((q) => q[1]))];
    if (xs.length !== 2 || ys.length !== 2) continue;
    out.push({ x: Math.min(...xs) * size.width, y: Math.min(...ys) * size.height, w: Math.abs(xs[0]! - xs[1]!) * size.width, h: Math.abs(ys[0]! - ys[1]!) * size.height });
  }
  return out;
}

const holds = (a: Rect4, b: Rect4): boolean => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;

/** The smallest rect strictly around a point, or null when there is none or the rects are not one nested chain. */
export function containerAt(rects: readonly Rect4[], cx: number, cy: number): Rect4 | null {
  const around = rects.filter((r) => cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h);
  if (around.length === 0) return null;
  const smallest = around.reduce((a, b) => (b.w * b.h < a.w * a.h ? b : a));
  return around.every((r) => holds(r, smallest)) ? smallest : null;
}

interface Item {
  readonly index: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Places Stage text and labels whose anchor is inside a box. Words in one box keep anchor order and
 * their own height where they fit; when they would touch they are stacked with a small gap and the
 * stack slides to stay inside the box. A stack taller than the box starts at the box top and runs
 * past its bottom: association is kept, containment is not possible, and nothing hides that.
 */
export function stackContained(marks: readonly Mark[], size: LayoutSize, onScreen: boolean): Map<number, Held> {
  const out = new Map<number, Held>();
  if (onScreen) return out;
  const rects = rectsOf(marks, size);
  const groups = new Map<string, { home: Rect4; items: Item[] }>();
  marks.forEach((mark, index) => {
    const p = mark.primitive;
    if (p.kind !== 'text') return;
    const home = containerAt(rects, p.at[0] * size.width, p.at[1] * size.height);
    const m = metricsFor(p.style, size);
    const limit = home ? home.w - 2 * CONTAIN_PAD : 0;
    if (!home || limit - m.padX < MIN_GLYPHS * m.glyph) return;
    const box = measure(p.text, m, limit);
    const key = `${home.x},${home.y},${home.w},${home.h}`;
    const group = groups.get(key) ?? { home, items: [] };
    group.items.push({ index, cy: p.at[1] * size.height, w: box.width, h: box.height });
    groups.set(key, group);
  });
  for (const { home, items } of groups.values()) {
    const top = home.y + CONTAIN_PAD;
    const tops: number[] = [];
    items.sort((a, b) => a.cy - b.cy || a.index - b.index).forEach((it, i) => {
      const prev = items[i - 1];
      tops.push(Math.max(it.cy - it.h / 2, top, prev ? (tops[i - 1] ?? 0) + prev.h + STACK_GAP : top));
    });
    const last = items.length - 1;
    const overflow = (tops[last] ?? 0) + (items[last]?.h ?? 0) - (home.y + home.h - CONTAIN_PAD);
    const shift = overflow > 0 ? Math.min(overflow, (tops[0] ?? top) - top) : 0;
    items.forEach((it, i) => {
      out.set(it.index, { cx: home.x + home.w / 2, cy: (tops[i] ?? top) - shift + it.h / 2, w: it.w, h: it.h, maxWidth: home.w - 2 * CONTAIN_PAD });
    });
  }
  return out;
}
