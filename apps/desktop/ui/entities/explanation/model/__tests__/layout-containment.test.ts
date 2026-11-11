import { expect, test } from 'vitest';

import { layoutTextMarks } from '../layout.js';
import { measure, metricsFor } from '../textMetrics.js';
import type { Mark } from '../scene.js';

const size = { width: 736, height: 412 };
const rect = (n: string, [x, y, w, h]: readonly [number, number, number, number]): Mark => ({
  key: n, seed: n, progress: 1, opacity: 1,
  primitive: { kind: 'stroke', closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] },
});
const text = (n: string, t: string, at: readonly [number, number]): Mark => ({
  key: n, seed: n, progress: 1, opacity: 1, primitive: { kind: 'text', style: 'text', text: t, at },
});
const boxes = [rect('a', [0.05, 0.2, 0.2, 0.6]), rect('b', [0.28, 0.2, 0.4, 0.6]), rect('c', [0.71, 0.2, 0.24, 0.6])];
const words: readonly [string, readonly [number, number]][] = [
  ['27 checks passed, hold the branch', [0.3, 0.4]],
  ['Hook failed, code 127', [0.3, 0.5]],
  ['Top risk: account isolation', [0.3, 0.6]],
];

const label = (n: string, t: string, at: readonly [number, number]): Mark => ({ ...text(n, t, at), primitive: { kind: 'text', style: 'label', text: t, at } });
const recorded = (): Mark[] => [
  ...boxes,
  label('h1', 'Projects and workspaces', [0.15, 0.15]),
  label('h2', 'Chat: repo audit run 16', [0.48, 0.15]),
  label('h3', 'vox file list', [0.83, 0.15]),
  ...words.map(([t, at], i) => text(`t${i}`, t, at)),
  label('in', 'exec-voice-feature', [0.15, 0.5]),
];

interface Placed { readonly mark: Mark; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly lines: number }

/** Pixel boxes of every text mark as the renderer will draw them: at the laid-out centre, no wider than its hint. */
function placed(s: { width: number; height: number }): Placed[] {
  return layoutTextMarks(recorded(), s, false).flatMap((mark) => {
    const p = mark.primitive;
    if (p.kind !== 'text') return [];
    const m = metricsFor(p.style, s);
    const hint = (p.maxWidth ?? Infinity) * s.width;
    const box = measure(p.text, m, Math.min(hint, 9999));
    const w = Math.min(box.width, hint);
    return [{ mark, x: p.at[0] * s.width - w / 2, y: p.at[1] * s.height - box.height / 2, w, h: box.height, lines: box.lines }];
  });
}
const inside = (a: Placed, r: { x: number; y: number; w: number; h: number }): boolean =>
  a.x >= r.x && a.y >= r.y && a.x + a.w <= r.x + r.w && a.y + a.h <= r.y + r.h;

function expectRecordedFits(s: { width: number; height: number }): void {
  const all = placed(s);
  expect(all).toHaveLength(7);
  const px = (f: readonly [number, number, number, number]) => ({ x: f[0] * s.width, y: f[1] * s.height, w: f[2] * s.width, h: f[3] * s.height });
  const [left, middle, right] = [px([0.05, 0.2, 0.2, 0.6]), px([0.28, 0.2, 0.4, 0.6]), px([0.71, 0.2, 0.24, 0.6])];
  const textOf = (t: string): Placed => all.find((a) => a.mark.primitive.kind === 'text' && a.mark.primitive.text === t) as Placed;
  for (const q of words) expect(inside(textOf(q[0]), middle), q[0]).toBe(true);
  expect(inside(textOf('exec-voice-feature'), left)).toBe(true);
  // Headers sit wholly above their own box and on the board, and wrapped ones stay readable (at most two lines).
  for (const [t, box] of [['Projects and workspaces', left], ['Chat: repo audit run 16', middle], ['vox file list', right]] as const) {
    const h = textOf(t);
    expect(h.y, t).toBeGreaterThanOrEqual(0);
    expect(h.y + h.h, t).toBeLessThanOrEqual(box.y);
    expect(h.x, t).toBeGreaterThanOrEqual(0);
    expect(h.x + h.w, t).toBeLessThanOrEqual(s.width);
    expect(h.lines, t).toBeLessThanOrEqual(2);
  }
  for (const [i, a] of all.entries()) {
    for (const b of all.slice(i + 1)) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
  }
}

