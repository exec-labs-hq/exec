import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { safePath } from "@exec-studio/project/files";
import { HostError } from "./errors";

const sameFile = (left: Stats, right: Stats) => left.dev === right.dev && left.ino === right.ino;
const invalidMedia = () => new HostError("corrupt_media", "A project media file is missing or changed.");

interface CheckedMedia {
  file: string;
  bytes: number;
  hash: string;
}

export async function checkMediaContent(
  sourceDir: string,
  { file, bytes, hash }: CheckedMedia,
  check: () => Promise<void>,
  write?: (chunk: Uint8Array) => Promise<void>,
  invalid = invalidMedia,
): Promise<void> {
  await check();
  const { original, reader } = await (async () => {
    try {
      const source = await safePath(sourceDir, file);
      const original = await lstat(source);
      const reader = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      return { original, reader };
    } catch {
      throw invalid();
    }
  })();
  try {
    const opened = await reader.stat();
    if (!sameFile(opened, original) || !opened.isFile() || opened.size !== bytes) throw invalid();
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    const digest = createHash("sha1");
    let total = 0;
    for (;;) {
      await check();
      const { bytesRead } = await reader.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > bytes) throw invalid();
      const view = chunk.subarray(0, bytesRead);
      digest.update(view);
      await write?.(view);
    }
    if (total !== bytes || digest.digest("hex") !== hash) throw invalid();
    const current = await safePath(sourceDir, file).then((path) => lstat(path)).catch(() => undefined);
    if (!current || !sameFile(opened, current)) throw invalid();
  } finally {
    await reader.close();
  }
}

/** Copy a content-addressed file without buffering it or accepting a changed source pathname. */
export async function copyCheckedMedia(
  sourceDir: string,
  destination: string,
  media: CheckedMedia,
  check: () => Promise<void>,
  invalid = invalidMedia,
): Promise<void> {
  await check();
  const target = await safePath(destination, media.file, true);
  const writer = await open(
    target,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    await checkMediaContent(sourceDir, media, check, (chunk) => writer.writeFile(chunk), invalid);
    await writer.sync();
    if (!sameFile(await writer.stat(), await lstat(await safePath(destination, media.file)))) throw invalid();
    await check();
  } finally {
    await writer.close();
  }
}
