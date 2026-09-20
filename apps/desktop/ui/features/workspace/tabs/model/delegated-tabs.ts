/**
 * Which open tabs the strip actually draws.
 *
 * Delegating one piece of work used to push a tab per worker into the strip,
 * so asking for two investigations cost the person their whole tab row for
 * conversations they had not asked to read. Worker tabs stay open and
 * addressable; they are simply reached through their parent's worker badge
 * instead of competing with the tabs the person opened themselves.
 *
 * Two exceptions keep the rule honest: the tab you are reading is always
 * visible, and pinning a worker is the explicit way to keep it in the strip.
 */
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';

export function isDelegatedWorkerTab(tab: WorkspaceTab): boolean {
  return (tab.kind === 'chat' || tab.kind === 'terminal') && tab.delegation !== undefined;
}

export function stripVisibleTabs(tabs: readonly WorkspaceTab[], activeId: string): WorkspaceTab[] {
  return tabs.filter(
    (tab) => !isDelegatedWorkerTab(tab) || tab.pinned === true || tab.id === activeId,
  );
}
