import { afterEach, expect, test, vi } from "vitest";
import { CanvasToolbar } from "../components/chrome/CanvasToolbar.js";
import { byLabel, click, createFixture, render, type Fixture } from "./support/inspector-fixture.js";

let fixture: Fixture;
afterEach(async () => fixture?.dispose());

const mount = (props: Partial<Parameters<typeof CanvasToolbar>[0]> = {}) =>
  render(fixture, <CanvasToolbar view={fixture.view} onImport={async () => {}} getCanEdit={() => true} {...props} />);

test("without a prompt connection there is no Ask about selection button", async () => {
  fixture = createFixture();
  await mount();
  expect(fixture.container.querySelector('[aria-label="Ask about selection"]')).toBeNull();
});

test("with a prompt connection the button is disabled until something is selected, then asks about the selection", async () => {
  fixture = createFixture();
  const frame = fixture.editor.graph.createNode("FRAME", fixture.editor.state.currentPageId, { name: "Hero", width: 100, height: 100 });
  const onFocusPrompt = vi.fn();
  await mount({ onFocusPrompt });
  expect(byLabel<HTMLButtonElement>(fixture, "Ask about selection").disabled).toBe(true);
  fixture.editor.select([frame.id]);
  await mount({ onFocusPrompt });
  await click(byLabel(fixture, "Ask about selection"));
  expect(onFocusPrompt).toHaveBeenCalledWith({ kind: "selection" });
});

test("the import button starts the native import and a refusal shows fixed copy", async () => {
  fixture = createFixture();
  const onImport = vi.fn().mockRejectedValue(new Error("/private/raw path"));
  await mount({ onImport });
  await click(byLabel(fixture, "Import image (I)"));
  expect(onImport).toHaveBeenCalledTimes(1);
  expect(fixture.container.textContent).toContain("This image can't be added. Use PNG, JPG, WEBP, or GIF under 50 MB.");
  expect(fixture.container.textContent).not.toContain("/private");
});

test("a terminal native import failure is shown without a click error", async () => {
  fixture = createFixture();
  await mount({ importError: "This image can't be added. Use PNG, JPG, WEBP, or GIF under 50 MB." });
  expect(fixture.container.textContent).toContain("can't be added");
});

test("a paused session cannot start an import", async () => {
  fixture = createFixture();
  const onImport = vi.fn();
  await mount({ onImport, getCanEdit: () => false });
  expect(byLabel<HTMLButtonElement>(fixture, "Import image (I)").disabled).toBe(true);
  expect(onImport).not.toHaveBeenCalled();
});

test.each([
  ["Select (V)", "SELECT"], ["Hand (H)", "HAND"], ["Frame (F)", "FRAME"], ["Rectangle (R)", "RECTANGLE"],
  ["Ellipse (O)", "ELLIPSE"], ["Pen (P)", "PEN"], ["Text (T)", "TEXT"],
] as const)("the %s button arms its tool and shows it pressed", async (label, tool) => {
  fixture = createFixture();
  fixture.editor.setTool(tool === "SELECT" ? "HAND" : "SELECT");
  await mount();
  await click(byLabel(fixture, label));
  expect(fixture.editor.state.activeTool).toBe(tool);
  expect(byLabel(fixture, label).getAttribute("aria-pressed")).toBe("true");
});

test.each([["Line (L)", "LINE"], ["Polygon", "POLYGON"], ["Star", "STAR"]] as const)("the shapes flyout arms %s and closes", async (label, tool) => {
  fixture = createFixture();
  await mount();
  await click(byLabel(fixture, "More shapes"));
  await click(byLabel(fixture, label));
  expect(fixture.editor.state.activeTool).toBe(tool);
  expect(fixture.container.querySelector('[aria-label="Shape tools"]')).toBeNull();
});

test("a paused session can still select and pan, but cannot draw", async () => {
  fixture = createFixture();
  await mount({ getCanEdit: () => false });
  expect(byLabel<HTMLButtonElement>(fixture, "Select (V)").disabled).toBe(false);
  expect(byLabel<HTMLButtonElement>(fixture, "Hand (H)").disabled).toBe(false);
  for (const label of ["Frame (F)", "Rectangle (R)", "Ellipse (O)", "Pen (P)", "Text (T)", "More shapes"])
    expect(byLabel<HTMLButtonElement>(fixture, label).disabled, label).toBe(true);
});
