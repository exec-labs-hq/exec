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

export interface WorkspaceChangeFolderNode {
  kind: 'folder';
  name: string;
  path: string;
  children: WorkspaceChangesTreeNode[];
}

export interface WorkspaceChangeFileNode {
  kind: 'file';
  name: string;
  path: string;
  change: VisibleWorkspaceChange;
}

export type WorkspaceChangesTreeNode = WorkspaceChangeFolderNode | WorkspaceChangeFileNode;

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

interface InternalFolder {
  name: string;
  path: string;
  folders: Map<string, InternalFolder>;
  files: WorkspaceChangeFileNode[];
}

function createInternalFolder(name: string, path: string): InternalFolder {
  return {
    name,
    path,
    folders: new Map(),
    files: [],
  };
}

/** Builds an exact hierarchical directory tree for visible workspace changes. */
export function buildWorkspaceChangesTree(
  changes: readonly VisibleWorkspaceChange[],
): WorkspaceChangesTreeNode[] {
  const root = createInternalFolder('', '');

  for (const change of changes) {
    const normalized = change.path.replace(/\\/g, '/').replace(/^\.?\/+/, '');
    const segments = normalized.split('/').filter(Boolean);
    if (segments.length === 0) continue;

    let current = root;
    let currentPath = '';

    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i];
      if (!segment) continue;
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      let next = current.folders.get(segment);
      if (!next) {
        next = createInternalFolder(segment, currentPath);
        current.folders.set(segment, next);
      }
      current = next;
    }

    const fileName = segments[segments.length - 1] ?? '';
    current.files.push({
      kind: 'file',
      name: fileName,
      path: change.path,
      change,
    });
  }

  function convert(folder: InternalFolder): WorkspaceChangesTreeNode[] {
    const folderNodes: WorkspaceChangeFolderNode[] = Array.from(folder.folders.values())
      .map((subFolder) => ({
        kind: 'folder' as const,
        name: subFolder.name,
        path: subFolder.path,
        children: convert(subFolder),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    const fileNodes: WorkspaceChangeFileNode[] = folder.files
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    return [...folderNodes, ...fileNodes];
  }

  return convert(root);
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
