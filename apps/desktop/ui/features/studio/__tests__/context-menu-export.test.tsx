import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CanvasContextMenu } from "../components/chrome/CanvasContextMenu.js";
import { ExportScope } from "../runtime/export-scope.js";
import { createChromeFixture, renderLive, type ChromeFixture } from "./support/chrome-fixture.js";

const api = vi.hoisted(() => ({ exportPng: vi.fn(), exportFig: vi.fn() }));
vi.mock("../api/files.js", () => ({
  ...api,
  exportCode: vi.fn(), duplicateCanvas: vi.fn(), revealCanvas: vi.fn(), copyCanvasPath: vi.fn(),
  fileOperationResult: vi.fn(async () => ({ state: "pending" })),
  cancelFileOperation: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: vi.fn(async () => () => {}) }));

let fixture: ChromeFixture;
afterEach(async () => {
  api.exportPng.mockReset();
  api.exportFig.mockReset();
  await fixture?.dispose();
});

const event = { nativeEvent: { clientX: 40, clientY: 40 }, documentPoint: { x: 12, y: 34 }, screenPoint: { x: 40, y: 40 } };
async function mount(onSettle: () => Promise<void> = async () => {}) {
  await renderLive(fixture, (
    <ExportScope projectId="menu-project">
      <CanvasContextMenu
        view={{ ...fixture.view, canEdit: true }} contextMenu={event as never} onDismissContextMenu={vi.fn()}
        getCanEdit={() => true} onCopySelection={async () => {}} onPasteAt={async () => {}} onSettle={onSettle}
      />
    </ExportScope>
  ));
}
const rows = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const row = (name: string) => rows().find((r) => (r.textContent ?? "").startsWith(name));
const click = (name: string) => act(async () => { row(name)!.click(); });
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
function select(count: number) {
  const ids = Array.from({ length: count }, () =>
    fixture.editor.graph.createNode("FRAME", fixture.editor.state.currentPageId, { width: 10, height: 10 }).id);
  fixture.editor.select(ids);
  return ids;
}

test("Export as PNG settles input, then starts the native save for the one selected layer at 2x", async () => {
  fixture = createChromeFixture();
  const [id] = select(1);
  api.exportPng.mockResolvedValue({ state: "pending", operationToken: "op-1" });
  let release: () => void = () => {};
  await mount(() => new Promise<void>((done) => { release = done; }));
  await click("Export as PNG");
  expect(api.exportPng).not.toHaveBeenCalled();
  release();
  await flush();
  expect(api.exportPng).toHaveBeenCalledExactlyOnceWith({ project_id: "menu-project", node_id: id, scale: 2 });
});

test("Export as Figma file exports every selected layer in one native save", async () => {
  fixture = createChromeFixture();
  const ids = select(3);
  api.exportFig.mockResolvedValue({ state: "pending", operationToken: "op-2" });
  await mount();
  await click("Export as Figma file");
  await flush();
  expect(api.exportFig).toHaveBeenCalledExactlyOnceWith({ project_id: "menu-project", node_ids: ids });
});

test("several layers cannot be one PNG, but they can be one Figma file", async () => {
  fixture = createChromeFixture();
  select(2);
  await mount();
  expect(row("Export as PNG")!.disabled).toBe(true);
  expect(row("Export as Figma file")!.disabled).toBe(false);
});

test("an export refused because another file action is open starts nothing and throws nothing", async () => {
  fixture = createChromeFixture();
  select(1);
  api.exportPng.mockReturnValue(new Promise(() => {}));
  await mount();
  await click("Export as PNG");
  await flush();
  await click("Export as PNG");
  await flush();
  expect(api.exportPng).toHaveBeenCalledTimes(1);
});
