import type { HarnessInventoryItem } from '../../../../packages/core/src/harness-host/protocol.js';

/**
 * The composer is intentionally stricter than Settings.
 *
 * Settings lists every supported agent so it can explain installation and
 * setup. The composer lists only agents that the host detected, verified as
 * ready, and the current user explicitly enabled.
 */
export function composerHarnesses(items: HarnessInventoryItem[]): HarnessInventoryItem[] {
  return items.filter((item) => item.detected && item.readiness === 'ready' && item.enabled === true);
}
