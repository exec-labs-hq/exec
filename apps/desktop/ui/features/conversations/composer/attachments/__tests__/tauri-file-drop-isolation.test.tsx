import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import {
  registerCanvasDropPane,
  registerComposerDropZone,
} from '../../../../../platform/tauri/drop-zones.js';
import { isPositionOverCanvasPane, useTauriFileDrop } from '../runtime/useTauriFileDrop.js';

const tauriWindow = vi.hoisted(() => ({
  deliver: null as ((event: { payload: { type: string; paths?: string[]; position?: { x: number; y: number } } }) => void) | null,
  unlisten: vi.fn(),
  scaleFactor: 1,
}));

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({
    scaleFactor: async () => tauriWindow.scaleFactor,
    onScaleChanged: async () => () => {},
    onDragDropEvent: async (cb: typeof tauriWindow.deliver) => {
      tauriWindow.deliver = cb;
      return tauriWindow.unlisten;
    },
  }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvasPane: HTMLElement | undefined;
const cleanups: Array<() => void> = [];

afterEach(async () => {
  await act(async () => root?.unmount());
  while (cleanups.length > 0) cleanups.pop()?.();
  host?.remove();
  canvasPane?.remove();
  root = undefined;
  host = undefined;
  canvasPane = undefined;
  tauriWindow.deliver = null;
  tauriWindow.scaleFactor = 1;
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.clearAllMocks();
});

test('isPositionOverCanvasPane converts physical Retina/zoom coordinates via drop-zone registry and ignores hidden panes', () => {
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
  canvasPane = document.createElement('section');
  canvasPane.getBoundingClientRect = () => ({
    left: 500, top: 0, right: 1200, bottom: 800, width: 700, height: 800, x: 500, y: 0, toJSON: () => ({}),
  });
  document.body.append(canvasPane);
  cleanups.push(registerCanvasDropPane(canvasPane));

  // Physical (1200, 400) @ 2x DPR => CSS (600, 200) inside [500..1200, 0..800]
  expect(isPositionOverCanvasPane({ x: 1200, y: 400 })).toBe(true);
  // Physical (600, 400) @ 2x DPR => CSS (300, 200) in left Chat pane
  expect(isPositionOverCanvasPane({ x: 600, y: 400 })).toBe(false);

  // Under WebKit page zoom, devicePixelRatio (2.5) differs from native window.scaleFactor (2.0):
  // Physical x=1020 / 2.0 = CSS 510 (inside Canvas), whereas 1020 / 2.5 = 408 (would miss without scaleFactor!).
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2.5 });
  expect(isPositionOverCanvasPane({ x: 1020, y: 400 }, null, 2.0)).toBe(true);

  // Floating WorkspaceComposerDock inside the Canvas pane routes drops to Composer, not Canvas
  const dock = document.createElement('div');
  dock.getBoundingClientRect = () => ({
    left: 650, top: 640, right: 1050, bottom: 780, width: 400, height: 140, x: 650, y: 640, toJSON: () => ({}),
  });
  document.body.append(dock);
  const unregisterDock = registerComposerDropZone(dock);
  expect(isPositionOverCanvasPane({ x: 1600, y: 1400 }, null, 2.0)).toBe(false);
  unregisterDock();
  dock.remove();

  // Hidden/collapsed 0x0 canvas pane never intercepts drops
  canvasPane.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}),
  });
  expect(isPositionOverCanvasPane({ x: 0, y: 0 }, null, 2.0)).toBe(false);
});

test('useTauriFileDrop uses native window.scaleFactor and ignores hovers/drops over a registered Canvas pane', async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  tauriWindow.scaleFactor = 2;
  // Simulate zoomed webview where DPR != native scaleFactor
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2.5 });

  canvasPane = document.createElement('section');
  canvasPane.getBoundingClientRect = () => ({
    left: 500, top: 0, right: 1000, bottom: 700, width: 500, height: 700, x: 500, y: 0, toJSON: () => ({}),
  });
  document.body.append(canvasPane);
  cleanups.push(registerCanvasDropPane(canvasPane));

  const onPaths = vi.fn();
  const onDragOverChange = vi.fn();
  function Probe() {
    useTauriFileDrop(onPaths, onDragOverChange);
    return <div />;
  }

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Probe />));
  await vi.waitFor(() => {
    expect(tauriWindow.deliver).toBeTypeOf('function');
  });

  // Physical x = 400 @ scaleFactor 2 => CSS 200 (left Composer pane)
  tauriWindow.deliver!({ payload: { type: 'over', position: { x: 400, y: 300 } } });
  expect(onDragOverChange).toHaveBeenLastCalledWith(true);

  // Physical x = 1020 @ scaleFactor 2 => CSS 510 (right Canvas pane, even though 1020 / 2.5 = 408)
  tauriWindow.deliver!({ payload: { type: 'over', position: { x: 1020, y: 300 } } });
  expect(onDragOverChange).toHaveBeenLastCalledWith(false);
  tauriWindow.deliver!({ payload: { type: 'drop', paths: ['/tmp/hero.heic'], position: { x: 1020, y: 300 } } });
  expect(onPaths).not.toHaveBeenCalled();

  // Drop onto Composer (physical x = 440 => CSS 220) -> attaches to Composer normally
  tauriWindow.deliver!({ payload: { type: 'drop', paths: ['/tmp/note.png'], position: { x: 440, y: 300 } } });
  expect(onPaths).toHaveBeenCalledExactlyOnceWith(['/tmp/note.png']);
});
