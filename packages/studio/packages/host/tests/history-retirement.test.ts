import { expect, test, vi } from "vitest";
import { createOrigin } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

// Run unchanged production first: destroy and capture assertions provide RED.
test("closed client churn releases only retired person managers", async () => {
  const fixture = await hostFixture();
  const page = fixture.session.editor.graph.getPages()[0].id;
  const node = fixture.session.editor.graph.createNode("RECTANGLE", page, { x: 0 });
  fixture.session.binding.flush();
  const resident = fixture.session.history.forActor("person:test", { clientId: "client-a" });
  fixture.session.personHistory.boundary("client-a", () => {
    fixture.session.binding.transact(fixture.session.person("client-a"), () => {
      fixture.session.editor.graph.updateNode(node.id, { x: 10 });
    });
  });
  const residentDestroy = vi.spyOn(resident, "destroy");
  await fixture.call("run.begin", { runId: "run-a", actor: "agent:run-a" });
  fixture.session.binding.transact(createOrigin({ actor: "agent:run-a", runId: "run-a", label: "Run edit" }), () => {
    fixture.session.editor.graph.updateNode(node.id, { y: 20 });
  });
  await fixture.call("run.end", { runId: "run-a", outcome: "completed" });
  const completed = fixture.session.history.forActor("agent:run-a", { runId: "run-a" });
  const runDestroy = vi.spyOn(completed, "destroy");
  const closed: Array<ReturnType<typeof vi.spyOn>> = [];
  for (let index = 0; index < 100; index++) {
    const clientId = `client-${index + 100}`;
    await fixture.runtime.dispatch("project.open", {
      projectDir: fixture.projectDir, wiringDir: fixture.wiringDir,
      blobDir: fixture.blobDir, clientId, actor: "person:test",
    });
    const manager = fixture.session.history.forActor("person:test", { clientId });
    closed.push(vi.spyOn(manager, "destroy"));
    await fixture.call("project.edit", { clientId,
      edit: { kind: "title", title: `Canvas ${index}` } });
    await fixture.call("project.close", { clientId });
  }
  for (const destroyed of closed) expect(destroyed).toHaveBeenCalledTimes(1);
  expect(residentDestroy).not.toHaveBeenCalled();
  expect(runDestroy).not.toHaveBeenCalled();
  expect(resident.undoStack).toHaveLength(1);
  const result = await fixture.call("run.undo", { runId: "run-a" });
  expect(result).toMatchObject({ undone: 1 });
  expect(fixture.session.editor.graph.getNode(node.id)).toMatchObject({ x: 10, y: 0 });
  await fixture.call("undo.person", { clientId: "client-a" });
  expect(fixture.session.editor.graph.getNode(node.id)?.x).toBe(0);
});

test("late retired-origin completion cannot capture or rebuild person history", async () => {
  const fixture = await hostFixture();
  await fixture.call("generation.begin", { generationId: "late", actor: "person:test",
    clientId: "client-a", request: { prompt: "Local fixture" } });
  const manager = fixture.session.history.forActor("person:test", { clientId: "client-a" });
  await fixture.call("project.close", { clientId: "client-a" });
  const forActor = vi.spyOn(fixture.session.history, "forActor");
  const count = manager.undoStack.length;
  await fixture.call("generation.fail", { generationId: "late", code: "provider_failed",
    message: "Image generation failed." });
  expect(forActor).not.toHaveBeenCalled();
  expect(manager.undoStack).toHaveLength(count);
  expect(fixture.session.project.generations.get("late")?.get("state")).toBe("failed");
});

test("unscoped agent edits allocate no inaccessible undo manager", async () => {
  const fixture = await hostFixture();
  const page = fixture.session.editor.graph.getPages()[0].id;
  const node = fixture.session.editor.graph.createNode("RECTANGLE", page);
  fixture.session.binding.flush();
  const forActor = vi.spyOn(fixture.session.history, "forActor");
  await fixture.call("tool.call", { actor: "agent:mcp:session", tool: "rename_node",
    args: { id: node.id, name: "Changed through MCP" } });
  expect(forActor).not.toHaveBeenCalled();
  expect(fixture.session.editor.graph.getNode(node.id)?.name).toBe("Changed through MCP");
});

test("existing broad manager cannot capture a closed person's late origin", async () => {
  const fixture = await hostFixture();
  await fixture.call("generation.begin", { generationId: "late-broad", actor: "person:test",
    clientId: "client-a", request: { prompt: "Local fixture" } });
  const broad = fixture.session.history.forActor("person:test");
  await fixture.call("project.close", { clientId: "client-a" });
  await fixture.call("generation.fail", { generationId: "late-broad", code: "provider_failed",
    message: "Image generation failed." });
  expect(broad.undoStack).toHaveLength(0);
});


test("retirement preserves another actor's deleted subtree through completed run undo", async () => {
  const fixture = await hostFixture();
  const graph = fixture.session.editor.graph;
  const page = graph.getPages()[0].id;
  const parent = graph.createNode("FRAME", page);
  const retiredChild = graph.createNode("RECTANGLE", parent.id, { name: "Retired edit" });
  const otherChild = graph.createNode("RECTANGLE", parent.id, { name: "Other edit" });
  const retainedChild = graph.createNode("RECTANGLE", parent.id, { name: "Run retained" });
  fixture.session.binding.flush();
  await fixture.runtime.dispatch("project.open", {
    projectDir: fixture.projectDir, wiringDir: fixture.wiringDir,
    blobDir: fixture.blobDir, clientId: "client-b", actor: "person:other",
  });
  const retired = fixture.session.history.forActor("person:test", { clientId: "client-a" });
  const other = fixture.session.history.forActor("person:other", { clientId: "client-b" });
  fixture.session.personHistory.boundary("client-a", () => {
    fixture.session.binding.transact(fixture.session.person("client-a"), () => graph.deleteNode(retiredChild.id));
  });
  fixture.session.personHistory.boundary("client-b", () => {
    fixture.session.binding.transact(fixture.session.person("client-b"), () => graph.deleteNode(otherChild.id));
  });
  await fixture.call("run.begin", { runId: "delete-parent", actor: "agent:delete-parent" });
  fixture.session.binding.transact(createOrigin({ actor: "agent:delete-parent", runId: "delete-parent",
    label: "Delete parent" }), () => graph.deleteNode(parent.id));
  await fixture.call("run.end", { runId: "delete-parent", outcome: "completed" });
  const retainedStack = retired.undoStack.length;
  const released = vi.spyOn(retired, "destroy");
  await fixture.call("project.close", { clientId: "client-a" });
  expect(released).toHaveBeenCalledTimes(1);
  expect(retired.undoStack).toHaveLength(retainedStack);
  expect(await fixture.call("run.undo", { runId: "delete-parent" })).toMatchObject({ undone: 1 });
  expect(graph.getNode(parent.id)?.childIds).toEqual([retainedChild.id]);
  expect(graph.getNode(retiredChild.id)).toBeUndefined();
  expect(graph.getNode(otherChild.id)).toBeUndefined();
  expect(other.canUndo()).toBe(true);
  await fixture.call("undo.person", { clientId: "client-b" });
  expect(graph.getNode(otherChild.id)?.parentId).toBe(parent.id);
  expect(graph.getNode(retainedChild.id)?.parentId).toBe(parent.id);
  expect(graph.getNode(retiredChild.id)).toBeUndefined();
});
