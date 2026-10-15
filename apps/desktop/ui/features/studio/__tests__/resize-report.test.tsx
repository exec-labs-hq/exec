// Only createCanvasSurface is faked, honoring the recorded mount option
// `onViewportResize?.(w, h)`. The real engine path (observer -> sizeCanvas -> callback)
// belongs to the input package test (resize-surface-input.test.ts in the ports report).
//
// Pre-port baseline for a genuine assertion RED: use the recorded BEFORE sources
// (ports report resize-before/): the hook returns undefined and useCanvasSurface drops the
// option, so the fake sees no callback and "second report after resize" fails by assertion.
// This file never calls the returned marker directly.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEditor } from "@exec-studio/core/editor";
import type { CanvasInputController } from "@exec-studio/input";
import { useCanvasSurface } from "../runtime/useCanvasSurface.js";
import { useCanvasViewport } from "../runtime/useCanvasViewport.js";
import { usePresentationThemeOwner } from "../runtime/usePresentationThemeOwner.js";

type MountOptions = { onViewportResize?: (width: number, height: number) => void };
const gpu = vi.hoisted(() => ({
  options: null as null | MountOptions,
  unmount: vi.fn(),
  requestRender: vi.fn(),
}));
const loader = vi.hoisted(() => ({ load: vi.fn() }));
const native = vi.hoisted(() => ({ viewport: vi.fn(), selection: vi.fn() }));
vi.mock("@exec-studio/input", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  createCanvasSurface: () => ({
    mount: (_canvas: unknown, options: MountOptions) => {
      gpu.options = options;
    },
    unmount: gpu.unmount,
    requestRender: gpu.requestRender,
  }),
}));
vi.mock("../runtime/canvaskit-loader.js", () => ({ loadStudioCanvasKit: loader.load }));
vi.mock("../runtime/presentation-theme.js", () => ({
  createPresentationTheme: () => ({
    dispose: vi.fn(),
    getPresentationTheme: () => ({
      floor: { r: 0, g: 0, b: 0, a: 0 },
      rulers: { background: { r: 0, g: 0, b: 0, a: 1 }, tick: { r: 0, g: 0, b: 0, a: 1 },
        text: { r: 0, g: 0, b: 0, a: 1 }, label: { r: 0, g: 0, b: 0, a: 1 } },
    }),
  }),
}));
vi.mock("../../../platform/tauri/studio/sync.js", () => ({
  studioViewportReport: native.viewport,
  studioSelectionReport: native.selection,
}));

const size = { width: 800, height: 600 };
let current = true;
let retireSurface: (() => void) | null = null;
let root: Root;
let host: HTMLDivElement;
const onError = vi.fn();
const editors: ReturnType<typeof createEditor>[] = [];
const resize = (width: number, height = 600) => {
  size.width = width;
  size.height = height;
  gpu.options?.onViewportResize?.(width, height); // the surface's existing resize path
};
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const widths = () => native.viewport.mock.calls.map((call) => call[0].rect.width);

async function setup() {
  const editor = createEditor();
  editors.push(editor);
  // The mocked surface never reads CanvasKit; an empty object avoids a canvaskit-wasm type import.
  loader.load.mockResolvedValue({});
  function Fixture() {
    const theme = usePresentationThemeOwner(onError, 0);
    const [input, setInput] = useState<CanvasInputController | null>(null);
    const mark = useCanvasViewport({
      projectId: "cp_1", clientId: "client-1", editor: input ? editor : null,
      getViewportSize: () => size, isCurrent: () => current, onError,
    });
    const ref = useCanvasSurface({
      editor, colorSpace: "srgb", theme, getCanEdit: () => true, isFocused: () => true,
      showRulers: false, obstacles: [], onActivate: vi.fn(), onImport: vi.fn(),
      onInputChange: vi.fn(), onContextMenu: vi.fn(), onError, onInput: setInput,
      registerInput(_next, release) { retireSurface = release; return () => {}; },
      onViewportResize: mark,
    });
    return <canvas ref={ref} />;
  }
  await act(async () => root.render(<Fixture />));
  // Microtask-only flush (no timers): CanvasKit promise -> surface mount -> onInput -> hook effect.
  await act(async () => {
    for (let tick = 0; tick < 6; tick++) await Promise.resolve();
  });
  expect(gpu.options).not.toBeNull(); // finite guard: the surface mounted before any timer ran
  return editor;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.clearAllMocks();
  gpu.options = null;
  current = true;
  size.width = 800;
  size.height = 600;
  native.viewport.mockResolvedValue({});
  native.selection.mockResolvedValue({});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const editor of editors.splice(0)) editor.dispose();
  vi.useRealTimers();
});

test("a pane resize at unchanged pan and zoom produces a new document-space report", async () => {
  const editor = await setup();
  await advance(0);
  expect(widths()).toEqual([800]);
  const { panX, panY, zoom } = editor.state;
  resize(1000);
  await advance(300);
  expect(widths()).toEqual([800, 1000]);
  expect([editor.state.panX, editor.state.panY, editor.state.zoom]).toEqual([panX, panY, zoom]);
});

test("a resize during an in-flight report dirties the queue and sends the latest measured bounds after the throttle", async () => {
  await setup();
  let finish!: () => void;
  native.viewport.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({}); }));
  await advance(0);
  const first = Date.now();
  resize(900);
  resize(1100);
  resize(1300);
  expect(native.viewport).toHaveBeenCalledOnce();
  await act(async () => finish());
  await advance(249 - (Date.now() - first));
  expect(native.viewport).toHaveBeenCalledOnce();
  await advance(2);
  expect(widths()).toEqual([800, 1300]);
});

test("native retirement and unmount make a late resize callback inert", async () => {
  await setup();
  await advance(0);
  const reports = native.viewport.mock.calls.length;
  // Surface retired while the hook and session are still mounted: only the surface fence applies.
  const stale = gpu.options!.onViewportResize!;
  act(() => retireSurface!());
  size.width = 1500;
  stale(1500, 600);
  await advance(1000);
  expect(native.viewport).toHaveBeenCalledTimes(reports);
  expect(onError).not.toHaveBeenCalled();
});

test("unmounting clears the pending report: a stale captured callback sends nothing", async () => {
  await setup();
  await advance(0);
  const reports = native.viewport.mock.calls.length;
  const stale = gpu.options!.onViewportResize!;
  resize(1200); // a report is now queued behind the throttle
  await act(async () => root.unmount());
  size.width = 1600;
  stale(1600, 600);
  await advance(1000);
  expect(native.viewport).toHaveBeenCalledTimes(reports);
  root = createRoot(host);
});

test("a session that cannot report records no bounds for a resize and sends nothing", async () => {
  await setup();
  await advance(0);
  const reports = native.viewport.mock.calls.length;
  current = false;
  resize(1200);
  await advance(1000);
  expect(native.viewport).toHaveBeenCalledTimes(reports);
  expect(onError).not.toHaveBeenCalled();
});
