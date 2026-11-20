import { readFile, writeFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { createOrigin, projectDocFrom } from "@exec-studio/sync";
import { readProject } from "@exec-studio/project";
import { saveCache } from "../src/cache";
import { hostFixture } from "./fixtures";

const actor = "agent:mcp:test";
function drawing(call: Awaited<ReturnType<typeof hostFixture>>["call"], pageId?: string) {
  return (tool: string, { actor: caller = actor, ...args }: Record<string, unknown> = {}) =>
    call("tool.call", { tool, args, actor: caller, ...(pageId ? { pageId } : {}), expect: tool === "read_drawing" ? "read" : "write" });
}
type Result = {
  revision: string;
  page: string;
  elements: Array<{ id: string; kind: string; parent: string | null; start_binding?: string | null;
    points?: { x: number; y: number }[] }>;
  nextCursor?: string;
};
type EditResult = { revision: string; created: { id: string; ref?: string }[] };

it("renders freehand and bound arrows, checkpoints privately, and rotates the revision on reopen", async () => {
  const fixture = await hostFixture();
  const { call, runtime, projectDir, wiringDir, blobDir, projectId } = fixture;
  const draw = drawing(call);
  const initial = await draw("read_drawing") as Result;
  const edit = await draw("edit_drawing", { actor, base_revision: initial.revision, operations: [
    { op: "create", kind: "rectangle", id: "start", x: 10, y: 10, width: 40, height: 40 },
    { op: "create", kind: "ellipse", id: "end", x: 200, y: 10, width: 40, height: 40 },
    { op: "create", kind: "arrow", start_binding: "@start", end_binding: "@end",
      points: [{ x: 30, y: 30 }, { x: 220, y: 30 }] },
    { op: "create", kind: "freehand", points: [{ x: 20, y: 90 }, { x: 170, y: 70 }, { x: 190, y: 100 }] },
  ] }) as EditResult;
  const after = await draw("read_drawing", { limit: 3 }) as Result;
  expect(after.elements.map((element) => element.kind)).toEqual(["rectangle", "ellipse", "arrow"]);
  expect(after.elements[2].points).toEqual([{ x: 50, y: 30 }, { x: 200, y: 30 }]);
  expect((await draw("read_drawing", { limit: 3, cursor: after.nextCursor }) as Result).elements[0])
    .toMatchObject({ kind: "freehand", points: [{ x: 20, y: 90 }, { x: 170, y: 70 }, { x: 190, y: 100 }] });

  const original = projectDocFrom(new Y.Doc());
  Y.applyUpdate(original.doc, Y.encodeStateAsUpdate(fixture.session.project.doc));
  original.nodes.get(edit.created[0].id)!.set("y", 120);
  const update = Buffer.from(Y.encodeStateAsUpdate(original.doc, Y.encodeStateVector(fixture.session.project.doc)))
    .toString("base64");
  original.doc.destroy();
  await call("sync.push", { clientId: "client-a", update, origin: { actor: "person:test", label: "Move shape" } });
  const move = await draw("read_drawing", { ids: [edit.created[2].id] }) as Result;
  expect(move.elements[0].points?.[0].y).toBeGreaterThan(120);
  await expect(draw("read_drawing", { limit: 3, cursor: after.nextCursor })).rejects.toMatchObject({ code: "stale_revision" });
  await call("undo.person", { clientId: "client-a" });
  expect((await draw("read_drawing") as Result).elements[2].points).toEqual(after.elements[2].points);
  const checkpoint = await draw("checkpoint") as Result;
  const screenshot = await call("screenshot", {
    region: { x: 0, y: 0, width: 240, height: 120 }, maxSide: 120,
  }) as { png: string; width: number; height: number; revision: string };
  expect(screenshot).toMatchObject({ width: 120, height: 60, revision: checkpoint.revision });
  const png = Buffer.from(screenshot.png, "base64");
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([120, 60]);
  expect(JSON.parse(await readFile(join(projectDir, "canvas.json"), "utf8"))).toMatchObject({ schema: 1 });
  await call("project.close", { clientId: "client-a" });
  await call("project.unload");
  const reopened = await runtime.dispatch("project.open", {
    projectDir, wiringDir, blobDir, clientId: "hidden", actor: "person:hidden",
    nativeTarget: { id: projectId, metadataOnly: true },
  });
  expect(reopened).toMatchObject({ projectId, update: "AAA=" });
  const fresh = await draw("read_drawing") as Result;
  expect(fresh.revision).not.toBe(checkpoint.revision);
  expect(fresh.elements).toHaveLength(4);
  await expect(draw("drawing_history", { actor, base_revision: checkpoint.revision, direction: "undo" }))
    .rejects.toMatchObject({ code: "stale_revision" });
  await expect(draw("drawing_history", { actor, base_revision: fresh.revision, direction: "undo" }))
    .rejects.toMatchObject({ code: "not_found" });
});

it("admits an atomic edit only at the current revision and isolates actor undo", async () => {
  const { call } = await hostFixture();
  const draw = drawing(call);
  const { revision } = await draw("read_drawing") as Result;
  await expect(draw("edit_drawing", { actor, base_revision: revision, operations: [
    { op: "create", kind: "rectangle" }, { op: "delete", ids: ["999:999"] },
  ] })).rejects.toMatchObject({ code: "not_found" });
  expect(await draw("read_drawing")).toMatchObject({ revision, elements: [] });
  const first = await draw("edit_drawing", { actor, base_revision: revision, operations: [
    { op: "create", kind: "rectangle" },
  ] }) as EditResult;
  await expect(draw("edit_drawing", { actor, base_revision: revision, operations: [{ op: "title", title: "Stale" }] }))
    .rejects.toMatchObject({ code: "stale_revision" });
  const second = await draw("edit_drawing", { actor: "agent:another", base_revision: first.revision, operations: [
    { op: "create", kind: "text", text: "Another edit" },
  ] }) as EditResult;
  await draw("drawing_history", { actor, base_revision: second.revision, direction: "undo" });
  const undone = await draw("read_drawing") as Result;
  expect(undone.elements.map((element) => element.kind)).toEqual(["text"]);
  await draw("drawing_history", { actor, base_revision: undone.revision, direction: "redo" });
  expect((await draw("read_drawing") as Result).elements.map((element) => element.kind)).toEqual(["rectangle", "text"]);
});

it("loads exact legacy recovery and only upgrades its sketch manifest at a writable checkpoint", async () => {
  const ordinary = await hostFixture();
  const { call, projectDir, wiringDir, blobDir, runtime, projectId } = ordinary;
  await call("project.close", { clientId: "client-a" });
  await call("project.unload");
  const manifestPath = join(projectDir, "canvas.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, schema: 2, presentation: "sketch" }));
  const oldTime = new Date("2020-01-01");
  await utimes(manifestPath, oldTime, oldTime);
  for (const page of manifest.pages) await utimes(join(projectDir, page.file), oldTime, oldTime);
  const disk = await readProject(projectDir);
  expect(disk.legacyManifest).toBe(true);
  expect(disk.project.meta.get("schema")).toBe(1);
  disk.project.meta.set("schema", 2);
  disk.project.meta.set("presentation", "sketch");
  disk.project.meta.set("title", "Unsaved title from legacy draft");
  await saveCache(wiringDir, disk.project, disk.fileHashes);
  disk.project.doc.destroy();
  const open = (readOnly: boolean, clientId: string, id = projectId) => runtime.dispatch("project.open", {
    projectDir, wiringDir, blobDir, clientId, actor: "person:test", readOnly,
    nativeTarget: { id, metadataOnly: true },
  });
  await expect(open(false, "wrong", "cp_wrong")).rejects.toMatchObject({ code: "not_found" });
  expect(await open(true, "read")).toMatchObject({ title: "Canvas" });
  await call("project.close", { clientId: "read" });
  // A read-only lease does not rewrite disk or retire trusted recovery.
  await call("project.unload", { discard: true, projectDir });
  expect(JSON.parse(await readFile(manifestPath, "utf8")).schema).toBe(2);
  expect(await open(false, "write")).toMatchObject({ title: "Unsaved title from legacy draft" });
  await drawing(call)("checkpoint");
  const migrated = JSON.parse(await readFile(manifestPath, "utf8"));
  expect(migrated).toMatchObject({ schema: 1, id: projectId, title: "Unsaved title from legacy draft" });
  expect(migrated).not.toHaveProperty("presentation");
});

it("admits drawing on a nonactive page alongside ordinary Canvas tools", async () => {
  const { call, runtime } = await hostFixture();
  const first = await drawing(call)("read_drawing") as Result;
  const { id: page } = await call("project.edit", { clientId: "client-a", edit: { kind: "page_create", name: "Other" } }) as { id: string };
  const draw = drawing(call, page);
  const { revision } = await draw("read_drawing") as Result;
  await draw("edit_drawing", { base_revision: revision, operations: [
    { op: "create", kind: "freehand", points: [{ x: 10, y: 10 }, { x: 30, y: 30 }] },
    { op: "background", color: "#e9edf0" },
  ] });
  expect(await drawing(call)("read_drawing")).toMatchObject({ page: first.page, elements: [] });
  expect(await draw("read_drawing")).toMatchObject({ page, elements: [{ kind: "freehand" }], background: "#E9EDF0" });
  expect(await call("screenshot", { pageId: page, maxSide: 120, region: { x: 0, y: 0, width: 120, height: 80 } }))
    .toMatchObject({ width: 120, height: 80 });
  await expect(call("tool.batch", { actor, calls: [{ tool: "checkpoint", args: {} }] })).rejects.toMatchObject({ code: "invalid_arguments" });
  const discover = (write: boolean, history: boolean) => runtime.dispatch("tool.discover", {
    tool: "tool_catalog", args: { category: "Drawing" }, allowDrawing: true, allowDrawingWrites: write, allowDrawingHistory: history,
  });
  expect((await discover(false, false) as { tools: { name: string }[] }).tools.map(tool => tool.name)).toEqual(["read_drawing"]);
  expect((await discover(true, true) as { tools: { name: string }[] }).tools.map(tool => tool.name))
    .toEqual(["read_drawing", "edit_drawing", "drawing_history", "checkpoint"]);
  await runtime.dispatch("drawing.retire", { actor });
  const after = await draw("read_drawing") as Result;
  await expect(draw("drawing_history", { base_revision: after.revision, direction: "undo" })).rejects.toMatchObject({ code: "not_found" });
});

it("duplicates a diagram with bindings to the duplicate and uses parent coordinates for paths", async () => {
  const { call } = await hostFixture();
  const draw = drawing(call);
  const initial = await draw("read_drawing") as Result;
  const { revision } = await draw("edit_drawing", { actor, base_revision: initial.revision, operations: [
    { op: "create", kind: "rectangle", id: "box", x: 120, y: 140, width: 100, height: 60 },
    { op: "create", kind: "arrow", id: "arrow", start_binding: "@box",
      points: [{ x: 220, y: 170 }, { x: 360, y: 200 }] },
    { op: "group", id: "diagram", ids: ["@box", "@arrow"] },
    { op: "duplicate", ids: ["@diagram"] },
  ] }) as EditResult;
  const board = await draw("read_drawing") as Result;
  const [origin, clone] = board.elements.filter((item) => item.kind === "group");
  const within = (group: string, kind: string) => board.elements.find((item) => item.parent === group && item.kind === kind)!;
  expect(within(origin.id, "arrow").start_binding).toBe(within(origin.id, "rectangle").id);
  const arrow = within(clone.id, "arrow");
  expect(arrow.start_binding).toBe(within(clone.id, "rectangle").id);
  const revised = await draw("edit_drawing", { actor, base_revision: revision, operations: [
    { op: "update", id: arrow.id, start_binding: null, points: arrow.points },
  ] });
  const returned = await draw("read_drawing", { ids: [arrow.id] }) as Result;
  expect(returned.revision).toBe((revised as EditResult).revision);
  expect(returned.elements[0].points).toEqual(arrow.points);
});

it("keeps a dedicated run on its own page and preserves its existing whole-run undo", async () => {
  const { call } = await hostFixture();
  const first = await drawing(call)("read_drawing") as Result;
  const { id: pageId } = await call("project.edit", {
    clientId: "client-a", edit: { kind: "page_create", name: "Run page" },
  }) as { id: string };
  const run = { runId: "drawing-run", actor: "agent:drawing-run", pageId };
  await call("run.begin", run);
  const scoped = await call("tool.call", {
    tool: "read_drawing", args: {}, actor: run.actor, runId: run.runId, expect: "read",
  }) as Result;
  expect(scoped.page).toBe(pageId);
  await expect(call("screenshot", { ...run, pageId: first.page, maxSide: 120 }))
    .rejects.toMatchObject({ code: "read_only" });
  const edited = await call("tool.call", {
    ...run, tool: "edit_drawing", expect: "write",
    args: { base_revision: scoped.revision, operations: [{ op: "create", kind: "diamond" }] },
  }) as EditResult;
  expect(await drawing(call, pageId)("read_drawing")).toMatchObject({ elements: [{ kind: "diamond" }] });
  await expect(call("tool.call", {
    ...run, tool: "drawing_history", expect: "write",
    args: { base_revision: edited.revision, direction: "undo" },
  })).rejects.toMatchObject({ code: "invalid_arguments" });
  await call("run.end", { runId: run.runId, outcome: "completed" });
  expect(await call("run.undo", { runId: run.runId })).toMatchObject({ undone: 1 });
  expect(await drawing(call, pageId)("read_drawing")).toMatchObject({ elements: [] });
});

it("protects an authored background when closing an ostensibly empty draft", async () => {
  const { call, projectDir } = await hostFixture();
  const draw = drawing(call);
  const fresh = await draw("read_drawing") as Result;
  await draw("edit_drawing", { base_revision: fresh.revision, operations: [
    { op: "background", color: "#E9EDF0" },
  ] });
  await call("project.close", { clientId: "client-a" });
  await expect(call("project.unload", { discard: true, projectDir, requireEmpty: true }))
    .rejects.toMatchObject({ code: "conflict" });
  expect(await draw("read_drawing")).toMatchObject({ background: "#E9EDF0", elements: [] });
});

it("round-trips native drawing styles and protects document title redo from another run", async () => {
  const { call } = await hostFixture();
  const draw = drawing(call);
  const { revision, page } = await draw("read_drawing") as Result;
  const edit = await draw("edit_drawing", { base_revision: revision, operations: [
    { op: "title", title: "Styled diagram" },
    { op: "create", kind: "rectangle", id: "box", x: 20, y: 20, style: {
      fill: "#8899AA", fill_pattern: "crosshatch", stroke_width: 4, stroke_pattern: "dot",
    } },
    { op: "create", kind: "arrow", end_binding: "@box", points: [{ x: 250, y: 20 }, { x: 220, y: 70 }],
      style: { arrow_cap: "ARROW_EQUILATERAL", stroke_pattern: "dash" } },
    { op: "create", kind: "link", url: "https://example.com/about" },
  ] }) as EditResult;
  expect(await draw("read_drawing", { ids: edit.created.map(({ id }) => id) })).toMatchObject({ elements: [
    { kind: "rectangle", style: { fill_pattern: "crosshatch", stroke_width: 4, stroke_pattern: "dot" } },
    { kind: "arrow", style: { arrow_cap: "ARROW_EQUILATERAL", stroke_pattern: "dash" } },
    { kind: "link", url: "https://example.com/about" },
  ] });
  await draw("drawing_history", { base_revision: edit.revision, direction: "undo" });
  const { id: reservedPage } = await call("project.edit", {
    clientId: "client-a", edit: { kind: "page_create", name: "Reserved" },
  }) as { id: string };
  await call("run.begin", { runId: "other-run", actor: "agent:other-run", pageId: reservedPage });
  const after = await drawing(call, page)("read_drawing") as Result;
  await expect(drawing(call, page)("drawing_history", { base_revision: after.revision, direction: "redo" }))
    .rejects.toMatchObject({ code: "busy" });
  expect(await drawing(call, page)("read_drawing")).toMatchObject({ title: "Canvas", elements: [] });
});

it("rejects malformed connector metadata without mutating the document", async () => {
  const { call, session } = await hostFixture();
  const draw = drawing(call);
  const current = await draw("read_drawing") as Result;
  const next = await draw("edit_drawing", { base_revision: current.revision, operations: [
    { op: "create", kind: "rectangle" },
  ] }) as EditResult;
  const candidate = projectDocFrom(new Y.Doc());
  try {
    Y.applyUpdate(candidate.doc, Y.encodeStateAsUpdate(session.project.doc));
    candidate.nodes.get(next.created[0].id)!.set("pluginData", [
      { pluginId: "open-pencil", key: "execSketchBindings", value: JSON.stringify({ start: null, end: null }) },
    ]);
    const bytes = Y.encodeStateAsUpdate(candidate.doc, Y.encodeStateVector(session.project.doc));
    await expect(call("sync.push", {
      clientId: "client-a", update: Buffer.from(bytes).toString("base64"), origin: { actor: "person:test", label: "Edit" },
    })).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(await draw("read_drawing")).toMatchObject({ revision: next.revision, elements: [{ kind: "rectangle" }] });
  } finally {
    candidate.doc.destroy();
  }
});

it("does not replay an old page edit onto a moved layer", async () => {
  const { call, session } = await hostFixture();
  const draw = drawing(call);
  const { revision } = await draw("read_drawing") as Result;
  const { id: nextPage } = await call("project.edit", { clientId: "client-a",
    edit: { kind: "page_create", name: "Destination" } }) as { id: string };
  const fresh = await draw("read_drawing") as Result;
  expect(fresh.revision).not.toBe(revision);
  const edit = await draw("edit_drawing", { base_revision: fresh.revision, operations: [{ op: "create", kind: "rectangle" }] }) as EditResult;
  const id = edit.created[0].id;
  session.binding.transact(createOrigin({ actor: "person:test", clientId: "client-a", label: "Move layer" }),
    () => session.editor.graph.reparentNode(id, nextPage));
  const moved = await draw("read_drawing") as Result;
  await expect(draw("drawing_history", { base_revision: moved.revision, direction: "undo" }))
    .rejects.toMatchObject({ code: "not_found" });
  expect(await drawing(call, nextPage)("read_drawing")).toMatchObject({ elements: [{ id }] });
});
