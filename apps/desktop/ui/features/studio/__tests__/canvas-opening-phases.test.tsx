import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { loadStudioCanvasKit } from '../runtime/canvaskit-loader.js';
import { createEditor, type Editor } from '@exec-studio/core/editor';
import { createCanvasPerformanceProbe } from '../runtime/canvas-performance-probe.js';
import * as qa from '../runtime/useCanvasPerformanceProbeForQa.js';
import * as ordinary from '../runtime/useCanvasPerformanceProbe.js';
import type { PerformanceClock } from '../model/canvas-performance.js';

type CanvasKit = Awaited<ReturnType<typeof loadStudioCanvasKit>>;
type Owner = ReturnType<typeof qa.useCanvasPerformanceProbeForQa>['probe'];
type OpeningObserver = (probe: Owner | null, promise: Promise<CanvasKit> | null, editor: Editor | null) => void;
// Keep the old-code run behavioral: a missing observer leaves the readiness slots
// unobserved rather than making the baseline fail at module import.
const observe = (qa as unknown as { useCanvasOpeningPhasesForQa?: OpeningObserver })
  .useCanvasOpeningPhasesForQa ?? (() => {});
const observeOrdinary = (ordinary as unknown as { useCanvasOpeningPhases?: OpeningObserver })
  .useCanvasOpeningPhases ?? (() => {});
