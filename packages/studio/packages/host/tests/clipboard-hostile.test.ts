import { createDeflateRaw, deflateRawSync } from "node:zlib";
import * as Y from "yjs";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

const wrap = (payload: Buffer | string, compress = true) => {
  const raw = Buffer.from(payload);
  const body = compress ? deflateRawSync(raw) : raw;
  return `<!--(openpencil)${body.toString("base64")}(/openpencil)-->`;
};
const scene = (nodes: unknown[], images: Record<string, string> = {}) =>
  JSON.stringify({ format: "openpencil/v1", nodes, images });
const rect = (id: string, extra: Record<string, unknown> = {}) => ({
  id, type: "RECTANGLE", name: id, x: 0, y: 0, width: 10, height: 10, ...extra,
});

async function target() {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const before = fixture.session.editor.graph.nodes.size;
  const unchanged = () => {
    expect(fixture.session.editor.graph.nodes.size).toBe(before);
    expect(fixture.session.personHistory.state("client-a").canUndo).toBe(false);
  };
  return { fixture, unchanged };
}
const prepare = (fixture: Awaited<ReturnType<typeof hostFixture>>, html: string) =>
  fixture.call("clipboard.prepare", { clientId: "client-a", html });

/** 768 MiB of zeros streamed into roughly 750 KiB of raw Deflate, never held whole. */
async function bomb768() {
  const stream = createDeflateRaw();
  const parts: Buffer[] = [];
  stream.on("data", (part: Buffer) => parts.push(part));
  const done = new Promise<void>((resolve) => stream.on("end", resolve));
  const chunk = Buffer.alloc(1024 * 1024);
  for (let index = 0; index < 768; index++)
    if (!stream.write(chunk)) await new Promise((resolve) => stream.once("drain", resolve));
  stream.end();
  await done;
  return Buffer.concat(parts);
}

it("refuses a Deflate bomb above the decoded-output cap with bounded memory", async () => {
  const { fixture, unchanged } = await target();
  const compressed = await bomb768();
  expect(compressed.length).toBeLessThan(2 * 1024 * 1024);
  const html = `<!--(openpencil)${compressed.toString("base64")}(/openpencil)-->`;
  // Decoding is synchronous, so the process-lifetime high-water mark is the honest probe.
  const peak = () => process.resourceUsage().maxRSS * 1024;
  const before = peak();
  await expect(prepare(fixture, html)).rejects.toMatchObject({ code: "too_large" });
  // The cap is 128 MiB. Without it the 768 MiB output would be allocated.
  expect(peak() - before).toBeLessThan(450 * 1024 * 1024);
  unchanged();
});

