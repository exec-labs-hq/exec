import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { onHarnessEvent } from '../../../../platform/tauri/harness/events.js';
import type { TurnDecision, TurnEnd, TurnProgress } from '../model/agent-turn.js';
import { TurnOutput } from '../model/turn-output.js';
import { turnFailureMessage } from '../model/turn-failure.js';
import { progressOf } from '../model/turn-progress.js';

const MAX_PRE_SUBMIT_EVENTS = 256;

function assistantUpsertText(event: Extract<HarnessEventEnvelope['event'], { kind: 'item_upsert' }>): string | null {
  if (event.semanticType !== 'assistant.message') return null;
  let text = '';
  for (const block of event.blocks) {
    if (block.storage.kind === 'inline_text') text += block.storage.text;
  }
  return text;
}

/** The event stream state retained while one bounded turn is active. */
export interface AgentTurnStream {
  outputText: () => string;
  markSubmitted: () => void;
  stopListening: () => void;
}

export interface ListenForAgentTurnOptions {
  /** Buffer events until `markSubmitted()` confirms the request started a turn, dropping earlier turns' traffic. */
  gateBeforeSubmit?: boolean;
  /** Called once with the `execTurnId` of the turn this request started. */
  onTurn?: (turnId: string) => void;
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
  /** Called with a message's text so far, each time it grows. */
  onText?: (text: string) => void,
  options?: ListenForAgentTurnOptions,
): Promise<AgentTurnStream> {
  const output = new TurnOutput();
  let submitted = !options?.gateBeforeSubmit;
  let pinnedTurnId: string | null = null;
  let announcedTurn = false;
  let buffered: HarnessEventEnvelope[] = [];

  const announceTurn = (turnId: string): void => {
    if (announcedTurn) return;
    announcedTurn = true;
    options?.onTurn?.(turnId);
  };

  const handle = (envelope: HarnessEventEnvelope): void => {
    if (envelope.execTurnId) {
      if (pinnedTurnId === null) pinnedTurnId = envelope.execTurnId;
      else if (envelope.execTurnId !== pinnedTurnId) return;
      announceTurn(pinnedTurnId);
    }
    if (envelope.event.kind === 'message_delta') output.delta(envelope.event.itemId, envelope.event.text);
    if (envelope.event.kind === 'message_completed') output.completed(envelope.event.itemId, envelope.event.text);
    if (onText && envelope.event.kind === 'message_delta') onText(output.itemText(envelope.event.itemId));
    if (onText && envelope.event.kind === 'message_completed') onText(envelope.event.text);
    if (envelope.event.kind === 'item_upsert') {
      const text = assistantUpsertText(envelope.event);
      const id = envelope.event.nativeItemId ?? envelope.event.canonicalKey;
      if (text !== null && envelope.event.normalizedStatus !== 'working') {
        output.completed(id, text);
        onText?.(text);
      } else if (text) {
        output.snapshot(id, text);
        onText?.(text);
      }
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
  };

  const unlisten = await onHarnessEvent((envelope) => {
    if (envelope.sessionId !== sessionId) return;
    if (!submitted) {
      if (envelope.event.kind === 'turn' && envelope.event.status === 'started') {
        pinnedTurnId = envelope.execTurnId ?? null;
        buffered = [];
      } else if (pinnedTurnId !== null && envelope.execTurnId === pinnedTurnId && buffered.length < MAX_PRE_SUBMIT_EVENTS) {
        buffered.push(envelope);
      }
      return;
    }
    handle(envelope);
  });

  let listening = true;
  return {
    outputText: () => output.text(),
    markSubmitted: () => {
      if (submitted) return;
      submitted = true;
      if (pinnedTurnId !== null) announceTurn(pinnedTurnId);
      const replay = buffered;
      buffered = [];
      for (const envelope of replay) handle(envelope);
    },
    stopListening: () => {
      if (!listening) return;
      listening = false;
      buffered = [];
      unlisten();
    },
  };
}
