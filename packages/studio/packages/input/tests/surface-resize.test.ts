// The existing surface resize owner forwards CSS bounds and retires exactly once.
import { afterEach, expect, test, vi } from "vitest";
import { initCanvasKit } from "@exec-studio/core/io";
import { createCanvasSurface } from "../src/surface/use";
import type { CanvasSurfaceHandle } from "../src/types";
import { createDomHarness } from "./dom-harness";

vi.mock("../src/surface/gl-surface", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/surface/gl-surface")>();
  return {
    ...original,
    makeGLSurface(ck: Awaited<ReturnType<typeof initCanvasKit>>) {
      return { surface: ck.MakeSurface(1200, 800), glContext: null, glHandle: null, presentation: "srgb" };
    },
  };
});

let harness: ReturnType<typeof createDomHarness> | null = null;
let surface: CanvasSurfaceHandle | null = null;
// The harness stubs window/rAF and this file stubs ResizeObserver; harness.dispose()
// calls vi.unstubAllGlobals(), which restores each original value. Assert it explicitly.
const originalResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
afterEach(() => {
  surface?.unmount();
  harness?.dispose();
  surface = null;
  harness = null;
  vi.restoreAllMocks();
  expect((globalThis as { ResizeObserver?: unknown }).ResizeObserver).toBe(originalResizeObserver);
});

async function mount(onViewportResize: (width: number, height: number) => void) {
  harness = createDomHarness();
  const canvas = Object.assign(harness.canvas, { dataset: {}, getContext: () => null }) as HTMLCanvasElement & {
    clientWidth: number;
  };
  const observer = { callback: null as null | (() => void), disconnects: 0 };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        observer.callback = callback;
      }
      observe() {}
      disconnect() {
        observer.disconnects++;
      }
    },
  );
  const ck = await initCanvasKit();
  surface = createCanvasSurface();
  surface.mount(canvas, { ck, editor: harness.editor, colorSpace: "srgb", onViewportResize });
  return { canvas, observer, editor: harness.editor, flushFrames: harness.flushFrames };
}

test("the sole resize observer forwards changed CSS bounds at unchanged pan and zoom, coalesced, and stops at unmount", async () => {
  const resized = vi.fn();
  const { canvas, observer, editor, flushFrames } = await mount(resized);
  // Initial surface creation reports the measured CSS size through the same callback.
  expect(resized).toHaveBeenCalledWith(1200, 800);
  const { panX, panY, zoom } = editor.state;

  resized.mockClear();
  canvas.clientWidth = 900;
  observer.callback!();
  flushFrames();
  expect(resized).toHaveBeenCalledOnce();
  expect(resized).toHaveBeenCalledWith(900, 800);
  expect([editor.state.panX, editor.state.panY, editor.state.zoom]).toEqual([panX, panY, zoom]);

  // Two observer notifications inside one frame produce one callback with the latest size.
  resized.mockClear();
  canvas.clientWidth = 700;
  observer.callback!();
  observer.callback!();
  flushFrames();
  expect(resized).toHaveBeenCalledOnce();
  expect(resized).toHaveBeenCalledWith(700, 800);

  // Exact retirement: observer disconnected, pending/late notifications are inert.
  resized.mockClear();
  surface!.unmount();
  expect(observer.disconnects).toBe(1);
  canvas.clientWidth = 500;
  observer.callback!();
  flushFrames();
  expect(resized).not.toHaveBeenCalled();
});

test("omitting the callback keeps the existing editor-setter fallback behavior", async () => {
  const { canvas, observer, flushFrames } = await mount(undefined as never);
  canvas.clientWidth = 640;
  observer.callback!();
  flushFrames();
  expect(canvas.width).toBe(640);
});
