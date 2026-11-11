import { describe, expect, test } from 'vitest';
import type { BoardOp, Point } from '../board.js';
import { expandOp, isControl } from '../macros.js';
import type { Primitive } from '../primitives.js';

const WIDE = 16 / 10;
const strokes = (marks: readonly Primitive[]) =>
  marks.filter((m): m is Extract<Primitive, { kind: 'stroke' }> => m.kind === 'stroke');

/** Distance in pixels on a surface `aspect` wide and 1 tall. */
const px = (a: Point, b: Point, aspect = WIDE) => Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]);

describe('expandOp: primitives', () => {
  test('a line, trace and underline are one stroke; an arrow has a head', () => {
    for (const op of ['line', 'trace', 'underline'] as const) {
      const mark = expandOp({ op, from: [0.1, 0.2], to: [0.5, 0.6] }, WIDE)[0]!;
      expect(mark).toEqual({ kind: 'stroke', points: [[0.1, 0.2], [0.5, 0.6]] });
    }
    const arrow = expandOp({ op: 'arrow', from: [0.1, 0.2], to: [0.5, 0.6] }, WIDE)[0]!;
    expect(arrow).toMatchObject({ kind: 'stroke', head: true });
  });

  test('a polygon and a rect are closed strokes; a polyline is open', () => {
    const points: Point[] = [[0.1, 0.1], [0.3, 0.1], [0.2, 0.3]];
    expect(expandOp({ op: 'polygon', points }, WIDE)[0]).toMatchObject({ closed: true });
    expect(expandOp({ op: 'polyline', points }, WIDE)[0]).not.toHaveProperty('closed');
    const rect = expandOp({ op: 'rect', rect: [0.1, 0.2, 0.3, 0.4] }, WIDE)[0]!;
    if (rect.kind !== 'stroke') throw new Error('expected a stroke');
    expect(rect.closed).toBe(true);
    const expected: Point[] = [[0.1, 0.2], [0.4, 0.2], [0.4, 0.6], [0.1, 0.6]];
    rect.points.forEach((point, i) => {
      expect(point[0]).toBeCloseTo(expected[i]![0], 9);
      expect(point[1]).toBeCloseTo(expected[i]![1], 9);
    });
  });

  test('text and label differ only in style; a pointer keeps an optional label', () => {
    expect(expandOp({ op: 'text', at: [0.5, 0.5], text: 'A' }, WIDE)[0]).toMatchObject({ style: 'text' });
    expect(expandOp({ op: 'label', at: [0.5, 0.5], text: 'A' }, WIDE)[0]).toMatchObject({ style: 'label' });
    expect(expandOp({ op: 'pointer', at: [0.5, 0.5] }, WIDE)[0]).not.toHaveProperty('label');
    expect(expandOp({ op: 'pointer', at: [0.5, 0.5], label: 'Here' }, WIDE)[0]).toMatchObject({ label: 'Here' });
  });

  test('a ring circles with equal room on every side in pixels', () => {
    const ring = expandOp({ op: 'ring', rect: [0.4, 0.4, 0.2, 0.2] }, WIDE)[0]!;
    if (ring.kind !== 'ellipse') throw new Error('expected an ellipse');
    const _x = ring.rect;
    const x = _x[0]!;
    const y = _x[1]!;
    const w = _x[2]!;
    const h = _x[3]!;
    expect((0.4 - x) * WIDE).toBeCloseTo(0.4 - y, 6);
    expect(w).toBeGreaterThan(0.2);
    expect(h).toBeGreaterThan(0.2);
  });

  test('erase and clear draw nothing and are the only control operations', () => {
    expect(expandOp({ op: 'erase', target: 'a' }, WIDE)).toEqual([]);
    expect(expandOp({ op: 'clear' }, WIDE)).toEqual([]);
    expect(isControl({ op: 'clear' })).toBe(true);
    expect(isControl({ op: 'erase', target: 'a' })).toBe(true);
    expect(isControl({ op: 'line', from: [0, 0], to: [1, 1] })).toBe(false);
  });
});

