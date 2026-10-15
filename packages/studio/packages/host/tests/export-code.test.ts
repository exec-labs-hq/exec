import { afterEach, expect, it, vi } from "vitest";
import { jsxFormat, tailwindJSXFormat } from "@exec-studio/core/io";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

afterEach(() => vi.restoreAllMocks());

it("exports complete exact-target JSX and Tailwind through the copied formats", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const graph = fixture.session.editor.graph;
  const page = graph.getPages()[0].id;
  const first = graph.createNode("RECTANGLE", page, {
    name: "First",
    width: 37,
  });
  const second = graph.createNode("RECTANGLE", page, {
    name: "Second",
    width: 51,
  });
  fixture.session.binding.flush();
  for (const [format, adapter] of [
    ["jsx", jsxFormat],
    ["tailwind", tailwindJSXFormat],
  ] as const) {
    const expected = await adapter.exportContent!({
      graph,
      target: { scope: "selection", nodeIds: [first.id, second.id] },
    });
    expect(
      await fixture.call("export.code", {
        nodeIds: [first.id, second.id],
        format,
      }),
    ).toEqual({ code: expected.data });
    const single = await adapter.exportContent!({
      graph,
      target: { scope: "node", nodeId: first.id },
    });
    expect(
      await fixture.call("export.code", { nodeId: first.id, format }),
    ).toEqual({ code: single.data });
  }
});

it("refuses missing, duplicate, cross-page and ambiguous targets", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const graph = fixture.session.editor.graph;
  const first = graph.createNode("RECTANGLE", graph.getPages()[0].id);
  const second = graph.createNode("RECTANGLE", graph.addPage("Other").id);
  fixture.session.binding.flush();
  for (const args of [
    {},
    { nodeIds: [] },
    { nodeIds: [first.id, first.id] },
    { nodeId: first.id, nodeIds: [first.id] },
    { nodeIds: [first.id, second.id] },
    { nodeId: graph.rootId },
    { nodeIds: Array(1001).fill(first.id) },
  ])
    await expect(
      fixture.call("export.code", { ...args, format: "jsx" }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(
    fixture.call("export.code", { nodeId: "999:999", format: "jsx" }),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("bounds UTF-8 output without truncating accepted code", async () => {
  const fixture = await hostFixture();
  const nodeId = fixture.session.project.pages.get(0);
  const adapter = vi.spyOn(jsxFormat, "exportContent");
  const result = {
    format: "jsx",
    mimeType: "text/plain",
    extension: "jsx",
    encoding: "utf8" as const,
  };
  const accepted = "x".repeat(8 * 1024 * 1024);
  adapter.mockResolvedValue({ ...result, data: accepted });
  expect(await fixture.call("export.code", { nodeId, format: "jsx" })).toEqual({
    code: accepted,
  });
  adapter.mockResolvedValue({
    ...result,
    data: "é".repeat(4 * 1024 * 1024 + 1),
  });
  await expect(
    fixture.call("export.code", { nodeId, format: "jsx" }),
  ).rejects.toMatchObject({ code: "too_large" });
});

it("exports an image as its canvas file, not its bytes, when assets is files", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 2, 3, 4]);
  const hash = computeImageHash(png);
  const dir = join(fixture.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), png);
  await fixture.call("media.register", { hash, ext: "png", mime: "image/png", bytes: png.length, width: 120, height: 80, source: "generated" });
  const graph = fixture.session.editor.graph;
  const image = graph.createNode("RECTANGLE", graph.getPages()[0].id, {
    name: "Hero image",
    width: 300,
    height: 120,
    fills: [{ type: "IMAGE", imageHash: hash, imageScaleMode: "FILL", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }],
  });
  fixture.session.binding.flush();
  const file = `media/${hash.slice(0, 2)}/${hash}.png`;

  const files = (await fixture.call("export.code", { nodeId: image.id, format: "tailwind", assets: "files" })) as { code: string; assets: string[] };
  expect(files.code).toContain(`src="${file}"`);
  expect(files.code).not.toContain("base64");
  expect(files.assets).toEqual([file]);

  const inline = (await fixture.call("export.code", { nodeId: image.id, format: "tailwind" })) as Record<string, string>;
  expect(inline.code).toContain("src=\"data:image/png;base64,");
  expect(inline).not.toHaveProperty("assets");
});
