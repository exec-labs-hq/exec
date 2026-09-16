import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import type { UnsavedWorkspaceChange } from '../../../../entities/workspace-tab/model/state.js';

export type VisibleWorkspaceChange =
  | {
      source: 'unsaved';
      path: string;
      title: string;
      status: ChangeEntry['status'];
      change: UnsavedWorkspaceChange;
    }
  | {
      source: 'git';
      path: string;
      title: string;
      status: ChangeEntry['status'];
      change: ChangeEntry;
    };

/**
 * Keeps mutable editor buffers before their saved Git counterparts.
 *
 * Inputs are already path-sorted by their owners, so this deliberately keeps
 * their order while removing the saved duplicate of an unsaved path.
 */
export function visibleWorkspaceChanges(
  unsavedChanges: readonly UnsavedWorkspaceChange[],
  changes: readonly ChangeEntry[],
): VisibleWorkspaceChange[] {
  const unsavedPaths = new Set(unsavedChanges.map((change) => change.path));
  return [
    ...unsavedChanges.map((change) => ({
      source: 'unsaved' as const,
      path: change.path,
      title: change.path.split('/').at(-1) ?? change.title,
      status: changes.find((saved) => saved.path === change.path)?.status ?? 'M',
      change,
    })),
    ...changes
      .filter((change) => !unsavedPaths.has(change.path))
      .map((change) => ({
        source: 'git' as const,
        path: change.path,
        title: change.path.split('/').at(-1) ?? change.path,
        status: change.status,
        change,
      })),
  ];
}

/** Groups already ordered rows without re-sorting their paths or entries. */
export function groupVisibleWorkspaceChanges(
  changes: readonly VisibleWorkspaceChange[],
): Record<string, VisibleWorkspaceChange[]> {
  const groups: Record<string, VisibleWorkspaceChange[]> = {};
  for (const change of changes) {
    const slash = change.path.lastIndexOf('/');
    const folder = slash < 0 ? '.' : change.path.slice(0, slash);
    (groups[folder] ??= []).push(change);
  }
  return groups;
}

export function workspaceChangeFolderName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}
