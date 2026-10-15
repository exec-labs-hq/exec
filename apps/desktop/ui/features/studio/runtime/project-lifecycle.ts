import type { Editor } from "@exec-studio/core/editor";

interface Ports {
  isLive: () => boolean;
  getEditor: () => Editor | null;
  settleInput: () => void;
  getOpening: () => Promise<void> | null;
  getNativePending: () => Promise<unknown> | null;
  getPendingDrain: () => Promise<void> | null;
  drain: () => Promise<void>;
  needsRecovery: () => boolean;
  /**
   * Navigation may proceed: never started (owns no native work), or live, active,
   * ready, neither stale nor unsafe, and no pending native command. Not used by close.
   */
  isSettled: () => boolean;
  recover: () => Promise<void>;
  closeNative: () => Promise<unknown>;
}

const fenced = () => new Error("Canvas owner is no longer active");

/** Concurrent callers share one running task; its owner clears only itself. */
export function singleFlight(work: () => Promise<void>) {
  let pending: Promise<void> | null = null;
  return {
    run(): Promise<void> {
      if (pending) return pending;
      const task = work();
      pending = task;
      const release = () => {
        if (pending === task) pending = null;
      };
      void task.then(release, release);
      return task;
    },
    get pending() {
      return pending;
    },
  };
}

/** Leaving and closing share the one session queue and native command owner. */
export function createProjectLifecycle(ports: Ports) {
  let closing: Promise<void> | null = null;

  /** Settle old work without publishing it, then retry exact admitted bytes. */
  async function quiesce(): Promise<void> {
    await ports.getOpening()?.catch(() => undefined);
    if (!ports.isLive()) throw fenced();
    ports.getEditor()?.cancelNodePreviews();
    ports.settleInput();
    await Promise.allSettled([
      ports.getNativePending(),
      ports.getPendingDrain(),
    ]);
  }
  async function drainAdmitted(): Promise<void> {
    await ports.drain();
    if (!ports.isLive()) throw fenced();
  }
  function close(discard = false): Promise<void> {
    if (closing) return closing;
    if (!ports.isLive()) return Promise.reject(fenced());
    const task = (async () => {
      if (discard) {
        await ports.getOpening()?.catch(() => undefined);
        if (!ports.isLive()) throw fenced();
        await Promise.allSettled([ports.getNativePending(), ports.getPendingDrain()]);
        if (!ports.isLive()) throw fenced();
      } else {
        await quiesce();
        if (ports.needsRecovery()) await ports.recover();
        await drainAdmitted();
      }
      await ports.closeNative();
    })();
    closing = task;
    const release = () => { if (closing === task) closing = null; };
    void task.then(release, release);
    return task;
  }
  return {
    /** Cancel previews and record completed input; false when that threw. */
    settleLive(): boolean {
      try {
        ports.getEditor()?.cancelNodePreviews();
        ports.settleInput();
        return true;
      } catch {
        return false;
      }
    },
    /** Refuses when fenced, bytes cannot be drained, or the owner is not settled. */
    async settle(): Promise<void> {
      if (!ports.isLive()) throw fenced();
      await quiesce();
      await drainAdmitted();
      if (!ports.isSettled()) throw new Error("Canvas owner is not ready to leave");
    },
    /** One shared close: recover only when needed, drain, then native close. */
    close: () => close(),
    /** Explicit Ignore: wait for owned work, then release without replaying unwanted edits. */
    discard: () => close(true),
  };
}
