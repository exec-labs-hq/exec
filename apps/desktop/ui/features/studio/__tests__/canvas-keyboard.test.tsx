// Seam: the REAL CanvasView keydown dispatcher with a REAL Editor. Only the hooks that need the native host / GPU
// (session admission, surface, theme, viewport, import, floor) and the chrome/surface/status components are replaced,
// so the dispatcher's effect on chrome state is read from the props CanvasView hands to CanvasChrome.
import { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEditor, type Editor } from "@exec-studio/core/editor";
import { tab } from "./support/chrome-fixture.js";
import { createPanelsStore, type PanelsStore } from "../runtime/canvas-panels.js";
import { StudioWorkspaceContext, type StudioWorkspaceOwner } from "../runtime/workspace-context.js";

const h = vi.hoisted(() => ({
  chrome: null as null | Record<string, unknown>,
  canEdit: true,
  view: null as unknown,
  importMedia: vi.fn(async () => {}),
  panels: null as unknown as PanelsStore,
}));
vi.mock("../runtime/useCanvasPanels.js", () => ({
  useCanvasPanels: () => ({ panels: useSyncExternalStore(h.panels.subscribe, h.panels.get), toggle: h.panels.toggle }),
}));
vi.mock("../runtime/useStudioSession.js", () => ({
  useStudioSession: () => ({
    view: h.view,
    refusal: null,
    session: session,
  }),
}));
vi.mock("../runtime/useCanvasViewport.js", () => ({ useCanvasViewport: () => () => {} }));
vi.mock("../runtime/usePresentationThemeOwner.js", () => ({ usePresentationThemeOwner: () => ({}) }));
vi.mock("../runtime/useCanvasImport.js", () => ({ useCanvasImport: () => ({ importMedia: h.importMedia, importError: null }) }));
vi.mock("../components/CanvasSurfacePane.js", () => ({ CanvasSurfacePane: () => null }));
vi.mock("../components/CanvasViewStatus.js", () => ({ CanvasViewStatus: () => null }));
vi.mock("../runtime/useCanvasKitPreparation.js", () => ({ useCanvasKitPreparation: () => ({ status: "ready", canvasKit: {} }) }));
vi.mock("../components/chrome/CanvasChrome.js", () => ({
  CanvasChrome: (props: Record<string, unknown>) => { h.chrome = props; return null; },
}));
const session = {
  getCanEdit: () => h.canEdit, getViewportSize: () => ({ width: 800, height: 600 }), isCurrent: () => true,
  registerInput: () => () => {}, settle: async () => {},
};

import { CanvasView } from "../components/CanvasView.js";

let root: Root;
let host: HTMLDivElement;
let editor: Editor;
let focused: boolean;
const state = () => ({
  presets: h.chrome!.presetsOpen as boolean, rulers: h.chrome!.showRulers as boolean, hidden: h.chrome!.hidden as boolean,
});
const key = (init: KeyboardEventInit, target: EventTarget = window) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  h.canEdit = true;
  h.panels = createPanelsStore(undefined);
  focused = true;
  h.chrome = null;
  h.view = { state: "ready", editor, project: null, clientId: "c", canEdit: true, saveError: null, diskConflict: null,
    history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
    retry: async () => {}, resolveConflict: async () => {} };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(
    <CanvasView tab={tab} bottomInset={0} onActivate={() => {}} onClose={() => {}} isFocused={() => focused} />,
  ));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  editor.dispose();
});

test("Cmd+K opens presets, Shift+R toggles rulers, Cmd+. toggles hidden chrome", async () => {
  expect(state()).toEqual({ presets: false, rulers: false, hidden: false });
  await key({ key: "k", metaKey: true });
  expect(state().presets).toBe(true);
  await key({ key: "R", shiftKey: true });
  expect(state().rulers).toBe(true);
  await key({ key: "R", shiftKey: true });
  expect(state().rulers).toBe(false);
  await key({ key: ".", metaKey: true });
  expect(state().hidden).toBe(true);
  await key({ key: ".", ctrlKey: true });
  expect(state().hidden).toBe(false);
});

const panels = () => h.chrome!.panels as { left: boolean; inspector: boolean; focus: string };

test("Option 1 and Option 2 toggle the Layers panel and the Inspector, starting with Layers open", async () => {
  expect(panels()).toEqual({ left: true, inspector: false, focus: "left" });
  await key({ key: "™", code: "Digit2", altKey: true }); // macOS Option+2 produces a symbol: the physical key is what counts
  expect(panels()).toEqual({ left: true, inspector: true, focus: "inspector" });
  await key({ key: "¡", code: "Digit1", altKey: true });
  expect(panels().left).toBe(false);
  await key({ key: "¡", code: "Digit1", altKey: true });
  expect(panels()).toEqual({ left: true, inspector: true, focus: "left" });
});

test("panel keys ignore other modifier combinations and work on a read-only canvas", async () => {
  const before = panels().left;
  await key({ key: "1", code: "Digit1" });
  await key({ key: "1", code: "Digit1", altKey: true, metaKey: true });
  await key({ key: "1", code: "Digit1", altKey: true, shiftKey: true });
  expect(panels().left).toBe(before);
  h.canEdit = false; // viewing is not editing: the panels still toggle
  await key({ key: "¡", code: "Digit1", altKey: true });
  expect(panels().left).toBe(!before);
});

test("panel keys are ignored while typing or when the pane is not focused", async () => {
  const before = panels();
  const input = document.createElement("input");
  document.body.append(input);
  await key({ key: "¡", code: "Digit1", altKey: true }, input);
  input.remove();
  focused = false;
  await key({ key: "¡", code: "Digit2", altKey: true });
  expect(panels()).toEqual(before);
});

