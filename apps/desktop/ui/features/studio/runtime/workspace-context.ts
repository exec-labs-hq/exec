import { createContext, useContext } from "react";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import type { StudioSession } from "./project-session.js";
import type { DraftCloseChoice } from './workspace-discard.js';
import type { NameRequests } from './name-requests.js';
import type { CanvasTitlePreview } from './workspace-titles.js';
import type { SaveOutcome } from './workspace-naming.js';
import type { WorkspaceCleanupStatus } from './workspace-entries.js';

export interface StudioWorkspaceOwner {
  /** Opaque lifetime key; it changes without replacing this owner (read `getSnapshot().lifetimeKey` to react to it). */
  readonly lifetimeKey: string;
  /** The current readiness slot promise (waiting before mount, then registering, bound or failed). */
  readonly ready: Promise<void>;
  /** Waits for the exact retirement registration; rejects when it failed. Only an explicit call while mounted re-registers a failed slot, once. */
  ensureReady: () => Promise<void>;
  /** Render-safe read of an existing LIVE entry for this exact thread; never creates, never throws. */
  lookup: (tab: CanvasWorkspaceTab) => StudioSession | null;
  /** Effect-only admission: the live entry, a newly created one within the cap, or refusal copy. Never throws. */
  admit: (tab: CanvasWorkspaceTab) => StudioSession | string;
  /** Existing owner store: the same listener set that publishes recovery changes. */
  subscribe: (listener: () => void) => () => void;
  /** Structural view of the owner snapshot; the full recovery snapshot stays private to the provider. */
  getSnapshot: () => { readonly lifetimeKey: string };
  /** Observable cleanup of the old client for this project and thread during navigation. */
  cleanupStatus: (projectId: string, threadId: string) => WorkspaceCleanupStatus;
  retryRecovery: (projectId: string) => Promise<void>;
  /** Scoped refusal copy when this project cannot be admitted, else null. */
  refusal: (projectId: string | null) => string | null;
  registerRetirement: (listener: () => void) => () => void;
  /** Local rename previews, shared by the canvas header and its tab. */
  titles?: CanvasTitlePreview;
  renameTab: (tabId: string, title: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<boolean>;
  /** Native closed this canvas and its tab is about to leave; a pane still showing it is closing, not failed. */
  isClosing: (projectId: string) => boolean;
  /** Explicit saved Open readmits a retained pane only when its old entry is gone. */
  requestReopen: (tabId: string) => void;
  /** Saves an unsaved canvas into the worktree (contracts 11.11). False when it could not be saved; the draft is then unchanged. */
  publishDraft: (tabId: string, options?: { reopen?: boolean }) => Promise<boolean>;
  /** Saves only under a real, unique name; otherwise saves nothing and asks that canvas's title for one. */
  publishNamed: (tabId: string, options?: { reopen?: boolean }) => Promise<SaveOutcome>;
  /** Open "give this canvas a name" requests, shown by each canvas's title. */
  nameRequests: NameRequests;
  /** Closes an unsaved canvas but keeps its draft to reopen later. The caller then removes its tab. */
  keepDraft: (tabId: string) => Promise<boolean>;
  /** Removes an unsaved canvas the person chose not to save. The caller then removes its tab. */
  discardDraft: (tabId: string) => Promise<boolean>;
  /** Explicit Save, Keep or Cancel; no persistence starts while the question is open. */
  askDraftClose: (tabId: string) => Promise<DraftCloseChoice>;
  /** Changes whenever a pane should admit this project again (after a save or a failed save). */
  reopenCount: (projectId: string) => number;
  /** Settles every active canvas; false denies leaving. */
  settleAll: () => Promise<boolean>;
  /** Before an authorized archive/delete: close every matching active or cleanup entry. */
  settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
}
export const StudioWorkspaceContext =
  createContext<StudioWorkspaceOwner | null>(null);
export function useStudioWorkspace(): StudioWorkspaceOwner {
  const owner = useContext(StudioWorkspaceContext);
  if (!owner) throw new Error("Canvas workspace is unavailable");
  return owner;
}
