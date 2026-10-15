import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CanvasContextMenu } from "../components/chrome/CanvasContextMenu.js";
import { createChromeFixture, renderLive, type ChromeFixture } from "./support/chrome-fixture.js";

let fixture: ChromeFixture;
afterEach(async () => fixture?.dispose());

const event = { nativeEvent: { clientX: 40, clientY: 40 }, documentPoint: { x: 12, y: 34 }, screenPoint: { x: 40, y: 40 } };
type Props = Partial<Parameters<typeof CanvasContextMenu>[0]>;
async function mount(props: Props & { viewCanEdit?: boolean } = {}) {
  const dismiss = vi.fn();
  const view = { ...fixture.view, canEdit: props.viewCanEdit ?? true };
  await renderLive(fixture, (
    <CanvasContextMenu
      view={view} contextMenu={event as never} onDismissContextMenu={dismiss}
      getCanEdit={() => true}
      onCopySelection={async () => {}} onPasteAt={async () => {}} onSettle={async () => {}} {...props}
    />
  ));
  return dismiss;
}
const rows = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const labels = () => rows().map((r) => r.textContent ?? "");
const row = (name: string) => rows().find((r) => (r.textContent ?? "").startsWith(name));
const click = (name: string) => act(async () => { row(name)!.click(); });
function seed() {
  const hero = fixture.editor.graph.createNode("FRAME", fixture.editor.state.currentPageId, { name: "Hero", width: 100, height: 100 });
  fixture.editor.select([hero.id]);
  return hero;
}

test("canvas menu (nothing selected) offers view rows only, no layer rows", async () => {
  fixture = createChromeFixture();
  await mount();
  expect(labels().join("|")).toMatch(/Select all.*Zoom to fit/);
  expect(row("Duplicate")).toBeUndefined();
  expect(row("Delete")).toBeUndefined();
  expect(document.body.querySelector('[aria-label="Canvas context"]')).not.toBeNull();
});

test("layer menu (selection) offers layer rows, not the canvas rows", async () => {
  fixture = createChromeFixture();
  seed();
  await mount();
  for (const name of ["Duplicate", "Delete", "Group", "Rename", "Lock", "Hide", "Copy as JSX"]) expect(row(name), name).toBeDefined();
  expect(row("Select all")).toBeUndefined();
  expect(row("Ungroup")).toBeUndefined(); // only for a GROUP
  expect(document.body.querySelector('[aria-label="Layer context"]')).not.toBeNull();
});

// PRODUCTION DEFECT (expected to fail): components/menu/PopoverMenu.tsx PopoverMenuRow (line ~129) has no `disabled`
// or `density` prop, so CanvasContextMenu.tsx:42 `disabled={...}` is silently dropped and rows are never disabled.
test("mutating rows are disabled when the view cannot edit, view rows stay enabled", async () => {
  fixture = createChromeFixture();
  seed();
  await mount({ viewCanEdit: false });
  expect(row("Duplicate")!.disabled).toBe(true);
  expect(row("Lock")!.disabled).toBe(true);
  expect(row("Copy as JSX")!.disabled).toBe(false);
});

test("a click after authority was lost does not edit and shows fixed copy", async () => {
  fixture = createChromeFixture();
  const hero = seed();
  const dismiss = await mount({ getCanEdit: () => false });
  await click("Lock");
  expect(fixture.editor.graph.getNode(hero.id)!.locked).toBe(false);
  expect(fixture.editor.undo.canUndo).toBe(false);
  expect(dismiss).not.toHaveBeenCalled();
  expect(document.body.querySelector('[role="alert"]')!.textContent).toBe("This canvas can't be edited right now.");
});

test("Hide and Lock are recorded, undoable steps and dismiss the menu", async () => {
  fixture = createChromeFixture();
  const hero = seed();
  const dismiss = await mount();
  await click("Hide");
  expect(fixture.editor.graph.getNode(hero.id)!.visible).toBe(false);
  expect(fixture.editor.undo.undoLabel).toBe("Toggle visibility");
  expect(dismiss).toHaveBeenCalledTimes(1);
  await click("Lock");
  expect(fixture.editor.graph.getNode(hero.id)!.locked).toBe(true);
  expect(fixture.editor.undo.undoLabel).toBe("Toggle lock");
  await act(async () => { fixture.editor.undoAction(); });
  expect(fixture.editor.graph.getNode(hero.id)!.locked).toBe(false);
  await act(async () => { fixture.editor.undoAction(); });
  expect(fixture.editor.graph.getNode(hero.id)!.visible).toBe(true);
});

