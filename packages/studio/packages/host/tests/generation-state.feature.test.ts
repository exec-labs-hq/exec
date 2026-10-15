// UNRUN DRAFT. Destination: packages/studio/packages/host/tests/generation-state.feature.test.ts
// Ports 3, 4 and 5. Needs the new ops generation.progress / generation.status and fail costUsd, and
// recoverInterrupted in loadSession. Before the port these fail by unknown operation (NOT behavioral RED);
// the characterization case at the end passes now and must keep passing.
import { expect, it } from "vitest";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { HostRuntime, type HostEvent } from "../src";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
async function png(fx: Fx, source = "generated", seed = 1) {
  const bytes = new Uint8Array([seed, 2, 3, 4]);
  const hash = computeImageHash(bytes);
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, "media", hash.slice(0, 2), `${hash}.png`), bytes);
  await fx.call("media.register", { hash, ext: "png", mime: "image/png", bytes: 4, width: 64, height: 64, source });
  return hash;
}
const begin = (fx: Fx, id: string, count = 2) =>
  fx.call("generation.begin", {
    generationId: id, actor: "person:test", clientId: "client-a", request: { prompt: "state", count },
  }) as Promise<{ placeholders: string[] }>;
const status = (fx: Fx, id: string) => fx.call("generation.status", { generationId: id }) as Promise<Record<string, unknown>>;
const record = (fx: Fx, id: string) => fx.session.project.generations.get(id)!;

it("progress starts running, is monotonic, bounded, safe-integer, and refused once terminal", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_p");
  expect(await status(fx, "gen_p")).toMatchObject({ state: "pending", done: 0, total: 2 });
  await fx.call("generation.progress", { generationId: "gen_p", done: 0 });
  expect(await status(fx, "gen_p")).toMatchObject({ state: "running", done: 0 });
  await fx.call("generation.progress", { generationId: "gen_p", done: 1 });
  await expect(fx.call("generation.progress", { generationId: "gen_p", done: 0 })).rejects.toMatchObject({ code: "conflict" });
  await expect(fx.call("generation.progress", { generationId: "gen_p", done: 3 })).rejects.toMatchObject({ code: "invalid_arguments" });
  for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2, Number.NaN, "1"])
    await expect(fx.call("generation.progress", { generationId: "gen_p", done: bad })).rejects.toMatchObject({ code: "invalid_arguments" });
  const changed = fx.events.filter((e) => e.name === "generation.changed").at(-1)!;
  expect(changed.data).toMatchObject({ generationId: "gen_p", state: "running", done: 1, total: 2 });
  await fx.call("generation.fail", { generationId: "gen_p", code: "x", message: "m" });
  await expect(fx.call("generation.progress", { generationId: "gen_p", done: 2 })).rejects.toMatchObject({ code: "conflict" });
});

it("progress writes do not enter person undo history or run history", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_h");
  fx.session.history.forActor("person:test", { clientId: "client-a" }).stopCapturing();
  const before = fx.session.personHistory.state("client-a");
  await fx.call("generation.progress", { generationId: "gen_h", done: 1 });
  expect(fx.session.personHistory.state("client-a")).toMatchObject({ canUndo: before.canUndo, undoLabel: before.undoLabel });
});

it("status is immediate, reports node ids only when done and error only when failed", async () => {
  const fx = await hostFixture();
  const hash = await png(fx);
  const { placeholders } = await begin(fx, "gen_s", 1);
  const pending = await status(fx, "gen_s");
  expect(pending).not.toHaveProperty("nodeIds");
  expect(pending).not.toHaveProperty("error");
  await fx.call("generation.complete", { generationId: "gen_s", outputs: [{ hash, ext: "png", width: 64, height: 64 }] });
  expect(await status(fx, "gen_s")).toMatchObject({ state: "done", done: 1, total: 1, nodeIds: placeholders });
  await begin(fx, "gen_f", 1);
  await fx.call("generation.fail", { generationId: "gen_f", code: "provider_unavailable", message: "Try again." });
  expect(await status(fx, "gen_f")).toMatchObject({ state: "failed", error: { code: "provider_unavailable" } });
  await expect(fx.call("generation.status", { generationId: "gen_missing" })).rejects.toMatchObject({ code: "not_found" });
});

it("the host has no waiting operation: waiting belongs to native outside the serialized queue", async () => {
  const fx = await hostFixture();
  await expect(fx.call("generation.wait", { generationId: "x", waitS: 25 })).rejects.toMatchObject({ code: "invalid_arguments" });
});

