import { afterEach, expect, it, vi } from "vitest";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { SceneGraph } from "@exec-studio/scene-graph";
import * as editorModule from "@exec-studio/core/editor/create";
import { writeProject } from "@exec-studio/project";
import { projectDocFrom } from "@exec-studio/sync";
import { fixture } from "#project-tests/fixture";
import { saveCache } from "../src/cache";
import { loadSession, ProjectSession } from "../src/session";
import * as documentValidation from "../src/document-validation";
import { ValidatedSessionDocument } from "../src/validated-session-document";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function savedProject(count = 1) {
  const source = await fixture(count);
  const wiringDir = join(source.dir, "wiring");
  const blobDir = join(source.dir, "blobs");
  const sessions: ProjectSession[] = [];
  cleanups.push(async () => {
    try {
      for (const session of sessions) await session.dispose();
    } finally {
      await source.cleanup();
    }
  });
  await Promise.all([mkdir(wiringDir), mkdir(blobDir)]);
  const { fileHashes } = await writeProject(source.dir, source.project);
  const canonical = await Promise.all(
    Object.keys(fileHashes).map((file) => readFile(join(source.dir, file))),
  );
  async function openSession() {
    const session = await loadSession(source.dir, wiringDir, blobDir, () => {});
    session.autosave.paused = true;
    sessions.push(session);
    return session;
  }
  async function saveRecovery() {
    await saveCache(wiringDir, source.project, fileHashes);
    const future = new Date(Date.now() + 5000);
    await utimes(join(wiringDir, "local", "ydoc.bin"), future, future);
  }
  async function assertCanonical() {
    expect(await Promise.all(
      Object.keys(fileHashes).map((file) => readFile(join(source.dir, file))),
    )).toEqual(canonical);
  }
  return { ...source, wiringDir, blobDir, fileHashes, sessions,
    openSession, saveRecovery, assertCanonical };
}

it("projects an accepted newer 2,000-node recovery exactly once through loadSession", async () => {
  const saved = await savedProject(2000);
  saved.project.meta.set("clock", 23);
  await saved.saveRecovery();
  const create = vi.spyOn(SceneGraph.prototype, "createNodeWithId");
  const destroy = vi.spyOn(Y.Doc.prototype, "destroy");
  const session = await saved.openSession();
  expect(session.project.meta.get("clock")).toBe(23);
  expect(session.editor.graph.nodes.size).toBe(2002);
  expect(create).toHaveBeenCalledTimes(2002);
  expect(session.autosave.dirty).toBe(true);
  expect(destroy.mock.instances).toHaveLength(1);
  expect(destroy.mock.instances).not.toContain(session.project.doc);
  await saved.assertCanonical();

  const remote = projectDocFrom(new Y.Doc());
  try {
    Y.applyUpdate(remote.doc, Y.encodeStateAsUpdate(session.project.doc));
    const vector = Y.encodeStateVector(session.project.doc);
    remote.nodes.get("12:1")!.set("x", 456);
    Y.applyUpdate(session.project.doc, Y.encodeStateAsUpdate(remote.doc, vector));
    session.binding.flush();
    expect(session.editor.graph.getNode("12:1")!.x).toBe(456);
    await saved.assertCanonical();
  } finally {
    remote.doc.destroy();
  }
  await session.dispose();
  expect(destroy.mock.instances.filter((doc) => doc === session.project.doc)).toHaveLength(1);
});

