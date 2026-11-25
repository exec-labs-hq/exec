import type { StudioSession } from "./project-session.js";

export type WorkspaceCleanupStatus = "closing" | "failed" | undefined;

export interface Entry {
  session: StudioSession;
  /** closed: native client closed and session retired; kept until tab close, lifetime change or retirement. */
  state: "active" | "cleanup" | "closed";
  title: string;
  /** Captured from the tab at creation; never rewritten. */
  threadId: string;
  failed: boolean;
  /** Set when a workspace operation dooms a matching active or cleanup entry: keep it retired, never reopen. */
  retain: boolean;
}
interface Ports {
  entries: Map<string, Entry>;
  isRetired: () => boolean;
  notify: () => void;
}

/**
 * Cohesive lifecycle helpers over the provider's ONE entry map. The only close
 * owner is each session's existing single-flight close(); nothing here retries.
 */
export function createEntryCleanup({ entries, isRetired, notify }: Ports) {
  /** Exact-entry close shared by lifetime cleanup, manual Try again and settlement. */
  async function close(projectId: string, entry: Entry): Promise<boolean> {
    if (entry.state === "closed") return true;
    entry.failed = false;
    notify();
    try {
      await entry.session.close();
    } catch {
      if (!isRetired() && entries.get(projectId) === entry) {
        entry.failed = true;
        notify();
      }
      return false;
    }
    if (isRetired()) return false;
    if (entries.get(projectId) === entry) {
      if (entry.retain) entry.state = "closed";
      else entries.delete(projectId);
    }
    entry.session.retire();
    notify();
    return true;
  }
  const fence = (entry: Entry) => {
    entry.state = "cleanup";
    entry.session.pauseForCleanup();
  };
  return {
    close,
    status(projectId: string, threadId: string): WorkspaceCleanupStatus {
      const entry = entries.get(projectId);
      if (entry?.state === "cleanup" && !entry.retain && entry.threadId === threadId)
        return entry.failed ? "failed" : "closing";
    },
    /** Same-account lifetime change: drop closed entries, pause active ones, close each once. */
    pauseCurrent() {
      for (const [id, entry] of [...entries])
        if (entry.state === "closed") entries.delete(id);
      for (const [id, entry] of [...entries]) {
        if (entry.state !== "active") continue;
        fence(entry);
        void close(id, entry);
      }
    },
    /** Before an authorized archive/delete: every matching active or cleanup entry must close. */
    async settleThreads(threadIds: ReadonlySet<string>): Promise<boolean> {
      if (isRetired()) return false;
      const matching = [...entries].filter(([, e]) => threadIds.has(e.threadId));
      for (const [, entry] of matching) {
        // Every matching entry, active or already cleanup, stays retired after its
        // confirmed close so a still-rendered pane cannot reopen the doomed directory.
        // Set before awaiting: an in-flight lifetime cleanup reads it on completion.
        if (entry.state !== "closed") entry.retain = true;
        if (entry.state === "active") fence(entry); // only active input needs fencing
      }
      const results = await Promise.all(matching.map(([id, e]) => close(id, e)));
      return !isRetired() && results.every(Boolean);
    },
    /** Navigation: settle active entries only; cleanup entries never block leaving. */
    async settleActive(): Promise<boolean> {
      if (isRetired()) return true;
      const active = [...entries.values()].filter((e) => e.state === "active");
      const results = await Promise.all(active.map(settleOne));
      notify();
      return results.every(Boolean);
    },
    async retry(projectId: string): Promise<void> {
      const entry = entries.get(projectId);
      if (isRetired() || !entry?.failed) return;
      if (entry.state === "cleanup") await close(projectId, entry);
      else {
        await settleOne(entry);
        notify();
      }
    },
  };
  async function settleOne(entry: Entry): Promise<boolean> {
    try {
      await entry.session.settle();
      entry.failed = false;
      return true;
    } catch {
      entry.failed = !isRetired();
      return false;
    }
  }
}
