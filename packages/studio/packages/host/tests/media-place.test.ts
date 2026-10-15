import { expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

async function registeredImage(
  fixture: Awaited<ReturnType<typeof hostFixture>>,
  width: number,
  height: number,
  identity: number,
) {
  const bytes = new Uint8Array([identity, 2, 3]);
  const hash = computeImageHash(bytes);
  const dir = join(fixture.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), bytes);
  await fixture.call("media.register", {
    hash,
    ext: "png",
    mime: "image/png",
    bytes: bytes.length,
    width,
    height,
    source: "imported",
  });
  return hash;
}

it("preserves imported native pixels and scales only oversized images down to 1024", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  for (const [index, width, height, expectedWidth, expectedHeight] of [
    [1, 120, 80, 120, 80],
    [2, 4000, 2000, 1024, 512],
    [3, 1000, 4000, 256, 1024],
  ]) {
    const hash = await registeredImage(fixture, width, height, index);
    const result = (await fixture.call("media.place", {
      clientId: "client-a",
      actor: "person:test",
      hashes: [hash],
      at: { x: 30, y: 40 },
    })) as { nodeIds: string[] };
    expect(
      fixture.session.editor.graph.getNode(result.nodeIds[0]),
    ).toMatchObject({
      width: expectedWidth,
      height: expectedHeight,
      x: 30,
      y: 40,
    });
  }
});

it("uses the authenticated client's page and viewport center, with exact explicit points", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const pageId = fixture.session.editor.graph.addPage("Client page").id;
  fixture.session.binding.flush();
  await fixture.call("viewport.report", {
    clientId: "client-a",
    pageId,
    rect: { x: 100, y: 200, width: 1000, height: 800 },
  });
  const hash = await registeredImage(fixture, 120, 80, 4);
  for (const [at, x, y] of [
    [undefined, 540, 560],
    [{ x: 30, y: 40 }, 30, 40],
  ] as const) {
    const result = (await fixture.call("media.place", {
      clientId: "client-a",
      actor: "person:test",
      hashes: [hash],
      ...(at ? { at } : {}),
    })) as { nodeIds: string[] };
    expect(
      fixture.session.editor.graph.getNode(result.nodeIds[0]),
    ).toMatchObject({ parentId: pageId, x, y });
  }
});

it("places different-sized imports in a row without overlaps", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hashes = [
    await registeredImage(fixture, 1000, 800, 5),
    await registeredImage(fixture, 100, 80, 6),
  ];
  const result = (await fixture.call("media.place", {
    clientId: "client-a",
    actor: "person:test",
    hashes,
    at: { x: 0, y: 0 },
  })) as { nodeIds: string[] };
  const first = fixture.session.editor.graph.getNode(result.nodeIds[0])!;
  const second = fixture.session.editor.graph.getNode(result.nodeIds[1])!;
  expect(second.x).toBe(first.x + first.width + 24);
});