it("refuses HTML above the character cap and wrong argument types before any work", async () => {
  const { fixture, unchanged } = await target();
  await expect(prepare(fixture, "x".repeat(134_217_729))).rejects.toMatchObject({ code: "invalid_arguments" });
  for (const args of [
    { html: 5 }, { html: "" }, { html: "<p>x</p>", at: { x: "1", y: 2 } }, { html: "<p>x</p>", extra: true },
  ])
    await expect(fixture.call("clipboard.prepare", { clientId: "client-a", ...args })).rejects.toMatchObject({ code: "invalid_arguments" });
  for (const nodeIds of ["a", [], Array.from({ length: 1001 }, (_, i) => `0:${i}`), [5]])
    await expect(fixture.call("clipboard.copy", { clientId: "client-a", nodeIds })).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(
    fixture.call("clipboard.commit", { clientId: "client-a", actor: "agent:x", update: "AA==", nodeIds: ["0:1"] }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  unchanged();
});

it("refuses unrecognized, malformed and wrongly typed scene content", async () => {
  const { fixture, unchanged } = await target();
  for (const html of [
    "<p>just a web page</p>",
    wrap("not json"),
    wrap(JSON.stringify({ format: "openpencil/v2", nodes: [] })),
    wrap(scene([{ id: "1", type: "SCRIPT" }])),
    wrap(scene([rect("a", { x: "5" })])),
    "<!--(figma)AAAA(/figma)--><!--(figmeta)AAAA(/figmeta)-->",
  ])
    await expect(prepare(fixture, html)).rejects.toMatchObject({ code: "invalid_arguments" });
  unchanged();
});

it("refuses the whole candidate when an image's bytes are missing or do not match their hash", async () => {
  const { fixture, unchanged } = await target();
  const hash = "a".repeat(40);
  const fill = [{ type: "IMAGE", imageHash: hash, imageScaleMode: "FILL", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }];
  const nodes = [rect("plain"), rect("img", { fills: fill })];
  await expect(prepare(fixture, wrap(scene(nodes)))).rejects.toMatchObject({ code: "invalid_arguments" });
  const wrong = Buffer.from([1, 2, 3]).toString("base64");
  await expect(prepare(fixture, wrap(scene(nodes, { [hash]: wrong })))).rejects.toMatchObject({ code: "invalid_arguments" });
  unchanged();
});

// Builds, compresses and parses 10,001 nodes: about 5 s alone, and several times that beside the other gates.
it("refuses more than 10,000 changed nodes", async () => {
  const { fixture, unchanged } = await target();
  const nodes = Array.from({ length: 10_001 }, (_, index) => rect(`n${index}`));
  await expect(prepare(fixture, wrap(scene(nodes)))).rejects.toMatchObject({ code: "too_large" });
  unchanged();
}, 120_000);

it("commit refuses a delta that edits existing nodes, the media table, or reuses an id", async () => {
  const { fixture, unchanged } = await target();
  const prepared = (await prepare(fixture, wrap(scene([rect("a")])))) as { update: string; nodeIds: string[] };
  const commit = (update: string, nodeIds = prepared.nodeIds) =>
    fixture.call("clipboard.commit", { clientId: "client-a", actor: "person:test", update, nodeIds });
  // A root id that is not a new node of the delta.
  await expect(commit(prepared.update, [fixture.session.editor.graph.getPages()[0].id])).rejects.toMatchObject({ code: "invalid_arguments" });
  // A delta that also edits a node that already exists is refused whole.
  const existing = fixture.session.editor.graph.createNode("RECTANGLE", fixture.session.editor.graph.getPages()[0].id, { name: "Existing" });
  fixture.session.binding.flush();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(fixture.session.project.doc));
  const base = Y.encodeStateVector(doc);
  Y.applyUpdate(doc, Buffer.from(prepared.update, "base64"));
  (doc.getMap("nodes").get(existing.id) as Y.Map<unknown>).set("name", "Hijacked");
  const edits = Buffer.from(Y.encodeStateAsUpdate(doc, base)).toString("base64");
  await expect(commit(edits)).rejects.toMatchObject({ code: "conflict" });
  expect(fixture.session.editor.graph.getNode(existing.id)?.name).toBe("Existing");
  // The delta applied twice: its ids already exist after the first commit.
  await commit(prepared.update);
  await expect(commit(prepared.update)).rejects.toMatchObject({ code: expect.stringMatching(/conflict|invalid_arguments/) });
  // A delta that touches the media table.
  const mediaDoc = new Y.Doc();
  Y.applyUpdate(mediaDoc, Y.encodeStateAsUpdate(fixture.session.project.doc));
  const vector = Y.encodeStateVector(mediaDoc);
  mediaDoc.getMap("media").set("b".repeat(40), new Y.Map());
  const media = Buffer.from(Y.encodeStateAsUpdate(mediaDoc, vector)).toString("base64");
  await expect(commit(media)).rejects.toMatchObject({ code: "invalid_arguments" });
});

it("a retired client cannot prepare or commit", async () => {
  const { fixture } = await target();
  const prepared = (await prepare(fixture, wrap(scene([rect("a")])))) as { update: string; nodeIds: string[] };
  await fixture.call("project.close", { clientId: "client-a" });
  await expect(prepare(fixture, wrap(scene([rect("a")])))).rejects.toMatchObject({ code: "not_found" });
  await expect(
    fixture.call("clipboard.commit", { clientId: "client-a", actor: "person:test", update: prepared.update, nodeIds: prepared.nodeIds }),
  ).rejects.toMatchObject({ code: "not_found" });
});

