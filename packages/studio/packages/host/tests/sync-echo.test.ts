import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import * as Y from "yjs";
import { createEditor } from "@exec-studio/core/editor";
import { computeImageHash } from "@exec-studio/scene-graph";
import {
  bindProjectGraph,
  createOrigin,
  createProjectGraph,
  projectDocFrom,
  transact,
} from "@exec-studio/sync";
import type { HostEvent } from "../src/session";
import { hostFixture } from "./fixtures";

type Fixture = Awaited<ReturnType<typeof hostFixture>>;
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function replica(host: Fixture, clientId = "client-a") {
  const project = projectDocFrom(new Y.Doc());
  Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(host.session.project.doc));
  const editor = createEditor({
    graph: createProjectGraph(project),
    skipInitialGraphSetup: true,
  });
  const binding = bindProjectGraph(project, editor, () =>
    createOrigin({ actor: "person:test", clientId, label: "Edit canvas" }),
  );
  editor.subscribeToGraph();
  cleanups.push(() => {
    binding.destroy();
    editor.dispose();
    project.doc.destroy();
  });
  return {
    project,
    editor,
    binding,
    receive(events: HostEvent[]) {
      for (const event of events)
        if (event.name === "sync.update" && event.data.clientId !== clientId)
          Y.applyUpdate(
            project.doc,
            Buffer.from(event.data.update as string, "base64"),
          );
    },
  };
}

