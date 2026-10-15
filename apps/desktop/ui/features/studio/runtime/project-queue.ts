import type { StudioHistoryState } from '../model/project-view.js';

export const MAX_PENDING_COMMITS = 128;
export const MAX_PENDING_BYTES = 128 * 1024 * 1024;
export interface PendingCommit {
  readonly update: Uint8Array;
  readonly label: string;
}
interface Options {
  push: (commit: PendingCommit) => Promise<StudioHistoryState>;
  isLive: () => boolean;
  getEpoch: () => number;
  onHistory: (history: StudioHistoryState) => void;
  onChange: () => void;
  onFailure: (reason: unknown) => void;
}

/** One finite push at a time; a failed head retains its exact bytes for retry. */
export function createProjectQueue(options: Options) {
  const entries: PendingCommit[] = [];
  let bytes = 0;
  let inFlight: Promise<void> | null = null;
  let disposed = false;
  let paused = false;
  const isLive = () => !disposed && options.isLive();

  function admit(update: Uint8Array, label: string): boolean {
    if (!isLive() || paused || entries.length >= MAX_PENDING_COMMITS || bytes + update.byteLength > MAX_PENDING_BYTES) return false;
    entries.push({ update, label });
    bytes += update.byteLength;
    options.onChange();
    return true;
  }
  function drain(): Promise<void> {
    if (inFlight) return inFlight;
    if (!isLive()) return Promise.reject(new Error('Canvas owner is no longer active'));
    const epoch = options.getEpoch();
    const isCurrent = () => isLive() && options.getEpoch() === epoch;
    paused = false;
    const task: Promise<void> = (async () => {
      try {
        while (entries.length && isCurrent()) {
          const head = entries[0];
          if (!head) break;
          const history = await options.push(head);
          if (!isCurrent()) return;
          // Admission never removes an in-flight head. Only its completed call
          // can release that owner's bytes and publish authoritative history.
          if (entries[0] !== head) throw new Error('Canvas pending owner changed');
          entries.shift();
          bytes -= head.update.byteLength;
          options.onHistory(history);
          options.onChange();
        }
      } catch (reason) {
        if (isCurrent()) {
          paused = true;
          options.onFailure(reason);
          options.onChange();
        }
        if (isCurrent()) throw reason;
      }
    })();
    inFlight = task;
    const release = () => { if (inFlight === task) inFlight = null; };
    void task.then(release, release);
    return task;
  }
  return {
    admit,
    drain,
    get count() { return entries.length; },
    get retainedBytes() { return bytes; },
    get paused() { return paused; },
    get pendingDrain() { return inFlight; },
    retained: (): readonly PendingCommit[] => entries.slice(),
    dispose() { disposed = true; entries.length = 0; bytes = 0; },
  };
}
