import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { BlobExchange } from "../src/blobs";
import { hostFixture } from "./fixtures";

const readerIo = vi.hoisted(() => {
  const state = {
    target: "",
    beforeRead: undefined as (() => Promise<void>) | undefined,
    afterStat: undefined as (() => Promise<void>) | undefined,
    readSizes: [] as number[],
    bytesRead: 0,
  };
  function observe(handle: FileHandle, path: string): FileHandle {
    if (path !== state.target) return handle;
    const read = handle.read.bind(handle) as (
      buffer: Buffer,
      offset: number,
      length: number,
      position: number | null,
    ) => Promise<{ bytesRead: number; buffer: Buffer }>;
    Object.defineProperty(handle, "read", {
      value: async (
        buffer: Buffer,
        offset: number,
        length: number,
        position: number | null,
      ) => {
        const mutation = state.beforeRead;
        state.beforeRead = undefined;
        await mutation?.();
        state.readSizes.push(length);
        const result = await read(buffer, offset, length, position);
        state.bytesRead += result.bytesRead;
        return result;
      },
    });
    return handle;
  }

  return Object.assign(state, { observe });
});

export const io = readerIo;

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) =>
      readerIo.observe(await actual.open(...args), String(args[0])),
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const result = await actual.lstat(...args);
      if (String(args[0]) === readerIo.target) {
        const mutation = readerIo.afterStat;
        readerIo.afterStat = undefined;
        await mutation?.();
      }
      return result;
    },
  };
});
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    promises: {
      ...actual.promises,
      open: async (...args: Parameters<typeof actual.promises.open>) =>
        readerIo.observe(await actual.promises.open(...args), String(args[0])),
      lstat: async (...args: Parameters<typeof actual.promises.lstat>) => {
        const result = await actual.promises.lstat(...args);
        if (String(args[0]) === readerIo.target) {
          const mutation = readerIo.afterStat;
          readerIo.afterStat = undefined;
          await mutation?.();
        }
        return result;
      },
    },
  };
});

afterEach(() => {
  readerIo.target = "";
  io.beforeRead = readerIo.afterStat = undefined;
  io.readSizes.length = 0;
  io.bytesRead = 0;
  vi.restoreAllMocks();
});

export const digest = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

export async function blob(bytes = Buffer.from('{"answer":42}')) {
  const fixture = await hostFixture();
  const file = randomUUID();
  const target = join(fixture.blobDir, file);
  await fs.writeFile(target, bytes, { mode: 0o600, flag: "wx" });
  readerIo.target = target;
  return {
    ...fixture,
    target,
    exchange: new BlobExchange(fixture.runtime.projects),
    marker: {
      file,
      projectId: fixture.projectId,
      bytes: bytes.length,
      sha256: digest(bytes),
    },
  };
}
