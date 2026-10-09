import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TurnProgress } from './agent-turn.js';

/** Visible tool activity only. Inputs, outputs and private reasoning stay out. */
export function progressOf(event: HarnessEventEnvelope['event']): TurnProgress | null {
  if (event.kind === 'activity') return {
    itemId: event.itemId, label: event.label, detail: event.detail,
    status: event.status === 'started' ? 'working' : event.status,
  };
  if (event.kind !== 'item_upsert' || !event.title) return null;
  if (!/^(tool|file|web|image|plan|codex)\./.test(event.semanticType)
    || event.semanticType.includes('reasoning')) return null;
  return {
    itemId: event.nativeItemId ?? event.canonicalKey, label: event.title,
    status: event.normalizedStatus, revision: event.revision,
  };
}
