import { stackContained, type Held } from './containment.js';
import { aboveBoxHeaders } from './headerLabels.js';
import type { Mark } from './scene.js';

export interface LayoutSize {
  readonly width: number;
  readonly height: number;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

type Segment = readonly [number, number, number, number];

/** Space kept between two words, in pixels. */
const GAP = 4;
/** Horizontal step between candidate centres, in pixels. */
const STEP_X = 32;
const ELLIPSE_POINTS = 24;
/** Counts as "no room anywhere": the least bad candidate is used instead. */
const OFF_BOARD_WEIGHT = 50;
const EDGE_WEIGHT = 400;

/** Estimated size of a text mark. Mirrors the classes `BoardSurface` gives each kind of words. */
export function estimateTextBox(text: string, style: 'text' | 'label', onScreen: boolean, size?: LayoutSize): LayoutSize {
  if (style === 'label') return { width: text.length * 7 + 12, height: 22 };
  if (onScreen) return { width: text.length * 9 + 16, height: 28 };
  // Matches .board-stage-text: 16px at narrow widths, up to the normal 20px lettering.
  const scale = size ? Math.max(16, Math.min(20, size.width * 0.0275)) / 20 : 1;
  const perLine = 28;
  const lines = Math.max(1, Math.ceil(text.length / perLine));
  return { width: Math.min(320, Math.max(24, text.length * 10)) * scale, height: lines * 28 * scale };
}

/** Straight edges of the shapes. Only edges count: words may sit inside a shape that is drawn around them. */
function edges(marks: readonly Mark[], size: LayoutSize): readonly Segment[] {
  const out: Segment[] = [];
  const polyline = (points: readonly (readonly [number, number])[], closed: boolean): void => {
    points.forEach((p, i) => {
      const next = points[i + 1] ?? (closed ? points[0] : undefined);
      if (next && (i < points.length - 1 || closed)) out.push([p[0] * size.width, p[1] * size.height, next[0] * size.width, next[1] * size.height]);
    });
  };
  for (const { primitive } of marks) {
    if (primitive.kind === 'stroke') polyline(primitive.points, primitive.closed === true);
    else if (primitive.kind === 'highlight') {
      const [x, y, w, h] = primitive.rect;
      polyline([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);
    } else if (primitive.kind === 'ellipse') {
      const [x, y, w, h] = primitive.rect;
      polyline(
        Array.from({ length: ELLIPSE_POINTS }, (_, i): [number, number] => {
          const a = (i / ELLIPSE_POINTS) * Math.PI * 2;
          return [x + w / 2 + (Math.cos(a) * w) / 2, y + h / 2 + (Math.sin(a) * h) / 2];
        }),
        true,
      );
    }
  }
  return out;
}

/** Whether a segment passes through a box (Liang-Barsky). */
function hits([x1, y1, x2, y2]: Segment, b: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const clips: readonly (readonly [number, number])[] = [
    [-dx, x1 - b.x], [dx, b.x + b.w - x1], [-dy, y1 - b.y], [dy, b.y + b.h - y1],
  ];
  for (const [p, q] of clips) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
  }
  return true;
}

const overlap = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

const outside = (b: Box, size: LayoutSize): number =>
  b.w * b.h - overlap(b, { x: 0, y: 0, w: size.width, h: size.height });

/** Offsets to try, nearest first: straight up/down, then left/right, then diagonals, ring by ring. */
function* offsets(stepY: number, rings: number): Generator<readonly [number, number]> {
  yield [0, 0];
  for (let r = 1; r <= rings; r += 1) {
    yield [0, r * stepY];
    yield [0, -r * stepY];
    yield [r * STEP_X, 0];
    yield [-r * STEP_X, 0];
    for (let k = 1; k <= r; k += 1) {
      for (const sx of [1, -1]) for (const sy of [1, -1]) {
        yield [sx * k * STEP_X, sy * r * stepY];
        if (k < r) yield [sx * r * STEP_X, sy * k * stepY];
      }
    }
  }
}

/** Reflow a label-only board only when the greedy placement ran out of room and a grid fits. */
function packedLabels(marks: readonly Mark[], size: LayoutSize, onScreen: boolean): readonly Mark[] | null {
  if (onScreen || marks.length === 0 || marks.some(m => m.primitive.kind !== 'text' || m.primitive.style !== 'label')) return null;
  const boxes = marks.map(m => estimateTextBox(m.primitive.kind === 'text' ? m.primitive.text : '', 'label', false));
  const w = Math.max(...boxes.map(b => b.width)) + GAP, h = Math.max(...boxes.map(b => b.height)) + GAP;
  const columns = Math.min(marks.length, Math.floor((size.width + GAP) / w));
  if (columns === 0) return null;
  const rows = Math.ceil(marks.length / columns);
  if (rows * h - GAP > size.height) return null;
  return marks.map((mark, index): Mark => mark.primitive.kind !== 'text' ? mark : ({ ...mark, primitive: {
    ...mark.primitive, at: [
      ((size.width - (columns - 1) * w) / 2 + (index % columns) * w) / size.width,
      ((size.height - (rows - 1) * h) / 2 + Math.floor(index / columns) * h) / size.height,
    ],
  } }));
}

/**
 * Moves overlapping words apart. Each text mark keeps its own place when it is free and otherwise
 * takes the nearest free spot above, below or beside it, never clamped to a shared edge. Free means
 * on the board, clear of earlier words and clear of shape edges. Depends only on the marks and the
 * size, so the same inputs always give the same picture. Without a size the marks are unchanged.
 */
export function layoutTextMarks(marks: readonly Mark[], size: LayoutSize, onScreen: boolean): readonly Mark[] {
  if (size.width <= 0 || size.height <= 0) return marks;
  const segments = edges(marks, size);
  const inBox = stackContained(marks, size, onScreen);
  const held: ReadonlyMap<number, Held> = new Map([...inBox, ...aboveBoxHeaders(marks, size, onScreen, inBox)]);
  const placed: Box[] = [...held.values()].map((h) => ({ x: h.cx - h.w / 2, y: h.cy - h.h / 2, w: h.w, h: h.h }));
  let crowded = false;
  const laidOut: readonly Mark[] = marks.map((mark, index) => {
    const { primitive } = mark;
    if (primitive.kind !== 'text') return mark;
    const fixed = held.get(index);
    if (fixed) return { ...mark, primitive: { ...primitive, at: [fixed.cx / size.width, fixed.cy / size.height], maxWidth: fixed.maxWidth / size.width } };
    const { width: w, height: h } = estimateTextBox(primitive.text, primitive.style, onScreen, size);
    const cx = primitive.at[0] * size.width;
    const cy = primitive.at[1] * size.height;
    const stepY = h + GAP;
    const rings = Math.ceil(Math.max(size.width / STEP_X, size.height / stepY)) + 1;
    let best: { box: Box; cost: number } | null = null;
    for (const [dx, dy] of offsets(stepY, rings)) {
      const box: Box = { x: cx + dx - w / 2, y: cy + dy - h / 2, w, h };
      const padded: Box = { x: box.x - GAP / 2, y: box.y - GAP / 2, w: w + GAP, h: h + GAP };
      const cost =
        outside(box, size) * OFF_BOARD_WEIGHT +
        placed.reduce((sum, p) => sum + overlap(padded, p), 0) * 10 +
        segments.filter((s) => hits(s, box)).length * EDGE_WEIGHT +
        (Math.abs(dx) + Math.abs(dy)) * 0.01;
      if (best === null || cost < best.cost) best = { box, cost };
      if (cost < 1) break;
    }
    const box = best?.box ?? { x: cx - w / 2, y: cy - h / 2, w, h };
    crowded ||= outside(box, size) > 0 || placed.some(p => overlap(box, p) > 0);
    placed.push(box);
    const at: readonly [number, number] = [(box.x + w / 2) / size.width, (box.y + h / 2) / size.height];
    if (at[0] === primitive.at[0] && at[1] === primitive.at[1]) return mark;
    return { ...mark, primitive: { ...primitive, at } };
  });
  return (crowded && packedLabels(marks, size, onScreen)) || laidOut;
}
