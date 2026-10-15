import { describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as cache from "../src/cache";
import { loadSession } from "../src/session";
import { hostFixture } from "./fixtures";
describe("host recovery and cleanup", () => {
  it("coalesces cache writes and waits for the current writer before disposal", async () => {
    const fixture = await hostFixture();
    fixture.session.autosave.paused = true;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = 0,
      maximum = 0;
    const spy = vi.spyOn(cache, "saveCache").mockImplementation(async () => {
      active++;
      maximum = Math.max(maximum, active);
      await blocked;
      active--;
    });
    try {
      for (let index = 0; index < 10; index++)
        fixture.session.project.meta.set("title", `Title ${index}`);
      await Promise.resolve();
      expect(maximum).toBe(1);
      let disposed = false;
      const disposing = fixture.session.dispose().then(() => {
        disposed = true;
      });
      await Promise.resolve();
      expect(disposed).toBe(false);
      release();
      await disposing;
      expect(active).toBe(0);
      expect(fixture.session.project.doc.isDestroyed).toBe(true);
      fixture.runtime.projects.sessions.delete(fixture.projectId);
    } finally {
      release();
      spy.mockRestore();
    }
  });
  it("always tears down listeners and history when a save fails", async () => {
    const fixture = await hostFixture();
    fixture.session.autosave.changed();
    const spy = vi
      .spyOn(fixture.session, "save")
      .mockRejectedValue(new Error("Disk is full"));
    await expect(fixture.session.dispose()).rejects.toThrow("Disk is full");
    expect(fixture.session.project.doc.isDestroyed).toBe(true);
    expect(() => fixture.session.history.forActor("person:test")).toThrow(
      "closed",
    );
    spy.mockRestore();
    fixture.runtime.projects.sessions.delete(fixture.projectId);
  });
  it("recovers unsaved cache only while base text hashes still match", async () => {
    const fixture = await hostFixture();
    fixture.session.autosave.paused = true;
    fixture.session.project.meta.set("title", "Unsaved recovery");
    await fixture.session.cache();
    let restored = await loadSession(
      fixture.projectDir,
      fixture.wiringDir,
      fixture.blobDir,
      () => undefined,
    );
    expect(restored.project.meta.get("title")).toBe("Unsaved recovery");
    restored.autosave.paused = true;
    await restored.dispose();
    const path = join(fixture.projectDir, "canvas.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    manifest.title = "Disk wins";
    await writeFile(path, JSON.stringify(manifest));
    restored = await loadSession(
      fixture.projectDir,
      fixture.wiringDir,
      fixture.blobDir,
      () => undefined,
    );
    expect(restored.project.meta.get("title")).toBe("Disk wins");
    restored.autosave.paused = true;
    await restored.dispose();
  });
});