async function image(host: Fixture, identity: number) {
  const bytes = new Uint8Array([identity, 2, 3]);
  const hash = computeImageHash(bytes);
  const dir = join(host.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), bytes);
  await host.call("media.register", {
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

test("native media placement reaches its originating replica through the echo filter", async () => {
  const host = await hostFixture();
  host.session.autosave.paused = true;
  const hash = await image(host, 1);
  const ui = replica(host);
  host.events.length = 0;
  const result = (await host.call("media.place", {
    clientId: "client-a",
    actor: "person:test",
    hashes: [hash],
    at: { x: 30, y: 40 },
  })) as { nodeIds: string[] };
  ui.receive(host.events);
  expect(ui.editor.graph.getNode(result.nodeIds[0])).toMatchObject({
    x: 30,
    y: 40,
    fills: [{ type: "IMAGE", imageHash: hash }],
  });
  const update = host.events.find((event) => event.name === "sync.update")!;
  expect(update.data.clientId).toBeUndefined();
  expect(update.data.origin).toMatchObject({ clientId: "client-a" });
  expect(host.session.personHistory.state("client-a").canUndo).toBe(true);
  host.events.length = 0;
  await host.call("undo.person", { clientId: "client-a" });
  ui.receive(host.events);
  expect(ui.editor.graph.getNode(result.nodeIds[0])).toBeUndefined();
  expect(host.session.personHistory.state("client-a")).toMatchObject({
    canUndo: false,
    canRedo: true,
  });
});

test("native media replacement and its person undo reach the same replica", async () => {
  const host = await hostFixture();
  host.session.autosave.paused = true;
  const oldHash = await image(host, 2);
  const nextHash = await image(host, 3);
  const graph = host.session.editor.graph;
  const node = graph.createNode("RECTANGLE", graph.getPages()[0].id, {
    width: 300,
    height: 200,
    pluginData: [{ pluginId: "studio", key: "generation", value: "original" }],
    fills: [
      {
        type: "IMAGE",
        imageHash: oldHash,
        imageScaleMode: "CROP",
        color: { r: 1, g: 1, b: 1, a: 1 },
        opacity: 0.7,
        visible: true,
      },
    ],
  });
  host.session.binding.flush();
  const ui = replica(host);
  host.events.length = 0;
  await host.call("media.replace", {
    clientId: "client-a",
    actor: "person:test",
    nodeId: node.id,
    fillIndex: 0,
    expectedHash: oldHash,
    hash: nextHash,
  });
  ui.receive(host.events);
  expect(ui.editor.graph.getNode(node.id)).toMatchObject({
    width: 300,
    height: 200,
    pluginData: node.pluginData,
    fills: [{ imageHash: nextHash, opacity: 0.7, imageScaleMode: "CROP" }],
  });
  const update = host.events.find((event) => event.name === "sync.update")!;
  expect(update.data.clientId).toBeUndefined();
  expect(update.data.origin).toMatchObject({ clientId: "client-a" });
  host.events.length = 0;
  await host.call("undo.person", { clientId: "client-a" });
  ui.receive(host.events);
  expect(ui.editor.graph.getNode(node.id)!.fills[0].imageHash).toBe(oldHash);
  expect(host.session.personHistory.state("client-a")).toMatchObject({
    canUndo: false,
    canRedo: true,
  });
});

test("a real UI push marks only its own echo and person undo reaches both replicas", async () => {
  const host = await hostFixture();
  host.session.autosave.paused = true;
  await host.runtime.dispatch("project.open", {
    projectDir: host.projectDir,
    wiringDir: host.wiringDir,
    blobDir: host.blobDir,
    clientId: "client-b",
    actor: "person:other",
  });
  const ui = replica(host);
  const peer = replica(host, "client-b");
  const vector = Y.encodeStateVector(host.session.project.doc);
  const page = ui.editor.graph.getPages()[0];
  ui.editor.graph.updateNode(page.id, { name: "UI edit" });
  ui.binding.flush();
  host.events.length = 0;
  await host.call("sync.push", {
    clientId: "client-a",
    update: Buffer.from(Y.encodeStateAsUpdate(ui.project.doc, vector)).toString(
      "base64",
    ),
    origin: { actor: "person:test", label: "Rename page" },
  });
  const events = host.events.splice(0);
  const echo = events.find((event) => event.name === "sync.update")!;
  expect(echo.data.clientId).toBe("client-a");
  expect(echo.data.origin).toMatchObject({ clientId: "client-a" });
  ui.receive(events);
  peer.receive(events);
  expect(peer.editor.graph.getNode(page.id)!.name).toBe("UI edit");
  expect(ui.editor.graph.getNode(page.id)!.name).toBe("UI edit");
  expect(host.session.personHistory.state("client-b").canUndo).toBe(false);
  await host.call("undo.person", { clientId: "client-a" });
  expect(
    host.events.find((event) => event.name === "sync.update")!.data.clientId,
  ).toBeUndefined();
  ui.receive(host.events);
  peer.receive(host.events);
  expect(ui.editor.graph.getNode(page.id)!.name).toBe("Page 1");
  expect(peer.editor.graph.getNode(page.id)!.name).toBe("Page 1");
  expect(host.session.personHistory.state("client-a")).toMatchObject({
    canUndo: false,
    canRedo: true,
  });
});

test("echo identity excludes equal origins and retires nested scopes on failure", async () => {
  const host = await hostFixture();
  host.session.autosave.paused = true;
  const origin = host.session.person("client-a");
  const equalOrigin = createOrigin({ ...origin });
  const nestedOrigin = createOrigin({ ...origin, label: "Nested edit" });
  const failure = new Error("Interrupted edit");
  const write = (value: typeof origin, title: string) =>
    transact(host.session.project, value, () =>
      host.session.project.meta.set("title", title),
    );
  host.events.length = 0;
  expect(() =>
    host.session.withSyncEcho(origin, () => {
      write(equalOrigin, "Equal fields");
      expect(() =>
        host.session.withSyncEcho(nestedOrigin, () => {
          write(nestedOrigin, "Nested edit");
          throw failure;
        }),
      ).toThrow(failure);
      write(origin, "Outer restored");
      throw failure;
    }),
  ).toThrow(failure);
  write(origin, "After failure");
  expect(
    host.events
      .filter((event) => event.name === "sync.update")
      .map((event) => event.data.clientId),
  ).toEqual([undefined, "client-a", "client-a", undefined]);
});
