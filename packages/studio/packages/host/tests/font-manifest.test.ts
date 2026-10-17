import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostRuntime } from "../src/runtime";
import { parseArgs } from "../src/protocol";
import { probePayloadAllocations } from "./payload-allocation-probe";
import { fontManager } from "@exec-studio/core/text/fonts";

const rootDirs: string[] = [];
let host: HostRuntime;
const base = {
  families: [{ family: "Example", styles: ["Regular"] }],
  files: [
    {
      fontId: "font_example",
      file: "example.sfnt",
      family: "Example",
      style: "Regular",
      faceIndex: 0,
    },
  ],
};
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

beforeEach(() => {
  host = new HostRuntime({ emit: () => undefined });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await host.shutdown();
  await Promise.all(
    rootDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function exchange(bytes = Buffer.from(JSON.stringify(base))) {
  const root = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), "canvas-fonts-")),
  );
  rootDirs.push(root);
  const fontDir = join(root, "fonts");
  await fs.mkdir(fontDir);
  const file = randomUUID();
  await fs.writeFile(join(fontDir, file), bytes, { mode: 0o600, flag: "wx" });
  return {
    root,
    fontDir,
    manifest: { file, bytes: bytes.length, sha256: hash(bytes) },
  };
}

const set = (args: {
  fontDir: string;
  manifest: { file: string; bytes: number; sha256: string };
}) =>
  host.dispatch("fonts.set", {
    fontDir: args.fontDir,
    manifest: args.manifest,
  });

function onFirstRead(mutation: () => Promise<void>) {
  const original = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    const handle = await original(...args);
    const read = handle.read.bind(handle) as (
      buffer: Buffer,
      offset: number,
      length: number,
      position: number | null,
    ) => Promise<{ bytesRead: number; buffer: Buffer }>;
    let first = true;
    Object.defineProperty(handle, "read", {
      value: async (
        buffer: Buffer,
        offset: number,
        length: number,
        position: number | null,
      ) => {
        if (first) {
          first = false;
          await mutation();
        }
        return read(buffer, offset, length, position);
      },
    });
    return handle;
  });
}

it("retains inline compatibility and strict standalone face zero", async () => {
  const fontDir = "/private/tmp/fonts";
  await expect(
    host.dispatch("fonts.set", { fontDir, ...base }),
  ).resolves.toEqual({});
  expect(() =>
    parseArgs("fonts.set", { fontDir, ...base, manifest: {} }),
  ).toThrow();
  expect(() =>
    parseArgs("fonts.set", { fontDir, ...base, unexpected: true }),
  ).toThrow();
  expect(() =>
    parseArgs("fonts.set", {
      fontDir,
      ...base,
      files: [{ ...base.files[0], faceIndex: 1 }],
    }),
  ).toThrow();
});

