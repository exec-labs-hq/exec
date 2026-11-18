// REV-021: idle eviction releases only clean, unowned sessions and never discards.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

async function evict(fx: Awaited<ReturnType<typeof hostFixture>>) {
  return (await fx.runtime.dispatch("host.evict", {})) as { idle: boolean };
}

it("keeps a session that a client still has open", async () => {
  const fx = await hostFixture();
  expect(await evict(fx)).toEqual({ idle: false });
  expect(fx.runtime.projects.sessions.size).toBe(1);
});

it("releases a clean session after its last client leaves and reports the host idle", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "Kept title" } });
  await fx.call("project.close", { clientId: "client-a" });
  await fx.session.autosave.flush();
  expect(await evict(fx)).toEqual({ idle: true });
  expect(fx.runtime.projects.sessions.size).toBe(0);
  expect(JSON.parse(await readFile(join(fx.projectDir, "canvas.json"), "utf8")).title).toBe("Kept title");
});

it("keeps unsaved edits loaded instead of discarding them", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "Unsaved title" } });
  await fx.call("project.close", { clientId: "client-a" });
  expect(fx.session.autosave.dirty).toBe(true);
  expect(await evict(fx)).toEqual({ idle: false });
  expect(fx.runtime.projects.sessions.size).toBe(1);
});

it("keeps a conflicted or paused session loaded", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  fx.session.autosave.paused = true;
  fx.session.conflicts = ["canvas.json"];
  expect(await evict(fx)).toEqual({ idle: false });
  expect(fx.runtime.projects.sessions.size).toBe(1);
});

it("keeps a session with a running agent or a pending paid generation", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  fx.session.runs.set("run-1", { actor: "agent:run-1", phase: "running" } as never);
  expect(await evict(fx)).toEqual({ idle: false });
  fx.session.runs.clear();
  expect(await evict(fx)).toEqual({ idle: true });
});

it("is idle when nothing is loaded", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  await fx.call("project.unload");
  expect(await evict(fx)).toEqual({ idle: true });
});
