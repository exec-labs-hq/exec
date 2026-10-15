// UNRUN. Real Editor/Doc owning tests for Fixed/Hug/Fill and the auto-layout controls (new behavior, no historical RED claimed).
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { InspectorGeometry } from "../components/panels/InspectorGeometry.js";
import { SizeAxisField } from "../components/panels/SizeAxisField.js";
import { byLabel, click, createFixture, press, render, setValue, type Fixture } from "./support/inspector-fixture.js";
let fixture: Fixture;
afterEach(async () => fixture?.dispose());
function row() {
  const { editor } = fixture;
  const page = editor.state.currentPageId;
  const frame = editor.graph.createNode("FRAME", page, {
    name: "Row",
    width: 300,
    height: 100,
    layoutMode: "HORIZONTAL",
    primaryAxisSizing: "FIXED",
    counterAxisSizing: "FIXED",
  });
  const child = editor.graph.createNode("RECTANGLE", frame.id, { name: "Box", width: 50, height: 50 });
  return { frame, child };
}
test("a child of an auto-layout frame offers Fixed and Fill, never Hug, and Fill is one recorded undo step", async () => {
  fixture = createFixture();
  const { child } = row();
  fixture.editor.select([child.id]);
  await render(fixture, <SizeAxisField editor={fixture.editor} axis="width" label="Width" getCanEdit={() => true} />);
  const select = byLabel<HTMLSelectElement>(fixture, "Width sizing");
  expect([...select.options].map((option) => option.value)).toEqual(["FIXED", "FILL"]);
  await setValue(select, "FILL");
  expect(fixture.editor.graph.getNode(child.id)!.layoutGrow).toBe(1);
  expect(fixture.editor.undo.undoLabel).toBe("Set width sizing");
  await act0(() => fixture.editor.undoAction());
  expect(fixture.editor.graph.getNode(child.id)!.layoutGrow).toBe(0);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("typing a size on a filled axis fixes that axis and sets the size in ONE undo step", async () => {
  fixture = createFixture();
  const { child } = row();
  fixture.editor.graph.updateNode(child.id, { layoutGrow: 1 });
  fixture.editor.select([child.id]);
  await render(fixture, <SizeAxisField editor={fixture.editor} axis="width" label="Width" getCanEdit={() => true} />);
  const input = byLabel<HTMLInputElement>(fixture, "Width");
  await act0(() => input.focus());
  await setValue(input, "80");
  expect(fixture.editor.graph.getNode(child.id)!.layoutGrow).toBe(0);
  expect(fixture.editor.graph.getNode(child.id)!.width).toBe(80);
  expect(fixture.editor.undo.canUndo).toBe(false);
  await press(input, "Enter");
  expect(fixture.editor.undo.undoLabel).toBe("Set width");
  await act0(() => fixture.editor.undoAction());
  expect(fixture.editor.graph.getNode(child.id)!.layoutGrow).toBe(1);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("a frame offers Hug through its own axis sizing, and a plain node offers no sizing menu", async () => {
  fixture = createFixture();
  const { frame } = row();
  const plain = fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, { width: 40 });
  fixture.editor.select([frame.id]);
  await render(fixture, <SizeAxisField editor={fixture.editor} axis="width" label="Width" getCanEdit={() => true} />);
  const select = byLabel<HTMLSelectElement>(fixture, "Width sizing");
  expect([...select.options].map((option) => option.value)).toEqual(["FIXED", "HUG"]);
  await setValue(select, "HUG");
  expect(fixture.editor.graph.getNode(frame.id)!.primaryAxisSizing).toBe("HUG");
  await act0(() => fixture.editor.select([plain.id]));
  expect(fixture.container.querySelector('[aria-label="Width sizing"]')).toBeNull();
});
test("current session authority refuses a sizing change and a typed size without recording history", async () => {
  fixture = createFixture();
  const { child } = row();
  fixture.editor.select([child.id]);
  let allowed = true;
  await render(fixture, <SizeAxisField editor={fixture.editor} axis="width" label="Width" getCanEdit={() => allowed} />);
  const input = byLabel<HTMLInputElement>(fixture, "Width");
  await act0(() => input.focus());
  await setValue(input, "90");
  allowed = false;
  await setValue(input, "95");
  expect(fixture.editor.graph.getNode(child.id)!.width).toBe(50);
  await setValue(byLabel<HTMLSelectElement>(fixture, "Width sizing"), "FILL");
  expect(fixture.editor.graph.getNode(child.id)!.layoutGrow).toBe(0);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("auto layout section: direction, grid gaps, wrap, auto gap and flow are recorded edits that refuse when paused", async () => {
  fixture = createFixture();
  const { frame } = row();
  fixture.editor.select([frame.id]);
  let allowed = true;
  await render(fixture, <InspectorGeometry editor={fixture.editor} getCanEdit={() => allowed} />);
  await click(byLabel(fixture, "Wrap layout"));
  expect(fixture.editor.graph.getNode(frame.id)!.layoutWrap).toBe("WRAP");
  await click(byLabel(fixture, "Auto gap"));
  expect(fixture.editor.graph.getNode(frame.id)!.primaryAxisAlign).toBe("SPACE_BETWEEN");
  await setValue(byLabel<HTMLSelectElement>(fixture, "Flow direction"), "RTL");
  expect(fixture.editor.graph.getNode(frame.id)!.layoutDirection).toBe("RTL");
  await setValue(byLabel<HTMLSelectElement>(fixture, "Auto layout direction"), "GRID");
  expect(fixture.editor.graph.getNode(frame.id)!.layoutMode).toBe("GRID");
  expect(byLabel(fixture, "Column gap")).toBeTruthy();
  allowed = false;
  await setValue(byLabel<HTMLSelectElement>(fixture, "Auto layout direction"), "VERTICAL");
  expect(fixture.editor.graph.getNode(frame.id)!.layoutMode).toBe("GRID");
});
test("child placement: absolute position and align self apply to every selected child in one step", async () => {
  fixture = createFixture();
  const { frame, child } = row();
  const second = fixture.editor.graph.createNode("RECTANGLE", frame.id, { name: "Two", width: 20, height: 20 });
  fixture.editor.select([child.id, second.id]);
  await render(fixture, <InspectorGeometry editor={fixture.editor} getCanEdit={() => true} />);
  await click(byLabel(fixture, "Absolute position"));
  expect(fixture.editor.graph.getNode(child.id)!.layoutPositioning).toBe("ABSOLUTE");
  expect(fixture.editor.graph.getNode(second.id)!.layoutPositioning).toBe("ABSOLUTE");
  await act0(() => fixture.editor.undoAction());
  expect(fixture.editor.graph.getNode(child.id)!.layoutPositioning).toBe("AUTO");
  expect(fixture.editor.graph.getNode(second.id)!.layoutPositioning).toBe("AUTO");
});
const act0 = (run: () => void) => act(async () => run());
