// UNRUN new-spec controls (no historical RED claimed). Real Editor/Doc owner tests for switching an existing effect's
// type through the approved copied `updateType`, with the feature-owned presence check and edit authority.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { switchEffectType } from "../runtime/effect-type.js";
import { InspectorEffects } from "../components/panels/InspectorEffects.js";
import { newEffect } from "../model/effects.js";
import { byLabel, createFixture, render, setValue, type Fixture } from "./support/inspector-fixture.js";
let fixture: Fixture;
afterEach(async () => fixture?.dispose());
function rect(...types: Parameters<typeof newEffect>[0][]) {
  const node = fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, {});
  fixture.editor.graph.updateNode(node.id, { effects: types.map((type) => newEffect(type)) });
  return node;
}
const effects = (id: string) => fixture.editor.graph.getNode(id)!.effects;
const show = (allowed: () => boolean = () => true) =>
  render(fixture, <InspectorEffects editor={fixture.editor} getCanEdit={allowed} />);
test("a shadow switched to a blur loses its offset and spread in one undo step", async () => {
  fixture = createFixture();
  const node = rect("DROP_SHADOW");
  fixture.editor.select([node.id]);
  await show();
  fixture.editor.undo.clear();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Drop shadow 1 type"), "BACKGROUND_BLUR");
  expect(effects(node.id)[0]).toMatchObject({ type: "BACKGROUND_BLUR", offset: { x: 0, y: 0 }, spread: 0, radius: 4 });
  expect(fixture.editor.undo.undoLabel).toBe("Change effect type");
  await act(async () => fixture.editor.undoAction());
  expect(effects(node.id)[0]).toMatchObject({ type: "DROP_SHADOW", offset: { x: 0, y: 4 } });
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("a blur switched to a shadow gets the 0/4 offset and zero spread; shadow to shadow keeps its offset", async () => {
  fixture = createFixture();
  const node = rect("FOREGROUND_BLUR", "DROP_SHADOW");
  fixture.editor.graph.updateNode(node.id, {
    effects: effects(node.id).map((entry, at) => (at === 1 ? { ...entry, offset: { x: 3, y: 9 } } : entry)),
  });
  fixture.editor.select([node.id]);
  await show();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Foreground blur 1 type"), "INNER_SHADOW");
  expect(effects(node.id)[0]).toMatchObject({ type: "INNER_SHADOW", offset: { x: 0, y: 4 }, spread: 0 });
  await setValue(byLabel<HTMLSelectElement>(fixture, "Drop shadow 2 type"), "INNER_SHADOW");
  expect(effects(node.id)[1]).toMatchObject({ type: "INNER_SHADOW", offset: { x: 3, y: 9 } });
});
test("a selected node without that effect is skipped and never reaches the helper", async () => {
  fixture = createFixture();
  const withEffect = rect("DROP_SHADOW");
  const without = rect();
  fixture.editor.select([withEffect.id, without.id]);
  fixture.editor.undo.clear();
  expect(switchEffectType(fixture.editor, () => true, 0, "BACKGROUND_BLUR")).toBe(true);
  expect(effects(withEffect.id)[0]!.type).toBe("BACKGROUND_BLUR");
  expect(effects(without.id)).toHaveLength(0);
  fixture.editor.select([without.id]);
  expect(switchEffectType(fixture.editor, () => true, 0, "DROP_SHADOW")).toBe(false);
  expect(effects(without.id)).toHaveLength(0);
});
test("a stale index after the effect was removed changes nothing", async () => {
  fixture = createFixture();
  const node = rect("DROP_SHADOW");
  fixture.editor.select([node.id]);
  fixture.editor.graph.updateNode(node.id, { effects: [] });
  fixture.editor.undo.clear();
  expect(switchEffectType(fixture.editor, () => true, 0, "BACKGROUND_BLUR")).toBe(false);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("paused authority refuses the switch at call time", async () => {
  fixture = createFixture();
  const node = rect("DROP_SHADOW");
  fixture.editor.select([node.id]);
  let allowed = true;
  await show(() => allowed);
  fixture.editor.undo.clear();
  allowed = false;
  await setValue(byLabel<HTMLSelectElement>(fixture, "Drop shadow 1 type"), "BACKGROUND_BLUR");
  expect(effects(node.id)[0]!.type).toBe("DROP_SHADOW");
  expect(fixture.editor.undo.canUndo).toBe(false);
});
