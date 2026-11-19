import { invokeFinite } from '../client.js';
import type {
  GitWorkspaceAction,
  GitWorkspaceSnapshot,
  GitHistoryPage,
  GitHistoryRequest,
  GitBranchComparison,
} from './source-control-types.js';

export const getGitWorkspace = (worktreePath: string): Promise<GitWorkspaceSnapshot> =>
  invokeFinite('git_workspace_snapshot', { worktree_path: worktreePath });

export const getGitWorkspaceDiff = (worktreePath: string, path: string, staged: boolean): Promise<string> =>
  invokeFinite('git_workspace_diff', { worktree_path: worktreePath, path, staged });

export const runGitWorkspaceAction = (worktreePath: string, action: GitWorkspaceAction): Promise<void> =>
  invokeFinite('git_workspace_action', { worktree_path: worktreePath, action });

export const getGitWorkspaceHistory = (worktreePath: string, request: GitHistoryRequest): Promise<GitHistoryPage> =>
  invokeFinite('git_workspace_history', { worktree_path: worktreePath, request });
export const getGitWorkspaceComparison = (worktreePath: string, base: string): Promise<GitBranchComparison> =>
  invokeFinite('git_workspace_compare', { worktree_path: worktreePath, request: { base } });
export const getGitWorkspaceCommitDiff = (
  worktreePath: string,
  oid: string,
  path?: string,
  baseOid?: string,
): Promise<string> =>
  invokeFinite('git_workspace_commit_diff', {
    worktree_path: worktreePath,
    request: { oid, ...(path ? { path } : {}), ...(baseOid ? { baseOid } : {}) },
  });
