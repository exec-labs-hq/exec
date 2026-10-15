import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as projectFiles from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import { mediaPathsFor } from "../src/ops/media-path";
import { hostFixture } from "./fixtures";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 2, 3, 4]);
afterEach(() => vi.restoreAllMocks());

async function imageFixture() {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hash = computeImageHash(png);
  const file = `media/${hash.slice(0, 2)}/${hash}.png`;
  const absolute = join(fixture.projectDir, file);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, png);
  await fixture.call("media.register", {
    hash, ext: "png", mime: "image/png", bytes: png.length,
    width: 120, height: 80, source: "generated",
  });
  const graph = fixture.session.editor.graph;
  const parent = graph.createNode("FRAME", graph.getPages()[0].id);
  const fills = [{ type: "IMAGE" as const, imageHash: hash, imageScaleMode: "FILL" as const,
    color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }];
  const image = graph.createNode("RECTANGLE", parent.id, { name: "First image", fills });
  graph.createNode("RECTANGLE", parent.id, { name: "Second image", fills });
  const plain = graph.createNode("RECTANGLE", graph.getPages()[0].id);
  fixture.session.binding.flush();
  const read = (tool = "describe", id = parent.id) => fixture.call("tool.call", {
    actor: "agent:test", tool, args: { id }, expect: "read",
  });
  const exported = (format = "tailwind", assets = "files") => fixture.call("export.code", {
    nodeId: parent.id, format, assets,
  });
  return { fixture, hash, file, absolute, parent, image, plain, read, exported };
}

it("checks a cached image again for every read and permits recovery after its file is restored", async () => {
  const { fixture, hash, file, absolute, read } = await imageFixture();
  expect(fixture.session.editor.graph.images.has(hash)).toBe(true);
  await expect(read()).resolves.toMatchObject({ children: [{ media: [file] }, { media: [file] }] });
  await rm(absolute);
  for (const tool of ["describe", "get_node"])
    await expect(read(tool)).rejects.toMatchObject({ code: "not_found", details: { path: file } });
  await writeFile(absolute, png);
  await expect(read()).resolves.toMatchObject({ children: [{ media: [file] }, { media: [file] }] });
});

it.each(["file", "directory", "changed", "non-file"])(
  "does not trust media metadata after reopening with a missing or invalid %s",
  async (fault) => {
    const { fixture, file, absolute, read } = await imageFixture();
    await fixture.call("project.close", { clientId: "client-a" });
    await fixture.call("project.unload");
    if (fault === "changed") await writeFile(absolute, new Uint8Array(png.length).fill(42));
    else if (fault === "directory") await rm(dirname(absolute), { recursive: true });
    else {
      await rm(absolute);
      if (fault === "non-file") await mkdir(absolute);
    }
    await fixture.runtime.dispatch("project.open", {
      projectDir: fixture.projectDir, wiringDir: fixture.wiringDir, blobDir: fixture.blobDir,
      clientId: "client-a", actor: "person:test",
    });
    await expect(read()).rejects.toMatchObject({ code: "not_found", details: { path: file } });
  },
);

it("refuses missing files in files exports while preserving inline and JSX behavior", async () => {
  const { absolute, file, exported } = await imageFixture();
  await rm(absolute);
  await expect(exported()).rejects.toMatchObject({ code: "not_found", details: { path: file } });
  await expect(exported("tailwind", "inline")).resolves.toMatchObject({ code: expect.stringContaining("data:image/png;base64,") });
  await expect(exported("jsx")).resolves.toMatchObject({ assets: [] });
});

it("refuses an unregistered files-mode image instead of embedding cached bytes", async () => {
  const { fixture, hash, exported } = await imageFixture();
  fixture.session.project.media.delete(hash);
  await expect(exported()).rejects.toMatchObject({ code: "not_found", details: { hash } });
});

it("verifies one content hash once per read batch and only when its file is returned", async () => {
  const { fixture, file, absolute, parent, plain, read } = await imageFixture();
  const reads = vi.spyOn(projectFiles, "readBytes");
  await fixture.call("tool.batch", { actor: "agent:test", calls: [
    { tool: "describe", args: { id: parent.id } },
    { tool: "get_node", args: { id: parent.id } },
  ] });
  expect(reads.mock.calls.filter((call) => call[1] === file)).toHaveLength(1);
  await rm(absolute);
  await expect(read("describe", plain.id)).resolves.toMatchObject({ id: plain.id });
});

it.each(["before", "after"])("enforces the operation deadline %s a media read", async (when) => {
  const { fixture, hash } = await imageFixture();
  const { session } = fixture;
  const media = mediaPathsFor(session);
  media.pathOf(hash);
  const reads = vi.spyOn(projectFiles, "readBytes").mockImplementationOnce(async () => {
    session.requestDeadline = Date.now() - 1;
    return png;
  });
  if (when === "before") session.requestDeadline = Date.now() - 1;
  try {
    await expect(media.verify()).rejects.toMatchObject({ code: "timeout" });
    expect(reads).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
  } finally {
    session.requestDeadline = Infinity;
  }
});