test("tool letters switch the tool; modifiers do not", async () => {
  for (const [letter, tool] of [["v", "SELECT"], ["h", "HAND"], ["f", "FRAME"], ["r", "RECTANGLE"], ["o", "ELLIPSE"], ["l", "LINE"], ["p", "PEN"], ["t", "TEXT"]] as const) {
    await key({ key: letter });
    expect(editor.state.activeTool, letter).toBe(tool);
  }
  await key({ key: "v", altKey: true });
  expect(editor.state.activeTool).toBe("TEXT");
  await key({ key: "h", metaKey: true });
  expect(editor.state.activeTool).toBe("TEXT");
});

test("I starts the native image import; modified I does not", async () => {
  h.importMedia.mockClear();
  await key({ key: "i" });
  expect(h.importMedia).toHaveBeenCalledTimes(1);
  await key({ key: "i", metaKey: true });
  await key({ key: "I", shiftKey: true });
  expect(h.importMedia).toHaveBeenCalledTimes(1);
});

test("Cmd+Z undoes the last recorded step", async () => {
  const frame = editor.graph.createNode("FRAME", editor.state.currentPageId, { name: "A", width: 10, height: 10 });
  editor.updateNodeWithUndo(frame.id, { name: "B" }, "Rename");
  await key({ key: "z", metaKey: true });
  expect(editor.graph.getNode(frame.id)!.name).toBe("A");
});

test("nothing fires while the pane is not focused", async () => {
  focused = false;
  await key({ key: "k", metaKey: true });
  await key({ key: "R", shiftKey: true });
  await key({ key: ".", metaKey: true });
  await key({ key: "r" });
  expect(state()).toEqual({ presets: false, rulers: false, hidden: false });
  expect(editor.state.activeTool).not.toBe("RECTANGLE");
});

test("nothing fires when the session cannot edit (fails closed)", async () => {
  h.canEdit = false;
  await key({ key: "k", metaKey: true });
  await key({ key: "r" });
  expect(state().presets).toBe(false);
  expect(editor.state.activeTool).not.toBe("RECTANGLE");
});

test.each([
  ["input", () => document.createElement("input")],
  ["textarea", () => document.createElement("textarea")],
  ["select", () => document.createElement("select")],
  ["role=textbox", () => { const d = document.createElement("div"); d.setAttribute("role", "textbox"); return d; }],
  ["a child of an input-like role", () => { const d = document.createElement("div"); d.setAttribute("role", "textbox"); const s = document.createElement("span"); d.append(s); return s; }],
])("typing in a %s never triggers a shortcut", async (_name, make) => {
  const target = make();
  const outer = target.closest("div") ?? target;
  document.body.append(outer);
  await key({ key: "k", metaKey: true }, target);
  await key({ key: "R", shiftKey: true }, target);
  await key({ key: ".", metaKey: true }, target);
  await key({ key: "r" }, target);
  expect(state()).toEqual({ presets: false, rulers: false, hidden: false });
  expect(editor.state.activeTool).not.toBe("RECTANGLE");
  outer.remove();
});

test("a contenteditable target is ignored", async () => {
  const div = document.createElement("div");
  div.contentEditable = "true";
  Object.defineProperty(div, "isContentEditable", { value: true }); // jsdom does not compute it
  document.body.append(div);
  await key({ key: "r" }, div);
  expect(editor.state.activeTool).not.toBe("RECTANGLE");
  div.remove();
});

test("an already-handled (defaultPrevented) key is ignored", async () => {
  const handled = (event: KeyboardEvent) => event.preventDefault();
  window.addEventListener("keydown", handled, true);
  await key({ key: "r" });
  window.removeEventListener("keydown", handled, true);
  expect(editor.state.activeTool).not.toBe("RECTANGLE");
});

async function renderWithOwner(canvasTab: typeof tab, publishNamed: () => Promise<'saved'>) {
  await act(async () => root.render(
    <StudioWorkspaceContext.Provider value={{ publishNamed } as unknown as StudioWorkspaceOwner}>
      <CanvasView tab={canvasTab} bottomInset={0} onActivate={() => {}} onClose={() => {}} isFocused={() => focused} />
    </StudioWorkspaceContext.Provider>,
  ));
}

test("Cmd+S saves an unsaved canvas, even one the person can only view", async () => {
  const publishNamed = vi.fn(async () => 'saved' as const);
  await renderWithOwner({ ...tab, draft: true } as typeof tab, publishNamed);
  await key({ key: "s", metaKey: true });
  expect(publishNamed).toHaveBeenCalledExactlyOnceWith(tab.id);
  h.canEdit = false;
  await key({ key: "s", ctrlKey: true });
  expect(publishNamed).toHaveBeenCalledTimes(2);
});

test("Cmd+S does nothing for a saved canvas, an unfocused canvas, or with another modifier", async () => {
  const publishNamed = vi.fn(async () => 'saved' as const);
  await renderWithOwner(tab, publishNamed);
  await key({ key: "s", metaKey: true });
  await renderWithOwner({ ...tab, draft: true } as typeof tab, publishNamed);
  focused = false;
  await key({ key: "s", metaKey: true });
  focused = true;
  await key({ key: "s", metaKey: true, shiftKey: true });
  await key({ key: "s", metaKey: true, altKey: true });
  await key({ key: "s" });
  expect(publishNamed).not.toHaveBeenCalled();
});
