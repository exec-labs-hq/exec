import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { SceneEvent } from '../../../platform/tauri/teach.js';
import { OverlayApp } from '../components/OverlayApp.js';
import { StageApp } from '../components/StageApp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  scene: null as ((event: SceneEvent) => void) | null,
  fade: null as (() => void) | null,
  followUps: null as ((followUps: string[]) => void) | null,
  snapshot: { scenes: [] as SceneEvent[], followUps: [] as string[] },
  openConsole: vi.fn(async (): Promise<void> => undefined),
  ask: vi.fn(async (_text: string): Promise<void> => undefined),
}));
vi.mock('../../../platform/tauri/teach.js', () => ({
  onScene: async (handler: (event: SceneEvent) => void) => { native.scene = handler; return () => undefined; },
  onFade: async (handler: () => void) => { native.fade = handler; return () => undefined; },
  onFollowUps: async (handler: (followUps: string[]) => void) => { native.followUps = handler; return () => undefined; },
  teachAsk: native.ask,
  teachOpenConsole: native.openConsole,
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
  native.followUps = null;
  native.snapshot = { scenes: [], followUps: [] };
  native.openConsole.mockReset().mockResolvedValue(undefined);
  native.ask.mockReset().mockResolvedValue(undefined);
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

test('the Stage keeps its Board after the lesson ends and steps back through the lesson', async () => {
  await mount(<StageApp />);
  expect(host.querySelector('header')?.textContent).toBe('');
  expect(host.textContent).not.toContain('Exec lesson');
  await act(async () => { native.scene?.(scene(0, 'First.')); });
  await act(async () => { native.scene?.({ ...scene(1, 'Second.'), startedAt: 11_000 }); });
  await frames(2500);
  expect(host.querySelector('header')?.textContent).toBe('');
  expect(host.querySelector('[role=status]')?.textContent).toBe('Second.');
  expect(host.textContent).toContain('2 / 3');

  await act(async () => { native.fade?.(); });
  await frames(1500);
  expect(host.querySelector('svg path'), 'the Board is kept when the lesson ends').not.toBeNull();

  const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  expect(button('Next step').disabled).toBe(true);
  await act(async () => { button('Previous step').click(); });
  expect(host.querySelector('[role=status]')?.textContent).toBe('First.');
  expect(host.textContent).toContain('1 / 3');
  expect(button('Previous step').disabled).toBe(true);
  await act(async () => { button('Next step').click(); });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Second.');
  await act(async () => { button('Open in Exec').click(); });
  expect(native.openConsole).toHaveBeenCalledTimes(1);
});

test('the arrow keys step through the lesson too', async () => {
  await mount(<StageApp />);
  await act(async () => { native.scene?.(scene(0, 'First.')); });
  await act(async () => { native.scene?.({ ...scene(1, 'Second.'), startedAt: 10_500 }); });
  await frames(1500);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); });
  expect(host.querySelector('[role=status]')?.textContent).toBe('First.');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Second.');
});

test('the Stage hydrates from teachSnapshot and keeps follow-ups sent before Step 0 until a new lesson arrives', async () => {
  native.snapshot = { scenes: [scene(0, 'Already drawn.')], followUps: ['Why side B?'] };
  await mount(<StageApp />);
  await frames(50);
  expect(host.querySelector('[role=status]')?.textContent).toBe('Already drawn.');
  expect(host.textContent).toContain('Why side B?');
  await act(async () => { native.scene?.({ ...scene(0, 'New lesson.'), lessonId: 'L2' }); });
  expect(host.textContent).not.toContain('Why side B?');
});

test('two text marks placed at the same point are shifted to distinct vertical positions', async () => {
  await mount(<StageApp />);
  await act(async () => {
    native.scene?.(scene(0, 'Two labels.', {
      ops: [
        { op: 'text', at: [0.5, 0.3], text: 'First phrase' },
        { op: 'text', at: [0.5, 0.3], text: 'Second phrase' },
      ],
    }));
  });
  await frames(1500);
  const spans = Array.from(host.querySelectorAll('[data-testid=board-surface] span'));
  expect(spans).toHaveLength(2);
  expect(spans[0]?.getAttribute('style')).not.toBe(spans[1]?.getAttribute('style'));
});

const labelText = (n: number): string => `Label number ${n} here`;

