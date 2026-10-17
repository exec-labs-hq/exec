import type { Conversation } from './workspace-conversation-ledger.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

/**
 * Streams one assistant answer the way the harness does: turn started, text deltas,
 * the saved assistant message, then turn completed. Nothing is in the ledger until
 * `message_completed`, so the UI can only show the answer early through deltas.
 */
export function scheduleAssistantStream(host: PlaywrightTauriHost, conv: Conversation, turnId: string, prompt: string): void {
  const sessionId = conv.binding.id;
  const itemId = `${turnId}-assistant`;
  const emit = (event: Record<string, unknown>) => {
    const sequence = event.kind === 'message_completed' ? ++conv.binding.lastSequence : conv.binding.lastSequence;
    return host.emit('harness:event', {
      eventId: `ev_${turnId}_${String(event.kind)}_${sequence}`, sessionId, bindingGeneration: 1,
      execTurnId: turnId, sequence, at: Date.now(), event,
    });
  };
  const answer = `Processed: ${prompt}`;
  const midpoint = Math.ceil(answer.length / 2);
  host.scheduleTask(10, () => emit({ kind: 'turn', nativeTurnId: `native_${turnId}`, status: 'started' }));
  host.scheduleTask(20, () => emit({ kind: 'message_delta', itemId, text: answer.slice(0, midpoint) }));
  host.scheduleTask(40, () => emit({ kind: 'message_delta', itemId, text: answer.slice(midpoint) }));
  host.scheduleTask(80, () => emit({ kind: 'message_completed', itemId, text: answer }));
  host.scheduleTask(90, () => emit({ kind: 'turn', nativeTurnId: `native_${turnId}`, status: 'completed' }));
}
