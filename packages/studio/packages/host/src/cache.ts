import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { mergeGenerations } from "@exec-studio/project";
import { readBytes, safePath } from "@exec-studio/project/files";
import { projectDocFrom, type ProjectDoc } from "@exec-studio/sync";
import { ValidatedSessionDocument } from "./validated-session-document";
const MAX = 128 * 1024 * 1024;
/** The recovery copy belongs to this machine, in the canvas's never-committed `local/` folder. */
const CACHE_FILE = "local/ydoc.bin";
export async function saveCache(
  wiringDir: string,
  project: ProjectDoc,
  fileHashes: Record<string, string>,
) {
  const target = await safePath(wiringDir, CACHE_FILE, true);
  const payload = Buffer.from(Y.encodeStateAsUpdate(project.doc));
  const header = Buffer.from(
    JSON.stringify({
      v: 1,
      id: project.meta.get("id"),
      fileHashes,
      sha256: createHash("sha256").update(payload).digest("hex"),
    }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  if (payload.length + header.length + 4 > MAX)
    throw new Error("Canvas cache is too large");
  // Beside the target, so the committing rename stays inside one folder.
  const temp = `local/cache-${randomUUID()}`;
  const handle = await open(
    await safePath(wiringDir, temp),
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(Buffer.concat([length, header, payload]));
    await handle.sync();
    await handle.close();
    await safePath(wiringDir, CACHE_FILE);
    await rename(join(wiringDir, temp), target);
  } finally {
    await handle.close();
    await unlink(join(wiringDir, temp)).catch(() => undefined);
  }
}
export async function recoverCache(
  wiringDir: string,
  text: ProjectDoc,
  fileHashes: Record<string, string>,
  projectDir: string,
): Promise<ValidatedSessionDocument | undefined> {
  let candidate: ProjectDoc | undefined;
  try {
    const bytes = await readBytes(wiringDir, CACHE_FILE, MAX, true);
    if (!bytes || bytes.length < 5) return;
    const headerLength = Buffer.from(bytes).readUInt32BE(0);
    if (headerLength > 1024 * 1024 || headerLength + 4 >= bytes.length) return;
    const header = JSON.parse(
      Buffer.from(bytes.subarray(4, 4 + headerLength)).toString("utf8"),
    );
    const payload = bytes.subarray(4 + headerLength);
    if (
      header.v !== 1 ||
      header.id !== text.meta.get("id") ||
      JSON.stringify(Object.entries(header.fileHashes).sort()) !==
        JSON.stringify(Object.entries(fileHashes).sort()) ||
      header.sha256 !== createHash("sha256").update(payload).digest("hex")
    )
      return;
    const cacheTime = (await stat(await safePath(wiringDir, CACHE_FILE))).mtimeMs;
    for (const file of Object.keys(fileHashes))
      if ((await stat(await safePath(projectDir, file))).mtimeMs >= cacheTime)
        return;
    candidate = projectDocFrom(new Y.Doc());
    Y.applyUpdate(candidate.doc, payload);
    const matches = ["id", "root", "createdAt"].every(key => candidate!.meta.get(key) === text.meta.get(key));
    const schema = candidate.meta.get("schema");
    const legacy = schema === 2 && candidate.meta.get("presentation") === "sketch" && candidate.pages.length === 1;
    if (!matches || (!legacy && (schema !== 1 || candidate.meta.has("presentation")))) {
      candidate.doc.destroy();
      return;
    }
    if (legacy) {
      // This disk-only transition follows exact identity and file-hash checks.
      const recovered = candidate;
      recovered.doc.transact(() => {
        recovered.meta.set("schema", 1);
        recovered.meta.delete("presentation");
      });
    }
    // Saved history only grows, from this machine or a pull, so the copy takes what it lacks.
    mergeGenerations(candidate, text);
    return new ValidatedSessionDocument(candidate);
  } catch {
    candidate?.doc.destroy();
    return;
  }
}
