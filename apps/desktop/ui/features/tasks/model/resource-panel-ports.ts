import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import type { PanelClaim, PanelResourceRef } from './resource-panel-types.js';

export type PanelResolveResult =
  | { readonly status: 'ready'; readonly tab: WorkspaceTab; readonly title?: string }
  | { readonly status: 'unavailable'; readonly reason?: 'unsupported' | 'read_only' | 'browser_closed'; readonly canReopen?: boolean };

/**
 * Native is the authority. The host resolves a native resource id for this conversation into a
 * viewer tab, or reports it unavailable. Renderer labels, paths and URLs are never proof.
 */
export interface PanelResourceResolverPort {
  resolve(input: { readonly conversationId: string; readonly ref: PanelResourceRef; readonly claim: PanelClaim | null; readonly reopen?: boolean }): Promise<PanelResolveResult>;
  /** Releases an admitted native page whose requester no longer exists. */
  release?: (tab: WorkspaceTab) => void;
}

/** Runs the viewer's own close lifecycle. False keeps the owning tab open for retry. */
export type PanelCloseGuard = (tab: WorkspaceTab) => Promise<boolean>;

export interface PanelInventoryItem {
  readonly resourceId: string;
  readonly kind: 'file' | 'document' | 'artifact' | 'canvas' | 'browser';
  readonly title: string;
  readonly surface?: 'editor';
  readonly version?: string;
  readonly state: 'saved' | 'draft';
  readonly claim: { readonly workerId: string; readonly generation: number; readonly reportRevision: number } | null;
}

/** The actual native catalog of this chat's results, with Swarm off and with no Run. */
export interface PanelInventoryPort {
  list(): Promise<readonly PanelInventoryItem[] | PanelInventoryPage>;
}

export interface PanelInventoryPage {
  readonly items: readonly PanelInventoryItem[];
  /** An incomplete source must not erase its previous successful inventory. */
  readonly failedKinds: readonly PanelInventoryItem['kind'][];
  readonly truncated?: boolean;
}
