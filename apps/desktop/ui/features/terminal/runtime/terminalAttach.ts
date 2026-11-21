import { onPtyData, onPtySync, ptySync, type PtySyncResult } from '../../../platform/tauri/terminal/pty.js';

/** The recent output of a terminal, and where in its stream that sits. */
export interface TerminalReplay {
  /** Absolute stream offsets, in bytes, of `bytes`. */
  readonly start: number;
  readonly end: number;
  readonly bytes: Uint8Array;
}

export interface TerminalJoin {
  /** Applies the replay. Called once, before any output that came after it. */
  onReplay: (replay: TerminalReplay) => void;
  /** Output after the replay, in order, none of it repeated. */
  onData: (chunk: Uint8Array) => void;
}

/**
 * The part of a replay a view has not yet seen. A view that starts from a screen already holds the
 * output up to `offset`; with no screen it takes everything. A screen older than the replay reaches
 * back loses what lies between, which is all the terminal still remembers.
 */
export function unseenReplay(replay: TerminalReplay, offset: number | null): Uint8Array {
  const from = offset === null ? replay.start : Math.min(Math.max(offset, replay.start), replay.end);
  return replay.bytes.subarray(from - replay.start);
}

/** How long to wait for the sync point to come back around through the event stream. */
const SYNC_WAIT_MS = 5_000;

export const decodeBase64 = (chunk: string): Uint8Array => Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0));

/**
 * Joins a terminal that is already running, without missing or repeating a byte.
 *
 * Output is a stream of events with no positions, so two views cannot otherwise agree where one
 * ends and the other begins. This listens first, then asks the terminal to mark a point in its
 * stream: the mark comes back in order between the events before it and the events after it. What
 * was heard before the mark is inside the replay it returns; what follows is new. Returns the
 * teardown for what it listens to.
 */
export async function joinTerminal(wireId: string, join: TerminalJoin): Promise<() => void> {
  const nonce = crypto.randomUUID();
  let phase: 'before' | 'held' | 'live' = 'before';
  const held: Uint8Array[] = [];
  let marked!: () => void;
  const markSeen = new Promise<void>((resolve) => { marked = resolve; });

  const unlistenSync = await onPtySync(wireId, (event) => {
    if (event.nonce !== nonce || phase !== 'before') return;
    phase = 'held';
    marked();
  });
  let unlistenData: (() => void) | undefined;
  const stop = (): void => { unlistenSync(); unlistenData?.(); };
  try {
    unlistenData = await onPtyData(wireId, (chunk) => {
      const bytes = decodeBase64(chunk);
      // Before the mark everything heard is already in the replay; after it, hold until that is applied.
      if (phase === 'held') held.push(bytes);
      else if (phase === 'live') join.onData(bytes);
    });
    const synced: PtySyncResult = await ptySync(wireId, nonce);
    await withTimeout(markSeen, SYNC_WAIT_MS);
    join.onReplay({ start: synced.start, end: synced.end, bytes: decodeBase64(synced.replay) });
    for (const chunk of held.splice(0)) join.onData(chunk);
    phase = 'live';
    return stop;
  } catch (error) {
    stop();
    throw error;
  }
}

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The terminal did not answer. Try again.')), ms);
    promise.then(() => { clearTimeout(timer); resolve(); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}
