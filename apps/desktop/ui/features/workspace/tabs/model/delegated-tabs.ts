/**
 * Returns all open workspace tabs for display in the single view panel.
 *
 * Every tab (normal chat, file, terminal agent, and worker tabs) remains
 * visible in the tab bar so users can inspect and close tabs directly without
 * any hidden background tabs.
 */
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';

export function isDelegatedWorkerTab(tab: WorkspaceTab): boolean {
  return (tab.kind === 'chat' || tab.kind === 'terminal') && tab.delegation !== undefined;
}

export function stripVisibleTabs(tabs: readonly WorkspaceTab[], _activeId?: string): WorkspaceTab[] {
  return [...tabs];
}
