// UNRUN. Real Editor/Doc owning tests for image fills: immutable media authority, provenance, New version, native Replace.
import { act } from "react";
import * as Y from "yjs";
import { afterEach, expect, test, vi } from "vitest";
import { InspectorImage } from "../components/panels/InspectorImage.js";
import { REPLACE_FAILED, REPLACE_REFUSED } from "../runtime/useImageReplace.js";
import { ExportScope } from "../runtime/export-scope.js";
import { imageProvenance, provenanceLine } from "../model/image-provenance.js";
import { byLabel, click, createFixture, render, setValue, type Fixture } from "./support/inspector-fixture.js";
const replaceImage = vi.hoisted(() => vi.fn());
vi.mock("../api/media-replace.js", () => ({ replaceImage }));
vi.mock("../api/files.js", () => ({
  exportCode: vi.fn(), exportPng: vi.fn(), duplicateCanvas: vi.fn(), revealCanvas: vi.fn(), copyCanvasPath: vi.fn(),
  fileOperationResult: vi.fn(async () => ({ state: "pending" })),
  cancelFileOperation: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: vi.fn(async () => () => {}) }));
let fixture: Fixture;
const HASH = "b".repeat(40);
afterEach(async () => {
  replaceImage.mockReset();
  await fixture?.dispose();
});
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
function imageNode() {
  fixture.project.media.set(HASH, new Y.Map(Object.entries({ hash: HASH, ext: "png", source: "generated" })));
  fixture.project.generations.set("gen-1", new Y.Map(Object.entries({
    id: "gen-1", state: "done", model: "openrouter:google/gemini-3-pro-image",
    params: { resolution: "2K", aspect_ratio: "16:9" }, outputs: [{ hash: HASH, ext: "png" }],
  })));
  const node = fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, {
    fills: [{ type: "IMAGE", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true, imageHash: HASH, imageScaleMode: "CROP" }],
  } as never);
  fixture.editor.select([node.id]);
  return node;
}
function section(
  allowed: () => boolean = () => true,
  settle: () => Promise<void> = async () => {},
  prompt?: (intent: unknown) => void,
) {
  return render(fixture,
    <ExportScope projectId="inspector-project">
      <InspectorImage editor={fixture.editor} view={fixture.view} getCanEdit={allowed} onSettle={settle}
        onFocusPrompt={prompt as never} />
    </ExportScope>);
}
test("provenance matches the displayed hash to its finished generation, with or without catalog names", () => {
  fixture = createFixture();
  imageNode();
  const found = imageProvenance(fixture.project, HASH);
  expect(found).toEqual({ source: "generated", model: "openrouter:google/gemini-3-pro-image", resolution: "2K", aspectRatio: "16:9" });
  expect(provenanceLine(found)).toBe("gemini-3-pro-image · 2K · 16:9");
  expect(provenanceLine(found, new Map([[found.model!, "Nano Banana Pro"]]))).toBe("Nano Banana Pro · 2K · 16:9");
  expect(provenanceLine(imageProvenance(fixture.project, "c".repeat(40)))).toBeNull();
});
test("fit mode preserves the immutable hash and every other paint field in one undo step", async () => {
  fixture = createFixture();
  const node = imageNode();
  await section();
  await setValue(byLabel<HTMLSelectElement>(fixture, "Image 1 fit mode"), "TILE");
  const stored = fixture.editor.graph.getNode(node.id)!.fills[0]!;
  expect([stored.imageHash, stored.imageScaleMode, stored.opacity]).toEqual([HASH, "TILE", 1]);
  expect(fixture.editor.undo.undoLabel).toBe("Change image fit");
  await act(async () => fixture.editor.undoAction());
  expect(fixture.editor.graph.getNode(node.id)!.fills[0]!.imageScaleMode).toBe("CROP");
  expect(fixture.container.textContent).toContain("gemini-3-pro-image · 2K · 16:9");
});
test("New version hands the exact node to the prompt owner and edits nothing", async () => {
  fixture = createFixture();
  const node = imageNode();
  const prompt = vi.fn();
  await section(() => true, async () => {}, prompt);
  await click(byLabel(fixture, "New version"));
  expect(prompt).toHaveBeenCalledWith({ kind: "new_version", nodeId: node.id });
  expect(fixture.editor.undo.canUndo).toBe(false);
});
test("Replace settles input, then starts the native dialog with the exact node, fill index and shown hash", async () => {
  fixture = createFixture();
  const node = imageNode();
  replaceImage.mockResolvedValue({ state: "pending", operationToken: "token-1" });
  const settle = vi.fn(async () => {});
  await section(() => true, settle);
  await click(byLabel(fixture, "Replace image 1"));
  await flush();
  expect(settle).toHaveBeenCalledOnce();
  expect(replaceImage).toHaveBeenCalledWith({
    project_id: "inspector-project", client_id: "inspector-client",
    replace: { nodeId: node.id, fillIndex: 0, expectedHash: HASH },
  });
  expect(fixture.container.textContent).toContain("Choose a replacement image.");
  expect(byLabel<HTMLButtonElement>(fixture, "Replace image 1").disabled).toBe(true);
});
test("authority lost while input settles refuses visibly, starts nothing and reports no success", async () => {
  fixture = createFixture();
  imageNode();
  let allowed = true;
  let release: () => void = () => {};
  await section(() => allowed, () => new Promise<void>((done) => { release = done; }));
  await click(byLabel(fixture, "Replace image 1"));
  allowed = false;
  release();
  await flush();
  expect(replaceImage).not.toHaveBeenCalled();
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(REPLACE_REFUSED);
  expect(fixture.container.textContent).not.toContain("Image replaced.");
});
test("a failed native start shows safe copy and paused authority disables Replace and fit mode", async () => {
  fixture = createFixture();
  imageNode();
  replaceImage.mockRejectedValue(new Error("boom"));
  await section();
  await click(byLabel(fixture, "Replace image 1"));
  await flush();
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(REPLACE_FAILED);
  await section(() => false);
  expect(byLabel<HTMLButtonElement>(fixture, "Replace image 1").disabled).toBe(true);
  expect(byLabel<HTMLSelectElement>(fixture, "Image 1 fit mode").disabled).toBe(true);
});
test("nothing renders for several layers or a layer without an image fill", async () => {
  fixture = createFixture();
  const node = imageNode();
  const other = fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, {});
  fixture.editor.select([node.id, other.id]);
  await section();
  expect(fixture.container.querySelector('[aria-label="Image"]')).toBeNull();
  fixture.editor.select([other.id]);
  await section();
  expect(fixture.container.querySelector('[aria-label="Image"]')).toBeNull();
});
