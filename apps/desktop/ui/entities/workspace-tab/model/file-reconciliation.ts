import type { FileMetadata } from '../../workspace/model/file-metadata.js';
import { emptyWorkspaceTabs } from './state.js';
import type { WorkspaceTabsState } from './state.js';
import { isWorkspaceEntryPath, rebasedWorkspacePath } from './workspace-paths.js';

/** Repoint every live file tab after a Markdown document receives a new path. */
export function reconcileRenamedWorkspacePath(
  state: WorkspaceTabsState,
  fromPath: string,
  metadata: FileMetadata,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown') return tab;
    if (tab.path !== fromPath) return tab;
    if (tab.kind === 'diff') {
      if (tab.reviewFinding) return tab;
      changed = true;
      const suffix = metadata.path.startsWith(`${tab.worktreePath}/`)
        ? metadata.path.slice(tab.worktreePath.length + 1)
        : tab.relPath;
      return { ...tab, path: metadata.path, relPath: suffix, title: metadata.name };
    }
    changed = true;
    return { ...tab, path: metadata.path, title: metadata.name, metadata };
  });
  return changed ? { ...state, tabs } : state;
}

/** Repoint every mutable editor whose file moves with a renamed folder or file. */
export function reconcileRenamedWorkspaceEntry(
  state: WorkspaceTabsState,
  fromPath: string,
  entry: { path: string; name: string },
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if ((tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown')
      || (tab.kind === 'diff' && tab.reviewFinding)
      || !isWorkspaceEntryPath(tab.path, fromPath)) return tab;
    const path = rebasedWorkspacePath(tab.path, fromPath, entry.path);
    const name = path.split('/').at(-1) ?? tab.title;
    changed = true;
    if (tab.kind === 'diff') {
      const relPath = path.startsWith(`${tab.worktreePath}/`)
        ? path.slice(tab.worktreePath.length + 1)
        : tab.relPath;
      return { ...tab, path, relPath, title: name };
    }
    const metadata = tab.metadata && { ...tab.metadata, path, name };
    return { ...tab, path, title: name, metadata };
  });
  return changed ? { ...state, tabs } : state;
}

/** Close mutable editors whose backing file was moved to Trash. */
export function removeWorkspaceEntryTabs(
  state: WorkspaceTabsState,
  entryPath: string,
): WorkspaceTabsState {
  const tabs = state.tabs.filter((tab) => {
    if ((tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown')
      || (tab.kind === 'diff' && tab.reviewFinding)) return true;
    return !isWorkspaceEntryPath(tab.path, entryPath);
  });
  if (tabs.length === state.tabs.length) return state;
  if (tabs.length === 0) return emptyWorkspaceTabs();
  const activeId = tabs.some((tab) => tab.id === state.activeId) ? state.activeId : tabs[0]!.id;
  return { tabs, activeId };
}
