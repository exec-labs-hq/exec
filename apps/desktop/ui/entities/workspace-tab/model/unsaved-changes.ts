import type { UnsavedWorkspaceChange, WorkspaceTabsState } from './state.js';
import { isWorkspaceEntryPath } from './workspace-paths.js';

/** Count mutable, unsaved editor buffers covered by a file or folder action. */
export function unsavedWorkspaceEntryTabCount(state: WorkspaceTabsState, entryPath: string): number {
  return state.tabs.filter((tab) => {
    if (!isWorkspaceEntryPath(tab.kind === 'markdown' ? tab.path : ('path' in tab ? tab.path : null), entryPath)) return false;
    if (tab.kind === 'markdown') return tab.content !== tab.savedContent;
    return (tab.kind === 'edit' || tab.kind === 'diff') && tab.dirty;
  }).length;
}

function splitLines(value: string | null): string[] {
  if (!value) return [];
  const lines = value.split('\n');
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
}

export function countChangedLines(
  before: string | null,
  after: string | null,
): { additions: number; deletions: number } {
  const left = splitLines(before);
  const right = splitLines(after);
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) {
    start += 1;
  }
  let leftEnd = left.length - 1;
  let rightEnd = right.length - 1;
  while (leftEnd >= start && rightEnd >= start && left[leftEnd] === right[rightEnd]) {
    leftEnd -= 1;
    rightEnd -= 1;
  }
  return {
    additions: Math.max(0, rightEnd - start + 1),
    deletions: Math.max(0, leftEnd - start + 1),
  };
}

export function getUnsavedWorkspaceChanges(
  state: WorkspaceTabsState,
  worktreePath: string | null,
): UnsavedWorkspaceChange[] {
  if (!worktreePath) return [];
  const root = worktreePath.replace(/\/+$/, '');
  const seen = new Set<string>();
  const changes: UnsavedWorkspaceChange[] = [];
  for (const tab of state.tabs) {
    if (tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown') continue;
    const dirty = tab.kind === 'markdown' ? tab.content !== tab.savedContent : tab.dirty;
    if (!dirty) continue;
    // A draft has no path, so it is not an unsaved change to a file in the
    // worktree - it is a document that does not exist there at all.
    if (!tab.path?.startsWith(`${root}/`)) continue;
    const path = tab.path.slice(root.length + 1);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const counts = countChangedLines(tab.savedContent, tab.content);
    changes.push({
      path,
      absolutePath: tab.path,
      title: tab.title,
      tabId: tab.id,
      additions: counts.additions,
      deletions: counts.deletions,
    });
  }
  changes.sort((left, right) => left.path.localeCompare(right.path));
  return changes;
}
