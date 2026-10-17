import { promises as fs } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { blob, digest, io } from "./blob-reader-fixture";
import { HostError } from "../src/errors";
import { probePayloadAllocations } from "./payload-allocation-probe";

it("round-trips bounded UTF-8 JSON and cleans only the consumed UUID inode", async () => {
  const fixture = await blob();
  await expect(fixture.exchange.receive(fixture.marker)).resolves.toEqual({
    answer: 42,
  });
  await expect(fs.lstat(fixture.target)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("the allocation probe records the reader's payload buffer", async () => {
  const fixture = await blob();
  const allocations = probePayloadAllocations();
  await fixture.exchange.receive(fixture.marker);
  expect(allocations).toEqual([fixture.marker.bytes + 1]);
});

it("checks exact declared descriptor size before allocating or reading payload bytes", async () => {
  const fixture = await blob(
    Buffer.from(JSON.stringify({ data: "a".repeat(1024 * 1024) })),
  );
  const allocations = probePayloadAllocations();
  await expect(
    fixture.exchange.receive({ ...fixture.marker, bytes: 2 }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(allocations).toEqual([]);
  expect(io.readSizes).toEqual([]);
  await expect(fs.lstat(fixture.target)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("reads at most admitted bytes plus one even if the file grows before its first read", async () => {
  const fixture = await blob(Buffer.from("{}"));
  io.beforeRead = () => fs.appendFile(fixture.target, " ".repeat(128 * 1024));
  await expect(fixture.exchange.receive(fixture.marker)).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  expect(io.bytesRead).toBeLessThanOrEqual(fixture.marker.bytes + 1);
  expect(Math.max(...io.readSizes)).toBeLessThanOrEqual(
    fixture.marker.bytes + 1,
  );
  await expect(fs.lstat(fixture.target)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("refuses same-length metadata changes even when the new bytes match the expected digest", async () => {
  const fixture = await blob(Buffer.from('{"answer":42}'));
  const changed = Buffer.from('{"answer":43}');
  io.beforeRead = async () => {
    await fs.writeFile(fixture.target, changed);
    const future = new Date(Date.now() + 100000);
    await fs.utimes(fixture.target, future, future);
  };
  await expect(
    fixture.exchange.receive({ ...fixture.marker, sha256: digest(changed) }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(fs.lstat(fixture.target)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("preserves an inode replacement encountered during a payload read", async () => {
  const fixture = await blob();
  const replacement = "replacement owner";
  io.beforeRead = async () => {
    await fs.rename(fixture.target, join(fixture.blobDir, "original"));
    await fs.writeFile(fixture.target, replacement);
  };
  await expect(fixture.exchange.receive(fixture.marker)).rejects.toThrow();
  expect(await fs.readFile(fixture.target, "utf8")).toBe(replacement);
});

it("preserves files beneath a replacement ancestor and refuses the changed directory", async () => {
  const fixture = await blob();
  io.beforeRead = async () => {
    await fs.rename(fixture.blobDir, join(fixture.root, "original-blobs"));
    await fs.mkdir(fixture.blobDir);
    await fs.writeFile(fixture.target, "replacement owner");
  };
  await expect(fixture.exchange.receive(fixture.marker)).rejects.toThrow();
  expect(await fs.readFile(fixture.target, "utf8")).toBe("replacement owner");
});

it("never uses a malformed marker to unlink a replacement pathname", async () => {
  const fixture = await blob();
  io.afterStat = async () => {
    await fs.rename(fixture.target, join(fixture.blobDir, "original"));
    await fs.writeFile(fixture.target, "replacement owner");
  };
  await expect(
    fixture.exchange.receive({ ...fixture.marker, bytes: -1 }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(await fs.readFile(fixture.target, "utf8")).toBe("replacement owner");
  expect(io.readSizes).toEqual([]);
});

it("cleans an admitted malformed ordinary file without allocating or reading it", async () => {
  const fixture = await blob();
  const allocations = probePayloadAllocations();
  await expect(
    fixture.exchange.receive({ ...fixture.marker, bytes: -1 }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(allocations).toEqual([]);
  expect(io.readSizes).toEqual([]);
  await expect(fs.lstat(fixture.target)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it.each([false, true])(
  "preserves symlinks for malformed=%s without reading outside the bound directory",
  async (malformed) => {
    const fixture = await blob();
    const outside = join(fixture.root, "outside.json");
    await fs.rename(fixture.target, outside);
    await fs.symlink(outside, fixture.target);
    await expect(
      fixture.exchange.receive({
        ...fixture.marker,
        bytes: malformed ? -1 : fixture.marker.bytes,
      }),
    ).rejects.toThrow();
    expect((await fs.lstat(fixture.target)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(outside, "utf8")).toBe('{"answer":42}');
    expect(io.readSizes).toEqual([]);
  },
);

it.each(["digest", "utf8", "json"])(
  "cleans the admitted inode after %s validation fails",
  async (kind) => {
    const bytes =
      kind === "utf8"
        ? Buffer.from([0xff])
        : kind === "json"
          ? Buffer.from("{")
          : Buffer.from("{}");
    const fixture = await blob(bytes);
    await expect(
      fixture.exchange.receive({
        ...fixture.marker,
        sha256: kind === "digest" ? "0".repeat(64) : fixture.marker.sha256,
      }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
    await expect(fs.lstat(fixture.target)).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

it("preserves a UUID file when its original deadline expired before inode admission", async () => {
  const fixture = await blob();
  const receive = () =>
    Reflect.apply(fixture.exchange.receive, fixture.exchange, [
      fixture.marker,
      () => {
        throw new HostError("timeout", "Canvas operation timed out.");
      },
    ]);
  await expect(receive()).rejects.toMatchObject({ code: "timeout" });
  expect(await fs.readFile(fixture.target, "utf8")).toBe('{"answer":42}');
  expect(io.readSizes).toEqual([]);
});

it("consumes the original envelope deadline during the read and cleans the admitted inode", async () => {
  const fixture = await blob();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  io.beforeRead = async () => {
    clock.mockReturnValue(now + 100);
  };
  const assertLive = () => {
    if (Date.now() > now + 50)
      throw new HostError("timeout", "Canvas operation timed out.");
  };
  await expect(
    Reflect.apply(fixture.exchange.receive, fixture.exchange, [
      fixture.marker,
      assertLive,
    ]),
  ).rejects.toMatchObject({ code: "timeout" });
  await expect(fs.lstat(fixture.target)).rejects.toMatchObject({
    code: "ENOENT",
  });
});
