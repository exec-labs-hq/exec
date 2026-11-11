import { expect, test } from 'vitest';

import { layoutTextMarks, estimateTextBox } from '../layout.js';
import type { Mark } from '../scene.js';

const label = (n: number, text = `Native label number ${n} of twelve`): Mark => ({
  key: `l${n}`, seed: `l${n}`, progress: 1, opacity: 1,
  primitive: { kind: 'text', at: [0.5, 0.5], text, style: 'label' },
});
const at = (m: Mark): readonly [number, number] => (m.primitive.kind === 'text' ? m.primitive.at : [NaN, NaN]);

test('twelve 40 character labels at [.5,.5] on a 454x230 Board stay on it with no shared point', () => {
  const size = { width: 454, height: 230 };
  const marks = Array.from({ length: 12 }, (_, n) => label(n, `${'x'.repeat(30)} ${String(n).padStart(9, '0')}`));
  const out = layoutTextMarks(marks, size, false);
  const points = out.map((m) => at(m).join(','));
  expect(new Set(points).size).toBe(12);
  out.forEach((m) => {
    const box = estimateTextBox(m.primitive.kind === 'text' ? m.primitive.text : '', 'label', false);
    const [x, y] = at(m);
    expect(x * size.width - box.width / 2).toBeGreaterThanOrEqual(-0.5);
    expect(x * size.width + box.width / 2).toBeLessThanOrEqual(size.width + 0.5);
    expect(y * size.height - box.height / 2).toBeGreaterThanOrEqual(-0.5);
    expect(y * size.height + box.height / 2).toBeLessThanOrEqual(size.height + 0.5);
  });
});

test('the same marks and size always give the same layout', () => {
  const marks = Array.from({ length: 6 }, (_, n) => label(n));
  const size = { width: 480, height: 360 };
  expect(layoutTextMarks(marks, size, false)).toEqual(layoutTextMarks(marks, size, false));
});

test('a label may sit inside its own box but moves off a box edge', () => {
  const size = { width: 800, height: 500 };
  const box: Mark = { key: 'r', seed: 'r', progress: 1, opacity: 1, primitive: { kind: 'stroke', closed: true, points: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]] } };
  const inside = layoutTextMarks([box, label(0, 'Inside')], size, false);
  expect(at(inside[1] as Mark)).toEqual([0.5, 0.5]);
  const onEdge: Mark = { ...label(1, 'On the edge'), primitive: { kind: 'text', at: [0.2, 0.5], text: 'On the edge', style: 'label' } };
  expect(at(layoutTextMarks([box, onEdge], size, false)[1] as Mark)).not.toEqual([0.2, 0.5]);
});

test('marks are unchanged until the surface has a size', () => {
  const marks = [label(0), label(1)];
  expect(layoutTextMarks(marks, { width: 0, height: 0 }, false)).toBe(marks);
});


test('twelve actual service labels fit without estimated box intersections at the minimum Stage size', () => {
  const size = { width: 454, height: 230 };
  const marks = Array.from({ length: 12 }, (_, n) => label(n, `Service ${n}: background worker`));
  const out = layoutTextMarks(marks, size, false);
  const boxes = out.map(mark => {
    const text = mark.primitive.kind === 'text' ? mark.primitive.text : '';
    const box = estimateTextBox(text, 'label', false);
    const [x, y] = at(mark);
    return { x: x * size.width - box.width / 2, y: y * size.height - box.height / 2, ...box };
  });
  for (const [i, a] of boxes.entries()) {
    expect(a.x).toBeGreaterThanOrEqual(0); expect(a.x + a.width).toBeLessThanOrEqual(size.width);
    expect(a.y).toBeGreaterThanOrEqual(0); expect(a.y + a.height).toBeLessThanOrEqual(size.height);
    for (const b of boxes.slice(i + 1)) {
      expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height).toBe(false);
    }
  }
});

test('plain Stage text stays inside its adequate diagram boxes at the minimum canvas width', () => {
  const size = { width: 454, height: 230 };
  const marks: Mark[] = [
    { key: 'box-a', seed: 'a', progress: 1, opacity: 1, primitive: { kind: 'stroke', closed: true, points: [[0.05, 0.3], [0.3, 0.3], [0.3, 0.7], [0.05, 0.7]] } },
    { key: 'box-b', seed: 'b', progress: 1, opacity: 1, primitive: { kind: 'stroke', closed: true, points: [[0.6, 0.3], [0.94, 0.3], [0.94, 0.7], [0.6, 0.7]] } },
    { ...label(0), primitive: { kind: 'text', style: 'text', text: 'Coding agent', at: [0.175, 0.5] } },
    { ...label(1), primitive: { kind: 'text', style: 'text', text: 'Live explanation', at: [0.77, 0.5] } },
  ];
  const out = layoutTextMarks(marks, size, false);
  for (const [index, x] of [[2, 0.175], [3, 0.77]] as const) {
    expect(at(out[index] as Mark)[0]).toBeCloseTo(x);
    expect(at(out[index] as Mark)[1]).toBeCloseTo(0.5);
  }
});


test('a crowded shape diagram keeps its original label association instead of grid reflow', () => {
  const shape: Mark = { key: 'box', seed: 'box', progress: 1, opacity: 1, primitive: {
    kind: 'stroke', closed: true, points: [[0.05, 0.05], [0.1, 0.05], [0.1, 0.1], [0.05, 0.1]],
  } };
  const marks = [shape, ...Array.from({ length: 12 }, (_, n) => label(n, `Service ${n}: background worker`))];
  const out = layoutTextMarks(marks, { width: 454, height: 230 }, false);
  expect(out[0]).toBe(shape);
  expect(at(out[1] as Mark)).toEqual([0.5, 0.5]);
});