test('twelve labels at the centre of the Board spread out, stay on the Board and never share a point', async () => {
  await mount(<StageApp />);
  await act(async () => {
    native.scene?.(scene(0, 'Many labels.', {
      ops: Array.from({ length: 12 }, (_, n) => ({ op: 'label' as const, at: [0.5, 0.5] as [number, number], text: labelText(n) })),
    }));
  });
  await frames(1500);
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


const stageButton = (name: string): HTMLButtonElement => host.querySelector(`button[aria-label="${name}"]`)!;
const retry = (): HTMLButtonElement => [...host.querySelectorAll('button')].find(button => button.textContent === 'Try again')!;
const startStage = async (): Promise<void> => {
  native.snapshot = { scenes: [scene(0, 'Your lesson.')], followUps: ['Why side B?'] };
  await mount(<StageApp />);
};
function waiting() {
  let resolve!: () => void; let reject!: (reason: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

test('failed Open in Exec shows an in-board canonical notice and can retry', async () => {
  native.openConsole.mockRejectedValueOnce(new Error('secret native detail'));
  await startStage();
  await act(async () => stageButton('Open in Exec').click());
  const notice = host.querySelector('[data-error-notice]');
  expect(notice).not.toBeNull();
  expect(notice?.querySelector('[role=alert]')?.textContent).toContain("Couldn't open Exec");
  expect(notice?.parentElement?.querySelector('[data-testid=board-surface]')).not.toBeNull();
  expect(host.querySelector('footer [data-error-notice]')).toBeNull();
  expect(host.textContent).not.toContain('secret native detail');
  await act(async () => retry().click());
  expect(native.openConsole).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-error-notice]')).toBeNull();
});

test('pending Open disables both actions, announces busy, and admits only one request', async () => {
  const pending = waiting(); native.openConsole.mockReturnValueOnce(pending.promise);
  await startStage();
  await act(async () => { stageButton('Open in Exec').click(); stageButton('Open in Exec').click(); stageButton('Why side B?').click(); });
  expect(stageButton('Open in Exec').disabled).toBe(true);
  expect(stageButton('Open in Exec').getAttribute('aria-busy')).toBe('true');
  expect(stageButton('Why side B?').disabled).toBe(true);
  expect(native.openConsole).toHaveBeenCalledTimes(1);
  expect(native.ask).not.toHaveBeenCalled();
  await act(async () => pending.resolve());
  expect(stageButton('Open in Exec').disabled).toBe(false);
});

test('a rejected Open from a previous lesson cannot alter the new lesson', async () => {
  const pending = waiting(); native.openConsole.mockReturnValueOnce(pending.promise);
  await startStage(); await act(async () => stageButton('Open in Exec').click());
  await act(async () => native.scene?.({ ...scene(0, 'New lesson.'), lessonId: 'L2' }));
  expect(stageButton('Open in Exec').disabled).toBe(false);
  await act(async () => pending.reject(new Error('previous lesson failure')));
  expect(host.querySelector('[data-error-notice]')).toBeNull();
  await act(async () => stageButton('Open in Exec').click());
  expect(native.openConsole).toHaveBeenCalledTimes(2);
});

test('an Open rejection after unmount cannot attach to a newly mounted Stage', async () => {
  const pending = waiting(); native.openConsole.mockReturnValueOnce(pending.promise);
  await startStage(); await act(async () => stageButton('Open in Exec').click());
  await act(async () => root.render(null));
  await startStage();
  await act(async () => pending.reject(new Error('unmounted action failure')));
  expect(host.querySelector('[data-error-notice]')).toBeNull();
  expect(stageButton('Open in Exec').disabled).toBe(false);
});

test('a failed follow-up can retry the exact question and blocks Open during retry', async () => {
  const pending = waiting(); native.ask.mockRejectedValueOnce(new Error('raw invocation detail')).mockReturnValueOnce(pending.promise);
  await startStage(); await act(async () => stageButton('Why side B?').click());
  expect(host.querySelector('[data-error-notice]')?.textContent).toContain("Couldn't ask that question");
  expect(host.textContent).not.toContain('raw invocation detail');
  await act(async () => retry().click());
  expect(stageButton('Open in Exec').disabled).toBe(true);
  expect(stageButton('Why side B?').disabled).toBe(true);
  await act(async () => stageButton('Open in Exec').click());
  expect(native.openConsole).not.toHaveBeenCalled();
  expect(native.ask.mock.calls).toEqual([['Why side B?'], ['Why side B?']]);
  await act(async () => pending.resolve());
  expect(host.querySelector('[data-error-notice]')).toBeNull();
});
