import { createEditor } from "@exec-studio/core/editor/create";
import { bindProjectGraph, createOrigin, projectDocFrom } from "@exec-studio/sync";
import * as Y from "yjs";
import { expect, it } from "vitest";
import { validateDocument } from "../src/document-validation";
import { ViewportMemory } from "../src/ops/viewport-memory";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const rect = { x: 3000, y: 3000, width: 800, height: 600 };
const pageExists = (fx: Fx) => (id: string) =>
  fx.session.editor.graph.getNode(id)?.type === "CANVAS";
const open = (fx: Fx, clientId: string) =>
  fx.runtime.dispatch("project.open", {
    projectDir: fx.projectDir,
    wiringDir: fx.wiringDir,
    blobDir: fx.blobDir,
    clientId,
    actor: "person:test",
  });
const absX = (fx: Fx, id: string) => fx.session.editor.graph.getAbsolutePosition(id).x;
const begin = (fx: Fx, id: string, clientId = "client-a") =>
  fx.call("generation.begin", {
    generationId: id,
    actor: "person:test",
    clientId,
    request: { prompt: "sunrise" },
  }) as Promise<{ placeholders: string[] }>;
async function agentBegin(fx: Fx, id: string, runId: string) {
  await fx.call("run.begin", { runId, actor: `agent:${runId}` });
  return (await fx.call("generation.begin", {
    generationId: id,
    actor: `agent:${runId}`,
    runId,
    request: { prompt: "agent shot" },
  })) as { placeholders: string[] };
}

it("keeps at most 1,000 last viewports, most recent last, and prunes missing pages", () => {
  const memory = new ViewportMemory();
  const all = () => true;
  for (let index = 0; index < 1005; index++)
    memory.remember(`page-${index}`, rect, all);
  expect(memory.size).toBe(ViewportMemory.MAX);
  expect(memory.recent("page-0", all)).toBeUndefined();
  expect(memory.recent("page-1004", all)).toEqual(rect);
  const small = new ViewportMemory();
  small.remember("a", rect, all);
  small.remember("b", rect, all);
  small.remember("c", rect, (id) => id !== "a");
  expect(small.recent("a", all)).toBeUndefined();
  expect(small.size).toBe(2);
  small.forget("b");
  expect(small.size).toBe(1);
});

it("discards the remembered viewport when its page is deleted", async () => {
  const fx = await hostFixture();
  const created = (await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "page_create", name: "Two" },
  })) as { id: string };
  fx.session.binding.flush();
  await fx.call("viewport.report", { clientId: "client-a", pageId: created.id, rect });
  expect(fx.session.viewports.recent(created.id, pageExists(fx))).toEqual(rect);
  await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "page_delete", id: created.id },
  });
  expect(fx.session.viewports.size).toBe(0); // contract13.4: deletion releases the entry before any lazy lookup
  expect(fx.session.viewports.recent(created.id, pageExists(fx))).toBeUndefined();
  expect(fx.session.viewports.size).toBe(0);
});

it("a run uses the last viewport on its page after the reporting client detaches", async () => {
  const fx = await hostFixture();
  const page = fx.session.editor.state.currentPageId;
  await open(fx, "client-b");
  await fx.call("viewport.report", { clientId: "client-b", pageId: page, rect });
  await fx.call("project.close", { clientId: "client-b" });
  expect(fx.session.clients.has("client-b")).toBe(false);
  const placed = await agentBegin(fx, "gen_detached", "run_detached");
  expect(absX(fx, placed.placeholders[0])).toBeGreaterThanOrEqual(3000);
});

it("headless placement starts at the page origin and never invents a viewport", async () => {
  const fx = await hostFixture();
  const placed = await agentBegin(fx, "gen_origin", "run_origin");
  expect(absX(fx, placed.placeholders[0])).toBe(0);
  const person = await begin(fx, "gen_person_origin");
  // The earlier group now blocks the origin, so the second block is moved, never centred at 720.
  expect(absX(fx, person.placeholders[0])).not.toBe(720 - 160);
});

it("a person never borrows another client's viewport", async () => {
  const fx = await hostFixture();
  const page = fx.session.editor.state.currentPageId;
  await open(fx, "client-b");
  await fx.call("viewport.report", { clientId: "client-b", pageId: page, rect });
  const placed = await begin(fx, "gen_own", "client-a");
  expect(absX(fx, placed.placeholders[0])).toBe(0);
});

async function secondPage(fx: Fx) {
  const created = (await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "page_create", name: "Two" },
  })) as { id: string };
  fx.session.binding.flush();
  await fx.call("viewport.report", { clientId: "client-a", pageId: created.id, rect });
  expect(fx.session.viewports.size).toBe(1);
  return created.id;
}

it("undo that removes a page releases its remembered viewport and redo does not resurrect it", async () => {
  const fx = await hostFixture();
  const pageId = await secondPage(fx);
  await fx.call("undo.person", { clientId: "client-a" });
  expect(pageExists(fx)(pageId)).toBe(false);
  expect(fx.session.viewports.size).toBe(0);
  await fx.call("redo.person", { clientId: "client-a" });
  expect(pageExists(fx)(pageId)).toBe(true);
  expect(fx.session.viewports.size).toBe(0);
  expect(fx.session.viewports.recent(pageId, pageExists(fx))).toBeUndefined();
});

it("a synced page deletion from another editor releases the remembered viewport", async () => {
  const fx = await hostFixture();
  const pageId = await secondPage(fx);
  // A real remote editor over a copy of the Host document, bound the way a session binds.
  const remote = projectDocFrom(new Y.Doc());
  Y.applyUpdate(remote.doc, Y.encodeStateAsUpdate(fx.session.project.doc));
  const editor = createEditor({ graph: validateDocument(remote), skipInitialGraphSetup: true });
  editor.subscribeToGraph();
  const origin = createOrigin({ actor: "person:test", clientId: "client-a", label: "Delete page" });
  const binding = bindProjectGraph(remote, editor, () => origin);
  binding.transact(origin, () => editor.graph.deleteNode(pageId));
  binding.flush();
  const update = Y.encodeStateAsUpdate(remote.doc, Y.encodeStateVector(fx.session.project.doc));
  await fx.call("sync.push", {
    clientId: "client-a",
    update: Buffer.from(update).toString("base64"),
    origin: { actor: "person:test", label: "Delete page" },
  });
  expect(pageExists(fx)(pageId)).toBe(false);
  expect(fx.session.viewports.size).toBe(0);
  binding.destroy();
});

it("Load disk reload that drops an unsaved page releases its remembered viewport", async () => {
  const fx = await hostFixture();
  // Autosave is stopped, so the page can never reach disk and the reload must remove it.
  fx.session.autosave.stop();
  const pageId = await secondPage(fx);
  await fx.call("files.resolve", { choice: "load_disk" });
  expect(pageExists(fx)(pageId)).toBe(false);
  expect(fx.session.viewports.size).toBe(0);
});
