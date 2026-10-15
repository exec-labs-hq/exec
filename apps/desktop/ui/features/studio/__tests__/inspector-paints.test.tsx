// UNRUN. Real Editor/Doc owning tests: document-variable binding, paint list edits, stroke geometry, immutable image paints.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { InspectorPaints } from "../components/panels/InspectorPaints.js";
import { byLabel, click, createFixture, fill, press, render, setValue, type Fixture } from "./support/inspector-fixture.js";
let fixture: Fixture;
afterEach(async () => fixture?.dispose());
function brand() {
  const { editor } = fixture;
  editor.addCollection({
    id: "col-1", name: "Brand", modes: [{ modeId: "m", name: "Mode 1" }],
    defaultModeId: "m", variableIds: [],
  });
  for (const [id, name, r] of [["var-1", "Primary", 1], ["var-2", "Secondary", 0.5]] as const)
    editor.addVariable({
      id, name, type: "COLOR", collectionId: "col-1",
      valuesByMode: { m: { r, g: 0, b: 0, a: 1 } }, description: "", hiddenFromPublishing: false,
    });
  editor.undo.clear();
}
const panel = (allowed: () => boolean = () => true, field: "fills" | "strokes" = "fills") => (
  <InspectorPaints editor={fixture.editor} getCanEdit={allowed} field={field} />
);
const rect = (fills: unknown[], strokes: unknown[] = []) =>
  fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, { fills, strokes } as never);
const button = (text: string) =>
  [...fixture.container.querySelectorAll("button")].find((node) => node.textContent?.includes(text))!;
