import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { BlobExchange } from "../src/blobs";
import { hostFixture } from "./fixtures";

const writerIo = vi.hoisted(() => ({
  directory: "",
  target: "",
  afterWrite: undefined as (() => Promise<void>) | undefined,
  beforeSync: undefined as (() => Promise<void>) | undefined,
  beforeStat: undefined as ((path: string) => Promise<void>) | undefined,
  observe(handle: FileHandle, path: string): FileHandle {
    if (!this.directory || !path.startsWith(this.directory + "/"))
      return handle;
    this.target = path;
    const write = handle.writeFile.bind(handle);
    const sync = handle.sync.bind(handle);
    Object.defineProperty(handle, "writeFile", {
      value: async (...args: Parameters<typeof write>) => {
        await write(...args);
        const mutation = writing.afterWrite;
        writing.afterWrite = undefined;
        await mutation?.();
      },
    });
    Object.defineProperty(handle, "sync", {
      value: async () => {
        const mutation = writing.beforeSync;
        writing.beforeSync = undefined;
        await mutation?.();
        await sync();
      },
    });
    return handle;
  },
}));

export const writing = writerIo;

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) =>
      writerIo.observe(await actual.open(...args), String(args[0])),
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      await writerIo.beforeStat?.(String(args[0]));
      return actual.lstat(...args);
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
        writerIo.observe(await actual.promises.open(...args), String(args[0])),
      lstat: async (...args: Parameters<typeof actual.promises.lstat>) => {
        await writerIo.beforeStat?.(String(args[0]));
        return actual.promises.lstat(...args);
      },
    },
  };
});

afterEach(() => {
  writing.directory = writing.target = "";
  writing.afterWrite = writing.beforeSync = writing.beforeStat = undefined;
  vi.restoreAllMocks();
});

export async function writer() {
  const fixture = await hostFixture();
  writing.directory = fixture.blobDir;
  const exchange = new BlobExchange(fixture.runtime.projects);
  return {
    ...fixture,
    exchange,
    send: () => exchange.send(fixture.projectId, { answer: 42 }),
    original: () => join(fixture.root, "original-owned"),
    bytes: '{"answer":42}',
  };
}
