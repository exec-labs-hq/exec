import { onHarnessEvent } from '../../../../platform/tauri/harness/events.js';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TurnEnd, TurnProgress } from '../model/agent-turn.js';

/** The event stream state retained while one bounded turn is active. */
export interface AgentTurnStream {
  resetIdleDeadline: (at: number) => void;
  lastEventAt: () => number;
  outputText: () => string;
  stopListening: () => void;
}

/** The label to show for one event, or null when it says nothing useful. */
function progressOf(event: HarnessEventEnvelope['event']): TurnProgress | null {
  if (event.kind === 'activity') return { label: event.label, detail: event.detail };
  if (event.kind === 'item_upsert' && event.normalizedStatus === 'working' && event.title) {
    return { label: event.title };
  }
  return null;
}

/**
 * Project a single harness event stream into ordered output, progress, and a
 * first-writer-wins turn termination.
 */
export async function listenForAgentTurn(
  sessionId: string,
  settleEnd: (end: TurnEnd) => void,
  failed: (message: string) => TurnEnd,
  onProgress?: (progress: TurnProgress) => void,
): Promise<AgentTurnStream> {
  let lastEventAt = Date.now();
  const completedMessages = new Map<string, string>();
  const messageDeltas = new Map<string, string>();
  const unlisten = await onHarnessEvent((envelope) => {
    if (envelope.sessionId !== sessionId) return;
    lastEventAt = Date.now();
    if (envelope.event.kind === 'message_delta') {
      messageDeltas.set(
        envelope.event.itemId,
        `${messageDeltas.get(envelope.event.itemId) ?? ''}${envelope.event.text}`,
      );
    }
    if (envelope.event.kind === 'message_completed') {
      completedMessages.set(envelope.event.itemId, envelope.event.text);
    }
    const progress = onProgress && progressOf(envelope.event);
    if (progress) onProgress?.(progress);
    if (envelope.event.kind === 'approval_request' || envelope.event.kind === 'question') {
      settleEnd(failed('The agent needs attention in its conversation.'));
      return;
    }
    if (envelope.event.kind === 'error') {
      settleEnd(failed("The agent couldn't finish. Try again."));
      return;
    }
    if (envelope.event.kind === 'turn' && envelope.event.status !== 'started') {
      if (envelope.event.status === 'completed') settleEnd({ kind: 'completed' });
      else settleEnd(failed("The agent couldn't finish. Try again."));
    }
  });

  let listening = true;
  return {
    resetIdleDeadline: (at) => { lastEventAt = at; },
    lastEventAt: () => lastEventAt,
    outputText: () => [...completedMessages.values()].at(-1)
      ?? [...messageDeltas.values()].at(-1)
      ?? '',
    stopListening: () => {
      if (!listening) return;
      listening = false;
      unlisten();
    },
  };
}
