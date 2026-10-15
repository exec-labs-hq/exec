import { createOrigin } from "@exec-studio/sync";
import * as Y from "yjs";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const settings = (fx: Fx) => fx.call("generation.settings") as Promise<Record<string, unknown>>;

// New interface (contracts 13.2): these tests have no earlier behavior to be RED against.
function write(fx: Fx, models: unknown, params: unknown) {
  fx.session.binding.transact(createOrigin({ actor: "system:test", label: "seed settings" }), () => {
    if (models !== undefined) fx.session.project.settings.set("models", models);
    if (params !== undefined) fx.session.project.settings.set("params", params);
  });
}
// The default project already saves a default image model and params, so the absent state must be
// created: delete both keys through the real binding, as a system actor, before reading.
function clear(fx: Fx) {
  fx.session.binding.transact(createOrigin({ actor: "system:test", label: "clear settings" }), () => {
    fx.session.project.settings.delete("models");
    fx.session.project.settings.delete("params");
  });
}
const stacks = (fx: Fx) => {
  // UndoHistory (sync/src/undo-history.ts) keeps these as `private readonly actors/runs:
  // Map<string, Y.UndoManager>`; they are real fields, read here only to count stack items.
  const history = fx.session.history as unknown as {
    actors: Map<string, Y.UndoManager>;
    runs: Map<string, Y.UndoManager>;
  };
  return [...history.actors, ...history.runs].map(([key, manager]) => [key, manager.undoStack.length, manager.redoStack.length]);
};
const snapshot = (fx: Fx) => ({
  vector: Buffer.from(Y.encodeStateVector(fx.session.project.doc)).toString("base64"),
  update: Buffer.from(Y.encodeStateAsUpdate(fx.session.project.doc)).toString("base64"),
  person: fx.session.personHistory.state("client-a"),
  stacks: stacks(fx),
});

it("omits everything for a project with no saved choice", async () => {
  const fx = await hostFixture();
  clear(fx);
  expect(fx.session.project.settings.get("models")).toBeUndefined();
  expect(fx.session.project.settings.get("params")).toBeUndefined();
  expect(await settings(fx)).toEqual({});
});

it("omits only the missing half when just one of model or params is absent", async () => {
  const fx = await hostFixture();
  clear(fx);
  write(fx, { image: "openrouter:a/saved" }, undefined);
  expect(await settings(fx)).toEqual({ model: "openrouter:a/saved" });
  clear(fx);
  write(fx, undefined, { image: { quality: "high" } });
  expect(await settings(fx)).toEqual({ params: { quality: "high" } });
});

it("returns the saved model and parameters written by image_settings", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "image_settings", model: "openrouter:a/saved", params: { resolution: "1K", aspect_ratio: "16:9", quality: "high", seed: 7 } },
  });
  expect(await settings(fx)).toEqual({
    model: "openrouter:a/saved",
    params: { resolution: "1K", aspect_ratio: "16:9", quality: "high", seed: 7 },
  });
});

it("omits an empty params object and absent individual values", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "image_settings", model: "openrouter:a/saved", params: {} },
  });
  expect(await settings(fx)).toEqual({ model: "openrouter:a/saved" });
});

it("omits wrong-typed or oversized parameters and refuses a wrong-typed model", async () => {
  const fx = await hostFixture();
  write(fx, { image: "openrouter:a/saved" }, { image: { resolution: 2, aspect_ratio: "", quality: "q".repeat(257), seed: "7", extra: "x" } });
  expect(await settings(fx)).toEqual({ model: "openrouter:a/saved" });
  write(fx, { image: "openrouter:a/saved" }, { image: { seed: 1.5 } });
  expect(await settings(fx)).toEqual({ model: "openrouter:a/saved" });
  write(fx, { image: "openrouter:a/saved" }, { image: { seed: Number.MAX_SAFE_INTEGER + 2 } });
  expect(await settings(fx)).toEqual({ model: "openrouter:a/saved" });
  for (const model of [7, "", "m".repeat(257), null]) {
    write(fx, { image: model }, undefined);
    await expect(settings(fx)).rejects.toMatchObject({ code: "invalid_arguments" });
  }
});

it("counts 1..256 UTF-16 code units: exact 256 passes and 257 is refused or omitted", async () => {
  const fx = await hostFixture();
  const emoji256 = "\u{1F600}".repeat(128); // 128 scalars, 256 UTF-16 units
  const accented256 = "\u00e9".repeat(256);
  for (const ok of [emoji256, accented256]) {
    expect(ok.length).toBe(256);
    write(fx, { image: ok }, { image: { quality: ok } });
    expect(await settings(fx)).toEqual({ model: ok, params: { quality: ok } });
  }
  for (const bad of [`${emoji256}a`, "\u00e9".repeat(257)]) {
    expect(bad.length).toBe(257);
    write(fx, { image: "openrouter:a/saved" }, { image: { resolution: bad } });
    expect(await settings(fx)).toEqual({ model: "openrouter:a/saved" });
    write(fx, { image: bad }, undefined);
    await expect(settings(fx)).rejects.toMatchObject({ code: "invalid_arguments" });
  }
});

it("yields no params for a malformed container and omits unknown keys individually", async () => {
  const fx = await hostFixture();
  for (const container of ["x", 7, [1], null]) {
    write(fx, { image: "openrouter:a/saved" }, { image: container });
    expect(await settings(fx)).toEqual({ model: "openrouter:a/saved" });
  }
  write(fx, { image: "openrouter:a/saved" }, { image: { quality: "high", unknown: "x", seed: 3 } });
  expect(await settings(fx)).toEqual({ model: "openrouter:a/saved", params: { quality: "high", seed: 3 } });
});

it("is a pure read: state vector, full update bytes and person/run history are unchanged", async () => {
  const fx = await hostFixture();
  await fx.call("run.begin", { runId: "run_settings", actor: "agent:run_settings" });
  await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "image_settings", model: "openrouter:a/saved", params: { resolution: "1K" } },
  });
  const before = snapshot(fx);
  const first = await settings(fx);
  const second = await settings(fx);
  expect(second).toEqual(first);
  expect(snapshot(fx)).toEqual(before);
  expect(before.person.canUndo).toBe(true);
  expect(before.stacks.length).toBeGreaterThan(0);
});

it("rejects unknown arguments, so the read cannot carry a write", async () => {
  const fx = await hostFixture();
  await expect(fx.call("generation.settings", { model: "openrouter:a/other" })).rejects.toBeTruthy();
});
