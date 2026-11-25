import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as tools from "@exec-studio/tools";
import { monitorMemory } from "../src/memory";
import { hostFixture } from "./fixtures";

async function createExtraProject(
  fx: Awaited<ReturnType<typeof hostFixture>>,
  name: string,
  title: string,
) {
  const dir = join(fx.root, "canvases", name);
  const wiring = join(fx.root, ".exec", "design", name);
  await Promise.all([
    mkdir(dir, { recursive: true }),
    mkdir(wiring, { recursive: true }),
  ]);
  const created = (await fx.runtime.dispatch("project.create", {
    projectDir: dir,
    title,
  })) as { projectId: string };
  await fx.runtime.dispatch("project.open", {
    projectDir: dir,
    wiringDir: wiring,
    blobDir: fx.blobDir,
    clientId: `client-${name}`,
    actor: "person:test",
  });
  return { dir, wiring, projectId: created.projectId };
}

it("skips unsettled sessions when evicting the 12-session LRU entry on open", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "title", title: "Conflicted Draft" },
  });
  fx.session.autosave.paused = true;
  fx.session.conflicts = ["canvas.json"];
  await fx.call("project.close", { clientId: "client-a" });
  fx.session.lastAccess = 1;

  const mergeHeld = await createExtraProject(fx, "merge-held", "Merge Held");
  await fx.runtime.dispatch("project.close", {
    projectId: mergeHeld.projectId,
    clientId: "client-merge-held",
  });
  const mergeSession = fx.runtime.projects.get(mergeHeld.projectId);
  await mergeSession.autosave.flush();
  mergeSession.mergeConflicts = [
    { pageId: mergeSession.project.pages.get(0), file: "pages/main.jsx" },
  ];
  mergeSession.lastAccess = 2;

  const cleanVictim = await createExtraProject(fx, "clean-victim", "Clean Victim");
  await fx.runtime.dispatch("project.close", {
    projectId: cleanVictim.projectId,
    clientId: "client-clean-victim",
  });
  const cleanSession = fx.runtime.projects.get(cleanVictim.projectId);
  await cleanSession.autosave.flush();
  cleanSession.lastAccess = 3;

  for (let i = 3; i < 12; i++) {
    const extra = await createExtraProject(fx, `extra-${i}`, `Extra ${i}`);
    await fx.runtime.dispatch("project.close", {
      projectId: extra.projectId,
      clientId: `client-extra-${i}`,
    });
    const session = fx.runtime.projects.get(extra.projectId);
    await session.autosave.flush();
    session.lastAccess = 100 + i;
  }

  expect(fx.runtime.projects.sessions.size).toBe(12);
  await createExtraProject(fx, "thirteenth", "Thirteenth");

  expect(fx.runtime.projects.sessions.has(fx.projectId)).toBe(true);
  expect(fx.session.project.doc.isDestroyed).toBe(false);
  expect(fx.session.project.meta.get("title")).toBe("Conflicted Draft");
  expect(fx.runtime.projects.sessions.has(mergeHeld.projectId)).toBe(true);
  expect(mergeSession.project.doc.isDestroyed).toBe(false);
  expect(fx.runtime.projects.sessions.has(cleanVictim.projectId)).toBe(false);
});

it("rejects conflicted unload before teardown and recovers cleanly on reopen after a failed save", async () => {
  const fx = await hostFixture();
  await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "title", title: "Unsaved Conflict Edit" },
  });
  fx.session.autosave.paused = true;
  fx.session.conflicts = ["canvas.json"];
  await fx.call("project.close", { clientId: "client-a" });

  await expect(fx.call("project.unload")).rejects.toMatchObject({
    code: "conflict",
  });
  expect(fx.runtime.projects.sessions.get(fx.projectId)).toBe(fx.session);
  expect(fx.session.project.doc.isDestroyed).toBe(false);

  fx.session.conflicts = [];
  fx.session.autosave.paused = false;
  vi.spyOn(fx.session, "save").mockRejectedValueOnce(new Error("Disk full"));
  await expect(fx.call("project.unload")).rejects.toThrow("Disk full");
  expect(fx.runtime.projects.sessions.size).toBe(1);
  expect(fx.session.project.doc.isDestroyed).toBe(true);
  expect(() => fx.runtime.projects.get(fx.projectId)).toThrow("not open");

  const reopened = (await fx.runtime.dispatch("project.open", {
    projectDir: fx.projectDir,
    wiringDir: fx.wiringDir,
    blobDir: fx.blobDir,
    clientId: "client-b",
    actor: "person:test",
  })) as { title: string };
  expect(reopened.title).toBe("Unsaved Conflict Edit");
  await fx.call("project.edit", {
    clientId: "client-b",
    edit: { kind: "title", title: "Recovered Title" },
  });
  await fx.call("project.close", { clientId: "client-b" });
  await expect(fx.call("project.unload")).resolves.toEqual({});
  expect(fx.runtime.projects.sessions.size).toBe(0);
  expect(
    JSON.parse(await readFile(join(fx.projectDir, "canvas.json"), "utf8")).title,
  ).toBe("Recovered Title");
});

