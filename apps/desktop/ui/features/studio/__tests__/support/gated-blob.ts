// A REAL-filesystem decode gate (no module mock): the blob is a named pipe, so the copied child's accepted
// `readFile(blob)` blocks in the kernel until release() opens the write end. This keeps one real exchanged-file decode
// outstanding with the actual copied code path, and works in the VM pool because it needs no builtin mocking.
// Ownership: release() is idempotent and bounded (5 s); if no reader ever arrives it unblocks its OWN pending writer open
// with a non-blocking read end, so no thread stays stuck. dispose() always releases first, then removes only its own path.
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { within } from "./native-host-owner.js";

export interface GatedBlob { readonly path: string; release(): Promise<void>; dispose(): Promise<void> }

/** Synchronous creation so it can run inside an injected `start`. POSIX only (mkfifo, discrete arguments, no shell). */
export function createGatedBlob(dir: string, name: string, content: string): GatedBlob {
  const path = join(dir, name);
  execFileSync("mkfifo", [path], { timeout: 5_000, stdio: "ignore" });
  let released: Promise<void> | null = null;
  const release = () => (released ??= (async () => {
    const pending = open(path, constants.O_WRONLY);                    // blocks until the decoder has opened its read end
    let handle;
    try { handle = await within(pending, 5_000, "gated blob reader"); }
    catch (error) {
      const unblock = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
      try { await (await pending).close(); } finally { await unblock.close(); }
      throw error;
    }
    try { await handle.writeFile(content); } finally { await handle.close(); }
  })());
  return {
    path,
    release,
    async dispose() {
      await release().catch(() => undefined);
      await rm(path, { force: true });
    },
  };
}