test("prompt rows are absent without onFocusPrompt (canvas and layer menus)", async () => {
  fixture = createChromeFixture();
  await mount();
  expect(row("Generate image here")).toBeUndefined();
  seed();
  await mount();
  expect(row("Generate image into this")).toBeUndefined();
  expect(row("New version")).toBeUndefined();
});

test("Generate image here calls onFocusPrompt with the document point", async () => {
  fixture = createChromeFixture();
  const onFocusPrompt = vi.fn();
  await mount({ onFocusPrompt });
  await click("Generate image here");
  expect(onFocusPrompt).toHaveBeenCalledWith({ kind: "generate_here", at: { x: 12, y: 34 } });
});

// PRODUCTION DEFECT (expected to fail at the first disabled assertion): same dropped `disabled` prop, so
// "New version" is clickable on a layer without an image fill.
test("layer prompt rows call onFocusPrompt with the node id; New version needs an image fill", async () => {
  fixture = createChromeFixture();
  const hero = seed();
  const onFocusPrompt = vi.fn();
  await mount({ onFocusPrompt });
  expect(row("New version")!.disabled).toBe(true); // no image fill
  await click("Generate image into this");
  expect(onFocusPrompt).toHaveBeenCalledWith({ kind: "generate_into", nodeId: hero.id });
  fixture.editor.graph.updateNode(hero.id, { fills: [{ type: "IMAGE", visible: true, opacity: 1, imageHash: "h", scaleMode: "FILL" } as never] });
  await mount({ onFocusPrompt });
  expect(row("New version")!.disabled).toBe(false);
  await click("New version");
  expect(onFocusPrompt).toHaveBeenLastCalledWith({ kind: "new_version", nodeId: hero.id });
});

function seedMany() {
  const page = fixture.editor.state.currentPageId;
  const nodes = ["A", "B", "C"].map((name) => fixture.editor.graph.createNode("FRAME", page, { name, width: 100, height: 100 }));
  return nodes;
}
const order = () => fixture.editor.graph.getChildren(fixture.editor.state.currentPageId).map((node) => node.name);

test("Bring forward and Send backward reorder frames, are undoable, and dismiss the menu", async () => {
  fixture = createChromeFixture();
  const [, b] = seedMany();
  fixture.editor.select([b!.id]);
  const dismiss = await mount();
  await click("Bring forward");
  expect(order()).toEqual(["A", "C", "B"]);
  await click("Send backward");
  await click("Send backward");
  expect(order()).toEqual(["B", "A", "C"]);
  expect(dismiss).toHaveBeenCalledTimes(3);
  await act(async () => { fixture.editor.undoAction(); });
  expect(order()).toEqual(["A", "B", "C"]);
});

test("Duplicate, Group, Frame selection and Delete act on the selection", async () => {
  fixture = createChromeFixture();
  const [a, b] = seedMany();
  fixture.editor.select([a!.id, b!.id]);
  await mount();
  await click("Group");
  expect(order()).toEqual(["Group 1", "C"]);
  expect(row("Ungroup")).toBeDefined();
  await click("Ungroup");
  expect(order()).toEqual(["A", "B", "C"]);
  fixture.editor.select([a!.id, b!.id]);
  await mount();
  await click("Frame selection");
  expect(fixture.editor.graph.getNode([...fixture.editor.state.selectedIds][0]!)?.type).toBe("FRAME");
  await click("Duplicate");
  expect(order().length).toBeGreaterThan(2);
  await click("Delete");
  expect(fixture.editor.state.selectedIds.size).toBe(0);
});

test("Lock and Hide bring a mixed selection to one state, and the label follows the whole selection", async () => {
  fixture = createChromeFixture();
  const [a, b] = seedMany();
  fixture.editor.updateNode(a!.id, { locked: true });
  fixture.editor.select([a!.id, b!.id]);
  await mount();
  expect(row("Lock")).toBeDefined();
  await click("Lock");
  expect([a, b].map((node) => fixture.editor.graph.getNode(node!.id)!.locked)).toEqual([true, true]);
  await mount();
  expect(row("Unlock")).toBeDefined();
});

test("Copy as SVG and Copy as JSX write the selection to the clipboard", async () => {
  fixture = createChromeFixture();
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
  const hero = seed();
  fixture.editor.graph.updateNode(hero.id, { fills: [{ type: "SOLID", visible: true, opacity: 1, color: { r: 1, g: 0, b: 0, a: 1 } } as never] });
  const dismiss = await mount();
  await click("Copy as SVG");
  await click("Copy as JSX");
  expect(written[0]).toContain("<svg");
  expect(written[1]).toBeTruthy();
  expect(dismiss).toHaveBeenCalledTimes(2);
});
