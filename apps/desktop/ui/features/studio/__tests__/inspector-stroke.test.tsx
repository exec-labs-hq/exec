// UNRUN new-spec controls (no historical RED claimed). Real Editor/Doc owner tests for stroke align, per-side weights,
// dash/gap, cap/join and the frozen-target miter scrub, built on the approved copied helpers.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { DEFAULT_STROKE } from "@exec-studio/input/controls/stroke/geometry";
import { InspectorStrokeOptions } from "../components/panels/InspectorStrokeOptions.js";
import { byLabel, click, createFixture, press, render, setValue, type Fixture } from "./support/inspector-fixture.js";
let fixture: Fixture;
afterEach(async () => fixture?.dispose());
function rect(stroked = true) {
  const node = fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, {});
  if (stroked) fixture.editor.graph.updateNode(node.id, { strokes: [structuredClone(DEFAULT_STROKE)] });
  return node;
}
const read = (id: string) => fixture.editor.graph.getNode(id)!;
const show = (allowed: () => boolean = () => true) =>
  render(fixture, <InspectorStrokeOptions editor={fixture.editor} getCanEdit={allowed} />);
test("the section appears only when every selected node has a stroke", async () => {
  fixture = createFixture();
  const a = rect();
  const b = rect(false);
  fixture.editor.select([a.id, b.id]);
  await show();
  expect(fixture.container.querySelector('[aria-label="Stroke options"]')).toBeNull();
  fixture.editor.select([a.id]);
  await show();
  expect(byLabel(fixture, "Stroke options")).toBeTruthy();
});
test("alignment is one undo step across a multi-selection", async () => {
  fixture = createFixture();
  const a = rect();
  const b = rect();
  fixture.editor.select([a.id, b.id]);
  await show();
  fixture.editor.undo.clear();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Stroke align"), "OUTSIDE");
  expect(read(a.id).strokes[0]!.align).toBe("OUTSIDE");
  expect(read(b.id).strokes[0]!.align).toBe("OUTSIDE");
  await act(async () => fixture.editor.undoAction());
  expect(read(a.id).strokes[0]!.align).toBe("CENTER");
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("sides: Top only, a custom weight, then All restore the copied side rules", async () => {
  fixture = createFixture();
  const node = rect();
  fixture.editor.select([node.id]);
  await show();
  fixture.editor.undo.clear();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Stroke sides"), "TOP");
  expect(read(node.id)).toMatchObject({ independentStrokeWeights: true, borderTopWeight: 1, borderLeftWeight: 0 });
  const top = byLabel<HTMLInputElement>(fixture, "Top stroke weight");
  await act(async () => top.focus());
  await setValue(top, "3");
  await press(top, "Enter");
  expect(read(node.id).borderTopWeight).toBe(3);
  await setValue(byLabel<HTMLSelectElement>(fixture, "Stroke sides"), "ALL");
  expect(read(node.id)).toMatchObject({ independentStrokeWeights: false, borderTopWeight: 0 });
  expect(fixture.container.querySelector('[aria-label="Top stroke weight"]')).toBeNull();
});
test("dash toggles, then dash and gap edit the first stroke", async () => {
  fixture = createFixture();
  const node = rect();
  fixture.editor.select([node.id]);
  await show();
  fixture.editor.undo.clear();
  await click(byLabel(fixture, "Dashed stroke"));
  expect(read(node.id).strokes[0]!.dashPattern).toEqual([6, 6]);
  expect(fixture.editor.undo.undoLabel).toBe("Toggle stroke dash");
  const dash = byLabel<HTMLInputElement>(fixture, "Stroke dash");
  await act(async () => dash.focus());
  await setValue(dash, "10");
  await act(async () => dash.blur());
  expect(read(node.id).strokes[0]!.dashPattern).toEqual([10, 6]);
  const gap = byLabel<HTMLInputElement>(fixture, "Stroke gap");
  await act(async () => gap.focus());
  await setValue(gap, "2");
  await act(async () => gap.blur());
  expect(read(node.id).strokes[0]!.dashPattern).toEqual([10, 2]);
});
test("cap and join are single recorded edits that also update the stroke entries", async () => {
  fixture = createFixture();
  const node = rect();
  fixture.editor.select([node.id]);
  await show();
  fixture.editor.undo.clear();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Stroke cap"), "ROUND");
  expect(read(node.id)).toMatchObject({ strokeCap: "ROUND" });
  expect(read(node.id).strokes[0]).toMatchObject({ cap: "ROUND" });
  await setValue(byLabel<HTMLSelectElement>(fixture, "Stroke join"), "BEVEL");
  expect(read(node.id).strokes[0]).toMatchObject({ join: "BEVEL" });
  await act(async () => fixture.editor.undoAction());
  await act(async () => fixture.editor.undoAction());
  expect(fixture.editor.undo.canUndo).toBe(false);
});
async function scrub(_target: { id: string }, value: string) {
  const input = byLabel<HTMLInputElement>(fixture, "Miter limit");
  await act(async () => input.focus());
  await setValue(input, value);
  return input;
}
test("a miter scrub previews unrecorded, commits ONE step and Escape restores the original", async () => {
  fixture = createFixture();
  const node = rect();
  const original = read(node.id).strokeMiterLimit;
  fixture.editor.select([node.id]);
  await show();
  fixture.editor.undo.clear();
  const input = await scrub(node, "9");
  expect(read(node.id).strokeMiterLimit).toBe(9);
  expect(fixture.editor.undo.canUndo).toBe(false);
  await press(input, "Escape");
  expect(read(node.id).strokeMiterLimit).toBe(original);
  const again = await scrub(node, "7");
  await press(again, "Enter");
  expect(read(node.id).strokeMiterLimit).toBe(7);
  await act(async () => fixture.editor.undoAction());
  expect(read(node.id).strokeMiterLimit).toBe(original);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("changing the selection mid-scrub restores the ORIGINAL target and never moves to the new one", async () => {
  fixture = createFixture();
  const a = rect();
  const b = rect();
  const original = read(a.id).strokeMiterLimit;
  fixture.editor.select([a.id]);
  await show();
  fixture.editor.undo.clear();
  await scrub(a, "9");
  expect(read(a.id).strokeMiterLimit).toBe(9);
  await act(async () => fixture.editor.select([b.id]));
  expect(read(a.id).strokeMiterLimit).toBe(original);
  expect(read(b.id).strokeMiterLimit).toBe(original);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("a paused edit fence and unmount restore the original miter limit", async () => {
  fixture = createFixture();
  const node = rect();
  const original = read(node.id).strokeMiterLimit;
  fixture.editor.select([node.id]);
  let allowed = true;
  await show(() => allowed);
  await scrub(node, "9");
  allowed = false;
  await setValue(byLabel<HTMLInputElement>(fixture, "Miter limit"), "11");
  expect(read(node.id).strokeMiterLimit).toBe(original);
  allowed = true;
  await show(() => allowed);
  await scrub(node, "6");
  expect(read(node.id).strokeMiterLimit).toBe(6);
  await act(async () => fixture.root.render(<div />));
  expect(read(node.id).strokeMiterLimit).toBe(original);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
