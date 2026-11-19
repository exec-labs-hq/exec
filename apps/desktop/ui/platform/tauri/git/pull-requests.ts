import { invokeFinite } from '../client.js';
import type { PrPage, PrPageRequest, PullRequestAction, PullRequestSnapshot } from './pull-request-types.js';

export const getPullRequest = (worktreePath: string, number?: number): Promise<PullRequestSnapshot> =>
  invokeFinite('git_pr_snapshot', { worktree_path: worktreePath, number: number ?? null });
export const getPullRequestPage = (
  worktreePath: string,
  request: PrPageRequest,
  repositoryKey: string,
): Promise<PrPage> =>
  invokeFinite('git_pr_page', { worktree_path: worktreePath, request, repository_key: repositoryKey });
export const runPullRequestAction = (
  worktreePath: string,
  action: PullRequestAction,
  repositoryKey: string,
): Promise<unknown> =>
  invokeFinite('git_pr_action', { worktree_path: worktreePath, action, repository_key: repositoryKey });

export const getPullRequestFilePatch = (
  worktreePath: string,
  request: { number: number; path: string; headOid: string },
  repositoryKey: string,
): Promise<{ patch: string; tooLarge: boolean }> =>
  invokeFinite('git_pr_file_patch', { worktree_path: worktreePath, request, repository_key: repositoryKey });

export const getPullRequestCatalog = (
  worktreePath: string,
  repositoryKey: string,
  cursor?: string | null,
): Promise<import('./pull-request-types.js').PullRequestCatalogPage> =>
  invokeFinite('git_pr_list', {
    worktree_path: worktreePath,
    repository_key: repositoryKey,
    request: { cursor: cursor ?? null },
  });
