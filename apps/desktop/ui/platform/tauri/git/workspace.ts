import type { ChangeEntry } from '../../../entities/workspace/model/files.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import {
  gitFileAtBaseArgs,
  gitFileAtHeadArgs,
  gitReviewStatusArgs,
  gitStatusArgs,
} from './contracts.js';

export const getGitStatus = (worktreePath: string): Promise<ChangeEntry[]> =>
  isBrowserPreview
    ? Promise.resolve([{ path: 'constants.ts', status: 'M', additions: 1, deletions: 1 }])
    : invokeFinite<ChangeEntry[]>('git_status', gitStatusArgs(worktreePath));

export const getGitFileAtHead = (worktreePath: string, relPath: string): Promise<string | null> =>
  isBrowserPreview
    ? Promise.resolve("export const APP_NAME = 'Old Exec';\n")
    : invokeFinite<string | null>('git_file_head', gitFileAtHeadArgs(worktreePath, relPath));

export const getGitReviewStatus = (worktreePath: string, baseBranch: string): Promise<ChangeEntry[]> =>
  isBrowserPreview
    ? getGitStatus(worktreePath)
    : invokeFinite<ChangeEntry[]>('git_review_status', gitReviewStatusArgs(worktreePath, baseBranch));

export const getGitFileAtBase = (
  worktreePath: string,
  baseBranch: string,
  relPath: string,
): Promise<string | null> =>
  isBrowserPreview
    ? getGitFileAtHead(worktreePath, relPath)
    : invokeFinite<string | null>('git_file_base', gitFileAtBaseArgs(worktreePath, baseBranch, relPath));
