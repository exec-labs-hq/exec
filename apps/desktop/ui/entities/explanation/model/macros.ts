import type { BoardOp, Point, Rect } from './board.js';
import { add, fromSpace, length, mid, normal, scale, sub, toSpace, unit } from './geometry.js';
import type { Primitive } from './primitives.js';

/** Sizes are in "space" units (fractions of the surface height), so they look the same on any display. */
const ARC_SEGMENTS = 20;
const BRACE_SEGMENTS = 28;
const TICK = 0.012;
const LABEL_GAP = 0.03;
const BRACE_DEPTH = 0.03;
const RING_PADDING = 0.012;

/** Control operations change what is on screen. They draw nothing themselves. */
export function isControl(op: BoardOp): boolean {
  return op.op === 'erase' || op.op === 'clear';
}

const stroke = (points: readonly Point[], extra: { closed?: boolean; head?: boolean } = {}): Primitive => ({
  kind: 'stroke',
  points,
  ...extra,
});

const label = (at: Point, text: string | undefined): Primitive[] =>
  text === undefined ? [] : [{ kind: 'text', at, text, style: 'label' }];

/** The marks one operation draws, on a surface `aspect` (width / height) wide. */
export function expandOp(op: BoardOp, aspect: number): readonly Primitive[] {
  switch (op.op) {
    case 'line':
    case 'trace':
    case 'underline':
      return [stroke([op.from, op.to])];
    case 'arrow':
      return [stroke([op.from, op.to], { head: true })];
    case 'polyline':
    case 'path':
      return [stroke(op.points)];
    case 'polygon':
      return [stroke(op.points, { closed: true })];
    case 'rect':
      return [stroke(rectCorners(op.rect), { closed: true })];
    case 'ellipse':
      return [{ kind: 'ellipse', rect: op.rect }];
    case 'ring':
      return [{ kind: 'ellipse', rect: padRect(op.rect, aspect) }];
    case 'highlight':
      return [{ kind: 'highlight', rect: op.rect }];
    case 'text':
      return [{ kind: 'text', at: op.at, text: op.text, style: 'text' }];
    case 'label':
      return [{ kind: 'text', at: op.at, text: op.text, style: 'label' }];
    case 'pointer':
      return [{ kind: 'pointer', at: op.at, ...(op.label === undefined ? {} : { label: op.label }) }];
    case 'erase':
    case 'clear':
      return [];
    case 'square_on_segment':
      return squareOnSegment(op.from, op.to, op.side, op.label, aspect);
    case 'angle_arc':
      return angleArc(op.vertex, op.from, op.to, op.label, aspect);
    case 'right_angle':
      return rightAngle(op.vertex, op.from, op.to, aspect);
    case 'brace':
      return brace(op.from, op.to, op.label, aspect);
    case 'dimension':
      return dimension(op.from, op.to, op.label, aspect);
  }
}

function rectCorners([x, y, w, h]: Rect): Point[] {
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}

/** A ring sits just outside the thing it circles, by the same distance on every side. */
function padRect([x, y, w, h]: Rect, aspect: number): Rect {
  const px = RING_PADDING / aspect;
  return [x - px, y - RING_PADDING, w + 2 * px, h + 2 * RING_PADDING];
}

/** A true square (equal in pixels, not in fractions) standing on the segment's chosen side. */
function squareOnSegment(from: Point, to: Point, side: 'left' | 'right', text: string | undefined, aspect: number): Primitive[] {
  const a = toSpace(from, aspect);
  const b = toSpace(to, aspect);
  const out = scale(normal(sub(b, a), side), length(sub(b, a)));
  // The base corners are the points the lesson named: reuse them, so a round trip through
  // space cannot move them by a rounding error.
  const far = [add(b, out), add(a, out)].map((p) => fromSpace(p, aspect));
  const corners = [from, to, ...far];
  const center = fromSpace(add(mid(a, b), scale(out, 0.5)), aspect);
  return [stroke(corners, { closed: true }), ...label(center, text)];
}

/** The shorter way round from one arm to the other, as a polyline around the vertex. */
function angleArc(vertex: Point, from: Point, to: Point, text: string | undefined, aspect: number): Primitive[] {
  const v = toSpace(vertex, aspect);
  const first = sub(toSpace(from, aspect), v);
  const second = sub(toSpace(to, aspect), v);
  const radius = Math.min(0.45 * Math.min(length(first), length(second)), 0.08);
  const start = Math.atan2(first[1], first[0]);
  let sweep = Math.atan2(second[1], second[0]) - start;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const points: Point[] = [];
  for (let i = 0; i <= ARC_SEGMENTS; i += 1) {
    const angle = start + (sweep * i) / ARC_SEGMENTS;
    points.push(fromSpace(add(v, [Math.cos(angle) * radius, Math.sin(angle) * radius]), aspect));
  }
  const middle = start + sweep / 2;
  const at = fromSpace(add(v, [Math.cos(middle) * radius * 1.7, Math.sin(middle) * radius * 1.7]), aspect);
  return [stroke(points), ...label(at, text)];
}

/** The small square corner mark, drawn between the two arms. */
function rightAngle(vertex: Point, from: Point, to: Point, aspect: number): Primitive[] {
  const v = toSpace(vertex, aspect);
  const first = sub(toSpace(from, aspect), v);
  const second = sub(toSpace(to, aspect), v);
  const size = Math.min(0.3 * Math.min(length(first), length(second)), 0.04);
  const a = add(v, scale(unit(first), size));
  const b = add(v, scale(unit(second), size));
  const corner = add(a, scale(unit(second), size));
  return [stroke([a, corner, b].map((p) => fromSpace(p, aspect)))];
}

/** A curly brace along the segment, bulging to the right of the direction of travel. */
function brace(from: Point, to: Point, text: string | undefined, aspect: number): Primitive[] {
  const a = toSpace(from, aspect);
  const b = toSpace(to, aspect);
  const along = sub(b, a);
  const out = normal(along, 'right');
  const points: Point[] = [from];
  for (let i = 1; i < BRACE_SEGMENTS; i += 1) {
    const t = i / BRACE_SEGMENTS;
    const shoulders = smoothstep(0, 0.25, t) * (1 - smoothstep(0.75, 1, t));
    const tip = 0.6 * Math.exp(-(((t - 0.5) / 0.04) ** 2));
    points.push(fromSpace(add(add(a, scale(along, t)), scale(out, BRACE_DEPTH * (shoulders + tip))), aspect));
  }
  points.push(to);
  const at = fromSpace(add(mid(a, b), scale(out, BRACE_DEPTH * 2.2)), aspect);
  return [stroke(points), ...label(at, text)];
}

/** A measuring line: end ticks across the segment and the value beside its middle. */
function dimension(from: Point, to: Point, text: string, aspect: number): Primitive[] {
  const a = toSpace(from, aspect);
  const b = toSpace(to, aspect);
  const out = normal(sub(b, a), 'right');
  const tick = (p: Point): Primitive =>
    stroke([add(p, scale(out, -TICK)), add(p, scale(out, TICK))].map((q) => fromSpace(q, aspect)));
  const at = fromSpace(add(mid(a, b), scale(out, LABEL_GAP)), aspect);
  return [stroke([from, to]), tick(a), tick(b), ...label(at, text)];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