function deferred() {
  let resolve!: (kit: CanvasKit) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<CanvasKit>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const kit = {} as CanvasKit;
let root: Root;
let container: HTMLDivElement;
let editor: Editor;
let owner: Owner;
let now = 10;
let renderPhases: unknown[];
const phases = (probe: Pick<Owner, 'serialize'> = owner) => JSON.parse(probe.serialize()).openingPhases;
function View({ paneKey = 'pane', promise, ready = false }: {
  paneKey?: string; promise: Promise<CanvasKit> | null; ready?: boolean;
}) {
  const measured = qa.useCanvasPerformanceProbeForQa(paneKey);
  owner = measured.probe;
  renderPhases.push(phases(owner));
  observe(owner, promise, ready ? editor : null);
  return null;
}
const render = async (node: ReactNode) => { await act(async () => root.render(node)); };
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  now = 10;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  editor = createEditor({ getViewportSize: () => ({ width: 1200, height: 800 }) });
  renderPhases = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  editor.dispose();
  container.remove();
  vi.restoreAllMocks();
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

test.each(['canvasKit', 'session'] as const)('%s completion first uses the existing pane clock and only records after commit', async first => {
  const prepared = deferred();
  await render(<View promise={prepared.promise} />);
  expect(phases()).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
  expect(renderPhases[0]).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
  now = 40;
  if (first === 'canvasKit') await act(async () => prepared.resolve(kit));
  else await render(<View promise={prepared.promise} ready />);
  expect(phases()).toEqual(first === 'canvasKit'
    ? { canvasKitReadyMs: 30, sessionReadyMs: null }
    : { canvasKitReadyMs: null, sessionReadyMs: 30 });
  now = 70;
  if (first === 'canvasKit') await render(<View promise={prepared.promise} ready />);
  else await act(async () => prepared.resolve(kit));
  expect(phases()).toEqual(first === 'canvasKit'
    ? { canvasKitReadyMs: 30, sessionReadyMs: 60 }
    : { canvasKitReadyMs: 60, sessionReadyMs: 30 });
  const frozen = phases();
  now = 100;
  await render(<View promise={prepared.promise} ready />);
  expect(phases()).toEqual(frozen);
  expect(JSON.parse(owner.serialize())).toMatchObject({ firstFlush: null, samples: [], metric: 'canvaskit-flush-submission' });
});

test('a rejected promise is handled and a later successful captured preparation records once', async () => {
  const failed = deferred();
  await render(<View promise={failed.promise} />);
  expect(phases()).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
  now = 30;
  await act(async () => failed.reject(new Error('fixture preparation failed')));
  expect(phases()).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
  now = 40;
  const replacement = deferred();
  await render(<View promise={replacement.promise} ready />);
  now = 60;
  await act(async () => replacement.resolve(kit));
  expect(phases()).toEqual({ canvasKitReadyMs: 50, sessionReadyMs: 30 });
});

test('same-pane surface reseeding preserves readiness, first-flush stamp and retired surface fences', async () => {
  const prepared = deferred();
  await render(<View promise={prepared.promise} ready />);
  now = 30;
  await act(async () => prepared.resolve(kit));
  const observed = phases();
  expect(observed).toEqual({ canvasKitReadyMs: 20, sessionReadyMs: 0 });
  const canvas = document.createElement('canvas');
  const first = owner.surface(editor);
  now = 50;
  await act(async () => { first.onSurfaceReady(canvas); first.onPresented({ renderVersion: 0, sceneVersion: 0 }); });
  const flush = JSON.parse(owner.serialize()).firstFlush;
  expect(flush).toMatchObject({ startedMs: 10, presentedMs: 50, elapsedMs: 40 });
  now = 90;
  const second = owner.surface(editor);
  await act(async () => { second.onSurfaceReady(canvas); second.onPresented({ renderVersion: 1, sceneVersion: 0 }); });
  expect(phases()).toEqual(observed);
  expect(JSON.parse(owner.serialize()).firstFlush).toEqual(flush);
  const report = owner.serialize();
  first.onPresented({ renderVersion: 99, sceneVersion: 99 });
  expect(owner.serialize()).toBe(report);
});

test('promise replacement, pane replacement and unmount fence late readiness delivery', async () => {
  const stale = deferred();
  const replacement = deferred();
  await render(<View promise={stale.promise} />);
  await render(<View promise={replacement.promise} />);
  now = 30;
  await act(async () => stale.resolve(kit));
  expect(phases()).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
  const old = owner;
  const next = deferred();
  now = 40;
  await render(<View paneKey="new-pane" promise={next.promise} />);
  expect(owner).not.toBe(old);
  expect(old.getSnapshot().state).toBe('retired');
  const oldReport = old.serialize();
  now = 50;
  await act(async () => replacement.resolve(kit));
  expect(old.serialize()).toBe(oldReport);
  expect(phases()).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
  await act(async () => root.unmount());
  const retired = owner.serialize();
  now = 70;
  await act(async () => next.resolve(kit));
  expect(owner.serialize()).toBe(retired);
});

test('the two probe slots accept only the first finite nonnegative elapsed value and ignore retirement', () => {
  const clock: PerformanceClock = { now: () => now, frame: () => 0, cancelFrame: () => {}, timer: () => 0, cancelTimer: () => {} };
  const probe = createCanvasPerformanceProbe(10, false, clock);
  const prepared = (probe as typeof probe & { prepared?: (kind: 'canvasKit' | 'session') => void }).prepared;
  for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, 9]) { now = invalid; prepared?.('canvasKit'); }
  expect(phases(probe)).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
  now = 42;
  prepared?.('canvasKit');
  now = 60;
  prepared?.('canvasKit');
  expect(phases(probe)).toEqual({ canvasKitReadyMs: 32, sessionReadyMs: null });
  probe.retire();
  prepared?.('session');
  expect(phases(probe)).toEqual({ canvasKitReadyMs: 32, sessionReadyMs: null });
});

test('the ordinary bundle selector is inert even when passed ready inputs', async () => {
  function Ordinary() {
    const measured = qa.useCanvasPerformanceProbeForQa('ordinary-control');
    owner = measured.probe;
    observeOrdinary(owner, Promise.resolve(kit), editor);
    return null;
  }
  await render(<Ordinary />);
  expect(phases()).toEqual({ canvasKitReadyMs: null, sessionReadyMs: null });
});
