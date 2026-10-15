import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Editor } from "@exec-studio/core/editor";
import { MAX_REPORTED_SELECTION } from "../model/viewport-report.js";
import { useCanvasViewport } from "../runtime/useCanvasViewport.js";
import { at } from "./support/at.js";

const native = vi.hoisted(() => ({ viewport: vi.fn(), selection: vi.fn() }));
vi.mock("../../../platform/tauri/studio/sync.js", () => ({
  studioViewportReport: native.viewport,
  studioSelectionReport: native.selection,
}));

function fakeEditor() {
  const handlers = new Map<string, Set<() => void>>();
  const state = { currentPageId: "0:1", selectedIds: new Set<string>() };
  const editor = {
    state,
    screenToCanvas: (x: number, y: number) => ({ x: x - 100, y: y - 50 }),
    onEditorEvent: (name: string, callback: () => void) => {
      const set = handlers.get(name) ?? new Set();
      set.add(callback);
      handlers.set(name, set);
      return () => set.delete(callback);
    },
  };
  return {
    editor: editor as unknown as Editor,
    state,
    emit: (name: string) => handlers.get(name)?.forEach((cb) => cb()),
    listeners: () => [...handlers.values()].reduce((n, s) => n + s.size, 0),
  };
}
function Probe(props: Parameters<typeof useCanvasViewport>[0]) {
  useCanvasViewport(props);
  return null;
}

let root: Root;
let host: HTMLDivElement;
let current = true;
const onError = vi.fn();
const size = { width: 800, height: 600 };
const options = (editor: Editor | null) => ({
  projectId: "cp_1",
  clientId: "client-1",
  editor,
  getViewportSize: () => size,
  isCurrent: () => current,
  onError,
});
const render = (editor: Editor | null) =>
  act(async () => root.render(<Probe {...options(editor)} />));
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.clearAllMocks();
  current = true;
  native.viewport.mockResolvedValue({});
  native.selection.mockResolvedValue({});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

test("the first report carries document-space bounds, the current page and the selection", async () => {
  const fake = fakeEditor();
  fake.state.selectedIds = new Set(["12:3"]);
  await render(fake.editor);
  await advance(0);
  expect(native.viewport).toHaveBeenCalledWith({
    project_id: "cp_1",
    client_id: "client-1",
    page_id: "0:1",
    rect: { x: -100, y: -50, width: 800, height: 600 },
    obstacles: [],
  });
  expect(native.selection).toHaveBeenCalledWith({
    project_id: "cp_1",
    client_id: "client-1",
    node_ids: ["12:3"],
  });
});

test("changes during an in-flight call collapse to the latest report after 250 ms", async () => {
  const fake = fakeEditor();
  let finish!: () => void;
  native.viewport.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({});
    }),
  );
  await render(fake.editor);
  await advance(0);
  const first = Date.now();
  size.width = 900;
  fake.emit("viewport:changed");
  size.width = 1000;
  fake.emit("viewport:changed");
  expect(native.viewport).toHaveBeenCalledOnce();
  await act(async () => finish());
  await advance(249 - (Date.now() - first));
  expect(native.viewport).toHaveBeenCalledOnce();
  await advance(2);
  expect(native.viewport).toHaveBeenCalledTimes(2);
  expect(at(native.viewport.mock.calls, 1)[0].rect.width).toBe(1000);
  size.width = 800;
});

test("selection reports are bounded and unchanged selections are not resent", async () => {
  const fake = fakeEditor();
  fake.state.selectedIds = new Set(
    Array.from({ length: MAX_REPORTED_SELECTION + 50 }, (_, i) => `n:${i}`),
  );
  await render(fake.editor);
  await advance(0);
  expect(at(native.selection.mock.calls, 0)[0].node_ids).toHaveLength(MAX_REPORTED_SELECTION);
  fake.emit("selection:changed");
  await advance(300);
  expect(native.selection).toHaveBeenCalledOnce();
});

