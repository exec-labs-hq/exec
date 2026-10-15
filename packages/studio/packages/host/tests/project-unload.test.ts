// Saving a draft moves its folder, so the host must flush and forget the project first.
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { hostFixture } from "./fixtures";

it("flushes an idle project to disk and forgets it, so the same project opens from a moved folder", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "Moved canvas" } });
  await fx.call("project.close", { clientId: "client-a" });
  await fx.call("project.unload");
  expect(fx.runtime.projects.sessions.size).toBe(0);
  expect(JSON.parse(await readFile(join(fx.projectDir, "canvas.json"), "utf8")).title).toBe("Moved canvas");

  const moved = `${fx.projectDir}-moved`;
  await rename(fx.projectDir, moved);
  const reopened = (await fx.runtime.dispatch("project.open", {
    projectDir: moved, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "client-b", actor: "person:test",
  })) as { projectId: string; title: string };
  expect(reopened).toMatchObject({ projectId: fx.projectId, title: "Moved canvas" });
});

it("refuses to unload a project somebody still has open", async () => {
  const fx = await hostFixture();
  await expect(fx.call("project.unload")).rejects.toMatchObject({ code: "busy" });
  expect(fx.runtime.projects.sessions.size).toBe(1);
});

it("treats unloading a project that is not loaded as done", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  await fx.call("project.unload");
  await expect(fx.call("project.unload")).resolves.toEqual({});
});

it("discards an idle draft without starting another save or recovery write", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "Ignored canvas" } });
  await fx.call("project.close", { clientId: "client-a" });
  const flush = vi.spyOn(fx.session.autosave, "flush");
  const cache = vi.spyOn(fx.session, "cache");
  await fx.call("project.unload", { discard: true, projectDir: fx.projectDir });
  expect(flush).not.toHaveBeenCalled();
  expect(cache).not.toHaveBeenCalled();
  expect(fx.runtime.projects.sessions.size).toBe(0);
  expect(JSON.parse(await readFile(join(fx.projectDir, "canvas.json"), "utf8")).title).toBe("Canvas");
});

it("keeps a live project owned even when discard is requested", async () => {
  const fx = await hostFixture();
  await expect(fx.call("project.unload", { discard: true, projectDir: fx.projectDir })).rejects.toMatchObject({ code: "busy" });
  expect(fx.runtime.projects.sessions.size).toBe(1);
});

it("allows discard after a failed save teardown and treats an absent project as discarded", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  vi.spyOn(fx.session.autosave, "flush").mockRejectedValueOnce(new Error("Disk unavailable"));
  await expect(fx.call("project.unload")).rejects.toThrow("Disk unavailable");
  expect(fx.runtime.projects.sessions.size).toBe(1);
  await expect(fx.call("project.unload", { discard: true, projectDir: fx.projectDir })).resolves.toEqual({});
  expect(fx.runtime.projects.sessions.size).toBe(0);
  await expect(fx.call("project.unload", { discard: true, projectDir: fx.projectDir })).resolves.toEqual({});
});

it("waits for an already running text write before completing discard", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const write = fx.session.textOperation(() => gate);
  const settle = vi.spyOn(fx.session.autosave, "settle");
  let finished = false;
  const discard = fx.call("project.unload", { discard: true, projectDir: fx.projectDir }).then(() => { finished = true; });
  await vi.waitFor(() => expect(settle).toHaveBeenCalled());
  expect(finished).toBe(false);
  release();
  await Promise.all([write, discard]);
  expect(finished).toBe(true);
  expect(fx.runtime.projects.sessions.size).toBe(0);
});

it("waits for an active save to settle and ignores its failure when discarding", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  let reject!: (reason: Error) => void;
  const gate = new Promise<void>((_, fail) => { reject = fail; });
  const save = vi.spyOn(fx.session, "save").mockImplementation(() => gate);
  fx.session.autosave.changed();
  const activeSave = fx.session.autosave.flush().catch(() => undefined);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  const settle = vi.spyOn(fx.session.autosave, "settle");
  let finished = false;
  const discard = fx.call("project.unload", { discard: true, projectDir: fx.projectDir }).then(() => { finished = true; });
  await vi.waitFor(() => expect(settle).toHaveBeenCalled());
  expect(finished).toBe(false);
  reject(new Error("Disk unavailable"));
  await Promise.all([activeSave, discard]);
  expect(save).toHaveBeenCalledOnce();
  expect(fx.runtime.projects.sessions.size).toBe(0);
});

it("validates discard as a boolean without loosening unload arguments", async () => {
  const fx = await hostFixture();
  await expect(fx.call("project.unload", { discard: "true" })).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(fx.call("project.unload", { discard: true })).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(fx.call("project.unload", { discard: true, projectDir: fx.projectDir, path: fx.projectDir })).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(fx.runtime.projects.sessions.size).toBe(1);
});

it("refuses to discard the same project identity from another directory", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  const flush = vi.spyOn(fx.session.autosave, "flush");
  await expect(fx.call("project.unload", { discard: true, projectDir: `${fx.projectDir}-foreign` }))
    .rejects.toMatchObject({ code: "invalid_arguments" });
  expect(flush).not.toHaveBeenCalled();
  expect(fx.runtime.projects.sessions.get(fx.projectId)).toBe(fx.session);
});
