/**
 * What the agent has said during one turn, kept small however long the turn runs.
 *
 * Why: a task can run for hours and say thousands of things, but only the newest reply is ever read (to
 * speak or show it). Keeping every message until the turn ended grew with the length of the task. Here a
 * completed message replaces what came before it, and the words of a message that is still streaming are
 * dropped the moment it completes.
 */

/** Messages that are streaming but have not completed. A dropped event could otherwise leave them forever. */
export const MAX_OPEN_MESSAGES = 16;

export class TurnOutput {
  private reply: string | null = null;
  private readonly streaming = new Map<string, string>();

  /** Words of a message still being written. */
  delta(itemId: string, text: string): void {
    const soFar = this.streaming.get(itemId);
    this.streaming.set(itemId, `${soFar ?? ''}${text}`);
    if (soFar === undefined && this.streaming.size > MAX_OPEN_MESSAGES) {
      const oldest = this.streaming.keys().next().value;
      if (oldest !== undefined) this.streaming.delete(oldest);
    }
  }

  /** Current text of a message still being written when an adapter sends snapshots instead of deltas. */
  snapshot(itemId: string, text: string): void {
    const had = this.streaming.has(itemId);
    this.streaming.set(itemId, text);
    if (!had && this.streaming.size > MAX_OPEN_MESSAGES) {
      const oldest = this.streaming.keys().next().value;
      if (oldest !== undefined) this.streaming.delete(oldest);
    }
  }

  /** A whole message. It is the reply from now on, and its streamed words are no longer needed. */
  completed(itemId: string, text: string): void {
    this.reply = text;
    this.streaming.delete(itemId);
  }

  /** Words of one message still being written, so far. */
  itemText(itemId: string): string {
    return this.streaming.get(itemId) ?? '';
  }

  /** The newest completed message, or else the newest words still streaming, or nothing. */
  text(): string {
    return this.reply ?? [...this.streaming.values()].at(-1) ?? '';
  }

  /** How many messages are being held half written. For tests and diagnostics. */
  openMessages(): number {
    return this.streaming.size;
  }
}
