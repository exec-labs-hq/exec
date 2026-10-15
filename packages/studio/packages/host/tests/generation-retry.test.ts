import { expect, it } from "vitest";
import { recoverInterrupted } from "../src/ops/generation-recovery";
import { hostFixture } from "./fixtures";

type Fixture = Awaited<ReturnType<typeof hostFixture>>;
const person = { actor: "person:test", clientId: "client-a" };
const begin = (fx: Fixture, generationId: string, request: Record<string, unknown>) =>
  fx.call("generation.begin", { generationId, ...person, request }) as Promise<{
    placeholders: string[];
  }>;
const retry = (fx: Fixture, generationId: string, retryOf: string, extra = person) =>
  fx.call("generation.begin", { generationId, retryOf, ...extra }) as Promise<{
    placeholders: string[];
  }>;
const fail = (fx: Fixture, id: string) =>
  fx.call("generation.fail", { generationId: id, code: "provider_unavailable", message: "Down" });
const record = (fx: Fixture, id: string) => fx.session.project.generations.get(id)!;
const marker = (fx: Fixture, nodeId: string) =>
  fx.session.editor.graph
    .getNode(nodeId)!
    .pluginData.filter((entry) => entry.pluginId === "studio")
    .map((entry) => entry.value);

it("P1: places the new group with its first row at the requested point", async () => {
  const fx = await hostFixture();
  const { placeholders } = await begin(fx, "gen_at", { prompt: "Mountain lake", count: 2, at: { x: 500, y: 300 } });
  const graph = fx.session.editor.graph;
  const group = graph.getNode(graph.getNode(placeholders[0])!.parentId!)!;
  expect(group.type).toBe("GROUP");
  expect(graph.getAbsolutePosition(placeholders[0])).toEqual({ x: 500, y: 300 });
  expect(graph.getAbsolutePosition(placeholders[1]).x).toBe(500 + 320 + 24);
  expect(record(fx, "gen_at").get("request")).toMatchObject({ at: { x: 500, y: 300 } });
});

it("P1: at is exclusive with target, near and group and must be finite", async () => {
  const fx = await hostFixture();
  const { placeholders } = await begin(fx, "gen_base", { prompt: "Base" });
  for (const other of [{ target: placeholders[0] }, { near: placeholders[0] }, { group: placeholders[0] }])
    await expect(begin(fx, "gen_x", { prompt: "X", at: { x: 1, y: 1 }, ...other })).rejects.toMatchObject({
      code: "invalid_arguments",
    });
  await expect(begin(fx, "gen_y", { prompt: "X", at: { x: "1", y: 1 } })).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  expect(fx.session.project.generations.has("gen_x")).toBe(false);
});

it("P1: a point on existing content moves only as far as the bounded free search needs", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_one", { prompt: "First", at: { x: 0, y: 0 } });
  const { placeholders } = await begin(fx, "gen_two", { prompt: "Second", at: { x: 10, y: 10 } });
  const second = fx.session.editor.graph.getAbsolutePosition(placeholders[0]);
  expect(second.x >= 344 || second.y >= 344 || second.x < 0 || second.y < 0).toBe(true);
});

it("P2: the validated request is recorded with defaults and returned for retry", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_req", { prompt: "Recorded", model: "m1" });
  expect(record(fx, "gen_req").get("request")).toEqual({ prompt: "Recorded", count: 1, model: "m1", refs: [], mode: "create" });
  await fail(fx, "gen_req");
  expect(await fx.call("generation.retry_source", { generationId: "gen_req" })).toEqual({
    request: { prompt: "Recorded", count: 1, model: "m1", refs: [], mode: "create" },
    total: 1,
  });
});

it("P3: retry re-arms the same placeholders under a new id and claims retryOf", async () => {
  const fx = await hostFixture();
  const first = await begin(fx, "gen_a", { prompt: "Retry me", count: 2 });
  await fail(fx, "gen_a");
  const nodesBefore = fx.session.editor.graph.getChildren(fx.session.editor.state.currentPageId).length;
  const second = await retry(fx, "gen_b", "gen_a");
  expect(second.placeholders).toEqual(first.placeholders);
  for (const id of first.placeholders) expect(marker(fx, id)).toEqual(["gen_b", "pending"]);
  expect(record(fx, "gen_b").get("retryOf")).toBe("gen_a");
  expect(record(fx, "gen_b").get("state")).toBe("pending");
  expect(record(fx, "gen_b").get("total")).toBe(2);
  expect(record(fx, "gen_b").get("request")).toEqual(record(fx, "gen_a").get("request"));
  expect(record(fx, "gen_a").get("state")).toBe("failed");
  expect(fx.session.editor.graph.getChildren(fx.session.editor.state.currentPageId).length).toBe(nodesBefore);
});

