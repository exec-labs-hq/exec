import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { loadStudioCanvasKit } from '../runtime/canvaskit-loader.js';
import type { Editor } from '@exec-studio/core/editor';
import type { CanvasSurfaceHandle } from '@exec-studio/input';
import { useCanvasSurface } from '../runtime/useCanvasSurface.js';

type Options = Parameters<typeof useCanvasSurface>[0];
type CanvasKit = Awaited<ReturnType<typeof loadStudioCanvasKit>>;
const driver = vi.hoisted(() => ({
  order: [] as string[], retire: null as (() => void) | null,
  present: null as Parameters<CanvasSurfaceHandle['mount']>[1]['onPresented'] | null,
  kit: null as Promise<CanvasKit> | null,
}));
vi.mock('../runtime/canvaskit-loader.js', () => ({ loadStudioCanvasKit: () => driver.kit }));
vi.mock('@exec-studio/input', () => ({
  createCanvasInput: () => ({ attach: vi.fn(), detach: () => driver.order.push('detach'),
    settleInteractions: vi.fn(), onCursorChange: () => () => {}, onContextMenu: () => () => {} }),
  createCanvasSurface: () => ({
    mount(_canvas: HTMLCanvasElement, options: Parameters<CanvasSurfaceHandle['mount']>[1]) {
      driver.order.push('mount'); driver.present = options.onPresented;
      options.onPresented?.({ renderVersion: 3, sceneVersion: 2 });
    },
    unmount: () => driver.order.push('unmount'), requestRender: vi.fn(),
  }),
}));
let root: Root;
let container: HTMLDivElement;
let resolveKit: (kit: CanvasKit) => void;
function View({ options }: { options: Options }) {
  const canvas = useCanvasSurface(options);
  return <canvas ref={canvas} />;
}
function options(): Options {
  const paint = { r: 0, g: 0, b: 0, a: 1 };
  return {
    editor: {} as Editor, colorSpace: 'srgb',
    theme: { getPresentationTheme: () => ({ floor: paint,
      rulers: { background: paint, tick: paint, text: paint, label: paint } }),
      registerRepaint: () => () => {} },
    getCanEdit: () => true, isFocused: () => true, showRulers: false, obstacles: [],
    onActivate: vi.fn(), onContextMenu: vi.fn(), onImport: vi.fn(), onInputChange: vi.fn(),
    onInput: vi.fn(), onError: vi.fn(),
    registerInput(_input, retire) { driver.retire = retire; return () => {}; },
    onSurfaceReady: () => driver.order.push('ready'),
    onPresented: () => driver.order.push('presented'),
    onSurfaceRetired: () => driver.order.push('retired'),
  };
}
beforeEach(() => {
  driver.order.length = 0; driver.retire = null; driver.present = null;
  driver.kit = new Promise<CanvasKit>(resolve => { resolveKit = resolve; });
  container = document.createElement('div'); document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function ready() { await act(async () => { resolveKit({} as CanvasKit); await driver.kit; }); }

test('captured owner receives Ready before initial flush and retires before disposal', async () => {
  await act(async () => root.render(<View options={options()} />));
  await ready();
  expect(driver.order).toEqual(['ready', 'mount', 'presented']);
  await act(async () => driver.retire?.());
  expect(driver.order).toEqual(['ready', 'mount', 'presented', 'retired', 'detach', 'unmount']);
  driver.present?.({ renderVersion: 4, sceneVersion: 2 });
  expect(driver.order.filter(value => value === 'presented')).toHaveLength(1);
  await act(async () => driver.retire?.());
  expect(driver.order.filter(value => value === 'retired')).toHaveLength(1);
});

test('a rerender never redirects callbacks from a live captured surface', async () => {
  const original = options();
  await act(async () => root.render(<View options={original} />));
  await ready();
  const replacement = { ...original, onPresented: vi.fn(), onSurfaceRetired: vi.fn() };
  await act(async () => root.render(<View options={replacement} />));
  driver.present?.({ renderVersion: 4, sceneVersion: 2 });
  await act(async () => driver.retire?.());
  expect(replacement.onPresented).not.toHaveBeenCalled();
  expect(replacement.onSurfaceRetired).not.toHaveBeenCalled();
  expect(driver.order.filter(value => value === 'presented')).toHaveLength(2);
  expect(driver.order.filter(value => value === 'retired')).toHaveLength(1);
});

test('native retirement before CanvasKit settles never calls Ready or presents later', async () => {
  await act(async () => root.render(<View options={options()} />));
  await act(async () => driver.retire?.());
  await ready();
  expect(driver.order).toEqual(['retired', 'detach', 'unmount']);
});


test('a failed retirement observer still releases the exact input and GPU owner once', async () => {
  const opts = options();
  const failure = new Error('fixture scene read failed');
  opts.onSurfaceRetired = () => { driver.order.push('retired'); throw failure; };
  await act(async () => root.render(<View options={opts} />));
  await ready();
  await act(async () => expect(() => driver.retire?.()).not.toThrow());
  expect(driver.order).toEqual(['ready', 'mount', 'presented', 'retired', 'detach', 'unmount']);
  expect(opts.onError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(opts.onInput).toHaveBeenLastCalledWith(null);
  await act(async () => driver.retire?.());
  expect(driver.order.filter(value => value === 'unmount')).toHaveLength(1);
});
