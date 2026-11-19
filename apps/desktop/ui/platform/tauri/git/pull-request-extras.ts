import { invokeFinite } from '../client.js';

export type PullRequestExtraAction =
  | { kind: 'draft'; number: number }
  | {
      kind: 'autoMerge';
      number: number;
      method: 'squash' | 'merge' | 'rebase';
      headOid: string;
      enabled: boolean;
    }
  | { kind: 'reviewers'; number: number; add: string[]; remove: string[] }
  | {
      kind: 'reaction';
      number: number;
      commentId: number;
      target: 'issueComment' | 'reviewComment';
      reaction: string;
    }
  | { kind: 'fileViewed'; number: number; path: string; viewed: boolean }
  | { kind: 'rerunChecks'; number: number; runId: number; failedOnly: boolean };

export const runPullRequestExtra = (
  worktreePath: string,
  action: PullRequestExtraAction,
  repositoryKey: string,
): Promise<unknown> =>
  invokeFinite('git_pr_advanced_action', {
    worktree_path: worktreePath,
    repository_key: repositoryKey,
    action,
  });

export const getPullRequestCheckLog = (
  worktreePath: string,
  number: number,
  runId: number,
  repositoryKey: string,
): Promise<{ text: string; truncated: boolean }> =>
  invokeFinite('git_pr_check_log', {
    worktree_path: worktreePath,
    repository_key: repositoryKey,
    request: { number, runId },
  });
