import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildOpenPencilClipboardHTML } from "@exec-studio/core/clipboard";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

type Fixture = Awaited<ReturnType<typeof hostFixture>>;
const png = (seed: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, seed, 2, 3, 4]);

async function register(fixture: Fixture, bytes: Uint8Array) {
  const hash = computeImageHash(bytes);
  const dir = join(fixture.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), bytes);
  await fixture.call("media.register", {
    hash, ext: "png", mime: "image/png", bytes: bytes.length, width: 120, height: 80, source: "imported",
  });
  return hash;
}

async function sourceWithImage() {
  const source = await hostFixture();
  source.session.autosave.paused = true;
  const hash = await register(source, png(1));
  const graph = source.session.editor.graph;
  const pageId = graph.getPages()[0].id;
  const frame = graph.createNode("FRAME", pageId, { name: "Card", x: 40, y: 50, width: 300, height: 200 });
  const image = graph.createNode("RECTANGLE", frame.id, {
    name: "Photo", x: 10, y: 20, width: 120, height: 80,
    fills: [{ type: "IMAGE", imageHash: hash, imageScaleMode: "FILL", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }],
  });
  const text = graph.createNode("RECTANGLE", frame.id, { name: "Plain", x: 150, y: 20, width: 40, height: 40 });
  source.session.binding.flush();
  return { source, hash, frame, image, text };
}

it("copies nodes with an image and pastes them into a second project with identical geometry and image bytes", async () => {
  const { source, hash, frame } = await sourceWithImage();
  const copied = (await source.call("clipboard.copy", { clientId: "client-a", nodeIds: [frame.id] })) as {
    html: string; plainText: string;
  };
  expect(copied.plainText).toBe("Card");
  expect(copied.html).toContain("(figma)");
  const target = await hostFixture();
  target.session.autosave.paused = true;
  const prepared = (await target.call("clipboard.prepare", { clientId: "client-a", html: copied.html })) as {
    update: string; nodeIds: string[]; images: { hash: string; bytes: string }[];
  };
  expect(prepared.nodeIds).toHaveLength(1);
  expect(prepared.images.map((item) => item.hash)).toEqual([hash]);
  expect(computeImageHash(Buffer.from(prepared.images[0].bytes, "base64"))).toBe(hash);
  // Native installs and registers the bytes between prepare and commit.
  await register(target, new Uint8Array(Buffer.from(prepared.images[0].bytes, "base64")));
  const committed = (await target.call("clipboard.commit", {
    clientId: "client-a", actor: "person:test", update: prepared.update, nodeIds: prepared.nodeIds,
  })) as { nodeIds: string[]; update: string; history: { canUndo: boolean; undoLabel: string | null } };
  expect(committed.history).toMatchObject({ canUndo: true, undoLabel: "Paste" });
  const graph = target.session.editor.graph;
  const root = graph.getNode(committed.nodeIds[0])!;
  expect(root).toMatchObject({ name: "Card", x: 40, y: 50, width: 300, height: 200 });
  const [photo, plain] = graph.getChildren(root.id);
  expect(photo).toMatchObject({ name: "Photo", x: 10, y: 20, width: 120, height: 80 });
  expect(plain).toMatchObject({ name: "Plain", x: 150, y: 20, width: 40, height: 40 });
  expect(photo.fills[0].imageHash).toBe(hash);
  expect(target.session.project.media.has(hash)).toBe(true);
  expect(computeImageHash(target.session.editor.graph.images.get(hash)!)).toBe(hash);
});

async function copyAndPrepare(count = 1) {
  const { source, frame } = await sourceWithImage();
  const copied = (await source.call("clipboard.copy", { clientId: "client-a", nodeIds: [frame.id] })) as { html: string };
  const target = await hostFixture();
  target.session.autosave.paused = true;
  const prepared = (await target.call("clipboard.prepare", { clientId: "client-a", html: copied.html })) as {
    update: string; nodeIds: string[]; images: { hash: string; bytes: string }[];
  };
  return { source, target, copied, prepared, count };
}

it("is one person history step labelled Paste that undoes and redoes completely", async () => {
  const { target, prepared } = await copyAndPrepare();
  await register(target, new Uint8Array(Buffer.from(prepared.images[0].bytes, "base64")));
  const before = target.session.editor.graph.nodes.size;
  await target.call("clipboard.commit", { clientId: "client-a", actor: "person:test", update: prepared.update, nodeIds: prepared.nodeIds });
  const pasted = target.session.editor.graph.nodes.size;
  expect(pasted).toBe(before + 3);
  await target.call("undo.person", { clientId: "client-a" });
  expect(target.session.editor.graph.nodes.size).toBe(before);
  await target.call("redo.person", { clientId: "client-a" });
  expect(target.session.editor.graph.nodes.size).toBe(pasted);
});

