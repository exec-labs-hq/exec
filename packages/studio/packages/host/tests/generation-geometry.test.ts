import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { expect, it } from "vitest";
import { computeImageHash } from "@exec-studio/scene-graph";
import { createOrigin } from "@exec-studio/sync";
import { encodeNodeForYjs } from "@exec-studio/sync/codec";
import { validateDocument } from "../src/document-validation";
import { imageFill } from "../src/ops/media";
import { hostFixture } from "./fixtures";

type Fixture = Awaited<ReturnType<typeof hostFixture>>;

async function registeredImage(fixture: Fixture): Promise<string> {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5S8AAAAASUVORK5CYII=", "base64");
  const hash = computeImageHash(bytes);
  const dir = join(fixture.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), bytes);
  await fixture.call("media.register", {
    hash, ext: "png", mime: "image/png", bytes: bytes.length,
    width: 1, height: 1, source: "imported",
  });
  return hash;
}

function snapshot(fixture: Fixture) {
  const { session } = fixture;
  const manager = session.history.forActor("person:test", { clientId: "client-a" });
  return {
    vector: Buffer.from(Y.encodeStateVector(session.project.doc)).toString("base64"),
    update: Buffer.from(Y.encodeStateAsUpdate(session.project.doc)).toString("base64"),
    graph: JSON.stringify([...session.editor.graph.nodes].map(([id, node]) => [id, encodeNodeForYjs(node)])),
    state: JSON.stringify({ ...session.editor.state, selectedIds: [...session.editor.state.selectedIds] }),
    history: session.personHistory.state("client-a"),
    undo: manager.undoStack.slice(), redo: manager.redoStack.slice(),
    dirty: session.autosave.dirty,
    events: structuredClone(fixture.events),
  };
}

const begin = (fixture: Fixture, target: string) => fixture.call("generation.begin", {
  generationId: "gen_geometry", actor: "person:test", clientId: "client-a",
  request: { prompt: "warm sunrise", target },
});

it.each(["x", "y"] as const)("refuses local %s overflow even when a nested parent cancels the absolute position", async axis => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hash = await registeredImage(fixture);
  const { graph, state } = fixture.session.editor;
  const target = fixture.session.binding.transact(createOrigin({ actor: "system:test", label: "Seed geometry" }), () => {
    const parent = graph.createNode("FRAME", state.currentPageId, {
      name: "Parent", x: axis === "x" ? -1e308 : 20,
      y: axis === "y" ? -1e308 : 30, width: 100, height: 100,
    });
    return graph.createNode("RECTANGLE", parent.id, {
      name: "Image", x: axis === "x" ? 0 : 10, y: axis === "y" ? 1e308 : 10,
      width: axis === "x" ? 1e308 : 100, height: axis === "y" ? 1e308 : 100,
      fills: axis === "x" ? imageFill(hash) : [],
    });
  });
  // Real document admission accepts the seed; every stored scalar is finite.
  expect(() => validateDocument(fixture.session.project)).not.toThrow();
  const local = axis === "x" ? target.x + target.width + 24 : target.y;
  const extent = axis === "x" ? target.width : target.height;
  const parent = graph.getAbsolutePosition(target.parentId!);
  expect(local + extent).toBe(Infinity);
  expect(Number.isFinite(parent[axis] + local + extent)).toBe(true);
  const before = snapshot(fixture);
  let updates = 0;
  const changed = () => { updates += 1; };
  fixture.session.project.doc.on("update", changed);
  try {
    await expect(begin(fixture, target.id)).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(snapshot(fixture)).toEqual(before);
    expect(updates).toBe(0);
    expect(fixture.session.project.generations.size).toBe(0);
  } finally { fixture.session.project.doc.off("update", changed); }
});

it("a finite nested-parent version remains one committed person operation", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const hash = await registeredImage(fixture);
  const { graph, state } = fixture.session.editor;
  const target = fixture.session.binding.transact(createOrigin({ actor: "system:test", label: "Seed geometry" }), () => {
    const parent = graph.createNode("FRAME", state.currentPageId,
      { name: "Parent", x: -400, y: -300, width: 600, height: 400 });
    return graph.createNode("RECTANGLE", parent.id,
      { name: "Image", x: 50, y: 60, width: 100, height: 80, fills: imageFill(hash) });
  });
  const manager = fixture.session.history.forActor("person:test", { clientId: "client-a" });
  const undoBefore = manager.undoStack.length;
  const result = await begin(fixture, target.id) as { placeholders: string[] };
  const made = graph.getNode(result.placeholders[0])!;
  expect(made).toMatchObject({ parentId: target.parentId, name: "Image v2 · generating", x: 174, y: 60, width: 100, height: 80 });
  expect(graph.getAbsolutePosition(made.id)).toEqual({ x: -226, y: -240 });
  expect(manager.undoStack.length).toBe(undoBefore + 1);
  expect(fixture.session.project.generations.get("gen_geometry")?.get("state")).toBe("pending");
  expect(fixture.events.some(event => event.name === "generation.changed")).toBe(true);
});
