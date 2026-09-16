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

export interface WorkspaceEntryMenuTarget extends FileNode {
  x: number;
  y: number;
  isRoot?: boolean;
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
