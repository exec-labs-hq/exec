import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CanvasContextMenu } from "../components/chrome/CanvasContextMenu.js";
import { createChromeFixture, renderLive, type ChromeFixture } from "./support/chrome-fixture.js";

let fixture: ChromeFixture;
afterEach(async () => fixture?.dispose());

const event = { nativeEvent: { clientX: 40, clientY: 40 }, documentPoint: { x: 12, y: 34 }, screenPoint: { x: 40, y: 40 } };
async function mount(options: { canEdit?: boolean; copy?: () => Promise<void>; paste?: (at?: unknown) => Promise<void> } = {}) {
  const copy = vi.fn(options.copy ?? (async () => {}));
  const paste = vi.fn(options.paste ?? (async () => {}));
  const dismiss = vi.fn();
  const canEdit = options.canEdit ?? true;
  await renderLive(fixture, (
    <CanvasContextMenu
      view={{ ...fixture.view, canEdit }} contextMenu={event as never} onDismissContextMenu={dismiss}
      getCanEdit={() => canEdit}
      onCopySelection={copy} onPasteAt={paste} onSettle={async () => {}}
    />
  ));
  return { copy, paste, dismiss };
}
const rows = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const row = (name: string) => rows().find((r) => (r.textContent ?? "").startsWith(name));
const click = (name: string) => act(async () => { row(name)!.click(); });
function seed() {
  const hero = fixture.editor.graph.createNode("FRAME", fixture.editor.state.currentPageId, { name: "Hero", width: 100, height: 100 });
  fixture.editor.select([hero.id]);
  return hero;
}

test("the layer menu offers Copy, Cut and Paste with their shortcuts, and keeps Duplicate", async () => {
  fixture = createChromeFixture();
  seed();
  await mount();
  const labels = rows().map((r) => r.textContent ?? "");
  expect(labels[0]).toMatch(/^Copy.*⌘C/);
  expect(labels[1]).toMatch(/^Cut.*⌘X/);
  expect(labels[2]).toMatch(/^Paste.*⌘V/);
  expect(row("Duplicate")).toBeDefined();
});

test("Copy calls the shared copy owner and does not delete", async () => {
  fixture = createChromeFixture();
  const hero = seed();
  const { copy, dismiss } = await mount();
  await click("Copy");
  expect(copy).toHaveBeenCalledTimes(1);
  expect(fixture.editor.graph.getNode(hero.id)).toBeDefined();
  expect(dismiss).toHaveBeenCalled();
});

test("Cut copies first and deletes the same layers only afterward", async () => {
  fixture = createChromeFixture();
  const hero = seed();
  let finish!: () => void;
  const { copy } = await mount({ copy: () => new Promise<void>((resolve) => { finish = resolve; }) });
  await click("Cut");
  expect(copy).toHaveBeenCalledTimes(1);
  expect(fixture.editor.graph.getNode(hero.id)).toBeDefined();
  await act(async () => { finish(); });
  expect(fixture.editor.graph.getNode(hero.id)).toBeUndefined();
});

test("a failed copy leaves Cut's layers in place without an unhandled rejection", async () => {
  fixture = createChromeFixture();
  const hero = seed();
  await mount({ copy: async () => { throw new Error("refused"); } });
  const unhandled = vi.fn();
  window.addEventListener("unhandledrejection", unhandled);
  await click("Cut");
  await act(async () => { await Promise.resolve(); });
  window.removeEventListener("unhandledrejection", unhandled);
  expect(fixture.editor.graph.getNode(hero.id)).toBeDefined();
  expect(unhandled).not.toHaveBeenCalled();
});

test("Paste on a layer pastes without a point; Paste here on the canvas uses the clicked document point", async () => {
  fixture = createChromeFixture();
  const hero = seed();
  const layer = await mount();
  await click("Paste");
  expect(layer.paste).toHaveBeenCalledWith();
  await act(async () => fixture.root.render(<div />));
  fixture.editor.clearSelection();
  expect(fixture.editor.graph.getNode(hero.id)).toBeDefined();
  const canvas = await mount();
  await click("Paste here");
  expect(canvas.paste).toHaveBeenCalledWith({ x: 12, y: 34 });
});

test("a read-only canvas disables Cut and Paste but still allows Copy", async () => {
  fixture = createChromeFixture();
  seed();
  await mount({ canEdit: false });
  expect(row("Copy")!.disabled).toBe(false);
  expect(row("Cut")!.disabled).toBe(true);
  expect(row("Paste")!.disabled).toBe(true);
});
