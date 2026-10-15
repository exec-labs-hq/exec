import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { expect } from "vitest";
import { readProject } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import type { ProjectDoc } from "@exec-studio/sync";
import { saveCache } from "../src/cache";

const EXPECTED_SHA1: Record<string, string> = {
  "canvas.json": "814ae064e29b32fd03237281d539a7c4cc0bfe94",
  "pages/001-page-1.jsonl": "9b340289aaf4e0ab0617de78db9bcd1bcb13116b",
};

/** Copies acknowledged canonical bytes only; the supplied source remains read-only. */
export async function nativeNodesCopy(source: string) {
  if (!isAbsolute(source)) throw new Error("Diagnostic fixture must be absolute");
  const selected = await readProject(source);
  try {
    expect(selected.project.nodes.size).toBe(2002);
    expect(selected.project.media.size).toBe(0);
    expect(selected.project.generations.size).toBe(0);
    expect(selected.conflicts).toEqual([]);
    expect(Object.keys(selected.fileHashes).sort()).toEqual(Object.keys(EXPECTED_SHA1).sort());
    const files = new Map<string, Uint8Array>();
    for (const file of Object.keys(selected.fileHashes)) {
      const bytes = await readBytes(source, file, 32 * 1024 * 1024);
      expect(bytes).toBeDefined();
      expect(createHash("sha1").update(bytes!).digest("hex")).toBe(EXPECTED_SHA1[file]);
      files.set(file, bytes!);
    }
    const root = await realpath(await mkdtemp(join(tmpdir(), "exec-host-observation-")));
    const dir = join(root, "canvas");
    const wiringDir = join(root, "wiring");
    const blobDir = join(root, "blobs");
    try {
      await Promise.all([mkdir(dir), mkdir(wiringDir), mkdir(blobDir)]);
      for (const [file, bytes] of files) {
        await mkdir(dirname(join(dir, file)), { recursive: true });
        await writeFile(join(dir, file), bytes, { flag: "wx", mode: 0o600 });
      }
      async function assertUnchanged() {
        for (const [file, bytes] of files) {
          expect(await readBytes(source, file, 32 * 1024 * 1024)).toEqual(bytes);
          expect(await readBytes(dir, file, 32 * 1024 * 1024)).toEqual(bytes);
        }
      }
      async function prepareCache(project: ProjectDoc) {
        await saveCache(wiringDir, project, selected.fileHashes);
        // Only the private recovery fixture is newer; this is an admission control, not a timer.
        const future = new Date(Date.now() + 5000);
        await utimes(join(wiringDir, "local", "ydoc.bin"), future, future);
      }
      return {
        dir, wiringDir, blobDir, assertUnchanged, prepareCache,
        canonicalClock: selected.project.meta.get("clock"),
        canonicalBytes: [...files.values()].reduce((sum, bytes) => sum + bytes.length, 0),
        cleanup: () => rm(root, { recursive: true, force: true }),
      };
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  } finally {
    selected.project.doc.destroy();
  }
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
