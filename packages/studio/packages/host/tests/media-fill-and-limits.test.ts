import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { computeImageHash, hasInstanceOverride } from "@exec-studio/scene-graph";
import {
  MAX_EXCHANGE_BYTES,
  MAX_FIG_BYTES,
  MAX_MEDIA_FILE_BYTES,
  MAX_MEDIA_PIXELS,
} from "../src/media-limits";
import { parseArgs } from "../src/protocol";
import { pruneHostImageCache } from "../src/ops/media";
import { hostFixture } from "./fixtures";

async function registerPng(
  fixture: Awaited<ReturnType<typeof hostFixture>>,
  identity: number,
  width = 240,
  height = 160,
) {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, identity, 9, 8, 7]);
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

it("enforces the 100 MiB and 64 MP limits at protocol validation", () => {
  const valid = {
    projectId: "cp_test",
    hash: "a".repeat(40),
    ext: "png",
    mime: "image/png",
    bytes: MAX_MEDIA_FILE_BYTES,
    width: 8000,
    height: 8000,
    source: "imported",
  };
  expect(MAX_MEDIA_FILE_BYTES).toBe(100 * 1024 * 1024);
  expect(MAX_MEDIA_PIXELS).toBe(64_000_000);
  expect(MAX_EXCHANGE_BYTES).toBeGreaterThan(Math.ceil(MAX_FIG_BYTES / 3) * 4);
  expect(parseArgs("media.register", valid)).toMatchObject({
    bytes: MAX_MEDIA_FILE_BYTES,
    width: 8000,
    height: 8000,
  });
  expect(() =>
    parseArgs("media.register", { ...valid, bytes: MAX_MEDIA_FILE_BYTES + 1 }),
  ).toThrow(expect.objectContaining({ code: "invalid_arguments" }));
  expect(() =>
    parseArgs("media.register", { ...valid, width: 8001, height: 8000 }),
  ).toThrow(expect.objectContaining({ code: "invalid_arguments" }));
});

it("appends an image fill to a shape in one undoable person step", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hash = await registerPng(fixture, 1);
  const graph = fixture.session.editor.graph;
  const rect = graph.createNode("RECTANGLE", graph.getPages()[0].id, {
    name: "Card",
    width: 320,
    height: 200,
    fills: [
      {
        type: "SOLID",
        color: { r: 0.2, g: 0.3, b: 0.4, a: 1 },
        opacity: 1,
        visible: true,
      },
    ],
  });
  fixture.session.binding.flush();

  const result = await fixture.call("media.fill", {
    clientId: "client-a",
    actor: "person:test",
    nodeId: rect.id,
    hash,
  });
  expect(result).toEqual({ nodeIds: [rect.id] });
  expect(graph.getNode(rect.id)?.fills).toHaveLength(2);
  expect(graph.getNode(rect.id)?.fills[1]).toMatchObject({
    type: "IMAGE",
    imageHash: hash,
    imageScaleMode: "FILL",
    opacity: 1,
    visible: true,
  });

  await fixture.call("undo.person", { clientId: "client-a" });
  expect(graph.getNode(rect.id)?.fills).toHaveLength(1);
  expect(graph.getNode(rect.id)?.fills[0]?.type).toBe("SOLID");
});

