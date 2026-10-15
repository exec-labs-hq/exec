import { expect, it } from "vitest";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

it("retains the authenticated generation client through asynchronous completion", async () => {
  const fixture = await hostFixture();
  await fixture.runtime.dispatch("project.open", {
    projectDir: fixture.projectDir,
    wiringDir: fixture.wiringDir,
    blobDir: fixture.blobDir,
    clientId: "client-b",
    actor: "person:test",
  });
  await expect(
    fixture.call("generation.begin", {
      generationId: "gen_missing_client",
      actor: "person:test",
      request: { prompt: "Missing identity" },
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const hash = computeImageHash(bytes);
  await mkdir(join(fixture.projectDir, "media", hash.slice(0, 2)), {
    recursive: true,
  });
  await writeFile(
    join(fixture.projectDir, "media", hash.slice(0, 2), `${hash}.png`),
    bytes,
  );
  await fixture.call("media.register", {
    hash,
    ext: "png",
    mime: "image/png",
    bytes: bytes.length,
    width: 100,
    height: 100,
    source: "generated",
  });
  const result = (await fixture.call("generation.begin", {
    generationId: "gen_person",
    actor: "person:test",
    clientId: "client-a",
    request: { prompt: "Local fixture" },
  })) as { placeholders: string[] };
  expect(
    fixture.session.project.generations.get("gen_person")?.get("clientId"),
  ).toBe("client-a");
  fixture.session.history
    .forActor("person:test", { clientId: "client-a" })
    .stopCapturing();
  await fixture.call("generation.complete", {
    generationId: "gen_person",
    outputs: [{ hash, ext: "png", width: 100, height: 100 }],
  });
  expect(fixture.session.personHistory.state("client-a").canUndo).toBe(true);
  expect(fixture.session.personHistory.state("client-b").canUndo).toBe(false);
  await fixture.call("undo.person", { clientId: "client-b" });
  expect(
    fixture.session.editor.graph.getNode(result.placeholders[0])?.fills[0]
      ?.imageHash,
  ).toBe(hash);
  await fixture.call("undo.person", { clientId: "client-a" });
  expect(
    fixture.session.editor.graph.getNode(result.placeholders[0])?.fills,
  ).toEqual([]);
});

it("fences late completion after run undo and retains immutable registered media", async () => {
  const fixture = await hostFixture();
  await fixture.call("run.begin", { runId: "run_a", actor: "agent:run_a" });
  const result = (await fixture.call("generation.begin", {
    generationId: "gen_run",
    actor: "agent:run_a",
    runId: "run_a",
    request: { prompt: "Pending" },
  })) as { placeholders: string[] };
  await fixture.call("run.undo", { runId: "run_a" });
  expect(fixture.session.project.generations.get("gen_run")?.get("state")).toBe(
    "cancelled",
  );
  expect(
    fixture.session.editor.graph.getNode(result.placeholders[0]),
  ).toBeUndefined();
  await expect(
    fixture.call("generation.complete", {
      generationId: "gen_run",
      outputs: [{ hash: "a".repeat(40), ext: "png", width: 100, height: 100 }],
    }),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("retains a paid partial result, marks only missing images failed and refuses a whole-batch retry", async () => {
  const fixture = await hostFixture();
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const hash = computeImageHash(bytes);
  await mkdir(join(fixture.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fixture.projectDir, "media", hash.slice(0, 2), `${hash}.png`), bytes);
  await fixture.call("media.register", { hash, ext: "png", mime: "image/png", bytes: 4, width: 100, height: 100, source: "generated" });
  const { placeholders } = await fixture.call("generation.begin", {
    generationId: "gen_partial", actor: "person:test", clientId: "client-a",
    request: { prompt: "Partial batch", count: 2 },
  }) as { placeholders: string[] };
  const outputs = [{ hash, ext: "png", width: 100, height: 100 }];
  await expect(fixture.call("generation.complete", { generationId: "gen_partial", outputs })).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(fixture.call("generation.complete", { generationId: "gen_partial", outputs: [...outputs, ...outputs], partial: true })).rejects.toMatchObject({ code: "invalid_arguments" });
  await fixture.call("generation.complete", { generationId: "gen_partial", outputs, partial: true, costUsd: "0.13" });
  expect(fixture.session.editor.graph.getNode(placeholders[0])?.fills[0]?.imageHash).toBe(hash);
  expect(fixture.session.editor.graph.getNode(placeholders[1])?.fills).toEqual([]);
  expect(await fixture.call("generation.status", { generationId: "gen_partial" })).toMatchObject({
    state: "failed", partial: true, done: 1, total: 2, nodeIds: [placeholders[0]],
    error: { code: "partial_result", message: "1 of 2 images were generated." },
  });
  expect(fixture.session.project.generations.get("gen_partial")?.get("costUsd")).toBe("0.13");
  await expect(fixture.call("generation.retry_source", { generationId: "gen_partial" })).rejects.toMatchObject({ code: "conflict" });
});