it("refuses a commit whose image was never registered and changes nothing", async () => {
  const { target, prepared } = await copyAndPrepare();
  const before = target.session.editor.graph.nodes.size;
  await expect(
    target.call("clipboard.commit", { clientId: "client-a", actor: "person:test", update: prepared.update, nodeIds: prepared.nodeIds }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(target.session.editor.graph.nodes.size).toBe(before);
  expect(target.session.personHistory.state("client-a").canUndo).toBe(false);
});

it("broadcasts the native bytes to every replica without an echo client and returns the delta against the vector", async () => {
  const { target, prepared } = await copyAndPrepare();
  await register(target, new Uint8Array(Buffer.from(prepared.images[0].bytes, "base64")));
  const vector = (await target.call("sync.stateVector")) as { stateVector: string };
  target.events.length = 0;
  const result = (await target.call("clipboard.commit", {
    clientId: "client-a", actor: "person:test", stateVector: vector.stateVector, update: prepared.update, nodeIds: prepared.nodeIds,
  })) as { update: string };
  const updates = target.events.filter((event) => event.name === "sync.update");
  expect(updates.length).toBeGreaterThan(0);
  expect(updates.every((event) => event.data.clientId === undefined)).toBe(true);
  expect(Buffer.from(result.update, "base64").length).toBeGreaterThan(0);
});

it("a person paste onto an agent-reserved page settles that run like any person edit", async () => {
  const { target, prepared } = await copyAndPrepare();
  await register(target, new Uint8Array(Buffer.from(prepared.images[0].bytes, "base64")));
  const page = target.session.editor.graph.getPages()[0].id;
  await target.call("run.begin", { runId: "run-1", actor: "agent:run-1", pageId: page });
  target.events.length = 0;
  await target.call("clipboard.commit", { clientId: "client-a", actor: "person:test", update: prepared.update, nodeIds: prepared.nodeIds });
  expect(target.events.some((event) => event.name === "run.changed" && event.data.phase === "settling")).toBe(true);
});

it("pastes at an explicit point and into the client's viewport page", async () => {
  const { source, frame } = await sourceWithImage();
  const copied = (await source.call("clipboard.copy", { clientId: "client-a", nodeIds: [frame.id] })) as { html: string };
  const target = await hostFixture();
  target.session.autosave.paused = true;
  const pageId = target.session.editor.graph.addPage("Second").id;
  target.session.binding.flush();
  await target.call("viewport.report", { clientId: "client-a", pageId, rect: { x: 0, y: 0, width: 2000, height: 2000 } });
  const prepared = (await target.call("clipboard.prepare", { clientId: "client-a", html: copied.html, at: { x: 500, y: 400 } })) as {
    update: string; nodeIds: string[]; images: { hash: string; bytes: string }[];
  };
  await register(target, new Uint8Array(Buffer.from(prepared.images[0].bytes, "base64")));
  const result = (await target.call("clipboard.commit", { clientId: "client-a", actor: "person:test", update: prepared.update, nodeIds: prepared.nodeIds })) as { nodeIds: string[] };
  const root = target.session.editor.graph.getNode(result.nodeIds[0])!;
  expect(root.parentId).toBe(pageId);
  expect(root.x + root.width / 2).toBeCloseTo(500);
  expect(root.y + root.height / 2).toBeCloseTo(400);
});

it("copy leaves the live editor selection and page untouched and refuses invalid selections", async () => {
  const { source, frame, image } = await sourceWithImage();
  const graph = source.session.editor.graph;
  const other = graph.addPage("Other");
  const stray = graph.createNode("RECTANGLE", other.id, { name: "Stray" });
  source.session.binding.flush();
  const page = source.session.editor.state.currentPageId;
  const selected = [...source.session.editor.state.selectedIds];
  await source.call("clipboard.copy", { clientId: "client-a", nodeIds: [frame.id, image.id] });
  expect(source.session.editor.state.currentPageId).toBe(page);
  expect([...source.session.editor.state.selectedIds]).toEqual(selected);
  for (const nodeIds of [[frame.id, stray.id], [frame.id, frame.id], [other.id], ["9:9"]])
    await expect(source.call("clipboard.copy", { clientId: "client-a", nodeIds })).rejects.toMatchObject({
      code: expect.stringMatching(/invalid_arguments|not_found/),
    });
  await expect(source.call("clipboard.copy", { clientId: "nobody", nodeIds: [frame.id] })).rejects.toMatchObject({ code: "not_found" });
});

it("copy refuses a selection whose image bytes are missing", async () => {
  const { source, hash, frame } = await sourceWithImage();
  source.session.editor.graph.images.delete(hash);
  const { rm } = await import("node:fs/promises");
  await rm(join(source.projectDir, "media", hash.slice(0, 2), `${hash}.png`));
  await expect(source.call("clipboard.copy", { clientId: "client-a", nodeIds: [frame.id] })).rejects.toMatchObject({ code: "not_found" });
});

it("pastes OpenPencil scene HTML with its embedded image", async () => {
  const { source, hash, frame } = await sourceWithImage();
  const html = buildOpenPencilClipboardHTML([frame], source.session.editor.graph);
  const target = await hostFixture();
  target.session.autosave.paused = true;
  const prepared = (await target.call("clipboard.prepare", { clientId: "client-a", html })) as {
    update: string; nodeIds: string[]; images: { hash: string; bytes: string }[];
  };
  expect(prepared.images.map((item) => item.hash)).toEqual([hash]);
  expect(prepared.nodeIds).toHaveLength(1);
});

it("a registered hash is not returned again", async () => {
  const { source, frame } = await sourceWithImage();
  const copied = (await source.call("clipboard.copy", { clientId: "client-a", nodeIds: [frame.id] })) as { html: string };
  // Pasting back into the project that already registered the image needs no bytes.
  const again = (await source.call("clipboard.prepare", { clientId: "client-a", html: copied.html })) as { images: unknown[]; nodeIds: string[] };
  expect(again.images).toEqual([]);
  expect(again.nodeIds).toHaveLength(1);
});
