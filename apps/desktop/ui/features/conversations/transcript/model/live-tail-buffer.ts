import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import {
  applyDeltaFragments,
  eventDeltaFragment,
  type DeltaFragment,
  type TurnDeltaTail,
} from './stream.js';

/** Maximum concurrently streaming conversations buffered off-screen. */
const MAX_BUFFERED_CONVERSATIONS = 16;
/** Recent event ids retained per active conversation to deduplicate multi-listener delivery. */
const MAX_SEEN_EVENT_IDS = 128;

interface BufferedConversation {
  tails: TurnDeltaTail[];
  seenEventIds: Set<string>;
}

const buffers = new Map<string, BufferedConversation>();
const seenObjects = new WeakSet<HarnessEventEnvelope>();
let activeOwners = 0;

/** Retains the in-memory live-tail buffer while at least one runtime owner is mounted. */
export function retainLiveTailOwner(): () => void {
  activeOwners += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeOwners = Math.max(0, activeOwners - 1);
    if (activeOwners === 0) buffers.clear();
  };
}
function entryFor(conversationId: string): BufferedConversation {
  let entry = buffers.get(conversationId);
  if (!entry) {
    entry = { tails: [], seenEventIds: new Set() };
    buffers.set(conversationId, entry);
    while (buffers.size > MAX_BUFFERED_CONVERSATIONS) {
      const oldest = buffers.keys().next().value;
      if (oldest === undefined) break;
      buffers.delete(oldest);
    }
  }
  return entry;
}

/**
 * Records a harness event into the bounded per-conversation live-tail buffer.
 * Released immediately when the turn ends or errors; never persisted.
 */
export function recordLiveTailEvent(
  envelope: HarnessEventEnvelope,
  baselineSequence: (fragment: DeltaFragment) => number = () => 0,
): void {
  if (seenObjects.has(envelope)) return;
  seenObjects.add(envelope);

  const conversationId = envelope.sessionId;
  if (!conversationId) return;

  if (envelope.event.kind === 'error') {
    buffers.delete(conversationId);
    return;
  }
  if (envelope.event.kind === 'turn') {
    if (envelope.event.status !== 'started') {
      buffers.delete(conversationId);
      return;
    }
    const existing = buffers.get(conversationId);
    if (existing && envelope.execTurnId) {
      existing.tails = existing.tails.filter((tail) => tail.execTurnId === envelope.execTurnId);
    }
    return;
  }
  if (envelope.event.kind === 'message_completed') {
    const existing = buffers.get(conversationId);
    const completedId = envelope.event.itemId;
    if (existing) {
      existing.tails = existing.tails.filter((tail) => tail.itemId !== completedId);
      if (existing.tails.length === 0) buffers.delete(conversationId);
    }
    return;
  }
  if (envelope.event.kind === 'item_upsert' && envelope.event.normalizedStatus !== 'working') {
    const existing = buffers.get(conversationId);
    const nativeId = envelope.event.nativeItemId;
    if (existing && nativeId) {
      existing.tails = existing.tails.filter((tail) => tail.itemId !== nativeId);
      if (existing.tails.length === 0) buffers.delete(conversationId);
    }
    return;
  }

  const fragment = eventDeltaFragment(envelope);
  if (!fragment) return;

  const entry = entryFor(conversationId);
  if (typeof envelope.eventId === 'string' && envelope.eventId !== '') {
    if (entry.seenEventIds.has(envelope.eventId)) return;
    entry.seenEventIds.add(envelope.eventId);
    if (entry.seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = entry.seenEventIds.values().next().value;
      if (oldest !== undefined) entry.seenEventIds.delete(oldest);
    }
  }

  entry.tails = applyDeltaFragments(entry.tails, conversationId, [fragment], baselineSequence);
}

/** Returns a shallow copy of the buffered live tails for `conversationId` so a mid-turn mount can seed from it. */
export function readLiveTailBuffer(conversationId: string): TurnDeltaTail[] {
  const entry = buffers.get(conversationId);
  return entry ? [...entry.tails] : [];
}

export function clearConversationLiveTailBuffer(conversationId: string): void {
  buffers.delete(conversationId);
}

export function clearLiveTailBuffers(): void {
  buffers.clear();
}
