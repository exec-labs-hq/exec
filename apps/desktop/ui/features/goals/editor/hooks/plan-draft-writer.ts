/** Final Plan editor draft persistence policy.
 * When to write the draft, separated from how.
 *
 * This owns the policy - idle debounce, single-flight coalescing, and the gate
 * that stops a navigation from outrunning a pending write - and knows nothing
 * about Tauri, React, or plan.md. The caller supplies one `write` function.
 *
 * The separation exists because the policy is the part that can lose someone's
 * typing, and it should be provable on its own.
 */
import type { DraftState } from '../model/plan-status.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';

/** How long typing must pause before the draft is written. */
export const AUTOSAVE_IDLE_MS = 600;
/** Upper bound on how long a navigation intent waits for a pending write. */
export const FLUSH_TIMEOUT_MS = 5000;
/** How long `Saved` stays on screen before the slot goes quiet again. */
export const SAVED_VISIBLE_MS = 2000;

export const CONFLICT_COPY = "This plan changed. Your text is still here - retry to save it.";
export const STILL_SAVING_COPY = "Still saving your changes. Try again in a moment.";

/** Exact bytes and digest known to have settled on disk together. */
export interface SettledDraft {
  body: string;
  digest: string;
}

/**
 * How many writes one flush may issue before it gives up and re-arms.
 *
 * A drain must not be open-ended: someone typing continuously would keep it
 * dirty forever, and an unbounded loop inside a navigation gate is a hang, not
 * a save. Two passes covers the real case - one write plus whatever was typed
 * while it was in the air - and a third exists only so a slow disk does not
 * report failure for text that was about to land.
 */
export const MAX_FLUSH_PASSES = 3;

export interface DraftWriterPorts {
  /** Persist `body`, guarded by `expectedDigest`. Rejects on conflict. */
  write: (body: string, expectedDigest: string | null) => Promise<string>;
  /** Publish a new lifecycle state for the status slot. */
  onState: (state: DraftState) => void;
  /** Publish body changes the writer made itself, such as a restore. */
  onBody: (body: string) => void;
}

export interface DraftWriter {
  /** Adopt text known to be on disk at `digest`, with no write. */
  seed: (body: string, digest: string | null) => void;
  /** Record an edit and arm the idle write. */
  edit: (body: string) => void;
  /**
   * Settle any pending write. Concurrent callers share one write. Resolves to
   * the exact body and digest only when the newest draft is on disk; null means
   * it is not, whether because the write failed or typing outran the drain.
   */
  flush: () => Promise<SettledDraft | null>;
  /** False means the caller must not navigate; the text stays as typed. */
  requestLeave: () => Promise<boolean>;
  /**
   * Write `body` over whatever the person currently sees, guarded by
   * `expectedDigest`. Used for a trusted source such as an applied proposal or
   * a restore after a stopped turn.
   */
  replace: (body: string, expectedDigest: string | null, onFailure: string) => Promise<boolean>;
  digest: () => string | null;
  isDirty: () => boolean;
  /** Cancel every outstanding timer. Safe to call more than once. */
  dispose: () => void;
}

