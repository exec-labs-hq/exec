import type { Autosave } from "./autosave";
import type { PreviewJob } from "./preview-job";

export interface ClosePorts {
  autosave: Autosave;
  preview: PreviewJob;
  settleText: () => Promise<void>;
  settleCache: () => Promise<void>;
  cache: () => Promise<void>;
  destroy: () => void;
}

export interface CloseSettlement {
  failed: boolean;
  finish: Promise<void>;
}

/**
 * Settles durable text and recovery state first, then returns `finish` so derived preview
 * encoding can complete off the host dispatch tail before tearing down session resources.
 */
export async function beginCloseSession(
  ports: ClosePorts,
  discard: boolean,
): Promise<CloseSettlement> {
  let failure: unknown;
  const discardedPreview = discard ? ports.preview.close(true) : undefined;
  void discardedPreview?.catch(() => undefined);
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
    ports.autosave.stop();
  }
  const finish = (async () => {
    try {
      await (discardedPreview ?? ports.preview.close(false));
    } finally {
      ports.destroy();
    }
    if (failure !== undefined) throw failure;
  })();
  void finish.catch(() => undefined);
  return { failed: failure !== undefined, finish };
}

/** Folder deletion waits for existing writers; explicit discard never starts a save. */
export async function closeSession(
  ports: ClosePorts,
  discard: boolean,
): Promise<void> {
  const { finish } = await beginCloseSession(ports, discard);
  await finish;
}
