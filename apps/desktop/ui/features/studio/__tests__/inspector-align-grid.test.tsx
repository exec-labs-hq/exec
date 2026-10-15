// UNRUN new-spec controls (no historical RED claimed). Real Editor/Doc owner tests for the 3x3 alignment matrix and
// grid tracks built on the approved copied helpers: one undo step per edit, synchronous edit authority, single-grid tracks.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { ALIGN_VERTICAL } from "@exec-studio/input/controls/layout/align-cells";
import { InspectorAutoLayout } from "../components/panels/InspectorAutoLayout.js";
import { byLabel, click, createFixture, render, setValue, type Fixture } from "./support/inspector-fixture.js";
let fixture: Fixture;
afterEach(async () => fixture?.dispose());
function frame(mode: "HORIZONTAL" | "VERTICAL" | "GRID") {
  const node = fixture.editor.graph.createNode("FRAME", fixture.editor.state.currentPageId, {});
  fixture.editor.setLayoutMode(node.id, mode);
  return node;
}
const read = (id: string) => fixture.editor.graph.getNode(id)!;
const show = (allowed: () => boolean = () => true) =>
  render(fixture, <InspectorAutoLayout editor={fixture.editor} getCanEdit={allowed} />);
test("a horizontal frame offers the 3x3 matrix; a cell sets both axes in one undo step", async () => {
  fixture = createFixture();
  const node = frame("HORIZONTAL");
  fixture.editor.select([node.id]);
  await show();
  expect(fixture.container.querySelectorAll('[aria-label="Alignment"] [role="radio"]')).toHaveLength(9);
  fixture.editor.undo.clear();
  await click(byLabel(fixture, "Align center center"));
  expect(read(node.id)).toMatchObject({ primaryAxisAlign: "CENTER", counterAxisAlign: "CENTER" });
  expect(fixture.editor.undo.undoLabel).toBe("Change alignment");
  expect(byLabel(fixture, "Align center center").getAttribute("aria-checked")).toBe("true");
  await act(async () => fixture.editor.undoAction());
  expect(read(node.id).primaryAxisAlign).not.toBe("CENTER");
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("a vertical frame uses the vertical table order from the copied helper", async () => {
  fixture = createFixture();
  const node = frame("VERTICAL");
  fixture.editor.select([node.id]);
  await show();
  const labels = [...fixture.container.querySelectorAll('[aria-label="Alignment"] [role="radio"]')].map(
    (cell) => cell.getAttribute("aria-label"),
  );
  expect(labels).toEqual(
    ALIGN_VERTICAL.map((cell) => `Align ${cell.primary.toLowerCase()} ${cell.counter.toLowerCase()}`),
  );
});
test("two frames are one batch and mixed modes or paused authority offer no change", async () => {
  fixture = createFixture();
  const a = frame("HORIZONTAL");
  const b = frame("HORIZONTAL");
  fixture.editor.select([a.id, b.id]);
  await show();
  fixture.editor.undo.clear();
  await click(byLabel(fixture, "Align max max"));
  expect(read(a.id).primaryAxisAlign).toBe("MAX");
  expect(read(b.id).counterAxisAlign).toBe("MAX");
  await act(async () => fixture.editor.undoAction());
  expect(fixture.editor.undo.canUndo).toBe(false);
  expect(read(a.id).primaryAxisAlign).not.toBe("MAX");
  const c = frame("VERTICAL");
  fixture.editor.select([a.id, c.id]);
  await show();
  expect(fixture.container.querySelector('[aria-label="Alignment"]')).toBeNull();
});
test("the matrix reads the edit authority at click time, not from the last render", async () => {
  fixture = createFixture();
  const node = frame("HORIZONTAL");
  fixture.editor.select([node.id]);
  let allowed = true;
  await show(() => allowed);
  fixture.editor.undo.clear();
  allowed = false;
  await click(byLabel(fixture, "Align max min"));
  expect(read(node.id).primaryAxisAlign).not.toBe("MAX");
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("grid tracks add, resize, retype and remove for one grid, each one undo step", async () => {
  fixture = createFixture();
  const node = frame("GRID");
  fixture.editor.select([node.id]);
  await show();
  const before = read(node.id).gridTemplateColumns.length;
  fixture.editor.undo.clear();
  await click(byLabel(fixture, "Add column track"));
  expect(read(node.id).gridTemplateColumns).toHaveLength(before + 1);
  expect(read(node.id).gridTemplateColumns.at(-1)).toEqual({ sizing: "FR", value: 1 });
  expect(fixture.editor.undo.undoLabel).toBe("Add grid track");
  await setValue(byLabel<HTMLSelectElement>(fixture, "Column 1 sizing"), "FIXED");
  expect(read(node.id).gridTemplateColumns[0]!.sizing).toBe("FIXED");
  const size = byLabel<HTMLInputElement>(fixture, "Column 1 size");
  await act(async () => size.focus());
  await setValue(size, "120");
  await act(async () => size.blur());
  expect(read(node.id).gridTemplateColumns[0]).toMatchObject({ sizing: "FIXED", value: 120 });
  await click(byLabel(fixture, "Remove Column 1"));
  expect(read(node.id).gridTemplateColumns).toHaveLength(before);
  expect(fixture.editor.undo.undoLabel).toBe("Remove grid track");
});
test("track edits need ONE selected grid and a live authority at click time", async () => {
  fixture = createFixture();
  const a = frame("GRID");
  const b = frame("GRID");
  fixture.editor.select([a.id, b.id]);
  await show();
  expect(fixture.container.querySelector('[aria-label="Add column track"]')).toBeNull();
  fixture.editor.select([a.id]);
  let allowed = true;
  await show(() => allowed);
  const count = read(a.id).gridTemplateRows.length;
  fixture.editor.undo.clear();
  allowed = false;
  await click(byLabel(fixture, "Add row track"));
  expect(read(a.id).gridTemplateRows).toHaveLength(count);
  expect(fixture.editor.undo.canUndo).toBe(false);
});
