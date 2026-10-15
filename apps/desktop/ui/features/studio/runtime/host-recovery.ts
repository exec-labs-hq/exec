interface Ports {
  isLive: () => boolean;
  /** A live, non-cleanup session that is stale and showing reconnecting. */
  canRecover: () => boolean;
  /** The lost epoch's open flight, when one is still running. */
  pendingOpen: () => Promise<void> | null;
  recover: () => Promise<void>;
}

/**
 * One merged ready-recovery task. When the lost epoch's open is still in flight it waits for
 * that exact flight to settle and THEN starts a fresh authoritative open: joining the old
 * single-flight would leave the session reconnecting forever. Each loop turn consumes exactly
 * one ready, so a recovery that makes no progress can never spin on the same ready.
 */
export function createHostRecovery(ports: Ports) {
  let task: Promise<void> | null = null;
  let readySeen = false;
  let fenced = false;
  async function run(): Promise<void> {
    try {
      for (;;) {
        await ports.pendingOpen()?.catch(() => undefined);
        if (fenced || !readySeen) return;
        readySeen = false;
        if (!ports.isLive() || !ports.canRecover()) continue;
        try {
          await ports.recover();
        } catch {
          // a failed open already moved the session to failed (manual Try again)
        }
      }
    } finally {
      task = null; // cleared synchronously so a ready right after exit starts a new task
    }
  }
  return {
    /** A new loss: recovery must wait for the next ready. */
    lost(): void {
      readySeen = false;
    },
    /** Duplicate ready events merge into the running task. */
    ready(): void {
      if (fenced) return;
      readySeen = true;
      task ??= run();
    },
    /** Cleanup or retirement: queued recovery never starts. */
    fence(): void {
      fenced = true;
      readySeen = false;
    },
  };
}
