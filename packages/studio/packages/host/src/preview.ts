import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { safePath } from "@exec-studio/project/files";
export async function writePreview(dir: string, bytes: Uint8Array) {
  const target = await safePath(dir, "preview.png");
  const temp = await safePath(dir, `.preview-${randomUUID()}.tmp`);
  const handle = await open(
    temp,
    constants.O_CREAT |
      constants.O_EXCL |
      constants.O_WRONLY |
      constants.O_NOFOLLOW,
    0o644,
  );
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    await safePath(dir, "preview.png");
    await rename(temp, target);
  } finally {
    await handle.close();
    await unlink(temp).catch(() => undefined);
  }
}
