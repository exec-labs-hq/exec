// Real Editor/Doc owning tests for the inspector's finite export controls (native/host calls mocked at the feature api).
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CanvasExport } from "../components/panels/CanvasExport.js";
import { EXPORT_FAILED } from "../components/panels/ExportControls.js";
import { ExportScope } from "../runtime/export-scope.js";
import { exportHint, fileOperationNotice } from "../model/export-targets.js";
import { click, createFixture, render, type Fixture } from "./support/inspector-fixture.js";
const api = vi.hoisted(() => ({ exportPng: vi.fn(), exportFig: vi.fn(), exportCode: vi.fn() }));
vi.mock("../api/files.js", () => ({
  ...api,
  duplicateCanvas: vi.fn(), revealCanvas: vi.fn(), copyCanvasPath: vi.fn(),
  fileOperationResult: vi.fn(async () => ({ state: "pending" })),
  cancelFileOperation: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: vi.fn(async () => () => {}) }));
let fixture: Fixture;
const writeText = vi.fn(async () => {});
beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(async () => {
  api.exportPng.mockReset();
  api.exportFig.mockReset();
  api.exportCode.mockReset();
  writeText.mockClear();
  await fixture?.dispose();
});
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
function nodes(count: number) {
  const ids = Array.from({ length: count }, () =>
    fixture.editor.graph.createNode("FRAME", fixture.editor.state.currentPageId, {}).id);
  fixture.editor.select(ids);
  return ids;
}
function controls(settle: () => Promise<void> = async () => {}) {
  return render(fixture,
    <ExportScope projectId="inspector-project">
      <CanvasExport view={fixture.view} onSettle={settle} />
    </ExportScope>);
}
test("export hints and safe status copy are pure and complete", () => {
  expect(exportHint("png", 1)).toBeNull();
  expect(exportHint("png", 2)).toBe("Select one layer to export a PNG.");
  expect(exportHint("jsx", 0)).toBe("Select a layer to export its code.");
  expect(exportHint("tailwind", 1001)).toBe("Select fewer layers to export their code.");
  expect(fileOperationNotice("export_png", { state: "pending" })?.text).toBe("Choose where to save the image.");
  expect(fileOperationNotice("replace_image", { state: "failed", error: { code: "x", message: "raw", retryable: true } })).toEqual({
    tone: "error", text: "This image could not be replaced. Try again.",
  });
  expect(exportHint("fig", 0)).toBe("Select a layer to export a Figma file.");
  expect(exportHint("fig", 3)).toBeNull();
  expect(exportHint("fig", 1001)).toBe("Select fewer layers to export a Figma file.");
  expect(fileOperationNotice("export_fig", { state: "completed", result: { kind: "export_fig", savedPathLabel: "a.fig" } })?.text).toBe("Figma file exported.");
  expect(fileOperationNotice("import_fig", { state: "failed", error: { code: "x", message: "raw", retryable: true } })).toEqual({
    tone: "error", text: "This Figma file could not be added. Try again.",
  });
  expect(fileOperationNotice("export_png", { state: "cancelled" })).toBeNull();
  expect(fileOperationNotice(null, { state: "pending" })).toBeNull();
});
test("PNG export settles input first, then starts the native save with the chosen scale", async () => {
  fixture = createFixture();
  const [id] = nodes(1);
  api.exportPng.mockResolvedValue({ state: "pending", operationToken: "op-1" });
  let release: () => void = () => {};
  await controls(() => new Promise<void>((done) => { release = done; }));
  const exportButton = fixture.container.querySelector<HTMLButtonElement>('section [aria-label="Export PNG"]')!;
  await click([...fixture.container.querySelectorAll<HTMLButtonElement>('[aria-label="PNG scale"] [role="radio"]')].find((radio) => radio.textContent === "3x")!);
  await click(exportButton);
  expect(api.exportPng).not.toHaveBeenCalled();
  release();
  await flush();
  expect(api.exportPng).toHaveBeenCalledWith({ project_id: "inspector-project", node_id: id, scale: 3 });
  expect(fixture.container.textContent).toContain("Choose where to save the image.");
});
test("while a save dialog is pending the export button is disabled, so a second dialog cannot start", async () => {
  fixture = createFixture();
  nodes(1);
  api.exportPng.mockResolvedValue({ state: "pending", operationToken: "op-2" });
  await controls();
  const button = fixture.container.querySelector<HTMLButtonElement>('[aria-label="Export PNG"]')!;
  await click(button);
  await flush();
  expect(button.disabled).toBe(true);
  await click(button);
  expect(api.exportPng).toHaveBeenCalledTimes(1);
});
test("the export section is one full-width column with the primary button last", async () => {
  fixture = createFixture();
  nodes(1);
  await controls();
  const section = fixture.container.querySelector("section")!;
  const groups = [...section.querySelectorAll('[role="radiogroup"]')];
  expect(groups.length).toBeGreaterThan(0);
  for (const group of groups) {
    expect(group.className).toContain("w-full");
    expect(group.className).not.toContain("inline-flex");
  }
  const button = section.querySelector<HTMLButtonElement>('[aria-label="Export PNG"]')!;
  expect(button.className).toContain("bg-primary");
  expect(button.className).toContain("w-full");
  expect(button.compareDocumentPosition(groups.at(-1)!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
});
test("several layers cannot be exported as one PNG but copy their JSX in one finite call", async () => {
  fixture = createFixture();
  const ids = nodes(3);
  api.exportCode.mockResolvedValue({ code: "<Frame />" });
  await controls();
  expect(fixture.container.textContent).toContain("Select one layer to export a PNG.");
  expect(fixture.container.querySelector<HTMLButtonElement>('section [aria-label="Export PNG"]')!.disabled).toBe(true);
  await click([...fixture.container.querySelectorAll<HTMLButtonElement>('section [aria-label="Export format"] [role="radio"]')].find((radio) => radio.textContent === "JSX")!);
  await click(fixture.container.querySelector<HTMLButtonElement>('section [aria-label="Copy JSX"]')!);
  await flush();
  expect(api.exportCode).toHaveBeenCalledWith({ project_id: "inspector-project", node_ids: ids, format: "jsx" });
  expect(writeText).toHaveBeenCalledWith("<Frame />");
  expect(fixture.container.textContent).toContain("Copied.");
});
test("a failed export or refused clipboard shows safe copy and no success", async () => {
  fixture = createFixture();
  nodes(1);
  api.exportCode.mockRejectedValue(new Error("raw host text"));
  await controls();
  await click([...fixture.container.querySelectorAll<HTMLButtonElement>('section [aria-label="Export format"] [role="radio"]')].find((radio) => radio.textContent === "Tailwind")!);
  await click(fixture.container.querySelector<HTMLButtonElement>('section [aria-label="Copy Tailwind"]')!);
  await flush();
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(EXPORT_FAILED);
  expect(document.body.textContent).not.toContain("raw host text");
  expect(fixture.container.textContent).not.toContain("Copied.");
});
test("Figma export saves every selected layer through the shared native save", async () => {
  fixture = createFixture();
  const ids = nodes(3);
  api.exportFig.mockResolvedValue({ state: "pending", operationToken: "op-fig" });
  await controls();
  await click([...fixture.container.querySelectorAll<HTMLButtonElement>('section [aria-label="Export format"] [role="radio"]')].find((radio) => radio.textContent === "Figma")!);
  expect(fixture.container.querySelector('[aria-label="PNG scale"]')).toBeNull();
  await click(fixture.container.querySelector<HTMLButtonElement>('section [aria-label="Export Figma file"]')!);
  await flush();
  expect(api.exportFig).toHaveBeenCalledExactlyOnceWith({ project_id: "inspector-project", node_ids: ids });
  expect(api.exportPng).not.toHaveBeenCalled();
  expect(fixture.container.textContent).toContain("Choose where to save the Figma file.");
  expect(fixture.container.querySelector<HTMLButtonElement>('section [aria-label="Export Figma file"]')!.disabled).toBe(true);
});
