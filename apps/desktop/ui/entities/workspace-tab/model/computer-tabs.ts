import { createWorkspaceTabId } from './id.js';
import type { WorkspaceTabsState } from './state.js';
import type { ComputerWorkspaceTab } from './types.js';

/** The label a fresh computer use mirror tab carries in the strip. */
export const DEFAULT_COMPUTER_TAB_TITLE = 'Computer Use';

/**
 * Build a fresh computer use mirror tab.
 *
 * Minting the tab is separate from placing it so a caller can learn the new
 * tab's id before committing it to state. The computer tab opens as a right split
 * occupying 60% of the canvas, mirroring the live computer display.
 */
export function newComputerTab(
  targetApp?: string,
  streamUrl?: string,
  agentName?: string,
): ComputerWorkspaceTab {
  const id = createWorkspaceTabId('computer');
  return {
    id,
    kind: 'computer',
    title: DEFAULT_COMPUTER_TAB_TITLE,
    ...(targetApp ? { targetApp } : {}),
    ...(agentName ? { agentName } : {}),
    ...(streamUrl ? { streamUrl } : {}),
  };
}

/** Open a computer mirror tab and make it active. */
export function openComputerTab(
  state: WorkspaceTabsState,
  targetApp?: string,
  streamUrl?: string,
  agentName?: string,
): WorkspaceTabsState {
  const tab = newComputerTab(targetApp, streamUrl, agentName);
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}
