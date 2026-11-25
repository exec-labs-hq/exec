import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { findPreviewTab, newPreviewTab, openPreviewTab } from '../../../entities/workspace-tab/model/preview-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { CanvasPreviewPort } from '../model/contracts.js';

interface Owner {
  readonly tabs: WorkspaceTabsState;
  readonly setTabs: (update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
  /** Brings a detached tab window home, by the key the tab carries. */
  readonly returnWindow: (key: string) => void;
}

/** The canvas's view of its preview tab, derived from the workspace's tabs each render. */
export function canvasPreviewPort(canvas: CanvasWorkspaceTab, owner: Owner): CanvasPreviewPort {
  const existing = findPreviewTab(owner.tabs, canvas.threadId, canvas.projectId);
  const windowKey = existing?.detachedWindow ?? null;
  return {
    open: existing !== undefined,
    windowKey,
    onOpen: () => owner.setTabs((state) => openPreviewTab(state, newPreviewTab(canvas))),
    onReturn: () => { if (windowKey) owner.returnWindow(windowKey); },
  };
}