describe('expandOp: macros', () => {
  const segment = { from: [0.2, 0.6] as Point, to: [0.5, 0.6] as Point };

  test('a square on a segment is square in pixels on a wide surface', () => {
    const square = strokes(expandOp({ op: 'square_on_segment', ...segment, side: 'left' }, WIDE))[0]!;
    const _a = square.points;
    const a = _a[0]!;
    const b = _a[1]!;
    const c = _a[2]!;
    const d = _a[3]!;
    const side = px(a, b);
    for (const [p, q] of [[b, c], [c, d], [d, a]] as const) expect(px(p, q)).toBeCloseTo(side, 6);
    expect(px(a, c)).toBeCloseTo(side * Math.SQRT2, 6);
    expect(square.closed).toBe(true);
  });

  test('left of a rightward segment is above it, right is below it', () => {
    const above = strokes(expandOp({ op: 'square_on_segment', ...segment, side: 'left' }, WIDE))[0]!;
    const below = strokes(expandOp({ op: 'square_on_segment', ...segment, side: 'right' }, WIDE))[0]!;
    expect(above.points[2]![1]).toBeLessThan(0.6);
    expect(below.points[2]![1]).toBeGreaterThan(0.6);
  });

  test('the square keeps its two base corners exactly and labels its center', () => {
    const marks = expandOp({ op: 'square_on_segment', ...segment, side: 'right', label: 'area 9' }, WIDE);
    const square = strokes(marks)[0]!;
    expect(square.points[0]).toEqual(segment.from);
    expect(square.points[1]).toEqual(segment.to);
    const text = marks.find((m) => m.kind === 'text');
    expect(text).toMatchObject({ text: 'area 9', style: 'label' });
    if (text?.kind !== 'text') throw new Error('expected a label');
    expect(text.at[0]).toBeCloseTo(0.35, 6);
    expect(text.at[1]).toBeGreaterThan(0.6);
  });

  test('an angle arc stays at one radius from the vertex and ends on the arms', () => {
    const op: BoardOp = { op: 'angle_arc', vertex: [0.3, 0.6], from: [0.6, 0.6], to: [0.3, 0.3] };
    const arc = strokes(expandOp(op, WIDE))[0]!;
    const radii = arc.points.map((p) => px(p, [0.3, 0.6]));
    for (const r of radii) expect(r).toBeCloseTo(radii[0]!, 6);
    // The arm directions are right (angle 0) and up: the arc starts on the first arm.
    expect(arc.points[0]![1]).toBeCloseTo(0.6, 6);
    expect(arc.points[0]![0]).toBeGreaterThan(0.3);
    const last = arc.points[arc.points.length - 1]!;
    expect(last[0]).toBeCloseTo(0.3, 6);
    expect(last[1]).toBeLessThan(0.6);
  });

  test('an angle arc takes the shorter way round', () => {
    // Arms at +170 and -170 degrees are 20 degrees apart through 180, not 340 the long way.
    const op: BoardOp = { op: 'angle_arc', vertex: [0.5, 0.5], from: [0.2, 0.45], to: [0.2, 0.55] };
    const arc = strokes(expandOp(op, 1))[0]!;
    for (const [x] of arc.points) expect(x).toBeLessThan(0.5);
  });

  test('a right angle mark is a small corner between the two arms', () => {
    const op: BoardOp = { op: 'right_angle', vertex: [0.2, 0.6], from: [0.6, 0.6], to: [0.2, 0.2] };
    const mark = strokes(expandOp(op, 1))[0]!;
    expect(mark.points).toHaveLength(3);
    const _a = mark.points;
    const a = _a[0]!;
    const corner = _a[1]!;
    const b = _a[2]!;
    expect(px(a, [0.2, 0.6], 1)).toBeCloseTo(px(b, [0.2, 0.6], 1), 6);
    expect(corner[0]).toBeCloseTo(a[0], 6);
    expect(corner[1]).toBeCloseTo(b[1], 6);
  });

  test('a brace spans the segment and bulges most in the middle', () => {
    const marks = expandOp({ op: 'brace', ...segment, label: '4' }, WIDE);
    const brace = strokes(marks)[0]!;
    expect(brace.points[0]).toEqual(segment.from);
    expect(brace.points[brace.points.length - 1]![0]).toBeCloseTo(0.5, 6);
    const offsets = brace.points.map((p) => p[1] - 0.6);
    expect(offsets[0]).toBeCloseTo(0, 6);
    expect(offsets[offsets.length - 1]).toBeCloseTo(0, 6);
    expect(Math.max(...offsets)).toBe(offsets[Math.floor(offsets.length / 2)]);
    expect(offsets.every((o) => o >= -1e-9)).toBe(true);
    expect(marks.some((m) => m.kind === 'text')).toBe(true);
  });

  test('a dimension is a line, two end ticks across it, and its value', () => {
    const marks = expandOp({ op: 'dimension', ...segment, label: '4 cm' }, WIDE);
    expect(strokes(marks)).toHaveLength(3);
    const _line = strokes(marks);
    const line = _line[0]!;
    const tickA = _line[1]!;
    const tickB = _line[2]!;
    expect(line.points).toEqual([segment.from, segment.to]);
    // Ticks run across the segment, so they are vertical for a horizontal one.
    for (const tick of [tickA, tickB]) expect(tick.points[0]![0]).toBeCloseTo(tick.points[1]![0], 6);
    expect(marks.find((m) => m.kind === 'text')).toMatchObject({ text: '4 cm' });
  });

  test('every macro output is finite', () => {
    const ops: BoardOp[] = [
      { op: 'square_on_segment', ...segment, side: 'left' },
      { op: 'angle_arc', vertex: [0.3, 0.6], from: [0.6, 0.6], to: [0.3, 0.3] },
      { op: 'right_angle', vertex: [0.3, 0.6], from: [0.6, 0.6], to: [0.3, 0.3] },
      { op: 'brace', ...segment },
      { op: 'dimension', ...segment, label: 'x' },
    ];
    for (const op of ops) {
      for (const mark of expandOp(op, WIDE)) {
        const points = mark.kind === 'stroke' ? mark.points : mark.kind === 'text' ? [mark.at] : [];
        for (const [x, y] of points) {
          expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
        }
      }
    }
  });
});
