import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

type Fixture = Awaited<ReturnType<typeof hostFixture>>;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 2, 3, 4]);

function card(fixture: Fixture) {
  fixture.session.autosave.paused = true;
  const graph = fixture.session.editor.graph;
  const frame = graph.createNode("FRAME", graph.getPages()[0].id, { name: "Card", x: 40, y: 50, width: 300, height: 200 });
  graph.createNode("RECTANGLE", frame.id, { name: "Plain", x: 10, y: 20, width: 40, height: 40 });
  fixture.session.binding.flush();
  return frame;
}

/** Native installs and registers an image's bytes between prepare and commit. */
async function register(fixture: Fixture, bytes: Uint8Array) {
  const hash = computeImageHash(bytes);
  const dir = join(fixture.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), bytes);
  await fixture.call("media.register", { hash, ext: "png", mime: "image/png", bytes: bytes.length, width: 120, height: 80, source: "imported" });
  return hash;
}

async function cardWithImage(fixture: Fixture) {
  const hash = await register(fixture, png);
  const frame = card(fixture);
  fixture.session.editor.graph.createNode("RECTANGLE", frame.id, {
    name: "Photo", x: 60, y: 20, width: 120, height: 80,
    fills: [{ type: "IMAGE", imageHash: hash, imageScaleMode: "FILL", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }],
  });
  fixture.session.binding.flush();
  return { frame, hash };
}

it("exports the selection as a Figma archive native can save", async () => {
  const fixture = await hostFixture();
  const frame = card(fixture);
  const reply = (await fixture.call("export.fig", { nodeIds: [frame.id] })) as { fig: string; bytes: number };
  const bytes = Buffer.from(reply.fig, "base64");
  expect(reply.bytes).toBe(bytes.length);
  // A .fig is either a zip container or the bare `fig-kiwi` stream.
  expect(["PK", "fi"]).toContain(bytes.subarray(0, 2).toString("latin1"));
});

it("refuses a selection the code export would refuse", async () => {
  const fixture = await hostFixture();
  const frame = card(fixture);
  for (const args of [{}, { nodeIds: [] }, { nodeIds: [frame.id, frame.id] }, { nodeId: frame.id }, { nodeIds: [fixture.session.editor.graph.rootId] }])
    await expect(fixture.call("export.fig", args)).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(fixture.call("export.fig", { nodeIds: ["999:999"] })).rejects.toMatchObject({ code: "not_found" });
});

it("a layer exported as .fig and imported again keeps its geometry and image bytes", async () => {
  const source = await hostFixture();
  const { frame, hash } = await cardWithImage(source);
  const exported = (await source.call("export.fig", { nodeIds: [frame.id] })) as { fig: string };

  const target = await hostFixture();
  target.session.autosave.paused = true;
  const { html } = (await target.call("import.fig", { fig: exported.fig })) as { html: string };
  const prepared = (await target.call("clipboard.prepare", { clientId: "client-a", html })) as {
    update: string; nodeIds: string[]; images: { hash: string; bytes: string }[];
  };
  expect(prepared.nodeIds).toHaveLength(1);
  expect(prepared.images.map((item) => item.hash)).toEqual([hash]);
  await register(target, new Uint8Array(Buffer.from(prepared.images[0].bytes, "base64")));
  const committed = (await target.call("clipboard.commit", {
    clientId: "client-a", actor: "person:test", update: prepared.update, nodeIds: prepared.nodeIds,
  })) as { nodeIds: string[] };

  const graph = target.session.editor.graph;
  const root = graph.getNode(committed.nodeIds[0])!;
  expect(root).toMatchObject({ name: "Card", x: 40, y: 50, width: 300, height: 200 });
  const [plain, photo] = graph.getChildren(root.id);
  expect(plain).toMatchObject({ name: "Plain", x: 10, y: 20, width: 40, height: 40 });
  expect(photo).toMatchObject({ name: "Photo", x: 60, y: 20, width: 120, height: 80 });
  expect(photo.fills[0].imageHash).toBe(hash);
});

it("rejects bytes that are not a Figma file", async () => {
  const fixture = await hostFixture();
  for (const fig of [Buffer.from("not a figma file").toString("base64"), ""])
    await expect(fixture.call("import.fig", { fig })).rejects.toMatchObject({ code: "invalid_arguments" });
});