it("refuses unfillable, locked, missing, and read-only targets for media.fill", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hash = await registerPng(fixture, 2);
  const graph = fixture.session.editor.graph;
  const pageId = graph.getPages()[0].id;
  const textNode = graph.createNode("TEXT", pageId, { name: "Label" });
  const groupNode = graph.createNode("GROUP", pageId, { name: "Group" });
  const lineNode = graph.createNode("LINE", pageId, { name: "Divider", width: 120, height: 0 });
  const lockedRect = graph.createNode("RECTANGLE", pageId, {
    name: "Locked",
    locked: true,
  });
  fixture.session.binding.flush();

  for (const nodeId of [graph.rootId, pageId, textNode.id, groupNode.id, lineNode.id]) {
    await expect(
      fixture.call("media.fill", {
        clientId: "client-a",
        actor: "person:test",
        nodeId,
        hash,
      }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
  }
  await expect(
    fixture.call("media.fill", {
      clientId: "client-a",
      actor: "person:test",
      nodeId: lockedRect.id,
      hash,
    }),
  ).rejects.toMatchObject({ code: "busy" });
  await expect(
    fixture.call("media.fill", {
      clientId: "client-a",
      actor: "person:test",
      nodeId: "999:999",
      hash,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(fixture.session.personHistory.state("client-a").canUndo).toBe(false);
});

it("evicts unreferenced buffers above the 300 MiB host image cache budget while keeping referenced fills", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const graph = fixture.session.editor.graph;
  const pageId = graph.getPages()[0].id;
  const activeHash = "1".repeat(40);
  const strokeHash = "4".repeat(40);
  const staleA = "2".repeat(40);
  const staleB = "3".repeat(40);
  graph.createNode("RECTANGLE", pageId, {
    name: "Active",
    fills: [
      {
        type: "IMAGE",
        imageHash: activeHash,
        imageScaleMode: "FILL",
        color: { r: 1, g: 1, b: 1, a: 1 },
        opacity: 1,
        visible: true,
      },
    ],
    strokes: [
      {
        type: "IMAGE",
        imageHash: strokeHash,
        color: { r: 1, g: 1, b: 1, a: 1 },
        weight: 2,
        opacity: 1,
        visible: true,
        align: "INSIDE",
      },
    ],
  });
  graph.images.set(staleA, new Uint8Array(120 * 1024 * 1024));
  graph.images.set(staleB, new Uint8Array(120 * 1024 * 1024));
  graph.images.set(activeHash, new Uint8Array(80 * 1024 * 1024));
  graph.images.set(strokeHash, new Uint8Array(80 * 1024 * 1024));
  pruneHostImageCache(fixture.session);
  expect(graph.images.has(activeHash)).toBe(true);
  expect(graph.images.has(strokeHash)).toBe(true);
  expect(graph.images.has(staleA)).toBe(false);
});

it("records component instance overrides on media.fill and reverts cleanly on undo", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hash = await registerPng(fixture, 5);
  const graph = fixture.session.editor.graph;
  const pageId = graph.getPages()[0].id;
  const master = graph.createNode("COMPONENT", pageId, {
    name: "Avatar",
    width: 120,
    height: 120,
  });
  graph.createNode("RECTANGLE", master.id, {
    name: "Well",
    width: 120,
    height: 120,
  });
  const instance = graph.createInstance(master.id, pageId)!;
  const instanceWell = graph.getChildren(instance.id)[0]!;
  fixture.session.binding.flush();

  await fixture.call("media.fill", {
    clientId: "client-a",
    actor: "person:test",
    nodeId: instanceWell.id,
    hash,
  });
  expect(hasInstanceOverride(graph, instanceWell.id, "fills")).toBe(true);

  await fixture.call("undo.person", { clientId: "client-a" });
  expect(hasInstanceOverride(graph, instanceWell.id, "fills")).toBe(false);
});

it("deduplicates media.register when the same image hash is imported twice and places distinct nodes", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const firstHash = await registerPng(fixture, 9, 320, 240);
  const secondHash = await registerPng(fixture, 9, 320, 240);
  expect(secondHash).toBe(firstHash);
  expect(fixture.session.project.media.size).toBe(1);

  const placed = (await fixture.call("media.place", {
    clientId: "client-a",
    actor: "person:test",
    hashes: [firstHash, secondHash],
  })) as { nodeIds: string[] };
  expect(placed.nodeIds).toHaveLength(2);
  expect(placed.nodeIds[0]).not.toBe(placed.nodeIds[1]);
});
