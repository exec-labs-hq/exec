// UNRUN. Real Editor/Doc owning tests for the Text section over the native font catalog (mocked at the platform driver only).
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi, type MockInstance } from "vitest";
import { fontManager } from "@exec-studio/core/text/fonts";
import { InspectorText, TEXT_REFUSED } from "../components/panels/InspectorText.js";
import { byLabel, click, createFixture, render, setValue, type Fixture } from "./support/inspector-fixture.js";
const families = vi.hoisted(() => [
  { family: "Inter", fontId: "i", styles: [
    { name: "Regular", fontId: "i1", faceIndex: 0 },
    { name: "Semibold", fontId: "i2", faceIndex: 0 },
    { name: "Bold Italic", fontId: "i3", faceIndex: 0 },
  ] },
  { family: "Geist", fontId: "g", styles: [{ name: "Regular", fontId: "g1", faceIndex: 0 }] },
]);
vi.mock("../../../platform/tauri/studio/fonts.js", () => ({
  studioFontsList: vi.fn(async () => ({ families })),
  studioFontBytes: vi.fn(),
}));
let fixture: Fixture;
let load: MockInstance;
beforeEach(() => {
  load = vi.spyOn(fontManager, "loadFont").mockResolvedValue(null as never);
});
afterEach(async () => {
  load.mockRestore();
  await fixture?.dispose();
});
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
function text() {
  return fixture.editor.graph.createNode("TEXT", fixture.editor.state.currentPageId, {
    text: "Hello", fontFamily: "Inter", fontSize: 16, fontWeight: 400,
  });
}
async function open(allowed: () => boolean = () => true) {
  const node = text();
  fixture.editor.select([node.id]);
  await render(fixture, <InspectorText editor={fixture.editor} getCanEdit={allowed} />);
  await act(async () => byLabel<HTMLInputElement>(fixture, "Font family").focus());
  await flush();
  return node;
}
const option = (name: string) =>
  [...fixture.container.querySelectorAll<HTMLButtonElement>('[role="listbox"] button')].find((node) => node.textContent === name)!;
test("the family list comes from the native catalog, filters by typing and a pick loads then records one step", async () => {
  fixture = createFixture();
  const node = await open();
  expect([...fixture.container.querySelectorAll('[role="listbox"] button')].map((item) => item.textContent)).toEqual(["Inter", "Geist"]);
  await setValue(byLabel<HTMLInputElement>(fixture, "Font family"), "gei");
  expect([...fixture.container.querySelectorAll('[role="listbox"] button')].map((item) => item.textContent)).toEqual(["Geist"]);
  await click(option("Geist"));
  await flush();
  expect(load).toHaveBeenCalledWith("Geist", "Regular");
  expect(fixture.editor.graph.getNode(node.id)!.fontFamily).toBe("Geist");
  expect(fixture.editor.undo.undoLabel).toBe("Change font");
  await act(async () => fixture.editor.undoAction());
  expect(fixture.editor.graph.getNode(node.id)!.fontFamily).toBe("Inter");
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("authority lost while the font loads refuses visibly and records nothing", async () => {
  fixture = createFixture();
  let allowed = true;
  const node = await open(() => allowed);
  let release: () => void = () => {};
  load.mockImplementationOnce(() => new Promise((done) => { release = () => done(null as never); }));
  await click(option("Geist"));
  allowed = false;
  release();
  await flush();
  expect(fixture.editor.graph.getNode(node.id)!.fontFamily).toBe("Inter");
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(TEXT_REFUSED);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("styles come from the family's catalog faces as distinct weight/italic pairs and set both fields", async () => {
  fixture = createFixture();
  const node = await open();
  const select = byLabel<HTMLSelectElement>(fixture, "Font style");
  expect([...select.options].map((item) => item.textContent)).toEqual(["Regular", "Semi Bold", "Bold Italic"]);
  await setValue(select, "700:i");
  await flush();
  const stored = fixture.editor.graph.getNode(node.id)!;
  expect([stored.fontWeight, stored.italic]).toEqual([700, true]);
  expect(load).toHaveBeenCalledWith("Inter", "Bold Italic");
  expect(fixture.editor.undo.undoLabel).toBe("Change font style");
});
test("line height switches Auto and Fixed, alignment and decoration are single recorded edits", async () => {
  fixture = createFixture();
  const node = await open();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Line height mode"), "FIXED");
  expect(fixture.editor.graph.getNode(node.id)!.lineHeight).toBe(19);
  expect(byLabel(fixture, "Line height")).toBeTruthy();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Line height mode"), "AUTO");
  expect(fixture.editor.graph.getNode(node.id)!.lineHeight).toBeNull();
  await click(byLabel(fixture, "Text align center"));
  await click(byLabel(fixture, "Text vertical align bottom"));
  await click(byLabel(fixture, "Underline"));
  let stored = fixture.editor.graph.getNode(node.id)!;
  expect([stored.textAlignHorizontal, stored.textAlignVertical, stored.textDecoration]).toEqual(["CENTER", "BOTTOM", "UNDERLINE"]);
  await click(byLabel(fixture, "Underline"));
  stored = fixture.editor.graph.getNode(node.id)!;
  expect(stored.textDecoration).toBe("NONE");
});
test("paused authority disables every text control and records nothing", async () => {
  fixture = createFixture();
  const node = text();
  fixture.editor.select([node.id]);
  await render(fixture, <InspectorText editor={fixture.editor} getCanEdit={() => false} />);
  expect(byLabel<HTMLInputElement>(fixture, "Font family").disabled).toBe(true);
  expect(byLabel<HTMLButtonElement>(fixture, "Text align center").disabled).toBe(true);
  expect(byLabel<HTMLSelectElement>(fixture, "Font style").disabled).toBe(true);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
