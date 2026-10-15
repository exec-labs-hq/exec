import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { reloadDisk } from "../src/ops/files";
import { loadSession } from "../src/session-load";
import { hostFixture } from "./fixtures";

const record = {
  id: "gen_1",
  state: "done",
  prompt: "A blue square",
  actor: "agent:run_1",
  outputs: [],
};

async function withRecord() {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  fixture.session.project.generations.set(
    record.id,
    new Y.Map(Object.entries(record)),
  );
  await fixture.session.save();
  return fixture;
}

it("saves generation records and the recovery copy only in the wiring folder", async () => {
  const fixture = await withRecord();
  expect((await readdir(fixture.projectDir)).sort()).toEqual([
    "canvas.json",
    "pages",
  ]);
  expect((await readdir(fixture.wiringDir)).sort()).toEqual([
    "generations",
    "local",
  ]);
  expect(await readdir(join(fixture.wiringDir, "generations"))).toEqual([
    "gen_1.json",
  ]);
  expect(await readdir(join(fixture.wiringDir, "local"))).toEqual([
    "ydoc.bin",
  ]);
});

it("restores generation records from the wiring folder when the recovery copy is gone", async () => {
  const fixture = await withRecord();
  await rm(join(fixture.wiringDir, "local"), { recursive: true });
  const session = await loadSession(
    fixture.projectDir,
    fixture.wiringDir,
    fixture.blobDir,
    () => {},
  );
  try {
    expect(session.project.generations.toJSON()).toEqual({ gen_1: record });
  } finally {
    await session.dispose();
  }
});

it("keeps the live generation records when the canvas is loaded from disk", async () => {
  const fixture = await withRecord();
  const path = join(fixture.projectDir, "canvas.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.title = "Changed outside";
  await writeFile(path, JSON.stringify(manifest));
  await reloadDisk(fixture.session);
  expect(fixture.session.project.meta.get("title")).toBe("Changed outside");
  expect(fixture.session.project.generations.toJSON()).toEqual({
    gen_1: record,
  });
});