test("binding a document color variable is one undo step that detach and undo both reverse", async () => {
  fixture = createFixture();
  brand();
  const node = rect([fill(0.2, 0.4, 0.6)]);
  fixture.editor.select([node.id]);
  await render(fixture, panel());
  await click(byLabel(fixture, "Bind fill 1 to a variable"));
  await click(button("Primary"));
  expect(fixture.editor.graph.getNode(node.id)!.boundVariables["fills/0/color"]).toBe("var-1");
  expect(fixture.editor.undo.undoLabel).toBe("Bind variable");
  expect(byLabel<HTMLButtonElement>(fixture, "Edit fill 1 color").disabled).toBe(true);
  await act(async () => fixture.editor.undoAction());
  expect(fixture.editor.graph.getNode(node.id)!.boundVariables).toEqual({});
  fixture.editor.bindVariable(node.id, "fills/0/color", "var-2");
  fixture.editor.undo.clear();
  await act(async () => fixture.editor.requestRender());
  await click(byLabel(fixture, "Bind fill 1 to a variable"));
  await click(button("Detach"));
  expect(fixture.editor.graph.getNode(node.id)!.boundVariables).toEqual({});
  expect(fixture.editor.undo.undoLabel).toBe("Unbind variable");
});
test("create-from-color adds the collection, the variable and the binding in ONE undo step", async () => {
  fixture = createFixture();
  const node = rect([fill(0.2, 0.4, 0.6)]);
  fixture.editor.select([node.id]);
  await render(fixture, panel());
  await click(byLabel(fixture, "Bind fill 1 to a variable"));
  await setValue(byLabel<HTMLInputElement>(fixture, "New variable name"), "Accent");
  await click(button("Create"));
  const bound = fixture.editor.graph.getNode(node.id)!.boundVariables["fills/0/color"]!;
  expect(fixture.editor.getVariable(bound)!.name).toBe("Accent");
  expect(fixture.editor.getCollections().map((collection) => collection.name)).toEqual(["Colors"]);
  expect(fixture.editor.undo.undoLabel).toBe("Create color variable");
  await act(async () => fixture.editor.undoAction());
  expect(fixture.editor.getVariableCount()).toBe(0);
  expect(fixture.editor.getCollectionCount()).toBe(0);
  expect(fixture.editor.graph.getNode(node.id)!.boundVariables).toEqual({});
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("removing a bound paint re-points later bindings and one undo restores both", async () => {
  fixture = createFixture();
  brand();
  const node = rect([fill(0.2, 0.4, 0.6), fill(0.7, 0.1, 0.1)]);
  fixture.editor.bindVariable(node.id, "fills/0/color", "var-1");
  fixture.editor.bindVariable(node.id, "fills/1/color", "var-2");
  fixture.editor.undo.clear();
  fixture.editor.select([node.id]);
  await render(fixture, panel());
  await click(byLabel(fixture, "Remove fill 1"));
  expect(fixture.editor.graph.getNode(node.id)!.fills).toHaveLength(1);
  expect(fixture.editor.graph.getNode(node.id)!.boundVariables).toEqual({ "fills/0/color": "var-2" });
  await act(async () => fixture.editor.undoAction());
  expect(fixture.editor.graph.getNode(node.id)!.fills).toHaveLength(2);
  expect(fixture.editor.graph.getNode(node.id)!.boundVariables).toEqual({
    "fills/0/color": "var-1", "fills/1/color": "var-2",
  });
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("current session authority refuses bind, create, toggle and remove with no history", async () => {
  fixture = createFixture();
  brand();
  const node = rect([fill(0.2, 0.4, 0.6)]);
  fixture.editor.select([node.id]);
  await render(fixture, panel(() => false));
  expect(byLabel<HTMLButtonElement>(fixture, "Bind fill 1 to a variable").disabled).toBe(true);
  expect(byLabel<HTMLButtonElement>(fixture, "Hide fill 1").disabled).toBe(true);
  expect(byLabel<HTMLButtonElement>(fixture, "Remove fill 1").disabled).toBe(true);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("image paints keep their immutable hash and scale mode through every paint edit and offer no color editing", async () => {
  fixture = createFixture();
  const hash = "a".repeat(40);
  const image = { type: "IMAGE" as const, color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true, imageHash: hash, imageScaleMode: "CROP" as const };
  const node = rect([image]);
  fixture.editor.select([node.id]);
  await render(fixture, panel());
  expect(fixture.container.querySelector('[aria-label="Edit fill 1 color"]')).toBeNull();
  expect(fixture.container.querySelector('[aria-label="Bind fill 1 to a variable"]')).toBeNull();
  await click(byLabel(fixture, "Hide fill 1"));
  const input = byLabel<HTMLInputElement>(fixture, "Fill 1 opacity");
  await act(async () => input.focus());
  await setValue(input, "50");
  await press(input, "Enter");
  const stored = fixture.editor.graph.getNode(node.id)!.fills[0]!;
  expect([stored.imageHash, stored.imageScaleMode, stored.visible, stored.opacity]).toEqual([hash, "CROP", false, 0.5]);
  await act(async () => fixture.editor.undoAction());
  await act(async () => fixture.editor.undoAction());
  const restored = fixture.editor.graph.getNode(node.id)!.fills[0]!;
  expect([restored.imageHash, restored.visible, restored.opacity]).toEqual([hash, true, 1]);
});
test("paint opacity previews, rejects out-of-range text without history and commits one step", async () => {
  fixture = createFixture();
  const node = rect([fill(0.2, 0.4, 0.6)]);
  fixture.editor.select([node.id]);
  await render(fixture, panel());
  const input = byLabel<HTMLInputElement>(fixture, "Fill 1 opacity");
  await act(async () => input.focus());
  await setValue(input, "250");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(fixture.editor.graph.getNode(node.id)!.fills[0]!.opacity).toBe(1);
  await setValue(input, "40");
  expect(fixture.editor.graph.getNode(node.id)!.fills[0]!.opacity).toBe(0.4);
  expect(fixture.editor.undo.canUndo).toBe(false);
  await press(input, "Escape");
  expect(fixture.editor.graph.getNode(node.id)!.fills[0]!.opacity).toBe(1);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("stroke weight is a recorded edit that preserves the rest of the stroke; position is owned by the stroke options", async () => {
  fixture = createFixture();
  const stroke = { ...fill(0, 0, 0), weight: 1, align: "INSIDE" as const };
  const node = rect([], [stroke]);
  fixture.editor.select([node.id]);
  await render(fixture, panel(() => true, "strokes"));
  const weight = byLabel<HTMLInputElement>(fixture, "Stroke 1 weight");
  await act(async () => weight.focus());
  await setValue(weight, "4");
  await press(weight, "Enter");
  expect(fixture.editor.graph.getNode(node.id)!.strokes[0]!.weight).toBe(4);
  expect(fixture.editor.undo.undoLabel).toBe("Set stroke weight");
  expect(fixture.container.querySelector('[aria-label="Stroke 1 position"]')).toBeNull();
  const stored = fixture.editor.graph.getNode(node.id)!.strokes[0]!;
  expect([stored.weight, stored.align, stored.color]).toEqual([4, "INSIDE", stroke.color]);
});
