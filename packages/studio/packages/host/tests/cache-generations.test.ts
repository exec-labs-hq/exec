import { afterEach, expect, it } from "vitest";
import { mkdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { writeGenerations, writeProject } from "@exec-studio/project";
import { fixture } from "#project-tests/fixture";
import { saveCache } from "../src/cache";
import { loadSession } from "../src/session-load";
import type { ProjectSession } from "../src/session";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const record = (id: string, prompt: string) =>
  new Y.Map<unknown>(Object.entries({ id, state: "done", prompt, outputs: [] }));

/** A saved canvas whose recovery copy is newer than its content, so opening uses the copy. */
async function cachedProject() {
  const source = await fixture();
  const wiringDir = join(source.dir, "wiring");
  const blobDir = join(source.dir, "blobs");
  const sessions: ProjectSession[] = [];
  cleanups.push(async () => {
    try {
      for (const session of sessions) await session.dispose(true);
    } finally {
      await source.cleanup();
    }
  });
  await Promise.all([mkdir(wiringDir), mkdir(blobDir)]);
  const { fileHashes } = await writeProject(source.dir, source.project);
  for (const file of Object.keys(fileHashes))
    await utimes(join(source.dir, file), 100, 100);
  source.project.generations.set("gen_cached", record("gen_cached", "Unsaved"));
  await saveCache(wiringDir, source.project, fileHashes);
  await utimes(join(wiringDir, "local", "ydoc.bin"), 200, 200);
  source.project.generations.delete("gen_cached");
  async function open() {
    const session = await loadSession(source.dir, wiringDir, blobDir, () => {});
    session.autosave.stop();
    sessions.push(session);
    return session;
  }
  return { ...source, wiringDir, open };
}

it("adds history saved after the recovery copy, such as a colleague's pulled record", async () => {
  const saved = await cachedProject();
  saved.project.generations.set("gen_pulled", record("gen_pulled", "Pulled"));
  await writeGenerations(saved.wiringDir, saved.project);
  const session = await saved.open();
  expect(session.project.generations.get("gen_pulled")?.get("prompt")).toBe("Pulled");
  expect(session.project.generations.get("gen_cached")?.get("prompt")).toBe("Unsaved");
});
