import {
  drainPendingTerminalOutput,
  terminalOwner,
  writeOrBufferTerminalOutput,
} from './terminalRuntime.js';
import { terminalStreamOffset } from './terminalStreamOffsets.js';

/**
 * A running terminal moving between windows. The process stays where it is, in native code, and any
 * window can drive it by id; only what this window had drawn has to travel.
 */
export interface TerminalHandoff {
  readonly wireId: string;
  /** Escape sequences that redraw what the giving window showed. Empty when it showed nothing. */
  readonly screen: string;
  /** How much of the terminal's output `screen` reflects; the taker joins the stream from there. */
  readonly offset: number | null;
}

/**
 * What a new window needs to take this terminal over, or null when no process is running for it.
 * Reads only: nothing changes until `keepTerminalOnRelease`, so a hand-over that fails costs nothing.
 */
export async function captureTerminalHandoff(threadId: string, slotId: string): Promise<TerminalHandoff | null> {
  const before = terminalOwner.snapshot(threadId, slotId);
  if (before?.state !== 'live' || !before.wireId) return null;
  const { wireId } = before;
  // Loaded on demand: xterm stays out of the boot bundle, and a window that never drew has nothing to give.
  const { serializeTerminalScreen } = await import('./terminalXterm.js');
  const { screen, offset } = await serializeTerminalScreen(threadId, slotId, () => terminalStreamOffset(wireId));
  const after = terminalOwner.snapshot(threadId, slotId);
  return after?.state === 'live' && after.wireId === wireId ? { wireId, screen, offset } : null;
}

/** The process outlives this window's views: releasing the last one detaches instead of ending it. */
export function keepTerminalOnRelease(threadId: string, slotId: string): void {
  terminalOwner.keepProcessOnRelease(threadId, slotId);
}

/**
 * Makes the next view of this slot join the handed-over process, starting from the given screen and
 * taking the stream from where that screen ends.
 * Safe to repeat for one hand-over: a second call replaces the replay instead of doubling it.
 */
export function adoptTerminalHandoff(threadId: string, slotId: string, handoff: TerminalHandoff): void {
  terminalOwner.adopt(threadId, slotId, { wireId: handoff.wireId, offset: handoff.offset });
  drainPendingTerminalOutput(threadId, slotId);
  if (handoff.screen) writeOrBufferTerminalOutput(threadId, slotId, new TextEncoder().encode(handoff.screen));
}
