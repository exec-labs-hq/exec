import { expect, it } from "vitest";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { writer, writing } from "./blob-writer-fixture";
import { BlobExchange } from "../src/blobs";
import { hostFixture } from "./fixtures";

it("admits at most sixteen simultaneous output files including unpublished writers", async () => {
  const fixture = await hostFixture();
  const exchange = new BlobExchange(fixture.runtime.projects);
  const results = await Promise.allSettled(
    Array.from({ length: 17 }, (_, index) =>
      exchange.send(fixture.projectId, { index }),
    ),
  );
  const admitted = results.filter((result) => result.status === "fulfilled");
  const refused = results.filter((result) => result.status === "rejected");
  expect(admitted).toHaveLength(16);
  expect(refused).toHaveLength(1);
  expect(refused[0]).toMatchObject({
    status: "rejected",
    reason: { code: "busy" },
  });
});

it("preserves a replacement owner when the original writer fails", async () => {
  const fixture = await writer();
  writing.afterWrite = async () => {
    await fs.rename(writing.target, fixture.original());
    await fs.writeFile(writing.target, "replacement owner");
    throw new Error("synthetic write failure");
  };
  await expect(fixture.send()).rejects.toThrow();
  expect(await fs.readFile(writing.target, "utf8")).toBe("replacement owner");
  expect(await fs.readFile(fixture.original(), "utf8")).toBe(fixture.bytes);
});

it("refuses publication after a same-byte inode replacement", async () => {
  const fixture = await writer();
  writing.beforeSync = async () => {
    await fs.rename(writing.target, fixture.original());
    await fs.writeFile(writing.target, fixture.bytes);
  };
  await expect(fixture.send()).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  expect(await fs.readFile(writing.target, "utf8")).toBe(fixture.bytes);
});

it("refuses a post-write symlink without unlinking the symlink or outside target", async () => {
  const fixture = await writer();
  const outside = join(fixture.root, "outside-owner");
  await fs.writeFile(outside, fixture.bytes);
  writing.beforeSync = async () => {
    await fs.rename(writing.target, fixture.original());
    await fs.symlink(outside, writing.target);
  };
  await expect(fixture.send()).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  expect((await fs.lstat(writing.target)).isSymbolicLink()).toBe(true);
  expect(await fs.readFile(outside, "utf8")).toBe(fixture.bytes);
});

it("refuses publication under a replaced ancestor and preserves the new owner's file", async () => {
  const fixture = await writer();
  writing.beforeSync = async () => {
    await fs.rename(fixture.blobDir, fixture.original());
    await fs.mkdir(fixture.blobDir);
    await fs.writeFile(writing.target, "replacement owner");
  };
  await expect(fixture.send()).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  expect(await fs.readFile(writing.target, "utf8")).toBe("replacement owner");
});

it("does not treat an inspection failure as consumption or release file capacity", async () => {
  const fixture = await writer();
  const accepted = await Promise.all(
    Array.from({ length: 16 }, () => fixture.send()),
  );
  const retained = join(fixture.blobDir, accepted[0].file);
  writing.beforeStat = async (path) => {
    if (path === retained)
      throw Object.assign(new Error("synthetic denied inspection"), {
        code: "EACCES",
      });
  };
  await expect(fixture.send()).rejects.toMatchObject({ code: "unavailable" });
  writing.beforeStat = undefined;
  expect((await fs.readdir(fixture.blobDir)).length).toBe(16);
  await expect(fixture.send()).rejects.toMatchObject({ code: "busy" });
});

it("releases a failed unpublished reservation before accepting new writers", async () => {
  const fixture = await writer();
  writing.afterWrite = async () => {
    throw new Error("synthetic write failure");
  };
  await expect(fixture.send()).rejects.toThrow();
  const accepted = await Promise.all(
    Array.from({ length: 16 }, () => fixture.send()),
  );
  expect(accepted).toHaveLength(16);
  expect((await fs.readdir(fixture.blobDir)).length).toBe(16);
  await expect(fixture.send()).rejects.toMatchObject({ code: "busy" });
});

it("coalesces simultaneous pruning without freeing sixteen unpublished replacements", async () => {
  const fixture = await writer();
  const originals = await Promise.all(
    Array.from({ length: 16 }, () => fixture.send()),
  );
  await Promise.all(
    originals.map(({ file }) => fs.unlink(join(fixture.blobDir, file))),
  );
  const next = await Promise.allSettled(
    Array.from({ length: 17 }, () => fixture.send()),
  );
  expect(next.filter((result) => result.status === "fulfilled")).toHaveLength(
    16,
  );
  expect(next.filter((result) => result.status === "rejected")).toEqual([
    expect.objectContaining({
      reason: expect.objectContaining({ code: "busy" }),
    }),
  ]);
  expect((await fs.readdir(fixture.blobDir)).length).toBe(16);
});
