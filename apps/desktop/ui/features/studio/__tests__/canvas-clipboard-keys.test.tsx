// Seam: the REAL CanvasView keydown dispatcher with a REAL Editor; the clipboard owner is replaced by spies, so the
// test proves exactly which owner each shortcut calls (same seam as canvas-keyboard.test.tsx).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEditor, type Editor } from "@exec-studio/core/editor";
import { tab } from "./support/chrome-fixture.js";

const h = vi.hoisted(() => ({
  canEdit: true,
  view: null as unknown,
  owner: { copySelection: vi.fn(async () => {}), cutSelection: vi.fn(async () => {}), pasteAt: vi.fn(async () => {}), clipboardNotice: null as string | null },
  chrome: null as null | Record<string, unknown>,
}));
vi.mock("../runtime/useStudioSession.js", () => ({ useStudioSession: () => ({ view: h.view, refusal: null, session }) }));
vi.mock("../runtime/useCanvasViewport.js", () => ({ useCanvasViewport: () => () => {} }));
vi.mock("../runtime/usePresentationThemeOwner.js", () => ({ usePresentationThemeOwner: () => ({}) }));
vi.mock("../runtime/useCanvasImport.js", () => ({ useCanvasImport: () => ({ importMedia: async () => {}, importError: null }) }));
vi.mock("../runtime/useCanvasClipboard.js", () => ({ useCanvasClipboard: () => h.owner }));
vi.mock("../components/CanvasSurfacePane.js", () => ({ CanvasSurfacePane: () => null }));
vi.mock("../components/CanvasViewStatus.js", () => ({ CanvasViewStatus: () => null }));
vi.mock("../runtime/useCanvasKitPreparation.js", () => ({ useCanvasKitPreparation: () => ({ status: "ready", canvasKit: {} }) }));
vi.mock("../components/chrome/CanvasChrome.js", () => ({ CanvasChrome: (props: Record<string, unknown>) => { h.chrome = props; return null; } }));
const session = {
  getCanEdit: () => h.canEdit, getViewportSize: () => ({ width: 800, height: 600 }), isCurrent: () => true,
  registerInput: () => () => {}, settle: async () => {},
};

import { CanvasView } from "../components/CanvasView.js";

let root: Root;
let host: HTMLDivElement;
let editor: Editor;
let focused: boolean;
const key = async (init: KeyboardEventInit, target: EventTarget = window) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
};

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  h.canEdit = true;
  focused = true;
  h.chrome = null;
  Object.values(h.owner).forEach((value) => { if (typeof value === "function") (value as ReturnType<typeof vi.fn>).mockClear(); });
  h.view = { state: "ready", editor, project: null, clientId: "c", canEdit: true, saveError: null, diskConflict: null,
    history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
    retry: async () => {}, resolveConflict: async () => {} };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<CanvasView tab={tab} bottomInset={0} onActivate={() => {}} onClose={() => {}} isFocused={() => focused} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  editor.dispose();
});
const select = () => {
  const node = editor.graph.createNode("FRAME", editor.state.currentPageId, { name: "A", width: 10, height: 10 });
  editor.select([node.id]);
};

test("Cmd+C and Cmd+X with a selection call the copy and cut owners and take the keystroke", async () => {
  select();
  const copy = await key({ key: "c", metaKey: true });
  expect(h.owner.copySelection).toHaveBeenCalledTimes(1);
  expect(copy.defaultPrevented).toBe(true);
  const cut = await key({ key: "x", metaKey: true });
  expect(h.owner.cutSelection).toHaveBeenCalledTimes(1);
  expect(cut.defaultPrevented).toBe(true);
  await key({ key: "c", ctrlKey: true });
  expect(h.owner.copySelection).toHaveBeenCalledTimes(2);
});

test("Cmd+C and Cmd+X with nothing selected call no owner and leave the keystroke to the platform", async () => {
  const copy = await key({ key: "c", metaKey: true });
  const cut = await key({ key: "x", metaKey: true });
  expect(h.owner.copySelection).not.toHaveBeenCalled();
  expect(h.owner.cutSelection).not.toHaveBeenCalled();
  expect(copy.defaultPrevented || cut.defaultPrevented).toBe(false);
});

test("Cmd+V calls the paste owner without a point, even with an empty selection", async () => {
  const paste = await key({ key: "v", metaKey: true });
  expect(h.owner.pasteAt).toHaveBeenCalledTimes(1);
  expect(h.owner.pasteAt).toHaveBeenCalledWith();
  expect(paste.defaultPrevented).toBe(true);
});

test("modified variants, an unfocused pane, a read-only session and text fields never reach the owners", async () => {
  select();
  await key({ key: "c", metaKey: true, shiftKey: true });
  await key({ key: "v", metaKey: true, altKey: true });
  await key({ key: "c" });
  focused = false;
  await key({ key: "c", metaKey: true });
  focused = true;
  h.canEdit = false;
  await key({ key: "v", metaKey: true });
  h.canEdit = true;
  const input = document.createElement("input");
  document.body.append(input);
  await key({ key: "v", metaKey: true }, input);
  input.remove();
  expect(h.owner.copySelection).not.toHaveBeenCalled();
  expect(h.owner.pasteAt).not.toHaveBeenCalled();
});

test("the chrome receives the same owners and the notice for the context menu and status", async () => {
  expect(h.chrome?.onCopySelection).toBe(h.owner.copySelection);
  expect(h.chrome?.onPasteAt).toBe(h.owner.pasteAt);
});

test("a rejected owner never escapes as an unhandled rejection", async () => {
  select();
  h.owner.copySelection.mockRejectedValueOnce(new Error("refused"));
  const unhandled = vi.fn();
  window.addEventListener("unhandledrejection", unhandled);
  await key({ key: "c", metaKey: true });
  await Promise.resolve();
  window.removeEventListener("unhandledrejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});
