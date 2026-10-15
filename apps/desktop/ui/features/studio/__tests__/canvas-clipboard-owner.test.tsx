import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEditor, type Editor } from "@exec-studio/core/editor";
import { tab } from "./support/chrome-fixture.js";

const native = vi.hoisted(() => ({ copy: vi.fn() }));
vi.mock("../../../platform/tauri/studio/clipboard.js", () => ({ studioClipboardCopy: native.copy, studioClipboardPaste: vi.fn() }));

import {
  COPY_FAILED, NOTHING_TO_PASTE, NOT_EDITABLE, PASTE_FAILED, useCanvasClipboard,
} from "../runtime/useCanvasClipboard.js";

type Owner = ReturnType<typeof useCanvasClipboard>;
let root: Root;
let host: HTMLDivElement;
let editor: Editor;
let owner: Owner;
const log: string[] = [];
const importMedia = vi.fn(async (_request: unknown) => {});
const session = {
  canEdit: true, current: true, outcome: "scene" as string, pasteError: null as unknown,
  settle: vi.fn(async () => { log.push("settle"); }),
  getCanEdit: () => session.canEdit,
  isCurrent: () => session.current,
  getViewportSize: () => ({ width: 800, height: 600 }),
  pasteClipboard: vi.fn(async (_at?: unknown) => { log.push("paste"); if (session.pasteError) throw session.pasteError; return session.outcome; }),
};
function Harness() {
  owner = useCanvasClipboard(tab, () => ({ editor, clientId: "client-a" }) as never, () => session as never, importMedia);
  return <span>{owner.clipboardNotice}</span>;
}
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  Object.assign(session, { canEdit: true, current: true, outcome: "scene", pasteError: null });
  log.length = 0;
  native.copy.mockReset().mockImplementation(async () => { log.push("native copy"); return {}; });
  importMedia.mockClear();
  session.settle.mockClear();
  session.pasteClipboard.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  editor.dispose();
});
const frame = (name: string) => editor.graph.createNode("FRAME", editor.state.currentPageId, { name, width: 10, height: 10 });
const notice = () => host.textContent;
const run = (work: () => Promise<void>) => act(async () => { await work().catch(() => undefined); });
/** The rejection, captured inside act so the notice it set is flushed before the assertion. */
const rejection = async (work: () => Promise<void>) => {
  let error: unknown;
  await act(async () => { error = await work().then(() => undefined, (reason: unknown) => reason); });
  return error;
};

test("copy with nothing selected is a no-op: no settle, no native call, no notice", async () => {
  await run(() => owner.copySelection());
  expect(log).toEqual([]);
  expect(native.copy).not.toHaveBeenCalled();
  expect(notice()).toBe("");
});

test("copy settles completed edits first and sends the selected ids for this client", async () => {
  const a = frame("A"), b = frame("B");
  editor.select([a.id, b.id]);
  await run(() => owner.copySelection());
  expect(log).toEqual(["settle", "native copy"]);
  expect(native.copy).toHaveBeenCalledWith({ project_id: "cp_1", client_id: "client-a", node_ids: [a.id, b.id] });
});

test("a failed copy rejects, shows fixed copy and never reports success", async () => {
  editor.select([frame("A").id]);
  native.copy.mockRejectedValueOnce({ code: "too_large", message: "private detail", retryable: false });
  expect(await rejection(() => owner.copySelection())).toMatchObject({ code: "too_large" });
  expect(notice()).toBe(COPY_FAILED);
  session.current = false;
  expect(await rejection(() => owner.copySelection())).toBeInstanceOf(Error);
});

test("cut deletes exactly the copied layers after the copy succeeded", async () => {
  const a = frame("A");
  editor.select([a.id]);
  await run(() => owner.cutSelection());
  expect(log).toEqual(["settle", "native copy"]);
  expect(editor.graph.getNode(a.id)).toBeUndefined();
});

test("a failed copy keeps the layers in place for cut", async () => {
  const a = frame("A");
  editor.select([a.id]);
  native.copy.mockRejectedValueOnce({ code: "unavailable", message: "x", retryable: true });
  await run(() => owner.cutSelection());
  expect(editor.graph.getNode(a.id)).toBeDefined();
  expect(notice()).toBe(COPY_FAILED);
});

test("cut keeps the layers when the selection changed or the canvas stopped being editable during the copy", async () => {
  const a = frame("A"), b = frame("B");
  editor.select([a.id]);
  native.copy.mockImplementationOnce(async () => { editor.select([b.id]); return {}; });
  await run(() => owner.cutSelection());
  expect(editor.graph.getNode(a.id)).toBeDefined();
  expect(editor.graph.getNode(b.id)).toBeDefined();
  editor.select([a.id]);
  native.copy.mockImplementationOnce(async () => { session.canEdit = false; return {}; });
  await run(() => owner.cutSelection());
  expect(editor.graph.getNode(a.id)).toBeDefined();
});

test("cut on a canvas that cannot be edited never copies", async () => {
  editor.select([frame("A").id]);
  session.canEdit = false;
  await run(() => owner.cutSelection());
  expect(native.copy).not.toHaveBeenCalled();
  expect(notice()).toBe(NOT_EDITABLE);
});

test("paste goes through the session's single native owner, with the explicit point when given", async () => {
  await run(() => owner.pasteAt({ x: 5, y: 6 }));
  expect(session.pasteClipboard).toHaveBeenCalledWith({ x: 5, y: 6 });
  await run(() => owner.pasteAt());
  expect(session.pasteClipboard).toHaveBeenLastCalledWith(undefined);
  expect(importMedia).not.toHaveBeenCalled();
  expect(notice()).toBe("");
});

test("a pasteboard image goes to the shared import owner at the point or the viewport center", async () => {
  session.outcome = "image";
  await run(() => owner.pasteAt({ x: 9, y: 8 }));
  expect(importMedia).toHaveBeenLastCalledWith({ source: "clipboard", at: { x: 9, y: 8 } });
  await run(() => owner.pasteAt());
  expect(importMedia).toHaveBeenLastCalledWith({ source: "clipboard", at: { x: 400, y: 300 } });
});

test("empty, refused and failed pastes show fixed copy; a read-only canvas never starts one", async () => {
  session.outcome = "none";
  await run(() => owner.pasteAt());
  expect(notice()).toBe(NOTHING_TO_PASTE);
  session.outcome = "refused";
  await run(() => owner.pasteAt());
  expect(notice()).toBe(PASTE_FAILED);
  session.pasteError = { code: "unavailable" };
  expect(await rejection(() => owner.pasteAt())).toMatchObject({ code: "unavailable" });
  expect(notice()).toBe(PASTE_FAILED);
  session.pasteError = null;
  session.canEdit = false;
  session.pasteClipboard.mockClear();
  await run(() => owner.pasteAt());
  expect(session.pasteClipboard).not.toHaveBeenCalled();
  expect(notice()).toBe(NOT_EDITABLE);
});
