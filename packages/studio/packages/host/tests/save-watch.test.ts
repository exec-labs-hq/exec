import { expect, it, vi } from "vitest";
import * as projectFiles from "@exec-studio/project";
import { reloadDisk } from "../src/ops/files";
import { hostFixture } from "./fixtures";

it("waits for an active own save before comparing watcher hashes", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  fixture.session.project.meta.set("title", "Own save");
  const original = projectFiles.writeProject;
  let release!: () => void;
  let written!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed = new Promise<void>((resolve) => {
    written = resolve;
  });
  const spy = vi
    .spyOn(projectFiles, "writeProject")
    .mockImplementation(async (...args) => {
      const result = await original(...args);
      written();
      await blocked;
      return result;
    });
  try {
    const saving = fixture.session.save();
    await observed;
    let settled = false;
    const notification = fixture
      .call("files.changed", { paths: ["canvas.json"] })
      .then((value) => {
        settled = true;
        return value;
      });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    release();
    await saving;
    await expect(notification).resolves.toEqual({
      reloaded: false,
      conflict: false,
    });
    expect(fixture.session.conflicts).toEqual([]);
  } finally {
    release();
    spy.mockRestore();
  }
});

it("serializes explicit reload behind the active text save", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  fixture.session.project.meta.set("title", "Serialized title");
  const original = projectFiles.writeProject;
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const spy = vi
    .spyOn(projectFiles, "writeProject")
    .mockImplementation(async (...args) => {
      entered();
      await blocked;
      return original(...args);
    });
  try {
    const saving = fixture.session.save();
    await observed;
    let reloaded = false;
    const loading = reloadDisk(fixture.session).then(() => {
      reloaded = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reloaded).toBe(false);
    release();
    await saving;
    await loading;
    expect(fixture.session.project.meta.get("title")).toBe("Serialized title");
  } finally {
    release();
    spy.mockRestore();
  }
});
