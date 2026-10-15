import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

/** The only ports the lifecycle needs from Console composition (canonical 4.4). */
export interface CanvasAgentIO {
  /** Live read of the exact Canvas tab; null when it no longer exists. */
  readTab: (tabId: string) => CanvasWorkspaceTab | null;
  /** Opaque account identity; a change fences every owner. Read at every await. */
  accountKey: () => string;
  /** Required: resolves only when completed local edits are admitted to the host; rejects otherwise. Runs before native create. */
  settleTab: (tabId: string) => Promise<void>;
}
