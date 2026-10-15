import { expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

it("uses verified file references inside vector paints and preserves inline exports", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 2, 3, 4]);
  const hash = computeImageHash(png);
  const file = `media/${hash.slice(0, 2)}/${hash}.png`;
  await mkdir(join(fixture.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fixture.projectDir, file), png);
  await fixture.call("media.register", {
    hash, ext: "png", mime: "image/png", bytes: png.length,
    width: 120, height: 80, source: "generated",
  });
  const graph = fixture.session.editor.graph;
  for (const type of ["STAR", "POLYGON", "VECTOR"] as const) {
    const shape = graph.createNode(type, graph.getPages()[0].id, {
      width: 120, height: 80,
      fills: [{
        type: "IMAGE", imageHash: hash, imageScaleMode: "FIT",
        color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true,
      }],
      ...(type === "VECTOR" ? {
        vectorNetwork: {
          vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 60, y: 80 }],
          segments: [[0, 1], [1, 2], [2, 0]].map(([start, end]) => ({
            start, end, tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 },
          })),
          regions: [],
        },
      } : {}),
    });
    fixture.session.binding.flush();
    const args = { nodeId: shape.id, format: "tailwind" };
    // File exports must not depend on an in-memory copy of the image's bytes.
    graph.images.delete(hash);
    const files = await fixture.call("export.code", { ...args, assets: "files" }) as {
      code: string; assets: string[];
    };
    expect(files.code).toContain(`<image href="${file}"`);
    expect(files.code).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(files.code).not.toContain("base64");
    expect(files.code).not.toMatch(/<svg[^>]*\bsrc=/);
    expect(files.assets).toEqual([file]);

    graph.images.set(hash, png);
    const inline = await fixture.call("export.code", args) as { code: string };
    expect(inline.code).toContain('<image href="data:image/png;base64,');
    expect(inline).not.toHaveProperty("assets");

    graph.updateNode(shape.id, { fills: [
      { ...shape.fills[0], imageHash: "f".repeat(40), visible: false },
      { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true },
    ] });
    fixture.session.binding.flush();
    const hidden = await fixture.call("export.code", { ...args, assets: "files" }) as {
      code: string; assets: string[];
    };
    expect(hidden.code).not.toContain("<image");
    expect(hidden.assets).toEqual([]);
  }
});
