import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useCanvasDrop } from "../runtime/useCanvasDrop.js";

const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("../../../platform/tauri/events.js", () => ({ on: events.listen }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let deliver: (event: { dropToken: string; x: number; y: number }) => void;
const stop = vi.fn();
const importMedia = vi.fn(async () => {});
const screenToCanvas = vi.fn((x: number, y: number) => ({ x: x * 2, y: y * 2 }));
const pane = createRef<HTMLElement>();
let hasEditor = true;

function Probe() {
  useCanvasDrop({ pane, getEditor: () => (hasEditor ? ({ screenToCanvas } as never) : null), importMedia });
  return <section ref={pane} />;
}
async function mount() {
  events.listen.mockImplementation(async (_name, callback) => { deliver = callback; return stop; });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
  pane.current!.getBoundingClientRect = () => ({ left: 100, top: 50, right: 500, bottom: 350, width: 400, height: 300, x: 100, y: 50, toJSON: () => ({}) });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  hasEditor = true;
  vi.clearAllMocks();
});

test("a drop inside the pane imports at the converted scene point with only its capability", async () => {
  await mount();
  deliver({ dropToken: "capability", x: 150, y: 90 });
  expect(screenToCanvas).toHaveBeenCalledWith(50, 40);
  expect(importMedia).toHaveBeenCalledWith({ source: "drop", dropToken: "capability", at: { x: 100, y: 80 } });
});

test("a drop outside the pane is ignored", async () => {
  await mount();
  deliver({ dropToken: "capability", x: 20, y: 90 });
  deliver({ dropToken: "capability", x: 150, y: 400 });
  expect(importMedia).not.toHaveBeenCalled();
});

test("a pane without an editor ignores the drop", async () => {
  await mount();
  hasEditor = false;
  deliver({ dropToken: "capability", x: 150, y: 90 });
  expect(importMedia).not.toHaveBeenCalled();
});

test("unmounting releases the listener", async () => {
  await mount();
  await act(async () => root.unmount());
  expect(stop).toHaveBeenCalledTimes(1);
});

test("a refused import never throws into the event path", async () => {
  await mount();
  importMedia.mockRejectedValueOnce(new Error("refused"));
  expect(() => deliver({ dropToken: "capability", x: 150, y: 90 })).not.toThrow();
  await act(async () => {});
});

test("drag hover tracks pane bounds and clears on leave, drop, or blur", async () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  const unlistenDrop = vi.fn();
  const unlistenDrag = vi.fn();
  events.listen.mockImplementation(async (name: string, callback: (payload: unknown) => void) => {
    listeners.set(name, callback);
    return name === "studio://drop" ? unlistenDrop : unlistenDrag;
  });
  const onDragOverChange = vi.fn();
  function DragProbe() {
    useCanvasDrop({
      pane,
      getEditor: () => (hasEditor ? ({ screenToCanvas } as never) : null),
      importMedia,
      onDragOverChange,
    });
    return <section ref={pane} />;
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<DragProbe />));
  pane.current!.getBoundingClientRect = () => ({
    left: 100, top: 50, right: 500, bottom: 350, width: 400, height: 300, x: 100, y: 50, toJSON: () => ({}),
  });

  listeners.get("studio://drag")!({ kind: "over", x: 200, y: 120 });
  expect(onDragOverChange).toHaveBeenLastCalledWith(true);

  listeners.get("studio://drag")!({ kind: "over", x: 40, y: 120 });
  expect(onDragOverChange).toHaveBeenLastCalledWith(false);

  listeners.get("studio://drag")!({ kind: "over", x: 250, y: 200 });
  expect(onDragOverChange).toHaveBeenLastCalledWith(true);

  listeners.get("studio://drag")!({ kind: "leave" });
  expect(onDragOverChange).toHaveBeenLastCalledWith(false);

  listeners.get("studio://drag")!({ kind: "over", x: 250, y: 200 });
  listeners.get("studio://drop")!({ dropToken: "cap", x: 250, y: 200 });
  expect(onDragOverChange).toHaveBeenLastCalledWith(false);

  await act(async () => root.unmount());
  expect(unlistenDrop).toHaveBeenCalledTimes(1);
  expect(unlistenDrag).toHaveBeenCalledTimes(1);
});
