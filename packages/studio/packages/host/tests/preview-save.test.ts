import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { mediaRelativePath } from "@exec-studio/project";
import { computeImageHash } from "@exec-studio/scene-graph";
import * as tools from "@exec-studio/tools";
import {
  PREVIEW_IDLE_MS,
  PREVIEW_MAX_STALENESS_MS,
} from "../src/preview-job";
import { hostFixture } from "./fixtures";

const realSetTimeout = globalThis.setTimeout;
const FAKE_CLOCK_OPTIONS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout", "Date"],
};

const PREVIEW_LOG_LINE =
  'EXEC_LOG {"level":"warn","component":"canvas-preview","message":"Canvas preview could not refresh."}\n';

async function waitForIo(predicate: () => boolean): Promise<void> {
  for (let turn = 0; turn < 250 && !predicate(); turn++) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 2));
  }
}

// Node imports retain their original functions; route only the debounce timer
// through the fake clock while retaining the real interval cleanup functions.
vi.mock("node:timers", async (original) => ({
  ...(await original<typeof import("node:timers")>()),
  setTimeout: (callback: () => void, delay: number) =>
    globalThis.setTimeout(callback, delay),
  clearTimeout: (timer: ReturnType<typeof globalThis.setTimeout>) =>
    globalThis.clearTimeout(timer),
}));

it("schedules a 5s idle-debounced preview after durable saves while keeping autosave at 500ms", async () => {
  expect(PREVIEW_IDLE_MS).toBe(5_000);
  expect(PREVIEW_MAX_STALENESS_MS).toBe(15_000);
  const fixture = await hostFixture();
  const render = vi.spyOn(tools, "screenshot").mockResolvedValue({
    png: "AQ==",
    width: 1,
    height: 1,
  });
  vi.useFakeTimers(FAKE_CLOCK_OPTIONS);
  try {
    await fixture.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "title", title: "Saved at 500ms" },
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(
      fixture.events.filter((event) => event.name === "project.saved"),
    ).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await waitForIo(
      () =>
        fixture.events.filter((event) => event.name === "project.saved")
          .length === 1,
    );
    expect(fixture.events.filter((event) => event.name === "project.catalogChanged")).toEqual([
      { t: "evt", name: "project.catalogChanged", data: { projectId: fixture.projectId } },
    ]);
    expect(render).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(PREVIEW_IDLE_MS - 1);
    expect(render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await waitForIo(() => render.mock.calls.length === 1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][1]).toEqual({
      pageId: fixture.session.project.pages.get(0),
      maxSide: 1200,
    });
  } finally {
    await fixture.session.dispose();
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    render.mockRestore();
  }
});

it("defers idle preview on live doc updates without resetting the 15s max-staleness cap", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const render = vi.spyOn(tools, "screenshot").mockResolvedValue({
    png: "AQ==",
    width: 1,
    height: 1,
  });
  vi.useFakeTimers(FAKE_CLOCK_OPTIONS);
  try {
    await fixture.session.save();
    for (let step = 0; step < 3; step++) {
      await vi.advanceTimersByTimeAsync(4_000);
      fixture.session.project.meta.set("title", `Typing ${step}`);
      expect(render).not.toHaveBeenCalled();
    }
    // 12,000ms elapsed since initial schedule; maxTimer fires at 15,000ms even with recent edits.
    await vi.advanceTimersByTimeAsync(2_999);
    expect(render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await waitForIo(() => render.mock.calls.length === 1);
    expect(render).toHaveBeenCalledTimes(1);
  } finally {
    await fixture.session.dispose();
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    render.mockRestore();
  }
});

it("coalesces burst saves and explicit previews, draining the final revision on close", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  let releaseFirst!: () => void;
  const firstBlocked = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let callCount = 0;
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async () => {
    if (++callCount === 1) await firstBlocked;
    return { png: "AQ==", width: 1, height: 1 };
  });
  vi.useFakeTimers(FAKE_CLOCK_OPTIONS);
  let disposing: Promise<void> | undefined;
  try {
    await fixture.session.save();
    await vi.advanceTimersByTimeAsync(PREVIEW_IDLE_MS);
    await waitForIo(() => render.mock.calls.length === 1);
    expect(render).toHaveBeenCalledTimes(1);
    for (let index = 0; index < 5; index++) await fixture.session.save();
    await vi.advanceTimersByTimeAsync(PREVIEW_IDLE_MS);
    const explicit = fixture.call("preview.render");
    await Promise.resolve();
    expect(render).toHaveBeenCalledTimes(1);
    let disposed = false;
    disposing = fixture.session.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(disposed).toBe(false);
    releaseFirst();
    await explicit;
    await disposing;
    expect(render).toHaveBeenCalledTimes(2);
    expect(fixture.session.project.doc.isDestroyed).toBe(true);
  } finally {
    releaseFirst();
    await disposing;
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    render.mockRestore();
  }
});