test("a failed report is forgotten, reported once and resent only after a real change", async () => {
  const fake = fakeEditor();
  native.viewport.mockRejectedValueOnce(new Error("offline"));
  await render(fake.editor);
  await advance(0);
  await advance(5000);
  expect(onError).toHaveBeenCalledOnce();
  expect(native.viewport).toHaveBeenCalledOnce();
  fake.emit("viewport:changed");
  await advance(300);
  expect(native.viewport).toHaveBeenCalledTimes(2);
});

test("failed attempts remain at least 250 ms apart during rapid viewport changes", async () => {
  const fake = fakeEditor();
  native.viewport.mockRejectedValue(new Error("offline"));
  await render(fake.editor);
  await advance(0);
  expect(native.viewport).toHaveBeenCalledOnce();
  await advance(10);
  fake.emit("viewport:changed");
  await advance(239);
  expect(native.viewport).toHaveBeenCalledOnce();
  await advance(1);
  expect(native.viewport).toHaveBeenCalledTimes(2);
  await advance(1000);
  expect(native.viewport).toHaveBeenCalledTimes(2);
});

test("a retired session sends nothing and unmount releases timers and listeners", async () => {
  const fake = fakeEditor();
  current = false;
  await render(fake.editor);
  await advance(1000);
  expect(native.viewport).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  current = true;
  fake.emit("page:changed");
  await act(async () => root.render(<Probe {...options(null)} />));
  expect(fake.listeners()).toBe(0);
  await advance(1000);
  expect(native.viewport).not.toHaveBeenCalled();
});

test("an unmeasured surface reports no bounds", async () => {
  const fake = fakeEditor();
  size.width = 0;
  await render(fake.editor);
  await advance(0);
  expect(native.viewport).not.toHaveBeenCalled();
  size.width = 800;
});

test("visible canvas chrome is reported as clipped document-space obstacles", async () => {
  const fake = fakeEditor();
  const props = Object.assign(options(fake.editor), {
    obstacles: [
      { x: 504, y: 64, width: 280, height: 460 },
      { x: 760, y: 540, width: 100, height: 100 },
      { x: 900, y: 100, width: 100, height: 100 },
    ],
  });
  await act(async () => root.render(<Probe {...props} />));
  await advance(0);
  expect(at(native.viewport.mock.calls, 0)[0].obstacles).toEqual([
    { x: 404, y: 14, width: 280, height: 460 },
    { x: 660, y: 490, width: 40, height: 60 },
  ]);
});

test("a chrome-only change clears placement obstacles through the same reporter", async () => {
  const fake = fakeEditor();
  await act(async () => root.render(<Probe {...Object.assign(options(fake.editor), {
    obstacles: [{ x: 504, y: 64, width: 280, height: 460 }],
  })} />));
  await advance(0);
  await act(async () => root.render(<Probe {...Object.assign(options(fake.editor), {
    obstacles: [],
  })} />));
  await advance(300);
  expect(native.viewport).toHaveBeenCalledTimes(2);
  expect(at(native.viewport.mock.calls, 1)[0].obstacles).toEqual([]);
});

test("an equal chrome snapshot is deduplicated and oversized or invalid snapshots are not sent", async () => {
  const fake = fakeEditor();
  const obstacle = { x: 504, y: 64, width: 280, height: 460 };
  for (const obstacles of [[obstacle], [{ ...obstacle }]]) {
    await act(async () => root.render(<Probe {...Object.assign(options(fake.editor), { obstacles })} />));
    await advance(300);
  }
  expect(native.viewport).toHaveBeenCalledOnce();
  for (const obstacles of [Array.from({ length: 17 }, () => obstacle), [{ ...obstacle, x: Infinity }]]) {
    await act(async () => root.render(<Probe {...Object.assign(options(fake.editor), { obstacles })} />));
    await advance(300);
  }
  expect(native.viewport).toHaveBeenCalledOnce();
});