it("validates a 2,000-node text cache miss once and retires the selected document", async () => {
  const saved = await savedProject(2000);
  const create = vi.spyOn(SceneGraph.prototype, "createNodeWithId");
  const session = await saved.openSession();
  expect(create).toHaveBeenCalledTimes(2002);
  expect(session.autosave.dirty).toBe(false);
  const destroy = vi.spyOn(session.project.doc, "destroy");
  await saved.assertCanonical();
  await session.dispose();
  await session.dispose();
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("destroys an invalid rendering candidate and falls back to canonical text", async () => {
  const saved = await savedProject();
  const clock = saved.project.meta.get("clock");
  saved.project.meta.set("clock", 23);
  saved.project.nodes.get("12:1")!.set("opacity", 2);
  await saved.saveRecovery();
  const destroy = vi.spyOn(Y.Doc.prototype, "destroy");
  const session = await saved.openSession();
  expect(session.project.meta.get("clock")).toBe(clock);
  expect(session.editor.graph.getNode("12:1")!.opacity).toBe(1);
  expect(destroy.mock.instances).toHaveLength(1);
  expect(destroy.mock.instances).not.toContain(session.project.doc);
  await saved.assertCanonical();
});

it.each(["version", "id", "fileHashes", "sha256", "mtime"] as const)(
  "preserves optional recovery rejection for %s",
  async (fault) => {
    const saved = await savedProject();
    const clock = saved.project.meta.get("clock");
    saved.project.meta.set("clock", 23);
    await saved.saveRecovery();
    const path = join(saved.wiringDir, "local", "ydoc.bin");
    if (fault === "mtime") {
      await utimes(path, new Date(0), new Date(0));
    } else {
      const bytes = await readFile(path);
      const size = bytes.readUInt32BE(0);
      const header = JSON.parse(bytes.subarray(4, size + 4).toString("utf8"));
      if (fault === "version") header.v = 2;
      if (fault === "id") header.id = "cp_foreign";
      if (fault === "fileHashes") header.fileHashes = {};
      if (fault === "sha256") header.sha256 = "incorrect";
      const encoded = Buffer.from(JSON.stringify(header));
      const length = Buffer.alloc(4);
      length.writeUInt32BE(encoded.length);
      await writeFile(path, Buffer.concat([length, encoded, bytes.subarray(size + 4)]));
      const future = new Date(Date.now() + 5000);
      await utimes(path, future, future);
    }
    const session = await saved.openSession();
    expect(session.project.meta.get("clock")).toBe(clock);
    expect(session.autosave.dirty).toBe(false);
    await saved.assertCanonical();
  },
);

it("hands off the exact fully validated pair once and refuses runtime impostors", async () => {
  const saved = await savedProject();
  const validate = vi.spyOn(documentValidation, "validateDocument");
  const admission = new ValidatedSessionDocument(saved.project);
  expect(validate).toHaveBeenCalledTimes(1);
  const graph = validate.mock.results[0].value;
  const session = new ProjectSession(
    admission, saved.dir, saved.wiringDir, saved.blobDir, saved.fileHashes, () => {},
  );
  session.autosave.paused = true;
  saved.sessions.push(session);
  expect(session.project).toBe(saved.project);
  expect(session.editor.graph).toBe(graph);
  expect(validate).toHaveBeenCalledTimes(1);
  expect(() => new ProjectSession(
    admission, saved.dir, saved.wiringDir, saved.blobDir, saved.fileHashes, () => {},
  )).toThrow("Canvas document admission is no longer available");
  expect(() => ValidatedSessionDocument.consume(
    Object.create(ValidatedSessionDocument.prototype),
  )).toThrow(TypeError);
  await session.dispose();
});

it("fully validates every admission and destroys an abandoned document once", async () => {
  const saved = await savedProject();
  saved.project.nodes.get("12:1")!.set("opacity", 2);
  expect(() => new ValidatedSessionDocument(saved.project)).toThrow();
  saved.project.nodes.get("12:1")!.set("opacity", 1);
  const admission = new ValidatedSessionDocument(saved.project);
  const destroy = vi.spyOn(saved.project.doc, "destroy");
  admission.destroy();
  admission.destroy();
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(() => ValidatedSessionDocument.consume(admission))
    .toThrow("Canvas document admission is no longer available");
});

it.each([false, true])("destroys the exact selected document after constructor failure (cache=%s)", async (cache) => {
  const saved = await savedProject();
  if (cache) {
    saved.project.meta.set("clock", 23);
    await saved.saveRecovery();
  }
  const destroy = vi.spyOn(Y.Doc.prototype, "destroy");
  const failure = new Error("controlled editor construction failure");
  vi.spyOn(editorModule, "createEditor").mockImplementation(() => { throw failure; });
  await expect(saved.openSession()).rejects.toBe(failure);
  expect(destroy.mock.instances).toHaveLength(cache ? 2 : 1);
  expect(new Set(destroy.mock.instances).size).toBe(cache ? 2 : 1);
  expect(destroy.mock.instances).not.toContain(saved.project.doc);
  await saved.assertCanonical();
});
