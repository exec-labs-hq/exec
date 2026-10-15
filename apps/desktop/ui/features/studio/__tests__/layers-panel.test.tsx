import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { LayersPanel } from "../components/panels/LayersPanel.js";
import { byLabel, click, createFixture, find, press, render, setValue, type Fixture } from "./support/inspector-fixture.js";

let fixture: Fixture;
afterEach(async () => fixture?.dispose());

function seed() {
  const { editor } = fixture;
  const page = editor.state.currentPageId;
  const hero = editor.graph.createNode("FRAME", page, { name: "Hero", width: 400, height: 300 });
  const title = editor.graph.createNode("TEXT", hero.id, { name: "Title", width: 100, height: 20 });
  return { hero, title };
}
const mount = (canEdit = true) =>
  render(fixture, <LayersPanel editor={fixture.editor} getCanEdit={() => canEdit} />);
const row = (name: string) => find(fixture, `[role="treeitem"]:has([aria-label="Hide ${name}"])`);

test("lists the page's top-level layers and selecting a row selects the layer", async () => {
  fixture = createFixture();
  const { hero } = seed();
  await mount();
  expect(fixture.container.textContent).toContain("Hero");
  expect(fixture.container.textContent).not.toContain("Title");
  await click(row("Hero"));
  expect([...fixture.editor.state.selectedIds]).toEqual([hero.id]);
});

test("an empty page says nothing exists", async () => {
  fixture = createFixture();
  await mount();
  expect(find(fixture, '[role="status"]').textContent).toBe("Nothing exists");
});

test("a page with layers does not say nothing exists", async () => {
  fixture = createFixture();
  seed();
  await mount();
  expect(fixture.container.textContent).not.toContain("Nothing exists");
});

test("expanding a frame reveals its children", async () => {
  fixture = createFixture();
  seed();
  await mount();
  await click(byLabel(fixture, "Expand Hero"));
  expect(fixture.container.textContent).toContain("Title");
});

test("the visibility toggle is one undoable edit", async () => {
  fixture = createFixture();
  const { hero } = seed();
  await mount();
  await click(byLabel(fixture, "Hide Hero"));
  expect(fixture.editor.graph.getNode(hero.id)!.visible).toBe(false);
  expect(fixture.editor.undo.undoLabel).toBe("Toggle visibility");
  await act(async () => { fixture.editor.undoAction(); });
  expect(fixture.editor.graph.getNode(hero.id)!.visible).toBe(true);
});

test("a read-only session changes nothing", async () => {
  fixture = createFixture();
  const { hero } = seed();
  await mount(false);
  await click(byLabel(fixture, "Lock Hero"));
  expect(fixture.editor.graph.getNode(hero.id)!.locked).toBe(false);
  expect(fixture.editor.undo.canUndo).toBe(false);
});

test("double click renames: Enter commits once, Escape cancels", async () => {
  fixture = createFixture();
  const { hero } = seed();
  await mount();
  await act(async () => { row("Hero").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  let input = byLabel<HTMLInputElement>(fixture, "Layer name");
  await setValue(input, "Landing");
  await press(input, "Enter");
  expect(fixture.editor.graph.getNode(hero.id)!.name).toBe("Landing");
  await act(async () => { row("Landing").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  input = byLabel<HTMLInputElement>(fixture, "Layer name");
  await setValue(input, "Discarded");
  await press(input, "Escape");
  expect(fixture.editor.graph.getNode(hero.id)!.name).toBe("Landing");
});
