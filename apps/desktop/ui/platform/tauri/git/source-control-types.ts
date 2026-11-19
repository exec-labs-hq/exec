export interface GitWorkspaceFile {
  path: string;
  previousPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  additions: number;
  deletions: number;
}
export interface GitWorkspaceSnapshot {
  isRepository: boolean;
  hasRemote: boolean;
  revision: string;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitWorkspaceFile[];
  branches: { name: string; current: boolean; remote: boolean }[];
  commits: { oid: string; subject: string; author: string; date: string }[];
  stashes: { reference: string; subject: string }[];
  operation: 'merge' | 'rebase' | 'cherry-pick' | null;
}
export type GitWorkspaceAction = (
  | { kind: 'initialize' }
  | { kind: 'stage' | 'unstage' | 'discard'; paths: string[] }
  | { kind: 'commit'; message: string }
  | { kind: 'fetch' | 'pull' | 'push' }
  | { kind: 'switchBranch' | 'createBranch' | 'renameBranch'; branch: string }
  | { kind: 'rebase'; base: string }
  | { kind: 'stashSave'; message: string }
  | { kind: 'stashApply' | 'stashPop' | 'stashDrop'; reference: string }
  | { kind: 'continueOperation' | 'abortOperation' }
) & { expectedRevision?: string };

export interface GitHistoryCommit {
  oid: string;
  parents: string[];
  subject: string;
  author: string;
  date: string;
}
export interface GitHistoryPage {
  commits: GitHistoryCommit[];
  hasMore: boolean;
  head: string | null;
}
export interface GitHistoryRequest {
  skip: number;
  limit: number;
  allRefs: boolean;
  expectedHead?: string | null;
}
export interface GitBranchComparison {
  baseOid: string;
  headOid: string;
  mergeBase: string;
  files: import('../../../entities/workspace/model/files.js').ChangeEntry[];
}
