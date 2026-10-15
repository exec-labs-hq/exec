import { afterEach, expect, test, vi } from "vitest";
import { initCanvasKit } from "@exec-studio/core/io";
import { SkiaRenderer } from "@exec-studio/core/canvas";
import { createCanvasSurface } from "../src/surface/use";
import type {
  CanvasSurfaceHandle,
  CanvasPresentationTheme,
} from "../src/types";
import type { Rect } from "@exec-studio/scene-graph/primitives";
import { createDomHarness } from "./dom-harness";

const gpu = vi.hoisted(() => ({ creates: vi.fn() }));
// Keep the real CanvasKit renderer/lifecycle. The Node-only fixture replaces
// only GPU allocation with a software surface; it does not simulate drawing.
vi.mock("../src/surface/gl-surface", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/surface/gl-surface")>();
  return {
    ...original,
    makeGLSurface(ck: Awaited<ReturnType<typeof initCanvasKit>>) {
      gpu.creates();
      return {
        surface: ck.MakeSurface(1200, 800),
        glContext: null,
        glHandle: null,
        presentation: "srgb",
      };
    },
  };
});

let harness: ReturnType<typeof createDomHarness> | null = null;
let surface: CanvasSurfaceHandle | null = null;
afterEach(() => {
  surface?.unmount();
  harness?.dispose();
  surface = null;
  harness = null;
  vi.restoreAllMocks();
  gpu.creates.mockClear();
});