it("propagates explicit preview.render errors while keeping durable saves safe on background failure", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const render = vi
    .spyOn(tools, "screenshot")
    .mockRejectedValue(new Error("Renderer unavailable"));
  // The host reports through the marked stderr log line, not console.error.
  const stderr = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((() => true) as typeof process.stderr.write);
  const refreshLogs = () =>
    stderr.mock.calls.filter(([text]) => String(text) === PREVIEW_LOG_LINE);
  vi.useFakeTimers(FAKE_CLOCK_OPTIONS);
  try {
    await expect(fixture.session.save()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(PREVIEW_IDLE_MS);
    await waitForIo(() => refreshLogs().length === 1);
    expect(
      fixture.events.some((event) => event.name === "project.saveFailed"),
    ).toBe(false);
    await expect(fixture.call("preview.render")).rejects.toThrow(
      "Renderer unavailable",
    );
  } finally {
    await fixture.session.dispose();
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    stderr.mockRestore();
    render.mockRestore();
  }
});

it("does not poison completedRevision on preview.render at revision 0 so edit #1 still renders after 5s", async () => {
  const fixture = await hostFixture();
  const seenTitles: string[] = [];
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async () => {
    seenTitles.push(String(fixture.session.project.meta.get("title")));
    return { png: "AQ==", width: 1, height: 1 };
  });
  vi.useFakeTimers(FAKE_CLOCK_OPTIONS);
  try {
    expect(fixture.session.committedPreviewRevision).toBe(0);
    await fixture.call("preview.render");
    await fixture.call("preview.render");
    expect(render).toHaveBeenCalledTimes(2);

    await fixture.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "title", title: "Edit #1" },
    });
    await vi.advanceTimersByTimeAsync(500);
    await waitForIo(() =>
      fixture.events.some((event) => event.name === "project.saved"),
    );
    expect(render).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(PREVIEW_IDLE_MS);
    await waitForIo(() => render.mock.calls.length === 3);
    expect(render).toHaveBeenCalledTimes(3);
    expect(seenTitles.at(-1)).toBe("Edit #1");
  } finally {
    await fixture.session.dispose();
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    render.mockRestore();
  }
});

it("isolates committed state across both disk fallback and concurrent edits during preview media loading", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const pageId = fixture.session.project.pages.get(0);
  const mediaBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const hash = computeImageHash(mediaBytes);
  const relMedia = mediaRelativePath(hash, "png");
  const fullMediaPath = join(fixture.projectDir, relMedia);
  await mkdir(dirname(fullMediaPath), { recursive: true });
  await writeFile(fullMediaPath, mediaBytes);
  await fixture.call("media.register", {
    hash,
    ext: "png",
    mime: "image/png",
    bytes: mediaBytes.byteLength,
    width: 32,
    height: 32,
    source: "imported",
  });
  await fixture.call("media.place", {
    clientId: "client-a",
    actor: "person:test",
    hashes: [hash],
  });
  await fixture.session.save();
  fixture.session.editor.graph.images.clear();

  const destroySpy = vi.spyOn(Y.Doc.prototype, "destroy");
  const seenSnapshots: Array<{ names: string[]; hasMedia: boolean }> = [];
  const render = vi
    .spyOn(tools, "screenshot")
    .mockImplementation(async (graph) => {
      seenSnapshots.push({
        names: [...graph.nodes.values()].map((node) => node.name).sort(),
        hasMedia: graph.images.has(hash),
      });
      return { png: "AQ==", width: 1, height: 1 };
    });

  try {
    // 1. Clean-session fast path: mutate live memory mid-await while uncached media bytes load from disk.
    const inflight = fixture.call("preview.render");
    await Promise.resolve();
    await Promise.resolve();
    expect(render).not.toHaveBeenCalled();
    fixture.session.editor.graph.createNode("RECTANGLE", pageId, {
      name: "Uncommitted mid-media edit",
      x: 200,
      y: 10,
      width: 120,
      height: 80,
    });
    fixture.session.binding.flush();
    await inflight;
    expect(seenSnapshots).toHaveLength(1);
    expect(seenSnapshots[0].hasMedia).toBe(true);
    expect(seenSnapshots[0].names).not.toContain("Uncommitted mid-media edit");
    expect(fixture.session.editor.graph.images.size).toBe(0);

    // 2. Dirty-session fallback: reads committed disk snapshot behind textWrites without leaking draft nodes.
    const destroyedBefore = destroySpy.mock.instances.length;
    await fixture.call("preview.render");
    expect(seenSnapshots).toHaveLength(2);
    expect(seenSnapshots[1].hasMedia).toBe(true);
    expect(seenSnapshots[1].names).not.toContain("Uncommitted mid-media edit");
    expect(destroySpy.mock.instances.length).toBeGreaterThan(destroyedBefore);
  } finally {
    await fixture.session.dispose(true);
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    destroySpy.mockRestore();
    render.mockRestore();
  }
});
