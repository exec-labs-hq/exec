import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

async function image(
  fixture: Awaited<ReturnType<typeof hostFixture>>,
  identity: number,
) {
  const bytes = new Uint8Array([identity, 2, 3]);
  const hash = computeImageHash(bytes);
  await mkdir(join(fixture.projectDir, "media", hash.slice(0, 2)), {
    recursive: true,
  });
  await writeFile(
    join(fixture.projectDir, "media", hash.slice(0, 2), `${hash}.png`),
    bytes,
  );
  await fixture.call("media.register", {
    hash,
    ext: "png",
    mime: "image/png",
    bytes: bytes.length,
    width: 100,
    height: 80,
    source: "imported",
  });
  return hash;
}

async function target() {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const old = await image(fixture, 1),
    next = await image(fixture, 2);
  const graph = fixture.session.editor.graph;
  const node = graph.createNode("RECTANGLE", graph.getPages()[0].id, {
    name: "Original",
    width: 300,
    height: 200,
    pluginData: [
      { pluginId: "studio", key: "generation", value: "original-generation" },
    ],
    fills: [
      {
        type: "SOLID",
        color: { r: 1, g: 0, b: 0, a: 1 },
        opacity: 1,
        visible: true,
      },
      {
        type: "IMAGE",
        imageHash: old,
        imageScaleMode: "CROP",
        imageTransform: { m00: 1, m01: 0, m02: 0.2, m10: 0, m11: 1, m12: 0.3 },
        color: { r: 1, g: 1, b: 1, a: 1 },
        opacity: 0.7,
        visible: true,
      },
    ],
  });
  fixture.session.binding.flush();
  return {
    fixture,
    node,
    old,
    next,
    args: {
      clientId: "client-a",
      actor: "person:test",
      nodeId: node.id,
      fillIndex: 1,
      expectedHash: old,
      hash: next,
    },
  };
}

it("replaces only the selected hash in one person undo step and retains provenance/media", async () => {
  const { fixture, node, old, next, args } = await target();
  const original = structuredClone(node);
  expect(await fixture.call("media.replace", args)).toEqual({
    nodeIds: [node.id],
  });
  expect(node).toEqual({
    ...original,
    source: { ...original.source, editedFields: ["fills"] },
    fills: original.fills.map((fill, index) =>
      index === 1 ? { ...fill, imageHash: next } : fill,
    ),
  });
  await fixture.call("undo.person", { clientId: "client-a" });
  expect(
    fixture.session.editor.graph.getNode(node.id)?.fills[1].imageHash,
  ).toBe(old);
  expect(fixture.session.editor.graph.getNode(node.id)?.pluginData).toEqual(
    original.pluginData,
  );
  expect(fixture.session.project.media.has(old)).toBe(true);
  expect(fixture.session.project.media.has(next)).toBe(true);
  expect(fixture.session.personHistory.state("client-a").canUndo).toBe(false);
});

it("refuses stale, locked, nonimage, deleted and read-only targets without a history entry", async () => {
  const { fixture, node, args } = await target();
  for (const patch of [
    { expectedHash: "0".repeat(40) },
    { fillIndex: 0 },
    { fillIndex: 99999 },
    { clientId: "other" },
  ])
    await expect(
      fixture.call("media.replace", { ...args, ...patch }),
    ).rejects.toMatchObject({ code: expect.any(String) });
  fixture.session.editor.graph.updateNode(node.id, { locked: true });
  await expect(fixture.call("media.replace", args)).rejects.toMatchObject({
    code: "busy",
  });
  fixture.session.editor.graph.updateNode(node.id, { locked: false });
  fixture.session.mergeConflicts = [
    { pageId: node.parentId!, file: "pages/000-conflict.jsonl" },
  ];
  await expect(fixture.call("media.replace", args)).rejects.toMatchObject({
    code: "conflict",
  });
  fixture.session.mergeConflicts = [];
  fixture.session.editor.graph.deleteNode(node.id);
  await expect(fixture.call("media.replace", args)).rejects.toMatchObject({
    code: "not_found",
  });
  expect(fixture.session.personHistory.state("client-a").canUndo).toBe(false);
});

it("checks immutable replacement bytes again before applying and strictly validates indices", async () => {
  const { fixture, node, next, args } = await target();
  await expect(
    fixture.call("media.replace", { ...args, fillIndex: 0.5 }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  await writeFile(
    join(fixture.projectDir, "media", next.slice(0, 2), `${next}.png`),
    "changed",
  );
  await expect(fixture.call("media.replace", args)).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  expect(node.fills[1].imageHash).toBe(args.expectedHash);
});