it("fail retains a known cost, omits an unknown one, and never overwrites", async () => {
  const fx = await hostFixture();
  await begin(fx, "gen_c1", 1);
  await fx.call("generation.fail", { generationId: "gen_c1", code: "file_write_failed", message: "m", costUsd: "0.27" });
  expect(record(fx, "gen_c1").get("costUsd")).toBe("0.27");
  await begin(fx, "gen_c2", 1);
  await fx.call("generation.fail", { generationId: "gen_c2", code: "outcome_unknown", message: "m" });
  expect(record(fx, "gen_c2").has("costUsd")).toBe(false);
  await fx.call("generation.fail", { generationId: "gen_c1", code: "again", message: "m", costUsd: "9.99" });
  expect(record(fx, "gen_c1").get("costUsd")).toBe("0.27");
  await begin(fx, "gen_c3", 1);
  for (const bad of ["", "-1", "1e3", "$0.1", 0.27])
    await expect(
      fx.call("generation.fail", { generationId: "gen_c3", code: "x", message: "m", costUsd: bad }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(record(fx, "gen_c3").get("state")).toBe("pending");
});

async function reopen(fx: Fx) {
  await fx.session.save();
  await fx.runtime.shutdown();
  const events: HostEvent[] = [];
  const runtime = new HostRuntime({ emit: (event) => events.push(event) });
  await runtime.dispatch("project.open", {
    projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "client-a", actor: "person:test",
  });
  return { runtime, session: runtime.projects.get(fx.projectId) };
}

it("a fresh session interrupts pending/running records, retains evidence and never repurchases", async () => {
  const fx = await hostFixture();
  const hash = await png(fx);
  const a = await begin(fx, "gen_r_pending");
  const b = await begin(fx, "gen_r_running");
  await fx.call("generation.progress", { generationId: "gen_r_running", done: 1 });
  await begin(fx, "gen_r_done", 1);
  await fx.call("generation.complete", { generationId: "gen_r_done", outputs: [{ hash, ext: "png", width: 64, height: 64 }], costUsd: "0.10" });
  const doneBefore = JSON.stringify(record(fx, "gen_r_done").toJSON());
  const next = await reopen(fx);
  try {
    for (const [id, nodes] of [["gen_r_pending", a.placeholders], ["gen_r_running", b.placeholders]] as const) {
      const rec = next.session.project.generations.get(id)!;
      expect(rec.get("state")).toBe("failed");
      expect(rec.get("error")).toMatchObject({ code: "interrupted" });
      for (const nodeId of nodes) {
        const n = next.session.editor.graph.getNode(nodeId)!;
        expect(n).toBeDefined();
        expect(n.pluginData.find((p) => p.key === "generationState")?.value).toBe("failed");
      }
    }
    expect(next.session.project.generations.get("gen_r_running")!.get("done")).toBe(1);
    expect(JSON.stringify(next.session.project.generations.get("gen_r_done")!.toJSON())).toBe(doneBefore);
    expect(next.session.personHistory.state("client-a").canUndo).toBe(false);
    // The stale worker of the previous host cannot complete through the replacement.
    await expect(
      next.runtime.dispatch("generation.complete", {
        projectId: fx.projectId, generationId: "gen_r_running", outputs: [{ hash, ext: "png", width: 64, height: 64 }, { hash, ext: "png", width: 64, height: 64 }],
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  } finally {
    await next.runtime.shutdown();
  }
});

it("a second client opening the same LIVE session leaves active work alone", async () => {
  const fx = await hostFixture();
  const hash = await png(fx);
  await begin(fx, "gen_live", 1);
  await fx.call("generation.progress", { generationId: "gen_live", done: 0 });
  await fx.runtime.dispatch("project.open", {
    projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "client-b", actor: "person:test",
  });
  expect(await status(fx, "gen_live")).toMatchObject({ state: "running" });
  await fx.call("generation.complete", { generationId: "gen_live", outputs: [{ hash, ext: "png", width: 64, height: 64 }] });
  expect(await status(fx, "gen_live")).toMatchObject({ state: "done" });
});

it("characterization: the first registered media record keeps its source when identical bytes register again", async () => {
  const fx = await hostFixture();
  const hash = await png(fx, "imported");
  await png(fx, "generated");
  expect(fx.session.project.media.get(hash)!.get("source")).toBe("imported");
});
