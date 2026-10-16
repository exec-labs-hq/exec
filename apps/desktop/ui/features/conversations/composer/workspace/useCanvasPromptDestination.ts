import { useCallback } from 'react';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import { isTerminalDriven } from '../model/canvas-driver.js';
import { openPromptCanvases, resolvePromptCanvas } from '../model/prompt-destination.js';
import type { WorkspaceComposerDestinationActionsPort, WorkspaceComposerDestinationStatePort } from './model/destination-ports.js';

/** Destination actions reuse ComposerRuntime's synchronous pin owner. */
export function useCanvasPromptDestination(
  state: WorkspaceComposerDestinationStatePort,
  actions: WorkspaceComposerDestinationActionsPort,
  centreTabs: readonly (WorkspaceTab | null)[],
) {
  const canvases = openPromptCanvases(state.workspaceTabs.tabs, state.activeThreadId);
  // A terminal agent works the Canvas through its own tools, so the Canvas never takes the chat dock for it.
  // The pin below still places the canvas beside the terminal; only the prompt target is withheld.
  const terminalDriven = isTerminalDriven(state.workspaceTabs.tabs, state.activeThreadId, centreTabs);
  const promptCanvas = terminalDriven ? null : resolvePromptCanvas({ pinnedTabId: state.pinnedCanvasTabId, canvases });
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
  return { canvases, promptCanvas, terminalDriven, pinCanvas, releaseCanvasPin };
}
