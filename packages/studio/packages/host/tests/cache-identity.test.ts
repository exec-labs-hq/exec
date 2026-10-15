import { expect, it } from "vitest";
import { readFile, writeFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { readProject } from "@exec-studio/project";
import * as Y from "yjs";
import { projectDocFrom } from "@exec-studio/sync";
import { recoverCache, saveCache } from "../src/cache";
import { hostFixture } from "./fixtures";

it("rejects a cache whose payload identity differs from its acknowledged text", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const foreign = projectDocFrom(new Y.Doc());
  Y.applyUpdate(
    foreign.doc,
    Y.encodeStateAsUpdate(fixture.session.project.doc),
  );
  foreign.meta.set("id", "cp_foreign");
  await saveCache(fixture.wiringDir, foreign, fixture.session.fileHashes);
  foreign.doc.destroy();
  const path = join(fixture.wiringDir, "local", "ydoc.bin");
  const bytes = await readFile(path);
  const size = bytes.readUInt32BE(0);
  const header = JSON.parse(bytes.subarray(4, size + 4).toString("utf8"));
  header.id = fixture.projectId;
  const encoded = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(encoded.length);
  await writeFile(
    path,
    Buffer.concat([length, encoded, bytes.subarray(size + 4)]),
  );
  const future = new Date(Date.now() + 5000);
  await utimes(path, future, future);
  const text = await readProject(fixture.projectDir);
  const recovered = await recoverCache(
    fixture.wiringDir,
    text.project,
    text.fileHashes,
    fixture.projectDir,
  );
  try {
    expect(recovered === undefined).toBe(true);
  } finally {
    recovered?.destroy();
    text.project.doc.destroy();
  }
});
