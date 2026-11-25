import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { PANEL_PREFERRED_WIDTH } from './resource-panel-geometry.js';

export type PanelResourceKind = 'file' | 'document' | 'artifact' | 'canvas' | 'browser';

/** The exact worker report a declared file was listed under. Runtime only, never persisted. */
export interface PanelClaim {
  readonly workerId: string;
  readonly generation: number;
  readonly reportRevision: number;
}

/** Identity is the chat's native resource id and kind. The worker is provenance only. */
export interface PanelResourceRef {
  readonly kind: PanelResourceKind;
  readonly resourceId: string;
  readonly workerId: string | null;
}

export type PanelEntryStatus = 'checking' | 'ready' | 'unavailable';
export type PanelUnavailableReason = 'unsupported' | 'read_only' | 'browser_closed';

export interface PanelEntry extends PanelResourceRef {
  readonly key: string;
  readonly title: string;
  readonly status: PanelEntryStatus;
  readonly reason?: PanelUnavailableReason;
  readonly canReopen?: boolean;
  /** This entry has a live owner and no saved reference to restore. */
  readonly sessionOnly?: true;
  /** One explicit person action. Never restored from convenience storage. */
  readonly reopenIntent?: boolean;
  /** Claim of the first explicit Open. A reopen never silently refreshes it. */
  readonly claim: PanelClaim | null;
  /** Runtime-only viewer state. Never persisted. */
  readonly tab: WorkspaceTab | null;
}

export interface ResourcePanelState {
  readonly open: boolean;
  readonly activeKey: string | null;
  readonly entries: readonly PanelEntry[];
  readonly preferredWidth: number;
  /** Set when an open was refused because every tab holds unsaved work. */
  readonly notice: 'limit' | null;
}

/** Soft cap on open resource tabs per task. Unsaved tabs are never evicted. */
export const MAX_RESOURCE_TABS = 30;

export function resourceKey(ref: Pick<PanelResourceRef, 'kind' | 'resourceId'>): string {
  return `${ref.kind}\u0000${ref.resourceId}`;
}

export const initialPanelState: ResourcePanelState = {
  open: false, activeKey: null, entries: [], preferredWidth: PANEL_PREFERRED_WIDTH, notice: null,
};

export type ResourcePanelAction =
  | { type: 'open'; ref: PanelResourceRef; title: string; claim: PanelClaim | null; sessionOnly?: true; isProtected: (key: string) => boolean }
  | { type: 'show' }
  | { type: 'hide' }
  | { type: 'select'; key: string }
  | { type: 'overview' }
  | { type: 'close'; key: string; returnToChat?: 'chat' | 'overview' }
  | { type: 'resolved'; key: string; status: PanelEntryStatus; tab: WorkspaceTab | null; title?: string; reason?: PanelUnavailableReason; canReopen?: boolean }
  | { type: 'reopenBrowser'; key: string }
  | { type: 'metadata'; key: string; title: string }
  | { type: 'patchTab'; key: string; patch: (tab: WorkspaceTab) => WorkspaceTab }
  | { type: 'width'; width: number }
  | { type: 'restore'; state: ResourcePanelState };