it("P3: a second begin naming the same record conflicts and changes nothing", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_a", { prompt: "Once" });
  await fail(fx, "gen_a");
  await retry(fx, "gen_b", "gen_a");
  await fail(fx, "gen_b");
  await expect(retry(fx, "gen_c", "gen_a")).rejects.toMatchObject({ code: "conflict" });
  expect(fx.session.project.generations.has("gen_c")).toBe(false);
});

it("P3: chains A to B to C are allowed and a nonterminal or unknown source is refused", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_a", { prompt: "Chain" });
  await expect(retry(fx, "gen_b", "gen_a")).rejects.toMatchObject({ code: "conflict" });
  await expect(retry(fx, "gen_b", "gen_none")).rejects.toMatchObject({ code: "not_found" });
  await fail(fx, "gen_a");
  await retry(fx, "gen_b", "gen_a");
  await fail(fx, "gen_b");
  const third = await retry(fx, "gen_c", "gen_b");
  expect(record(fx, "gen_c").get("retryOf")).toBe("gen_b");
  expect(marker(fx, third.placeholders[0])).toEqual(["gen_c", "pending"]);
});

it("P3: begin takes exactly one of request or retryOf", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_a", { prompt: "Either" });
  await fail(fx, "gen_a");
  await expect(
    fx.call("generation.begin", { generationId: "gen_b", retryOf: "gen_a", ...person, request: { prompt: "Either" } }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(fx.call("generation.begin", { generationId: "gen_b", ...person })).rejects.toMatchObject({
    code: "invalid_arguments",
  });
});

it("P3: a record without a recorded request is never retryable", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_old", { prompt: "Old" });
  await fail(fx, "gen_old");
  record(fx, "gen_old").delete("request");
  await expect(retry(fx, "gen_new", "gen_old")).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(fx.call("generation.retry_source", { generationId: "gen_old" })).rejects.toMatchObject({
    code: "invalid_arguments",
  });
});

it("P3: deleted placeholders and placeholders claimed elsewhere refuse the retry", async () => {
  const fx = await hostFixture();
  const { placeholders } = await begin(fx, "gen_a", { prompt: "Gone" });
  await fail(fx, "gen_a");
  fx.session.editor.graph.deleteNode(placeholders[0]);
  await expect(retry(fx, "gen_b", "gen_a")).rejects.toMatchObject({ code: "conflict" });
  expect(fx.session.project.generations.has("gen_b")).toBe(false);
});

it("P3: authority is the caller, an agent record is retried by the person and an unattached person is refused", async () => {
  const fx = await hostFixture();
  await fx.call("run.begin", { runId: "run_a", actor: "agent:run_a" });
  await fx.call("generation.begin", {
    generationId: "gen_a", actor: "agent:run_a", runId: "run_a", request: { prompt: "Agent" },
  });
  await fail(fx, "gen_a");
  await expect(retry(fx, "gen_b", "gen_a", { actor: "person:test", clientId: "client-zzz" })).rejects.toBeTruthy();
  expect(fx.session.project.generations.has("gen_b")).toBe(false);
  await retry(fx, "gen_b", "gen_a");
  expect(record(fx, "gen_b").get("clientId")).toBe("client-a");
  expect(record(fx, "gen_b").get("runId")).toBeUndefined();
  expect(record(fx, "gen_b").get("actor")).toBe("person:test");
});

it("P3: undoing the retry restores the failed placeholders and releases the claim", async () => {
  const fx = await hostFixture();
  const { placeholders } = await begin(fx, "gen_a", { prompt: "Undo" });
  await fail(fx, "gen_a");
  fx.session.history.forActor("person:test", { clientId: "client-a" }).stopCapturing();
  await retry(fx, "gen_b", "gen_a");
  await fx.call("undo.person", { clientId: "client-a" });
  expect(fx.session.project.generations.has("gen_b")).toBe(false);
  expect(marker(fx, placeholders[0])).toEqual(["gen_a", "failed"]);
  await retry(fx, "gen_c", "gen_a");
  expect(record(fx, "gen_c").get("retryOf")).toBe("gen_a");
});

it("P3: interrupted recovery fails a pending retry, keeps its request and never retries", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_a", { prompt: "Recover" });
  await fail(fx, "gen_a");
  await retry(fx, "gen_b", "gen_a");
  expect(recoverInterrupted(fx.session)).toBe(1);
  expect(record(fx, "gen_b").get("state")).toBe("failed");
  expect(record(fx, "gen_b").get("request")).toBeTruthy();
  expect(fx.session.project.generations.size).toBe(2);
  expect(await fx.call("generation.retry_source", { generationId: "gen_b" })).toMatchObject({ total: 1 });
  await expect(retry(fx, "gen_c", "gen_a")).rejects.toMatchObject({ code: "conflict" });
});
