import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as projectFiles from "@exec-studio/project";
import * as editors from "@exec-studio/core/editor/create";
import * as timers from "node:timers";
import { fixture } from "../../project/tests/fixture";
import { Projects } from "../src/projects";
import * as Y from "yjs";
import { reloadDisk } from "../src/ops/files";
import { hostFixture } from "./fixtures";

vi.mock("node:timers", async (original) => {
  const actual = await original<typeof import("node:timers")>();
  return { ...actual, setInterval: vi.fn(actual.setInterval) };
});

it.each([
  ["fills", [null]],
  ["vectorNetwork", { vertices: null, segments: [], regions: [] }],
  ["source", { format: "invalid" }],
])(
  "validates persisted %s before creating session resources",
  async (field, value) => {
    const files = await fixture();
    const cache = join(files.dir, "cache");
    const blobs = join(files.dir, "blobs");
    await Promise.all([mkdir(cache), mkdir(blobs)]);
    await projectFiles.writeProject(files.dir, files.project);
    const manifest = JSON.parse(
      await readFile(join(files.dir, "canvas.json"), "utf8"),
    );
    const path = join(files.dir, manifest.pages[0].file);
    const records = (await readFile(path, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    records.find((record) => record.id === "12:1")[field as string] = value;
    await writeFile(
      path,
      records.map((record) => JSON.stringify(record)).join("\n") + "\n",
    );
    const projects = new Projects(() => {});
    const read = projectFiles.readProject;
    let loaded: Awaited<ReturnType<typeof read>> | undefined;
    const reading = vi
      .spyOn(projectFiles, "readProject")
      .mockImplementation(async (...args) => {
        loaded = await read(...args);
        return loaded;
      });
    const create = vi.spyOn(editors, "createEditor");
    const interval = vi.spyOn(timers, "setInterval");
    try {
      const outcome = await projects
        .open(files.dir, cache, blobs, "client-a", "person:test")
        .then(
          () => ({ code: "opened" }),
          (error: unknown) => error,
        );
      expect(outcome).toMatchObject({ code: "invalid_arguments" });
      expect(create).not.toHaveBeenCalled();
      expect(interval).not.toHaveBeenCalled();
      expect(projects.sessions.size).toBe(0);
      expect(loaded?.project.doc.isDestroyed).toBe(true);
    } finally {
      for (const result of interval.mock.results)
        if (result.type === "return") timers.clearInterval(result.value);
      reading.mockRestore();
      create.mockRestore();
      interval.mockRestore();
      await projects.shutdown().catch(() => undefined);
      loaded?.project.doc.destroy();
      await files.cleanup();
    }
  },
);

it("keeps the live replica and acknowledged hashes when disk rendering fields are invalid", async () => {
  const host = await hostFixture();
  const page = host.session.editor.graph.getPages()[0];
  host.session.editor.graph.createNode("RECTANGLE", page.id);
  host.session.binding.flush();
  await host.session.save();
  host.session.autosave.dirty = false;
  host.session.autosave.paused = true;
  const before = Y.encodeStateAsUpdate(host.session.project.doc);
  const hashes = { ...host.session.fileHashes };
  const manifest = JSON.parse(
    await readFile(join(host.projectDir, "canvas.json"), "utf8"),
  );
  const path = join(host.projectDir, manifest.pages[0].file);
  const records = (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  records.find((record) => record.t === "node").fills = [null];
  await writeFile(
    path,
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
  await expect(reloadDisk(host.session)).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  expect(Y.encodeStateAsUpdate(host.session.project.doc)).toEqual(before);
  expect(host.session.fileHashes).toEqual(hashes);
});
