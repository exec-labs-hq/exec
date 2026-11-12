import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { SceneEvent } from '../../../platform/tauri/teach.js';
import { OverlayApp } from '../components/OverlayApp.js';
import { SavedLesson } from '../components/SavedLesson.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  scene: null as ((event: SceneEvent) => void) | null,
  fade: null as (() => void) | null,
  snapshot: { scenes: [] as SceneEvent[] },
}));
vi.mock('../../../platform/tauri/teach.js', () => ({
  onScene: async (handler: (event: SceneEvent) => void) => { native.scene = handler; return () => undefined; },
  onFade: async (handler: () => void) => { native.fade = handler; return () => undefined; },
  teachSnapshot: async () => native.snapshot,
}));

class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(): void {
    this.callback([{ contentRect: { width: 800, height: 500 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  disconnect(): void {}
  unobserve(): void {}
}
vi.stubGlobal('ResizeObserver', FakeResizeObserver);
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.setSystemTime(10_000);
  native.scene = null;
  native.fade = null;
  native.snapshot = { scenes: [] };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
});

const scene = (index: number, say: string, extra: Partial<SceneEvent['step']> = {}): SceneEvent => ({
  lessonId: 'L1', title: 'How lines work', index, total: 3, startedAt: 10_000, sayMs: 800,
  step: {
    id: `s${index}`, say, anchor: { type: 'board' },
    ops: [{ op: 'line', from: [0.1, 0.1], to: [0.6, 0.6], durMs: 400 }, { op: 'label', at: [0.5, 0.2], text: 'side B' }],
    ...extra,
  },
});

const mount = async (ui: React.JSX.Element): Promise<void> => {
  await act(async () => { root.render(ui); });
  await act(async () => { await Promise.resolve(); });
};
const frames = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

test('the overlay draws nothing until a lesson arrives, and never offers anything to click', async () => {
  await mount(<OverlayApp />);
  expect(host.querySelector('[data-testid=board-surface]')).toBeNull();
  expect(host.querySelector('button, a, input')).toBeNull();
});

test('a scene draws its marks as they come due and shows the caption', async () => {
  await mount(<OverlayApp />);
  await act(async () => { native.scene?.(scene(0, 'This side is B.')); });
  await frames(50);
  expect(host.querySelector('[role=status]')?.textContent).toBe('This side is B.');
  const path = host.querySelector('svg path');
  expect(path).not.toBeNull();
  expect(Number(path?.getAttribute('stroke-dashoffset'))).toBeGreaterThan(0.5);
  expect(host.textContent).not.toContain('side B');
  await frames(1500);
  expect(Number(host.querySelector('svg path')?.getAttribute('stroke-dashoffset'))).toBe(0);
  expect(host.textContent).toContain('side B');
});

test('the overlay fades everything when told, then draws nothing at all', async () => {
  await mount(<OverlayApp />);
  await act(async () => { native.scene?.(scene(0, 'Hello.')); });
  await frames(1500);
  await act(async () => { native.fade?.(); });
  await frames(1000);
  expect(host.querySelector('[data-testid=board-surface]')).toBeNull();
  expect(host.querySelector('[role=status]')).toBeNull();
});

/** A saved lesson of one board step with these marks, shown once its marks have finished drawing. */
const showBoard = async (ops: SceneEvent['step']['ops']): Promise<void> => {
  const board = JSON.stringify({ schema: 1, steps: [scene(0, 'Marks.', { ops }).step] });
  await mount(<SavedLesson lessonId="L1" title="Marks" load={async () => board} />);
  await frames(1500);
};

test('two text marks placed at the same point are shifted to distinct vertical positions', async () => {
  await showBoard([
    { op: 'text', at: [0.5, 0.3], text: 'First phrase' },
    { op: 'text', at: [0.5, 0.3], text: 'Second phrase' },
  ]);
  const spans = Array.from(host.querySelectorAll('[data-testid=board-surface] span'));
  expect(spans).toHaveLength(2);
  expect(spans[0]?.getAttribute('style')).not.toBe(spans[1]?.getAttribute('style'));
});

const labelText = (n: number): string => `Label number ${n} here`;

test("twelve labels at the centre of a saved lesson's Board spread out, stay on the Board and never share a point", async () => {
  await showBoard(Array.from({ length: 12 }, (_, n) => ({ op: 'label' as const, at: [0.5, 0.5] as [number, number], text: labelText(n) })));
  const spans = Array.from(host.querySelectorAll<HTMLElement>('[data-testid=board-surface] span'));
  expect(spans).toHaveLength(12);
  const points = spans.map((s) => [parseFloat(s.style.left), parseFloat(s.style.top)]);
  expect(new Set(points.map((p) => p.join(','))).size).toBe(12);
  for (const [x, y] of points) {
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(100);
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThan(100);
  }
});