test('the exact recorded board fits at the 454x210 DOM surface of the 480x360 minimum window (456x212 canvas minus a 1px border)', () => {
  expectRecordedFits({ width: 454, height: 210 });
  const lines = placed({ width: 454, height: 210 }).filter((a) => a.mark.primitive.kind === 'text' && a.mark.primitive.style === 'text').map((a) => a.lines);
  expect(lines).toEqual([2, 1, 2]);
  // Heights measured from the real DOM at this size: quotes 44, 22, 44 (22px leading) and chips 20 or 36 (16px leading + 4px padding).
  const heights = placed({ width: 454, height: 210 }).map((a) => Math.round(a.h));
  expect(heights).toEqual([36, 20, 20, 44, 22, 44, 36]);
});
test('the exact recorded board fits at the default 736x412 canvas', () => expectRecordedFits({ width: 736, height: 412 }));
test('the exact recorded board fits at 480x360 and 454x230 canvases', () => {
  expectRecordedFits({ width: 480, height: 360 });
  expectRecordedFits({ width: 454, height: 230 });
});

test('content taller than its box keeps its box and anchor order but runs past the bottom, honestly', () => {
  const tiny = { width: 456, height: 100 };
  const mid = [rect('b', [0.28, 0.3, 0.4, 0.4]), ...words.map(([t, at], i) => text(`t${i}`, t, [at[0], 0.4 + i * 0.1]))];
  const out = layoutTextMarks(mid, tiny, false).slice(1).map((m) => (m.primitive.kind === 'text' ? m.primitive.at[1] : 0));
  expect(out[0]).toBeLessThan(out[1] as number);
  expect(out[1]).toBeLessThan(out[2] as number);
  expect((out[0] as number) * tiny.height).toBeGreaterThanOrEqual(0.3 * tiny.height);
  expect((out[2] as number) * tiny.height).toBeGreaterThan(0.7 * tiny.height);
});

test('nested containers pick the smallest rect', () => {
  const inner = rect('in', [0.3, 0.3, 0.2, 0.3]);
  const out = layoutTextMarks([rect('out', [0.05, 0.05, 0.9, 0.9]), inner, text('t', 'Inner words here', [0.4, 0.45])], size, false);
  const p = out[2]?.primitive;
  expect(p?.kind === 'text' ? (p.maxWidth ?? 1) * size.width : 0).toBeLessThanOrEqual(0.2 * size.width);
});

test('partly overlapping rects around the anchor are ambiguous and keep greedy placement', () => {
  const out = layoutTextMarks([rect('a', [0.1, 0.2, 0.4, 0.6]), rect('b', [0.4, 0.2, 0.4, 0.6]), text('t', 'Shared', [0.45, 0.5])], size, false);
  const p = out[2]?.primitive;
  expect(p?.kind === 'text' ? p.maxWidth : 1).toBeUndefined();
});

test('degenerate boxes and onScreen text get no containment', () => {
  const flat = rect('f', [0.1, 0.2, 0.0001, 0.6]);
  const plain = layoutTextMarks([flat, text('t', 'Hello', [0.1, 0.5])], size, false)[1]?.primitive;
  expect(plain?.kind === 'text' ? plain.maxWidth : 1).toBeUndefined();
  const over = layoutTextMarks([...boxes, text('t', 'Hello', [0.4, 0.5])], size, true)[3]?.primitive;
  expect(over?.kind === 'text' ? over.maxWidth : 1).toBeUndefined();
});
