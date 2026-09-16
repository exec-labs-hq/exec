import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';

/** Returns the harnesses that can accept a new composer request. */
export function composerHarnesses(items: HarnessInventoryItem[]): HarnessInventoryItem[] {
  return items.filter((item) => item.detected && item.readiness === 'ready' && item.enabled === true);
}
