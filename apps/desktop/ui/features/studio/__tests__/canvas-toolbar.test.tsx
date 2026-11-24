import { afterEach, expect, test, vi } from "vitest";
import { CanvasToolbar } from "../components/chrome/CanvasToolbar.js";
import { IMPORT_FAILED } from "../model/import-notice.js";
import { byLabel, click, createFixture, render, type Fixture } from "./support/inspector-fixture.js";

let fixture: Fixture;
afterEach(async () => fixture?.dispose());

const mount = (props: Partial<Parameters<typeof CanvasToolbar>[0]> = {}) =>
  render(fixture, <CanvasToolbar view={fixture.view} onImport={async () => {}} getCanEdit={() => true} {...props} />);

test("a single selector exposes shape, drawing, and style options", async () => {
  fixture = createFixture();
  await mount({ onDrawingStyleChange: vi.fn(), onToggleToolLock: vi.fn() });
  const toolbar = fixture.container.querySelector('[role="toolbar"]')!;
  expect(toolbar.querySelectorAll("button[aria-expanded]")).toHaveLength(1);
  const selector = byLabel(fixture, "More Canvas tools");
  await click(selector);
  const panel = fixture.container.querySelector('[aria-label="More Canvas tools and options"]')!;
  for (const label of ["Rectangle (R)", "Ellipse (O)", "Pen (P)", "Arrow (A)", "Eraser (E)"]) {
    expect(panel.contains(byLabel(fixture, label)), label).toBe(true);
  }
  expect(byLabel(fixture, "Keep tool active").closest('[role="group"]')?.getAttribute("aria-label")).toBe("Drawing");
  expect(panel.querySelector('[role="separator"]')).toBeNull();
  await click(byLabel(fixture, "Arrow (A)"));
  expect(selector.getAttribute("aria-expanded")).toBe("false");
  await click(selector);
  expect(fixture.container.querySelector('[aria-label="More Canvas tools and options"] [aria-label="Drawing style"]')).toBeTruthy();
  expect(fixture.container.querySelectorAll('[role="separator"]')).toHaveLength(1);
});

test("a narrow toolbar keeps secondary actions and the tool toggle in the selector", async () => {
  fixture = createFixture();
  const onImport = vi.fn(async () => {});
  const onToggleToolLock = vi.fn();
  await mount({ narrow: true, onImport, onToggleToolLock, toolLocked: true });
  const toolbar = fixture.container.querySelector('[role="toolbar"]')!;
  expect(toolbar.querySelector('[aria-label="Import image (I)"]')).toBeNull();
  expect(toolbar.querySelector('[aria-label="Text (T)"]')).toBeNull();
  const selector = byLabel(fixture, "More Canvas tools");
  await click(selector);
  const toggle = byLabel<HTMLButtonElement>(fixture, "Keep tool active");
  expect(toggle.textContent).toBe("");
  expect(toggle.title).toContain("Click to turn off");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await click(toggle);
  expect(onToggleToolLock).toHaveBeenCalledOnce();
  await click(byLabel(fixture, "Import image (I)"));
  expect(onImport).toHaveBeenCalledOnce();
  expect(selector.getAttribute("aria-expanded")).toBe("false");
});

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
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(IMPORT_FAILED);
  expect(document.body.textContent).not.toContain("/private");
});

test("a terminal native import failure is shown without a click error", async () => {
  fixture = createFixture();
  await mount({ importError: IMPORT_FAILED });
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("can't be added");
});

test("a paused session cannot start an import", async () => {
  fixture = createFixture();
  const onImport = vi.fn();
  await mount({ onImport, getCanEdit: () => false });
  expect(byLabel<HTMLButtonElement>(fixture, "Import image (I)").disabled).toBe(true);
  expect(onImport).not.toHaveBeenCalled();
});

test.each([
  ["Select (V)", "SELECT"], ["Hand (H)", "HAND"], ["Frame (F)", "FRAME"],
  ["Freehand (D)", "DRAW"], ["Text (T)", "TEXT"],
] as const)("the %s button arms its tool and shows it pressed", async (label, tool) => {
  fixture = createFixture();
  fixture.editor.setTool(tool === "SELECT" ? "HAND" : "SELECT");
  await mount();
  await click(byLabel(fixture, label));
  expect(fixture.editor.state.activeTool).toBe(tool);
  expect(byLabel(fixture, label).getAttribute("aria-pressed")).toBe("true");
});

test.each([
  ["Rectangle (R)", "RECTANGLE"], ["Ellipse (O)", "ELLIPSE"], ["Diamond", "DIAMOND"],
  ["Line (L)", "LINE"], ["Polygon", "POLYGON"], ["Star", "STAR"], ["Pen (P)", "PEN"],
  ["Arrow (A)", "ARROW"], ["Eraser (E)", "ERASER"], ["Laser pointer", "LASER"],
] as const)("the Tools selector arms %s and closes", async (label, tool) => {
  fixture = createFixture();
  await mount();
  await click(byLabel(fixture, "More Canvas tools"));
  await click(byLabel(fixture, label));
  expect(fixture.editor.state.activeTool).toBe(tool);
  expect(fixture.container.querySelector('[aria-label="More Canvas tools and options"]')).toBeNull();
});

test("a paused session can still select and pan, but cannot draw", async () => {
  fixture = createFixture();
  await mount({ getCanEdit: () => false });
  expect(byLabel<HTMLButtonElement>(fixture, "Select (V)").disabled).toBe(false);
  expect(byLabel<HTMLButtonElement>(fixture, "Hand (H)").disabled).toBe(false);
  for (const label of ["Frame (F)", "Freehand (D)", "Text (T)", "More Canvas tools"])
    expect(byLabel<HTMLButtonElement>(fixture, label).disabled, label).toBe(true);
});