export function createDraftWriter(
  ports: DraftWriterPorts,
  options: { idleMs?: number; flushTimeoutMs?: number; savedVisibleMs?: number } = {},
): DraftWriter {
  const idleMs = options.idleMs ?? AUTOSAVE_IDLE_MS;
  const flushTimeoutMs = options.flushTimeoutMs ?? FLUSH_TIMEOUT_MS;
  const savedVisibleMs = options.savedVisibleMs ?? SAVED_VISIBLE_MS;

  // The exact text last known to be on disk, so dirtiness is a byte comparison
  // rather than a flag that can drift out of step with reality.
  let savedText = "";
  let draftText = "";
  let digest: string | null = null;
  let debounceTimer = 0;
  let savedNoticeTimer = 0;
  let inFlight: Promise<SettledDraft | null> | null = null;

  const armDebounce = (): void => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void flush(), idleMs);
  };

  const isDirty = (): boolean => draftText !== savedText;

  /**
   * Why the last flush did not reach a clean draft, in words the person can
   * act on. "Changed on disk" and "still catching up" need different responses,
   * so they must not share one message.
   */
  let lastFailure: string | null = null;

  /**
   * Publish a state, retiring any pending `Saved` notice first. Without this a
   * timer armed by an earlier save can fire later and paint `Saved` over a
   * draft that has since gone dirty or conflicted.
   */
  const emit = (state: DraftState): void => {
    if (state.kind !== "saved") clearTimeout(savedNoticeTimer);
    ports.onState(state);
  };

  const write = async (
    body: string,
    expectedDigest: string | null,
    onFailure: string,
  ): Promise<string | null> => {
    try {
      digest = await ports.write(body, expectedDigest);
      savedText = body;
      return digest;
    } catch (error) {
      const message = errorMessage(error, onFailure);
      lastFailure = message;
      emit({ kind: "conflict", message });
      return null;
    }
  };

  const flush = (): Promise<SettledDraft | null> => {
    clearTimeout(debounceTimer);
    if (inFlight) return inFlight;
    if (!isDirty()) {
      return Promise.resolve(digest ? { body: savedText, digest } : null);
    }

    lastFailure = null;
    emit({ kind: "saving" });
    const pending = (async () => {
      let result: string | null = digest;
      // Drain rather than write once. A keystroke that lands while a write is
      // in flight would otherwise attach to that older write and never rearm
      // its own, so `flush` would resolve having saved stale text. Every caller
      // of this promise is entitled to assume the newest draft reached disk.
      for (let pass = 0; pass < MAX_FLUSH_PASSES && isDirty(); pass += 1) {
        const body = draftText;
        result = await write(body, digest, CONFLICT_COPY);
        // A conflict is terminal: the draft stays dirty and the person decides.
        if (!result) return null;
      }
      if (isDirty()) {
        // Someone is still typing. This is not a failure and must not be shown
        // as one; re-arm the idle write and let the next pause finish the job.
        lastFailure = STILL_SAVING_COPY;
        emit({ kind: "dirty" });
        armDebounce();
        return null;
      }
      emit({ kind: "saved" });
      savedNoticeTimer = setTimeout(() => emit({ kind: "clean" }), savedVisibleMs);
      return result ? { body: savedText, digest: result } : null;
    })();

    inFlight = pending;
    void pending.finally(() => {
      if (inFlight === pending) inFlight = null;
    });
    return pending;
  };

  return {
    seed: (body, seedDigest) => {
      clearTimeout(debounceTimer);
      draftText = body;
      savedText = body;
      digest = seedDigest;
      lastFailure = null;
      emit({ kind: "clean" });
    },
    edit: (body) => {
      draftText = body;
      emit(isDirty() ? { kind: "dirty" } : { kind: "clean" });
      armDebounce();
    },
    flush,
    requestLeave: async () => {
      clearTimeout(debounceTimer);
      if (!isDirty()) return true;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          flush(),
          new Promise<null>((resolve) => {
            timeoutId = setTimeout(() => resolve(null), flushTimeoutMs);
          }),
        ]);
        // Cleanliness, not a truthy digest, is the thing navigation depends on.
        // A write can succeed for text that is already stale, and the timeout
        // branch resolves null while the write is still running.
        if (result && !isDirty()) return true;
        // Either the write failed, it outran its bound, or newer text is still
        // unsaved. All mean the same thing to the person - do not move, the
        // text is still here - but not for the same reason, so say which.
        emit({ kind: "conflict", message: lastFailure ?? STILL_SAVING_COPY });
        return false;
      } finally {
        clearTimeout(timeoutId);
      }
    },
    replace: async (body, expectedDigest, onFailure) => {
      clearTimeout(debounceTimer);
      const result = await write(body, expectedDigest, onFailure);
      if (!result) return false;
      draftText = body;
      lastFailure = null;
      ports.onBody(body);
      emit({ kind: "clean" });
      return true;
    },
    digest: () => digest,
    isDirty,
    dispose: () => {
      clearTimeout(debounceTimer);
      clearTimeout(savedNoticeTimer);
    },
  };
}

/** Timer handles differ between DOM and Node typings; normalise at the edge. */
function clearTimeout(handle: number | ReturnType<typeof globalThis.setTimeout> | undefined): void {
  if (handle !== undefined) globalThis.clearTimeout(handle as never);
}

function setTimeout(callback: () => void, ms: number): number {
  return globalThis.setTimeout(callback, ms) as unknown as number;
}
