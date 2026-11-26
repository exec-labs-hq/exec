import { access, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as raster from "@exec-studio/core/io/formats/raster";
import * as tools from "@exec-studio/tools";
import { reloadDisk } from "../src/ops/files";
import { hostFixture } from "./fixtures";

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

it("flushes dirty autosave first on close and writes final preview.png before session teardown (REV-029)", async () => {
  const fx = await hostFixture();
  const pageId = fx.session.project.pages.get(0);
  fx.session.editor.graph.createNode("RECTANGLE", pageId, {
    name: "Final Hero",
    x: 0,
    y: 0,
    width: 320,
    height: 180,
  });
  fx.session.binding.flush();
  expect(fx.session.autosave.dirty).toBe(true);

  let docDestroyedDuringRender = true;
  let renderedNames: string[] = [];
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async (graph) => {
    docDestroyedDuringRender = fx.session.project.doc.isDestroyed;
    renderedNames = [...graph.nodes.values()].map((node) => node.name);
    return {
      png: Buffer.from("final-preview-bytes").toString("base64"),
      width: 320,
      height: 180,
    };
  });

  try {
    await fx.call("project.close", { clientId: "client-a" });
    await fx.call("project.unload");
    expect(render).toHaveBeenCalledTimes(1);
    expect(docDestroyedDuringRender).toBe(false);
    expect(renderedNames).toContain("Final Hero");
    expect(fx.session.project.doc.isDestroyed).toBe(true);
    expect(await readFile(join(fx.projectDir, "preview.png"), "utf8")).toBe(
      "final-preview-bytes",
    );
  } finally {
    render.mockRestore();
  }
});

it("cancels scheduled and in-flight preview writes when unloading with discard: true", async () => {
  const fx = await hostFixture();
  fx.session.autosave.paused = true;
  let enteredRender!: () => void;
  let releaseRender!: () => void;
  const entered = new Promise<void>((resolve) => {
    enteredRender = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    releaseRender = resolve;
  });
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async () => {
    enteredRender();
    await blocked;
    return {
      png: Buffer.from("must-not-write").toString("base64"),
      width: 100,
      height: 100,
    };
  });

  try {
    const inFlight = fx.call("preview.render");
    await entered;
    fx.session.preview.schedule(99);
    await fx.call("project.close", { clientId: "client-a" });

    let unloaded = false;
    const unloading = fx
      .call("project.unload", { discard: true, projectDir: fx.projectDir })
      .then(() => {
        unloaded = true;
      });
    await Promise.resolve();
    releaseRender();
    await Promise.allSettled([inFlight, unloading]);
    expect(unloaded).toBe(true);
    expect(await fileExists(join(fx.projectDir, "preview.png"))).toBe(false);
  } finally {
    releaseRender();
    render.mockRestore();
  }
});

it("swallows empty-page preview errors on close after logging once so empty-canvas unload succeeds", async () => {
  const fx = await hostFixture();
  // The host reports through the marked stderr log line, not console.error.
  const diagnostics = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((() => true) as typeof process.stderr.write);
  try {
    await fx.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "title", title: "Empty canvas title" },
    });
    await fx.call("project.close", { clientId: "client-a" });
    await expect(fx.call("project.unload")).resolves.toEqual({});
    expect(
      diagnostics.mock.calls.filter(
        ([text]) =>
          String(text) ===
          'EXEC_LOG {"level":"warn","component":"canvas-preview","message":"Canvas preview could not refresh."}\n',
      ),
    ).toHaveLength(1);
    expect(await fileExists(join(fx.projectDir, "preview.png"))).toBe(false);
  } finally {
    diagnostics.mockRestore();
  }
});

it("guards activeOperations and disposes headless renderer on last unload, unloadIdle, and shutdown", async () => {
  const fx = await hostFixture();
  const idleDisposeSpy = vi.spyOn(raster, "disposeHeadlessRendererIfIdle");
  const fullDisposeSpy = vi.spyOn(raster, "disposeHeadlessRenderer");
  try {
    await fx.call("project.close", { clientId: "client-a" });
    fx.session.activeOperations = 1;
    await expect(fx.call("project.unload")).rejects.toMatchObject({
      code: "busy",
    });
    fx.session.lastAccess = 0;
    await fx.runtime.projects.unloadIdle(20 * 60 * 1000);
    expect(fx.runtime.projects.sessions.size).toBe(1);

    fx.session.activeOperations = 0;
    await reloadDisk(fx.session);
    expect(fx.session.committedPreviewRevision).toBeGreaterThan(0);

    const diagnostics = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      await fx.call("project.unload");
      expect(fx.runtime.projects.sessions.size).toBe(0);
      expect(idleDisposeSpy).toHaveBeenCalledTimes(1);

      await fx.runtime.projects.unloadIdle(20 * 60 * 1000);
      expect(idleDisposeSpy).toHaveBeenCalledTimes(2);

      await fx.runtime.shutdown();
      expect(fullDisposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      diagnostics.mockRestore();
    }
  } finally {
    idleDisposeSpy.mockRestore();
    fullDisposeSpy.mockRestore();
  }
});

