import type { HarnessEvent } from '../../protocol.js';
import { reasoningUpsert } from '../../reasoning.js';

/**
 * Pending ACP reasoning, buffered until it can be saved in turn order.
 *
 * Kept apart from the mapper so the mapper stays about messages and tools.
 */
export interface AcpThoughtState {
  /** Reasoning not yet saved, by item id. */
  readonly thoughts: Map<string, string>;
  /**
   * Counts saved reasoning runs, so reasoning after a tool is a new item. Reusing an id would
   * resend a saved revision with different text, which the ledger refuses.
   */
  thoughtRun: number;
}

/** Pending text kept per item. Reasoning is context, so the head is enough and memory stays bounded. */
export const MAX_PENDING_THOUGHT_CHARS = 128 * 1024;

export function createAcpThoughtState(): AcpThoughtState {
  return { thoughts: new Map(), thoughtRun: 0 };
}

/** The live item id for a thought chunk: the agent's message id, else the turn, plus the run. */
export function thoughtItemId(
  state: AcpThoughtState,
  messageId: string | null | undefined,
  execTurnId: string | null | undefined,
): string {
  return `${messageId ?? `turn-${execTurnId ?? 'unbound'}`}:thought:${state.thoughtRun}`;
}

export function appendThought(state: AcpThoughtState, itemId: string, text: string): void {
  const pending = state.thoughts.get(itemId) ?? '';
  if (pending.length >= MAX_PENDING_THOUGHT_CHARS) return;
  state.thoughts.set(itemId, `${pending}${text}`.slice(0, MAX_PENDING_THOUGHT_CHARS));
}

/** The durable upserts for every pending thought. Empties the buffer and starts a new run. */
export function takeThoughtUpserts(state: AcpThoughtState): HarnessEvent[] {
  const upserts: HarnessEvent[] = [];
  for (const [itemId, text] of state.thoughts) {
    const upsert = reasoningUpsert({ canonicalKey: `reasoning/${itemId}`, nativeItemId: itemId, text });
    if (upsert) upserts.push(upsert);
  }
  if (state.thoughts.size > 0) state.thoughtRun += 1;
  state.thoughts.clear();
  return upserts;
}
