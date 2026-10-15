import { randomUUID, createHash } from "node:crypto";
import { writeFile, readFile, symlink, access } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BlobExchange } from "../src/blobs";
import { hostFixture } from "./fixtures";

it("round-trips only bound JSON files and removes corrupt payloads", async () => {
  const fixture = await hostFixture();
  const exchange = new BlobExchange(fixture.runtime.projects);
  const marker = await exchange.send(fixture.projectId, { answer: 42 });
  expect(await readFile(join(fixture.blobDir, marker.file), "utf8")).toBe(
    '{"answer":42}',
  );
  expect(await exchange.receive(marker)).toEqual({ answer: 42 });
  await expect(
    access(join(fixture.blobDir, marker.file)),
  ).rejects.toMatchObject({ code: "ENOENT" });
  const file = randomUUID();
  await writeFile(join(fixture.blobDir, file), "{}");
  await expect(
    exchange.receive({
      file,
      projectId: fixture.projectId,
      bytes: 2,
      sha256: "0".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(access(join(fixture.blobDir, file))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("cleans a known UUID capability even if its marker validation fails", async () => {
  const fixture = await hostFixture();
  const exchange = new BlobExchange(fixture.runtime.projects);
  const file = randomUUID();
  await writeFile(join(fixture.blobDir, file), "{}");
  await expect(
    exchange.receive({
      file,
      projectId: fixture.projectId,
      bytes: -1,
      sha256: "0".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(access(join(fixture.blobDir, file))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("refuses traversal and symlink files without reading their targets", async () => {
  const fixture = await hostFixture();
  const exchange = new BlobExchange(fixture.runtime.projects);
  const outside = join(fixture.root, "outside.json");
  await writeFile(outside, "{}");
  const file = randomUUID();
  await symlink(outside, join(fixture.blobDir, file));
  const sha256 = createHash("sha256").update("{}").digest("hex");
  await expect(
    exchange.receive({ file, projectId: fixture.projectId, bytes: 2, sha256 }),
  ).rejects.toThrow();
  await expect(
    exchange.receive({
      file: "../outside.json",
      projectId: fixture.projectId,
      bytes: 2,
      sha256,
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(await readFile(outside, "utf8")).toBe("{}");
});
