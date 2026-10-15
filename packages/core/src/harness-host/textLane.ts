import type { AdapterEvent } from './adapter.js';
import type { HarnessEvent } from './protocol.js';

/**
 * Visible assistant text and reasoning, delivered without gaps and without stalling anyone.
 *
 * The outbound pipe admits one frame at a time and serves transient frames last,
 * so a delta offered while anything else is queued is refused. Those refusals
 * were discarded, which is why live text arrived in chunks or not at all under
 * load.
 *
 * Making the lane block the producer was considered and rejected. Control
 * frames, approvals, and interrupts share that pipe, so pausing a vendor
 * process to preserve a character trades a cosmetic defect for a liveness one.
 *
 * Assistant text is append-only, so concatenation is lossless coalescing: a
 * refused fragment is held, merged with whatever follows it for the same
 * message, and offered again the moment the pipe is free. Nothing is dropped
 * and nothing waits on a person.
 *
 * The buffer is bounded, and the bound has a defined behaviour rather than an
 * unbounded queue or a silent truncation. On overflow the lane abandons the
 * message's live text entirely and says so, because the durable item that
 * follows carries the authoritative text and repairs the view. Showing part of
 * a message with a hole in the middle would be worse than showing none of it.
 */

export const MAX_PENDING_TEXT_BYTES = 256 * 1024;
export const MAX_PENDING_TEXT_SEGMENTS = 64;

type TextDelta = Extract<HarnessEvent, { kind: 'message_delta' | 'reasoning_delta' }>;

/** One contiguous run of text for one message, in one turn, of one generation. */
interface PendingSegment {
  /**
   * The id of the earliest fragment merged into this segment.
   *
   * Reusing it keeps event ids unique - the later ones are never emitted - and
   * keeps the id monotonic with the order text was produced in.
   */
  eventId: string;
  readonly bindingGeneration: number;
  readonly execTurnId: string | undefined;
  /** Answer text and reasoning are distinct streams and never merge. */
  readonly kind: TextDelta['kind'];
  readonly itemId: string;
  text: string;
}

interface SessionBuffer {
  readonly segments: PendingSegment[];
  bytes: number;
  /** A message whose live text was abandoned. Its remaining deltas are not shown. */
  abandonedItemId: string | null;
  flushing: boolean;
  /** Callers waiting for this buffer to empty, so they can be ordered after it. */
  drained: Array<() => void>;
}

export interface TextLaneTransport {
  /** Offer one frame. False means the pipe refused it; nothing was written. */
  tryEmit(sessionId: string | null, event: AdapterEvent): boolean;
  /** Resolves when the pipe has nothing queued. Absent means "never idle". */
  whenIdle?(): Promise<void>;
}

export interface TextLaneObserver {
  /** A bound was reached. Payload-free: how much, never what. */
  overflowed(sessionId: string, itemId: string, bytes: number, segments: number): void;
}

function isTextDelta(event: HarnessEvent): event is TextDelta {
  return event.kind === 'message_delta' || event.kind === 'reasoning_delta';
}

export class HarnessTextLane {
  private readonly buffers = new Map<string, SessionBuffer>();

  constructor(
    private readonly transport: TextLaneTransport,
    private readonly observer?: TextLaneObserver,
  ) {}

  /**
   * Deliver one assistant text fragment.
   *
   * Order is preserved by construction: once anything is held for a session,
   * every later fragment joins the queue rather than overtaking it.
   */
  deliver(sessionId: string | null, event: AdapterEvent): void {
    if (sessionId === null || !isTextDelta(event.event)) {
      this.transport.tryEmit(sessionId, event);
      return;
    }
    const buffer = this.buffers.get(sessionId);
    if (!buffer) {
      if (this.transport.tryEmit(sessionId, event)) return;
      this.hold(sessionId, event, event.event);
      return;
    }
    if (buffer.abandonedItemId === event.event.itemId) return;
    this.hold(sessionId, event, event.event);
  }

  /**
   * Wait until nothing is held for this session.
   *
   * Durable frames outrank transient ones on the pipe, so a stored message would
   * otherwise be written ahead of the live text it replaces and the rest of that
   * text would arrive after its own completion. A caller about to send something
   * that must follow the text waits here first.
   *
   * It waits on the pipe draining, never on a vendor process, and resolves
   * immediately when nothing is held.
   */
  drain(sessionId: string): Promise<void> {
    const buffer = this.buffers.get(sessionId);
    if (!buffer || buffer.segments.length === 0) return Promise.resolve();
    return new Promise((resolve) => buffer.drained.push(resolve));
  }

