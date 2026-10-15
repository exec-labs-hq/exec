import type { Autosave } from "./autosave";
import type { PreviewJob } from "./preview-job";

interface ClosePorts {
  autosave: Autosave;
  preview: PreviewJob;
  settleText: () => Promise<void>;
  settleCache: () => Promise<void>;
  cache: () => Promise<void>;
  destroy: () => void;
}

/** Folder deletion waits for existing writers; explicit discard never starts a save. */
export async function closeSession(ports: ClosePorts, discard: boolean) {
  let failure: unknown;
  const preview = ports.preview.close();
  try {
    if (discard) {
      await Promise.allSettled([ports.autosave.settle(), ports.settleText()]);
      // An already running text save may enqueue a cache write before it settles.
      await ports.settleCache().catch(() => undefined);
    } else {
      try {
        await ports.autosave.flush();
      } catch (error) {
        failure = error;
      }
      try {
        await ports.cache();
      } catch (error) {
        failure ??= error;
      }
    }
  } finally {
    try {
      await preview;
    } finally {
      ports.autosave.stop();
      ports.destroy();
    }
  }
  if (failure) throw failure;
}
