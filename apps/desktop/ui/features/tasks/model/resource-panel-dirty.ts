import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';

/**
 * Work that closing, eviction or hiding must never treat as clean. Canvas and Artifact drafts are
 * kept by their own lifecycle (Save, Keep as draft, Cancel), so a draft always counts.
 */
export function isDirtyTab(tab: WorkspaceTab | null): boolean {
  if (!tab) return false;
  if (tab.kind === 'edit' || tab.kind === 'diff') return tab.dirty === true;
  if (tab.kind === 'markdown') return tab.content !== tab.savedContent;
  if (tab.kind === 'canvas' || tab.kind === 'artifact') return tab.draft === true && tab.readOnly !== true;
  return false;
}
