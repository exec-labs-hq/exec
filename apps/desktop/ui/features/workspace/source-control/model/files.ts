import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import type { GitWorkspaceFile } from '../../../../platform/tauri/git/source-control-types.js';

export const isStaged = (file: GitWorkspaceFile): boolean =>
  !isConflicted(file) && ![' ', '?', '!', ''].includes(file.indexStatus);
export const isUnstaged = (file: GitWorkspaceFile): boolean =>
  !isConflicted(file) && ![' ', '!', ''].includes(file.worktreeStatus);
export const isUntracked = (file: GitWorkspaceFile): boolean => file.indexStatus === '?' || file.worktreeStatus === '?';
export const isConflicted = (file: GitWorkspaceFile): boolean =>
  file.indexStatus === 'U' ||
  file.worktreeStatus === 'U' ||
  ['AA', 'DD'].includes(file.indexStatus + file.worktreeStatus);

export function toChangeEntry(file: GitWorkspaceFile): ChangeEntry {
  const raw = isConflicted(file) ? 'U' : isUntracked(file) ? 'A' : file.worktreeStatus.trim() || file.indexStatus;
  const status = ['A', 'D', 'U', 'R'].includes(raw) ? (raw as ChangeEntry['status']) : 'M';
  return {
    path: file.path,
    previousPath: file.previousPath,
    status,
    additions: file.additions,
    deletions: file.deletions,
  };
}
