import type { HarnessInventoryItem } from '../../../../../../packages/core/src/harness-host/protocol.js';

/** The vendor-native inventory returned by the Rust-owned Harness Host. */
export interface HarnessInventory {
  op: 'inventory.refresh';
  items: HarnessInventoryItem[];
}
