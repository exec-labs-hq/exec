import { onHarnessEvent } from '../../../../platform/tauri/harness/events.js';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TurnDecision, TurnEnd, TurnProgress } from '../model/agent-turn.js';
import { turnFailureMessage } from '../model/turn-failure.js';
import { progressOf } from '../model/turn-progress.js';

/** The event stream state retained while one bounded turn is active. */
export interface AgentTurnStream {
  outputText: () => string;
  stopListening: () => void;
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
  onDecision?: (decision: TurnDecision) => void,
  isStopping: () => boolean = () => false,
): Promise<AgentTurnStream> {
  const completedMessages = new Map<string, string>();
  const messageDeltas = new Map<string, string>();
  const unlisten = await onHarnessEvent((envelope) => {
    if (envelope.sessionId !== sessionId) return;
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
      if (onDecision) {
        onDecision(envelope.event);
        return;
      }
      settleEnd(failed('The agent needs attention in its conversation.'));
      return;
    }
    if (envelope.event.kind === 'error') {
      settleEnd(failed(turnFailureMessage(envelope.event.failure)));
      return;
    }
    if (envelope.event.kind === 'turn' && envelope.event.status !== 'started') {
      if (envelope.event.status === 'completed') settleEnd({ kind: 'completed' });
      else if (envelope.event.status === 'interrupted' && isStopping()) settleEnd({ kind: 'stopped' });
      else settleEnd(failed("The agent couldn't finish. Try again."));
    }
  });

  let listening = true;
  return {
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
