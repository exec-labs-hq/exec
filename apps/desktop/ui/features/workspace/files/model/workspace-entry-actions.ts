import type { FileNode } from '../../../../entities/workspace/model/files.js';

export type WorkspaceEntryAction =
  | 'open-split-right'
  | 'open-split-left'
  | 'new-file'
  | 'new-folder'
  | 'copy'
  | 'copy-path'
  | 'copy-relative-path'
  | 'open-terminal'
  | 'reveal'
  | 'rename'
  | 'delete';

/** A tree row, with the live resource title when the row is a saved Canvas, Editor or Artifact folder. */
export type WorkspaceEntryTarget = FileNode & { title?: string };

export interface WorkspaceEntryMenuTarget extends WorkspaceEntryTarget {
  x: number;
  y: number;
  isRoot?: boolean;
  /** A saved resource folder: Rename and Delete belong to its own title workflow, never to Files. */
  managed?: boolean;
}

const MANAGED_RESOURCE_PATH = /^(?:\.exec|(?:canvases|editor|artifacts|\.exec\/(?:design|editor|artifacts))(?:\/[^/]+)?)$/;

/**
 * Judged from the path alone, so protection never waits for the title catalogue to load.
 * The native mutation boundary is the authority and also checks the folder's manifest.
 */
export function isManagedResourceEntry(rootPath: string | null, path: string): boolean {
  if (!rootPath) return false;
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = normalize(rootPath);
  const entry = normalize(path);
  return entry.startsWith(`${root}/`) && MANAGED_RESOURCE_PATH.test(entry.slice(root.length + 1));
}

export type WorkspaceEntryNameMode = 'file' | 'folder' | 'rename';

export interface WorkspaceEntryNameDialogState {
  mode: WorkspaceEntryNameMode;
  target: FileNode;
  parentPath: string;
}

export function parentWorkspaceEntryDirectory(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const divider = normalized.lastIndexOf('/');
  return divider > 0 ? normalized.slice(0, divider) : normalized;
}
