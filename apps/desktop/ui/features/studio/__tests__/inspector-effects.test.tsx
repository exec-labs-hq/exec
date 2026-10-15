// UNRUN. Real Editor/Doc owning tests for the Effects section (contracts 3.4 defaults, one undo step per edit).
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { DEFAULT_SHADOW_COLOR } from "@exec-studio/core/constants";
import { InspectorEffects } from "../components/panels/InspectorEffects.js";
import { newEffect } from "../model/effects.js";
import { byLabel, click, createFixture, press, render, setValue, type Fixture } from "./support/inspector-fixture.js";
let fixture: Fixture;
afterEach(async () => fixture?.dispose());
function open(allowed: () => boolean = () => true) {
  const node = fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, {});
  fixture.editor.select([node.id]);
  return { node, shown: render(fixture, <InspectorEffects editor={fixture.editor} getCanEdit={allowed} />) };
}
const effects = (id: string) => fixture.editor.graph.getNode(id)!.effects;
test("new effects use the contracted defaults: shadows 0/4 with spread, blurs no offset", () => {
  expect(newEffect("DROP_SHADOW")).toEqual({
    type: "DROP_SHADOW", color: DEFAULT_SHADOW_COLOR, offset: { x: 0, y: 4 }, radius: 4, spread: 0, visible: true,
  });
  expect(newEffect("INNER_SHADOW").offset).toEqual({ x: 0, y: 4 });
  expect(newEffect("BACKGROUND_BLUR").offset).toEqual({ x: 0, y: 0 });
  expect(newEffect("FOREGROUND_BLUR").spread).toBe(0);
});
test("adding a shadow is one undo step, offers shadow fields and a blur offers none", async () => {
  fixture = createFixture();
  const { node, shown } = open();
  await shown;
  await setValue(byLabel<HTMLSelectElement>(fixture, "Add effect"), "DROP_SHADOW");
  expect(effects(node.id)).toHaveLength(1);
  expect(effects(node.id)[0]).toMatchObject({ type: "DROP_SHADOW", offset: { x: 0, y: 4 }, radius: 4, spread: 0 });
  expect(fixture.editor.undo.undoLabel).toBe("Add effect");
  expect(byLabel(fixture, "Drop shadow 1 X")).toBeTruthy();
  expect(byLabel(fixture, "Drop shadow 1 spread")).toBeTruthy();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Add effect"), "BACKGROUND_BLUR");
  expect(fixture.container.querySelector('[aria-label="Background blur 2 X"]')).toBeNull();
  await act(async () => fixture.editor.undoAction());
  await act(async () => fixture.editor.undoAction());
  expect(effects(node.id)).toHaveLength(0);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("blur and offset edits preview, commit one step on Enter, restore on Escape and accept negative offsets", async () => {
  fixture = createFixture();
  const { node, shown } = open();
  await shown;
  await setValue(byLabel<HTMLSelectElement>(fixture, "Add effect"), "DROP_SHADOW");
  fixture.editor.undo.clear();
  const blur = byLabel<HTMLInputElement>(fixture, "Drop shadow 1 blur");
  await act(async () => blur.focus());
  await setValue(blur, "12");
  expect(effects(node.id)[0]!.radius).toBe(12);
  expect(fixture.editor.undo.canUndo).toBe(false);
  await press(blur, "Escape");
  expect(effects(node.id)[0]!.radius).toBe(4);
  const x = byLabel<HTMLInputElement>(fixture, "Drop shadow 1 X");
  await act(async () => x.focus());
  await setValue(x, "-6");
  await press(x, "Enter");
  expect(effects(node.id)[0]!.offset).toEqual({ x: -6, y: 4 });
  expect(fixture.editor.undo.undoLabel).toBe("Change effect");
  await act(async () => fixture.editor.undoAction());
  expect(effects(node.id)[0]!.offset).toEqual({ x: 0, y: 4 });
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("visibility and remove are recorded edits and paused authority disables the whole section", async () => {
  fixture = createFixture();
  const { node, shown } = open();
  await shown;
  await setValue(byLabel<HTMLSelectElement>(fixture, "Add effect"), "INNER_SHADOW");
  await click(byLabel(fixture, "Hide Inner shadow 1"));
  expect(effects(node.id)[0]!.visible).toBe(false);
  await click(byLabel(fixture, "Remove Inner shadow 1"));
  expect(effects(node.id)).toHaveLength(0);
  await setValue(byLabel<HTMLSelectElement>(fixture, "Add effect"), "DROP_SHADOW");
  fixture.editor.undo.clear();
  await act(async () => fixture.root.render(
    <InspectorEffects editor={fixture.editor} getCanEdit={() => false} />,
  ));
  expect(byLabel<HTMLSelectElement>(fixture, "Add effect").disabled).toBe(true);
  expect(byLabel<HTMLButtonElement>(fixture, "Remove Drop shadow 1").disabled).toBe(true);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
