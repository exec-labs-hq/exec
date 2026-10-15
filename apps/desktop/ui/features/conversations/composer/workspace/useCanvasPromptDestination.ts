import { useCallback } from 'react';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import { openPromptCanvases, resolvePromptCanvas } from '../model/prompt-destination.js';
import type { WorkspaceComposerDestinationActionsPort, WorkspaceComposerDestinationStatePort } from './model/destination-ports.js';

/** Destination actions reuse ComposerRuntime's synchronous pin owner. */
export function useCanvasPromptDestination(
  state: WorkspaceComposerDestinationStatePort,
  actions: WorkspaceComposerDestinationActionsPort,
  centreTabs: readonly (WorkspaceTab | null)[],
) {
  const canvases = openPromptCanvases(state.workspaceTabs.tabs, state.activeThreadId);
  const promptCanvas = resolvePromptCanvas({ pinnedTabId: state.pinnedCanvasTabId, canvases });
  const pinCanvas = useCallback((tabId: string): void => {
    actions.setPinnedDocumentTabId(null);
    actions.setPinnedTerminalTabId(null);
    // Placement can call this before React renders a newly added durable tab.
    // The focus getter separately verifies the current thread/tab membership.
    actions.setPinnedCanvasTabId(tabId);
    if (canvases.some((tab) => tab.id === tabId) && !centreTabs.some((tab) => tab?.id === tabId)) {
      actions.setWorkspaceSplit({ tabId, side: 'right', group: 'canvas' });
      actions.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    }
  }, [actions.setPinnedCanvasTabId, actions.setPinnedDocumentTabId, actions.setPinnedTerminalTabId,
    actions.setWorkspaceRailVisibility, actions.setWorkspaceSplit, canvases, centreTabs]);
  const releaseCanvasPin = useCallback(() => actions.setPinnedCanvasTabId(null), [actions.setPinnedCanvasTabId]);
  return { canvases, promptCanvas, pinCanvas, releaseCanvasPin };
}
