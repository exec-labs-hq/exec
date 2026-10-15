import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, type Editor } from "@exec-studio/core/editor";
import { VIEWPORT_MEMORY_LIMIT, clearViewportMemory, rememberViewport, recallViewport } from "../runtime/viewport-memory.js";
import { useViewportMemory } from "../runtime/useViewportMemory.js";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let editor: Editor;
let host: HTMLDivElement;
const newEditor = () => {
  const next = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  next.graph.createNode("FRAME", next.state.currentPageId, { name: "Wide", x: 0, y: 0, width: 3000, height: 2000 });
  return next;
};
function Probe(props: { tabId: string; editor: Editor | null; ready: boolean }) {
  useViewportMemory(props);
  return null;
}
beforeEach(() => { clearViewportMemory(); editor = newEditor(); host = document.createElement("div"); document.body.append(host); });
afterEach(() => { editor.dispose(); host.remove(); });
const view = () => ({ panX: editor.state.panX, panY: editor.state.panY, zoom: editor.state.zoom });

test("a canvas with nothing remembered opens fitted to its content once the surface is ready", async () => {
  const root = createRoot(host);
  await act(async () => root.render(<Probe tabId="t" editor={editor} ready={false} />));
  expect(view()).toEqual({ panX: 0, panY: 0, zoom: 1 });
  await act(async () => root.render(<Probe tabId="t" editor={editor} ready />));
  expect(editor.state.zoom).toBeLessThan(0.3);
  expect(editor.state.panX).toBeGreaterThan(0);
  await act(async () => root.unmount());
});

test("an empty page keeps the default view", async () => {
  const empty = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  const root = createRoot(host);
  await act(async () => root.render(<Probe tabId="t" editor={empty} ready />));
  expect({ panX: empty.state.panX, panY: empty.state.panY, zoom: empty.state.zoom }).toEqual({ panX: 0, panY: 0, zoom: 1 });
  await act(async () => root.unmount());
  empty.dispose();
});

test("an empty page fits its first synced content when the person has not moved the viewport", async () => {
  const empty = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  empty.subscribeToGraph();
  const root = createRoot(host);
  await act(async () => root.render(<Probe tabId="t" editor={empty} ready />));
  expect({ panX: empty.state.panX, panY: empty.state.panY, zoom: empty.state.zoom }).toEqual({ panX: 0, panY: 0, zoom: 1 });
  await act(async () => {
    const id = empty.graph.createNode("FRAME", empty.state.currentPageId, { name: "Synced", x: 0, y: 0, width: 3000, height: 2000 }).id;
    empty.graph.insertChildAt(id, empty.state.currentPageId, 0);
  });
  expect(empty.state.zoom).toBeLessThan(0.3);
  expect(empty.state.panX).toBeGreaterThan(0);
  await act(async () => root.unmount());
  empty.dispose();
});

test("the last view of a tab is restored when it remounts, and a user move is what is remembered", async () => {
  const root = createRoot(host);
  await act(async () => root.render(<Probe tabId="t" editor={editor} ready />));
  await act(async () => { editor.zoomToLevel(0.5); editor.pan(40, -25); });
  const moved = view();
  await act(async () => root.unmount());
  await act(async () => { editor.zoomTo100(); editor.pan(300, 300); }); // the editor is moved while no tab shows it
  const again = createRoot(host);
  await act(async () => again.render(<Probe tabId="t" editor={editor} ready />));
  expect(view()).toEqual(moved);
  await act(async () => again.unmount());
});

test("another tab does not inherit the view", async () => {
  rememberViewport("t:" + editor.state.currentPageId, { panX: 10, panY: 10, zoom: 0.7 });
  const root = createRoot(host);
  await act(async () => root.render(<Probe tabId="other" editor={editor} ready />));
  expect(editor.state.zoom).not.toBe(0.7);
  await act(async () => root.unmount());
});

test("each page has its own view, applied when the person switches pages", async () => {
  const root = createRoot(host);
  await act(async () => root.render(<Probe tabId="t" editor={editor} ready />));
  const first = editor.state.currentPageId;
  const firstView = view();
  const second = editor.graph.addPage("Page 2").id;
  editor.graph.createNode("FRAME", second, { name: "Small", x: 0, y: 0, width: 200, height: 100 });
  await act(async () => { await editor.switchPage(second); });
  expect(editor.state.zoom).toBe(1); // fitted at most to 100%: the small page is not zoomed in
  await act(async () => { await editor.switchPage(first); });
  expect(view()).toEqual(firstView);
  await act(async () => root.unmount());
});

test("the memory is bounded, least recently used first", () => {
  for (let index = 0; index < VIEWPORT_MEMORY_LIMIT + 5; index++) rememberViewport(`k${index}`, { panX: index, panY: 0, zoom: 1 });
  expect(recallViewport("k0")).toBeNull();
  expect(recallViewport("k4")).toBeNull();
  expect(recallViewport(`k${VIEWPORT_MEMORY_LIMIT + 4}`)).toEqual({ panX: VIEWPORT_MEMORY_LIMIT + 4, panY: 0, zoom: 1 });
});

test("non-finite values are never remembered", () => {
  rememberViewport("bad", { panX: Number.NaN, panY: 0, zoom: 1 });
  rememberViewport("bad2", { panX: 0, panY: 0, zoom: 0 });
  expect(recallViewport("bad")).toBeNull();
  expect(recallViewport("bad2")).toBeNull();
});