  /** Drop everything held for a session that no longer exists. */
  forget(sessionId: string): void {
    const buffer = this.buffers.get(sessionId);
    this.buffers.delete(sessionId);
    // A waiter must never outlive the session it was ordered behind.
    if (buffer) this.release(buffer);
  }

  /** Bytes currently held for a session. Tests and diagnostics only. */
  pendingBytes(sessionId: string): number {
    return this.buffers.get(sessionId)?.bytes ?? 0;
  }

  private hold(sessionId: string, event: AdapterEvent, delta: TextDelta): void {
    const buffer = this.buffers.get(sessionId)
      ?? { segments: [], bytes: 0, abandonedItemId: null, flushing: false, drained: [] };
    this.buffers.set(sessionId, buffer);
    // A new message starts clean. Abandoning one message's live text is not a
    // reason to stop showing the next one.
    if (buffer.abandonedItemId !== null && buffer.abandonedItemId !== delta.itemId) {
      buffer.abandonedItemId = null;
    }

    const last = buffer.segments.at(-1);
    // Merge only within one message, one turn, and one binding generation. Text
    // from two messages is two things on screen, and text from a superseded
    // generation belongs to a session that no longer exists.
    if (
      last
      && last.kind === delta.kind
      && last.itemId === delta.itemId
      && last.execTurnId === event.execTurnId
      && last.bindingGeneration === event.bindingGeneration
    ) {
      last.text += delta.text;
    } else {
      buffer.segments.push({
        eventId: event.eventId,
        bindingGeneration: event.bindingGeneration,
        execTurnId: event.execTurnId,
        kind: delta.kind,
        itemId: delta.itemId,
        text: delta.text,
      });
    }
    buffer.bytes += Buffer.byteLength(delta.text, 'utf8');

    if (
      buffer.bytes > MAX_PENDING_TEXT_BYTES
      || buffer.segments.length > MAX_PENDING_TEXT_SEGMENTS
    ) {
      this.abandon(sessionId, buffer, delta.itemId);
      return;
    }
    void this.flush(sessionId);
  }

  /**
   * Give up on the live text for one message.
   *
   * Everything held is discarded rather than partially emitted, and the rest of
   * that message is skipped, so nobody ever sees a sentence with a hole in it.
   * The durable item is unaffected and still carries the whole message.
   */
  private abandon(sessionId: string, buffer: SessionBuffer, itemId: string): void {
    const { bytes, segments } = { bytes: buffer.bytes, segments: buffer.segments.length };
    buffer.segments.length = 0;
    buffer.bytes = 0;
    buffer.abandonedItemId = itemId;
    this.release(buffer);
    this.observer?.overflowed(sessionId, itemId, bytes, segments);
  }

  private async flush(sessionId: string): Promise<void> {
    const buffer = this.buffers.get(sessionId);
    if (!buffer || buffer.flushing) return;
    buffer.flushing = true;
    try {
      while (buffer.segments.length > 0) {
        await this.transport.whenIdle?.();
        // The session may have ended, and the buffer may have been abandoned at
        // its bound, while this flush was waiting for the pipe.
        if (this.buffers.get(sessionId) !== buffer) return;
        const segment = buffer.segments[0];
        if (!segment) break;
        const accepted = this.transport.tryEmit(sessionId, {
          eventId: segment.eventId,
          bindingGeneration: segment.bindingGeneration,
          ...(segment.execTurnId === undefined ? {} : { execTurnId: segment.execTurnId }),
          event: { kind: segment.kind, itemId: segment.itemId, text: segment.text },
        });
        if (!accepted) {
          // Refused while the pipe reported itself idle: it is closed or has
          // stopped accepting writes, and retrying would spin forever.
          this.buffers.delete(sessionId);
          this.release(buffer);
          return;
        }
        // Only what was actually written is removed. Anything appended while
        // this frame was in flight stays queued, in order, behind it.
        buffer.bytes -= Buffer.byteLength(segment.text, 'utf8');
        buffer.segments.shift();
      }
      if (this.buffers.get(sessionId) === buffer && buffer.abandonedItemId === null) {
        this.buffers.delete(sessionId);
      }
      this.release(buffer);
    } finally {
      buffer.flushing = false;
    }
  }

  /** Let everything ordered behind this buffer proceed. */
  private release(buffer: SessionBuffer): void {
    for (const resolve of buffer.drained.splice(0)) resolve();
  }
}