async function mount(extra: {
  onPresented?: (versions: { renderVersion: number; sceneVersion: number }) => void;
  getShowRulers?: () => boolean;
  getOverlayObstacles?: () => readonly Rect[];
  getPresentationTheme?: () => CanvasPresentationTheme | null;
}) {
  harness = createDomHarness();
  const canvas = Object.assign(harness.canvas, {
    dataset: {},
    getContext: () => null,
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const ck = await initCanvasKit();
  surface = createCanvasSurface();
  surface.mount(canvas, {
    ck,
    editor: harness.editor,
    colorSpace: "srgb",
    ...extra,
  });
  return { editor: harness.editor, flushFrames: harness.flushFrames };
}

test("surface reads dynamic ruler visibility without recreating its renderer", async () => {
  let visible = false;
  const render = vi.spyOn(SkiaRenderer.prototype, "renderFromEditorState");
  const { editor, flushFrames } = await mount({ getShowRulers: () => visible });
  const renderer = editor.renderer;
  expect(render.mock.lastCall?.[5]).toBe(false);
  visible = true;
  surface!.requestRender();
  flushFrames();
  expect(render.mock.lastCall?.[5]).toBe(true);
  expect(editor.renderer).toBe(renderer);
  expect(gpu.creates).toHaveBeenCalledOnce();
});

test("omitting a presentation theme passes the original editor state to rendering", async () => {
  const render = vi.spyOn(SkiaRenderer.prototype, "renderFromEditorState");
  const { editor } = await mount({});
  expect(render.mock.lastCall?.[0]).toBe(editor.state);
  expect(gpu.creates).toHaveBeenCalledOnce();
});

test("a dynamic presentation theme and null fallback preserve state, history and GPU ownership", async () => {
  const first: CanvasPresentationTheme = {
    floor: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
    rulers: {
      background: { r: 0.2, g: 0.3, b: 0.4, a: 1 },
      tick: { r: 0.4, g: 0.5, b: 0.6, a: 1 },
      text: { r: 0.6, g: 0.7, b: 0.8, a: 1 },
      label: { r: 0.8, g: 0.9, b: 1, a: 1 },
    },
  };
  let theme: CanvasPresentationTheme | null = first;
  const render = vi.spyOn(SkiaRenderer.prototype, "renderFromEditorState");
  const { editor, flushFrames } = await mount({
    getPresentationTheme: () => theme,
  });
  const state = editor.state;
  const undo = editor.undo;
  const renderer = editor.renderer;
  const pageColor = state.pageColor;
  expect(render.mock.lastCall?.[0].pageColor).toEqual(first.floor);
  expect(render.mock.lastCall?.[0].rulerTheme).toEqual(first.rulers);
  expect(render.mock.lastCall?.[0]).not.toBe(state);
  theme = null;
  surface!.requestRender();
  flushFrames();
  expect(render.mock.lastCall?.[0]).toBe(state);
  theme = { ...first, floor: { r: 0.9, g: 0.8, b: 0.7, a: 1 } };
  surface!.requestRender();
  flushFrames();
  expect(render.mock.lastCall?.[0].pageColor).toEqual(theme.floor);
  expect(state.pageColor).toBe(pageColor);
  expect(editor.state).toBe(state);
  expect(editor.undo).toBe(undo);
  expect(editor.renderer).toBe(renderer);
  expect(gpu.creates).toHaveBeenCalledOnce();
});

test("surface updates floating obstacle rectangles on the existing renderer", async () => {
  let obstacles: readonly Rect[] = [{ x: 10, y: 20, width: 200, height: 40 }];
  const { editor, flushFrames } = await mount({
    getOverlayObstacles: () => obstacles,
  });
  const renderer = editor.renderer!;
  expect(renderer.overlayObstacles).toEqual(obstacles);
  obstacles = [{ x: 40, y: 30, width: 300, height: 50 }];
  surface!.requestRender();
  flushFrames();
  expect(renderer.overlayObstacles).toEqual(obstacles);
  expect(editor.renderer).toBe(renderer);
  expect(gpu.creates).toHaveBeenCalledOnce();
});

test("removing a custom theme restores fresh ruler pixels and all four cached paint colors", async () => {
  function sample(renderer: SkiaRenderer) {
    const image = renderer.surface.makeImageSnapshot();
    try {
      return {
        pixel: Array.from(
          image.readPixels(1, 1, {
            width: 1,
            height: 1,
            colorType: renderer.ck.ColorType.RGBA_8888,
            alphaType: renderer.ck.AlphaType.Unpremul,
            colorSpace: renderer.ck.ColorSpace.SRGB,
          })!,
        ),
        paints: [
          renderer.rulerBgPaint,
          renderer.rulerTickPaint,
          renderer.rulerTextPaint,
          renderer.rulerLabelPaint,
        ].map((paint) => Array.from(paint.getColor())),
      };
    } finally {
      image.delete();
    }
  }
  const fresh = await mount({});
  const baseline = sample(fresh.editor.renderer!);
  surface!.unmount();
  harness!.dispose();
  surface = null;
  harness = null;
  let theme: CanvasPresentationTheme | null = {
    floor: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
    rulers: {
      background: { r: 0.2, g: 0.3, b: 0.4, a: 1 },
      tick: { r: 0.4, g: 0.5, b: 0.6, a: 1 },
      text: { r: 0.6, g: 0.7, b: 0.8, a: 1 },
      label: { r: 0.8, g: 0.9, b: 1, a: 1 },
    },
  };
  const render = vi.spyOn(SkiaRenderer.prototype, "renderFromEditorState");
  const { editor, flushFrames } = await mount({
    getPresentationTheme: () => theme,
  });
  const renderer = editor.renderer!;
  const retainedSurface = renderer.surface;
  const state = editor.state;
  const undo = editor.undo;
  const custom = sample(renderer);
  expect(custom.pixel).not.toEqual(baseline.pixel);
  for (let i = 0; i < custom.paints.length; i++) {
    expect(custom.paints[i]).not.toEqual(baseline.paints[i]);
  }
  theme = null;
  surface!.requestRender();
  flushFrames();
  const restored = sample(renderer);
  console.error(
    "Canvas ruler fallback:",
    JSON.stringify({ baseline, custom, restored }),
  );
  expect.soft(restored.pixel).toEqual(baseline.pixel);
  for (let i = 0; i < restored.paints.length; i++) {
    expect.soft(restored.paints[i]).toEqual(baseline.paints[i]);
  }
  expect(render.mock.lastCall?.[0]).toBe(state);
  expect(editor.state).toBe(state);
  expect(editor.undo).toBe(undo);
  expect(editor.renderer).toBe(renderer);
  expect(renderer.surface).toBe(retainedSurface);
  expect(gpu.creates).toHaveBeenCalledTimes(2);
});


test("surface reports its actual initial and requested flushes, then stops after release", async () => {
  const presented = vi.fn();
  const { editor, flushFrames } = await mount({ onPresented: presented });
  expect(presented).toHaveBeenCalledOnce();
  expect(presented.mock.lastCall?.[0]).toEqual({
    renderVersion: editor.state.renderVersion, sceneVersion: editor.state.sceneVersion,
  });
  surface!.requestRender();
  flushFrames();
  expect(presented).toHaveBeenCalledTimes(2);
  surface!.unmount();
  const count = presented.mock.calls.length;
  editor.pan(3, 2);
  flushFrames();
  expect(presented).toHaveBeenCalledTimes(count);
});