it("keeps HostRuntime.tail unblocked for other projects while project.unload awaits off-tail PNG encode", async () => {
  const fx = await hostFixture();
  const dirB = join(fx.root, "canvases", "canvas-b");
  const wiringB = join(fx.root, ".exec", "design", "canvas-b");
  await Promise.all([
    mkdir(dirB, { recursive: true }),
    mkdir(wiringB, { recursive: true }),
  ]);
  const createdB = (await fx.runtime.dispatch("project.create", {
    projectDir: dirB,
    title: "Canvas B",
  })) as { projectId: string };
  await fx.runtime.dispatch("project.open", {
    projectDir: dirB,
    wiringDir: wiringB,
    blobDir: fx.blobDir,
    clientId: "client-b",
    actor: "person:test",
  });

  const pageA = fx.session.project.pages.get(0);
  fx.session.editor.graph.createNode("RECTANGLE", pageA, {
    name: "Project A Card",
    x: 0,
    y: 0,
    width: 240,
    height: 160,
  });
  fx.session.binding.flush();

  let enteredEncode!: () => void;
  let releaseEncode!: () => void;
  const entered = new Promise<void>((resolve) => {
    enteredEncode = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseEncode = resolve;
  });
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async () => {
    enteredEncode();
    await gate;
    return {
      png: Buffer.from("project-a-preview").toString("base64"),
      width: 240,
      height: 160,
    };
  });

  try {
    await fx.call("project.close", { clientId: "client-a" });
    let unloadSettled = false;
    const unloadingA = fx.call("project.unload").then(() => {
      unloadSettled = true;
    });
    await entered;
    expect(unloadSettled).toBe(false);

    // Project B RPC executes immediately on HostRuntime.tail while Project A encodes preview.png off-tail.
    await fx.runtime.dispatch("project.edit", {
      projectId: createdB.projectId,
      clientId: "client-b",
      edit: { kind: "title", title: "Canvas B Responsive" },
    });
    expect(
      fx.runtime.projects.get(createdB.projectId).project.meta.get("title"),
    ).toBe("Canvas B Responsive");
    expect(unloadSettled).toBe(false);

    releaseEncode();
    await unloadingA;
    expect(unloadSettled).toBe(true);
    expect(await readFile(join(fx.projectDir, "preview.png"), "utf8")).toBe(
      "project-a-preview",
    );
  } finally {
    releaseEncode();
    render.mockRestore();
  }
});

it("evicts 13th-session LRU preview off-tail without blocking open and serializes same-dir reopen", async () => {
  const fx = await hostFixture();
  const pageA = fx.session.project.pages.get(0);
  fx.session.editor.graph.createNode("RECTANGLE", pageA, { name: "LRU Victim", width: 80, height: 80 });
  fx.session.binding.flush();
  await fx.session.autosave.flush();
  await fx.call("project.close", { clientId: "client-a" });
  fx.session.lastAccess = 1;

  for (let i = 1; i < 12; i++) {
    const dir = join(fx.root, "canvases", `extra-${i}`), wiring = join(fx.root, ".exec", "design", `extra-${i}`);
    await Promise.all([mkdir(dir, { recursive: true }), mkdir(wiring, { recursive: true })]);
    const c = (await fx.runtime.dispatch("project.create", { projectDir: dir, title: `E${i}` })) as { projectId: string };
    await fx.runtime.dispatch("project.open", { projectDir: dir, wiringDir: wiring, blobDir: fx.blobDir, clientId: `c-${i}`, actor: "person:test" });
    await fx.runtime.dispatch("project.close", { projectId: c.projectId, clientId: `c-${i}` });
    fx.runtime.projects.get(c.projectId).lastAccess = 100 + i;
  }

  let enteredLru!: () => void, releaseLru!: () => void;
  const entered = new Promise<void>((r) => { enteredLru = r; });
  const gate = new Promise<void>((r) => { releaseLru = r; });
  await fx.session.preview.flush().catch(() => undefined);
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async () => {
    enteredLru();
    await gate;
    return { png: Buffer.from("lru-preview").toString("base64"), width: 80, height: 80 };
  });
  fx.session.preview.schedule(fx.session.committedPreviewRevision + 1);

  try {
    const dir13 = join(fx.root, "canvases", "extra-12"), wiring13 = join(fx.root, ".exec", "design", "extra-12");
    await Promise.all([mkdir(dir13, { recursive: true }), mkdir(wiring13, { recursive: true })]);
    await fx.runtime.dispatch("project.create", { projectDir: dir13, title: "E12" });
    await fx.runtime.dispatch("project.open", { projectDir: dir13, wiringDir: wiring13, blobDir: fx.blobDir, clientId: "c-12", actor: "person:test" });
    await entered;
    expect(fx.runtime.projects.sessions.has(fx.projectId)).toBe(false);

    let reopened = false;
    const reopeningVictim = fx.runtime.dispatch("project.open", {
      projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "reopen", actor: "person:test",
    }).then(() => { reopened = true; });
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(reopened).toBe(false);
    releaseLru();
    await reopeningVictim;
    expect(reopened).toBe(true);
    expect(await readFile(join(fx.projectDir, "preview.png"), "utf8")).toBe("lru-preview");
  } finally {
    releaseLru();
    render.mockRestore();
  }
});
