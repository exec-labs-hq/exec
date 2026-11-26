import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const ipc = vi.hoisted(() => ({ listeners: new Map<string, (payload: unknown) => void>() }));
vi.mock("../../../../platform/tauri/events.js", () => ({
  on: vi.fn(async (name: string, cb: (payload: unknown) => void) => {
    ipc.listeners.set(name, cb);
    return () => { if (ipc.listeners.get(name) === cb) ipc.listeners.delete(name); };
  }),
}));
import { useEditorFileDrop } from "../runtime/useEditorFileDrop.js";
import { mockRect } from "../../timeline/__tests__/timeline-sl08-fixtures.js";

let root: Root; let host: HTMLDivElement;
const onDrop = vi.fn(); const onDrag = vi.fn();
let canEdit = true;
const pane = createRef<HTMLElement>();
function Harness() {
  useEditorFileDrop({ pane, canEdit: () => canEdit, onDrop, onDrag });
  return <section ref={pane}><div data-timeline-drop-zone="true" /></section>;
}
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks(); ipc.listeners.clear(); canEdit = true;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
  pane.current!.getBoundingClientRect = mockRect(0, 0, 800, 600);
  host.querySelector<HTMLElement>('[data-timeline-drop-zone="true"]')!.getBoundingClientRect = mockRect(0, 360, 800, 240);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test("a file released over the pane reaches the timeline with the point it was dropped at", async () => {
  await act(async () => ipc.listeners.get("studio://drop")!({ dropToken: "tok", x: 240, y: 420 }));
  expect(onDrop).toHaveBeenCalledExactlyOnceWith("tok", 240, 420);
});

test("a file released outside the pane, or while the video cannot be edited, is ignored", async () => {
  await act(async () => ipc.listeners.get("studio://drop")!({ dropToken: "out", x: 900, y: 420 }));
  canEdit = false;
  await act(async () => ipc.listeners.get("studio://drop")!({ dropToken: "ro", x: 240, y: 420 }));
  expect(onDrop).not.toHaveBeenCalled();
});

test("a drag reports whether it is over the tracks, and clears when it leaves", async () => {
  await act(async () => ipc.listeners.get("studio://drag")!({ kind: "over", x: 240, y: 420 }));
  expect(onDrag).toHaveBeenLastCalledWith({ clientX: 240, clientY: 420, overTracks: true });
  await act(async () => ipc.listeners.get("studio://drag")!({ kind: "over", x: 240, y: 100 }));
  expect(onDrag).toHaveBeenLastCalledWith({ clientX: 240, clientY: 100, overTracks: false });
  await act(async () => ipc.listeners.get("studio://drag")!({ kind: "leave", x: 0, y: 0 }));
  expect(onDrag).toHaveBeenLastCalledWith(null);
});

test("unmounting removes both native listeners", async () => {
  expect(ipc.listeners.has("studio://drop") && ipc.listeners.has("studio://drag")).toBe(true);
  await act(async () => root.unmount());
  expect(ipc.listeners.size).toBe(0);
  root = createRoot(host);
});