it("unloadIdle skips unsettled sessions and tracks off-tail preview closing", async () => {
  const fx = await hostFixture();
  const pageA = fx.session.project.pages.get(0);
  fx.session.editor.graph.createNode("RECTANGLE", pageA, {
    name: "Idle Box",
    width: 100,
    height: 100,
  });
  fx.session.binding.flush();
  await fx.session.autosave.flush();
  await fx.call("project.close", { clientId: "client-a" });
  fx.session.lastAccess = 1;

  const conflicted = await createExtraProject(fx, "conflicted", "Conflicted");
  await fx.runtime.dispatch("project.close", {
    projectId: conflicted.projectId,
    clientId: "client-conflicted",
  });
  const conflictedSession = fx.runtime.projects.get(conflicted.projectId);
  await conflictedSession.autosave.flush();
  conflictedSession.conflicts = ["canvas.json"];
  conflictedSession.autosave.paused = true;
  conflictedSession.lastAccess = 1;

  let enteredPreview!: () => void;
  let releasePreview!: () => void;
  const previewStarted = new Promise<void>((resolve) => {
    enteredPreview = resolve;
  });
  const previewGate = new Promise<void>((resolve) => {
    releasePreview = resolve;
  });
  await fx.session.preview.flush().catch(() => undefined);
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async () => {
    enteredPreview();
    await previewGate;
    return { png: Buffer.from("idle-preview").toString("base64"), width: 100, height: 100 };
  });
  fx.session.preview.schedule(fx.session.committedPreviewRevision + 1);

  let sweeping: Promise<void> | undefined;
  try {
    sweeping = fx.runtime.projects.unloadIdle(Date.now() + 20 * 60 * 1000);
    await previewStarted;

    expect(fx.runtime.projects.sessions.has(fx.projectId)).toBe(false);
    expect(fx.runtime.projects.sessions.has(conflicted.projectId)).toBe(true);
    expect(conflictedSession.project.doc.isDestroyed).toBe(false);

    let reopened = false;
    const reopenPromise = fx.runtime
      .dispatch("project.open", {
        projectDir: fx.projectDir,
        wiringDir: fx.wiringDir,
        blobDir: fx.blobDir,
        clientId: "reopen-a",
        actor: "person:test",
      })
      .then(() => {
        reopened = true;
      });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reopened).toBe(false);

    releasePreview();
    await Promise.all([sweeping, reopenPromise]);
    expect(reopened).toBe(true);
  } finally {
    releasePreview();
    await sweeping?.catch(() => undefined);
    render.mockRestore();
  }
});

it("monitorMemory serializes idle sweeps onto HostRuntime.tail", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });
  fx.session.lastAccess = 1;

  let releaseRpc!: () => void;
  const rpcGate = new Promise<void>((resolve) => {
    releaseRpc = resolve;
  });
  vi.spyOn(process, "memoryUsage").mockReturnValue({
    rss: 3000 * 1024 * 1024,
    heapTotal: 0,
    heapUsed: 0,
    external: 0,
    arrayBuffers: 0,
  });
  const stopMonitor = monitorMemory(fx.runtime, () => undefined, 15 as never);
  try {
    (fx.runtime as unknown as { tail: Promise<unknown> }).tail = rpcGate;
    const queuedList = fx.runtime.dispatch("project.list", { dirs: [] });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(fx.runtime.projects.sessions.has(fx.projectId)).toBe(true);

    releaseRpc();
    await queuedList;
    await vi.waitFor(
      () => expect(fx.runtime.projects.sessions.has(fx.projectId)).toBe(false),
      { timeout: 250 },
    );
  } finally {
    stopMonitor();
    releaseRpc();
  }
});

it("does not flush or unload a different path while relocating a video", async () => {
  const fx = await hostFixture();
  await fx.call("project.close", { clientId: "client-a" });

  await expect(fx.call("project.unload", { projectDir: join(fx.root, "editor", "other-copy") }))
    .rejects.toMatchObject({ code: "invalid_arguments" });
  expect(fx.runtime.projects.sessions.get(fx.projectId)).toBe(fx.session);
  await expect(fx.call("project.unload", { projectDir: fx.projectDir })).resolves.toEqual({});
  expect(fx.runtime.projects.sessions.has(fx.projectId)).toBe(false);
});