it("installs a real catalog larger than an NDJSON frame before any project opens", async () => {
  const family = "F".repeat(256),
    style = "S".repeat(256);
  const catalog = {
    families: [{ family, styles: [style] }],
    files: Array.from({ length: 9000 }, (_, i) => ({
      fontId: `font_${i}`,
      file: `${i}.sfnt`,
      family,
      style,
      faceIndex: 0,
    })),
  };
  const args = await exchange(Buffer.from(JSON.stringify(catalog)));
  expect(args.manifest.bytes).toBeGreaterThan(4 * 1024 * 1024);
  const loader = vi.spyOn(fontManager, "setHostFontLoader");
  await expect(set(args)).resolves.toEqual({});
  expect(loader).toHaveBeenCalledTimes(1);
  expect(host.projects.sessions.size).toBe(0);
  await expect(
    fs.lstat(join(args.fontDir, args.manifest.file)),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["digest", "length", "utf8", "json", "schema", "face"])(
  "refuses %s and preserves the prior loader",
  async (kind) => {
    await host.dispatch("fonts.set", {
      fontDir: "/private/tmp/old-fonts",
      ...base,
    });
    const loader = vi.spyOn(fontManager, "setHostFontLoader");
    let bytes = Buffer.from(JSON.stringify(base));
    if (kind === "utf8") bytes = Buffer.from([0xff, 0xfe]);
    if (kind === "json") bytes = Buffer.from("{}");
    if (kind === "schema")
      bytes = Buffer.from(JSON.stringify({ ...base, unexpected: true }));
    if (kind === "face")
      bytes = Buffer.from(
        JSON.stringify({
          ...base,
          files: [{ ...base.files[0], faceIndex: 1 }],
        }),
      );
    const args = await exchange(bytes);
    if (kind === "digest") args.manifest.sha256 = "0".repeat(64);
    if (kind === "length") args.manifest.bytes++;
    await expect(set(args)).rejects.toMatchObject({
      code: "invalid_arguments",
    });
    expect(loader).not.toHaveBeenCalled();
    await expect(
      fs.lstat(join(args.fontDir, args.manifest.file)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("checks declared size before allocating a read buffer", async () => {
  const args = await exchange();
  args.manifest.bytes++;
  const allocations = probePayloadAllocations();
  await expect(set(args)).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(allocations).toEqual([]);
});

it("refuses an exchanged symlink without unlinking its target or the symlink", async () => {
  const args = await exchange();
  const target = join(args.fontDir, args.manifest.file);
  const face = join(args.fontDir, "example.sfnt");
  await fs.rename(target, face);
  await fs.symlink(face, target);
  await expect(set(args)).rejects.toMatchObject({ code: "invalid_arguments" });
  expect((await fs.lstat(target)).isSymbolicLink()).toBe(true);
  expect((await fs.readFile(face)).length).toBe(args.manifest.bytes);
});

it("refuses inode replacement while preserving the replacement owner's file", async () => {
  const args = await exchange();
  const target = join(args.fontDir, args.manifest.file);
  const replacement = Buffer.from("replacement owner");
  onFirstRead(async () => {
    await fs.rename(target, join(args.fontDir, "original.sfnt"));
    await fs.writeFile(target, replacement);
  });
  await expect(set(args)).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(await fs.readFile(target)).toEqual(replacement);
});

it("refuses ancestor replacement and never cleans the new directory's file", async () => {
  const args = await exchange();
  const replacement = Buffer.from("replacement owner");
  onFirstRead(async () => {
    await fs.rename(args.fontDir, join(args.root, "original"));
    await fs.mkdir(args.fontDir);
    await fs.writeFile(join(args.fontDir, args.manifest.file), replacement);
  });
  await expect(set(args)).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(await fs.readFile(join(args.fontDir, args.manifest.file))).toEqual(
    replacement,
  );
});

it("refuses trailing growth and consumes only its own admitted UUID inode", async () => {
  const args = await exchange();
  onFirstRead(() => fs.appendFile(join(args.fontDir, args.manifest.file), " "));
  await expect(set(args)).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(
    fs.lstat(join(args.fontDir, args.manifest.file)),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("refuses same-length changes even when changed bytes have the expected digest", async () => {
  const args = await exchange();
  const changed = Buffer.from(
    JSON.stringify(base).replace("Example", "Changed"),
  );
  expect(changed.length).toBe(args.manifest.bytes);
  args.manifest.sha256 = hash(changed);
  onFirstRead(() =>
    fs.writeFile(join(args.fontDir, args.manifest.file), changed),
  );
  await expect(set(args)).rejects.toMatchObject({ code: "invalid_arguments" });
});

it.each(["../example.sfnt", "example.sfnt", randomUUID().toUpperCase()])(
  "a malformed filename %s cannot remove a normalized font",
  async (file) => {
    const args = await exchange();
    const face = join(args.fontDir, "example.sfnt");
    await fs.writeFile(face, "normalized face");
    await expect(
      set({ ...args, manifest: { ...args.manifest, file } }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(await fs.readFile(face, "utf8")).toBe("normalized face");
  },
);

it("does not publish a manifest after its host deadline expires during the read", async () => {
  const args = await exchange();
  const loader = vi.spyOn(fontManager, "setHostFontLoader");
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  onFirstRead(async () => {
    clock.mockReturnValue(now + 100);
  });
  await expect(
    host.dispatch(
      "fonts.set",
      { fontDir: args.fontDir, manifest: args.manifest },
      50,
    ),
  ).rejects.toMatchObject({ code: "timeout" });
  expect(loader).not.toHaveBeenCalled();
});


it("retains a large inline catalog that fits the complete frame", async () => {
  const entry = { ...base.files[0], family: "F".repeat(256), style: "S".repeat(256) };
  const args = { fontDir: "/private/tmp/fonts", ...base, files: Array(4000).fill(entry) };
  const frame = JSON.stringify({ t: "req", id: 1, op: "fonts.set", args }) + "\n";
  expect(Buffer.byteLength(frame)).toBeGreaterThan(1024 * 1024);
  expect(Buffer.byteLength(frame)).toBeLessThan(4 * 1024 * 1024);
  await expect(host.dispatch("fonts.set", args)).resolves.toEqual({});
  expect(host.projects.sessions.size).toBe(0);
});

it.each(["families", "files"] as const)("retains the %s catalog count limit", (key) => {
  const value = key === "families" ? base.families[0] : base.files[0];
  const limit = key === "families" ? 10000 : 20000;
  const args = { fontDir: "/private/tmp/fonts", ...base, [key]: Array(limit).fill(value) };
  expect(() => parseArgs("fonts.set", args)).not.toThrow();
  expect(() => parseArgs("fonts.set", { ...args, [key]: Array(limit + 1).fill(value) })).toThrow();
});
