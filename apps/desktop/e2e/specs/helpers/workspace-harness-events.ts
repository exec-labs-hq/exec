import type { PlaywrightTauriHost } from '../../host/tauri-host.js';

let nextSequence = 1000;

/** Emits one `harness:event` envelope for a session with a fresh sequence number. */
export function emitHarnessEvent(
  host: PlaywrightTauriHost,
  event: Record<string, unknown>,
  options: { sessionId?: string; turnId: string },
): Promise<void> {
  const sequence = ++nextSequence;
  return host.emit('harness:event', {
    eventId: `ev-spec-${sequence}`, sessionId: options.sessionId ?? 'conv-main', bindingGeneration: 1,
    execTurnId: options.turnId, sequence, at: Date.now(), event,
  });
}
