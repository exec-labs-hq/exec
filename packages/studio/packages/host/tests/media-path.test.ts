import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 2, 3, 4]);
const actor = "agent:test";

/** A registered image on one layer, and an image hash no one registered on another. */
async function twoImages() {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hash = computeImageHash(png);
  const dir = join(fixture.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), png);
  await fixture.call("media.register", { hash, ext: "png", mime: "image/png", bytes: png.length, width: 120, height: 80, source: "generated" });
  const graph = fixture.session.editor.graph;
  const fill = (imageHash: string) => [{ type: "IMAGE", imageHash, imageScaleMode: "FILL", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }];
  const frame = graph.createNode("FRAME", graph.getPages()[0].id, { name: "Hero", width: 300, height: 200 });
  const known = graph.createNode("RECTANGLE", frame.id, { name: "Known", width: 50, height: 50, fills: fill(hash) as never });
  const unknown = graph.createNode("RECTANGLE", frame.id, { name: "Unknown", width: 50, height: 50, fills: fill("b".repeat(40)) as never });
  fixture.session.binding.flush();
  return { fixture, hash, frame, known, unknown };
}

const read = (fixture: Awaited<ReturnType<typeof hostFixture>>, tool: string, args: Record<string, unknown>) =>
  fixture.call("tool.call", { actor, tool, args, expect: "read" }) as Promise<Record<string, any>>;

it("describe and get_node name the canvas-relative file of a registered image only", async () => {
  const { fixture, hash, frame, known, unknown } = await twoImages();
  const file = `media/${hash.slice(0, 2)}/${hash}.png`;

  const described = await read(fixture, "describe", { id: frame.id });
  const byId = (nodes: Record<string, any>[], id: string) => nodes.find((node) => node.id === id)!;
  expect(byId(described.children, known.id).media).toEqual([file]);
  expect(byId(described.children, unknown.id).media).toBeUndefined();

  const detailed = await read(fixture, "get_node", { id: frame.id });
  expect(byId(detailed.children, known.id).media).toEqual([file]);
  expect(byId(detailed.children, unknown.id).media).toBeUndefined();
});
