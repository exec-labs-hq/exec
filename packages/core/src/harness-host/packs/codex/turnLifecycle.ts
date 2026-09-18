/**
 * Codex turn terminal projection.
 *
 * `turn/aborted` is not an app-server notification. The adapter therefore
 * projects every confirmed non-completed native outcome into the canonical
 * runtime event instead of waiting for a wire method that will never arrive.
 */

import { mapTurnStatus } from './capabilities.js';
import type { HarnessRuntimeEventDraft } from '../../runtimeEvent.js';

export interface CodexTurnTerminal {
  readonly status: ReturnType<typeof mapTurnStatus>;
  readonly runtime: HarnessRuntimeEventDraft;
}

/** Project a Codex terminal into the legacy ledger event and runtime record. */
export function codexTurnTerminal(
  nativeStatus: string | undefined,
  sourceMethod: string,
): CodexTurnTerminal {
  const status = mapTurnStatus(nativeStatus);
  return {
    status,
    runtime: {
      type: status === 'completed' ? 'turn.completed' : 'turn.aborted',
      payload: { status },
      raw: { source: 'adapter_event', method: sourceMethod },
    },
  };
}
