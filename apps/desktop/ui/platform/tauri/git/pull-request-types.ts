export interface PrPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}
export interface PrComment {
  id: string;
  databaseId: number | null;
  author: string;
  body: string;
  url: string;
  createdAt: string;
  path: string | null;
  line: number | null;
  diffHunk: string | null;
}
export interface PrReview {
  id: string;
  author: string;
  body: string;
  state: string;
  submittedAt: string;
  url: string;
}
export interface PrThread {
  id: string;
  path: string;
  line: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  comments: PrComment[];
  pageInfo: PrPageInfo;
}
export interface PrCheck {
  id?: string;
  name: string;
  status: string;
  conclusion: string;
  detailsUrl: string;
}
export interface PrFile {
  path: string;
  additions: number;
  deletions: number;
  changeType: string;
  viewerViewedState?: string;
}
export interface PullRequest {
  repositoryKey?: string;
  provider?: PullRequestProvider;
  webBase?: string;
  capabilities?: PullRequestCapabilities;
  number: number;
  title: string;
  body: string;
  url: string;
  state: string;
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  reviewDecision: string;
  comments: PrComment[];
  reviews: PrReview[];
  threads: PrThread[];
  checks: PrCheck[];
  files: PrFile[];
  pageInfo: { comments: PrPageInfo; reviews: PrPageInfo; threads: PrPageInfo; files: PrPageInfo; checks: PrPageInfo };
}
export type PullRequestProvider = 'github' | 'gitlab' | 'bitbucket' | 'azureDevops' | 'gitea';
export interface PullRequestCapabilities {
  comments: boolean;
  threads: boolean;
  reviews: boolean;
  checks: boolean;
  files: boolean;
  edit: boolean;
  lifecycle: boolean;
  merge: boolean;
  draft: boolean;
  advanced: boolean;
  mergeMethods?: Array<'merge' | 'squash' | 'rebase'>;
  create?: boolean;
  comment?: boolean;
  reply?: boolean;
  review?: boolean;
  ready?: boolean;
  close?: boolean;
  reopen?: boolean;
  rerunFailedChecksOnly?: boolean;
  approve?: boolean;
  requestChanges?: boolean;
  inlineComment?: boolean;
  resolveThread?: boolean;
  reviewers?: boolean;
  autoMerge?: boolean;
  reactions?: boolean;
  fileViewed?: boolean;
  rerunChecks?: boolean;
  checkLogs?: boolean;
}
export interface PullRequestSnapshot {
  repositoryKey?: string;
  provider?: PullRequestProvider;
  webBase?: string;
  capabilities?: PullRequestCapabilities;
  repository: string;
  defaultBranch?: string;
  pullRequest: PullRequest | null;
}
export type PrCollection = 'comments' | 'reviews' | 'threads' | 'files' | 'threadComments' | 'checks';
export interface PrPageRequest {
  number: number;
  collection: PrCollection;
  cursor: string;
  threadId?: string;
  headOid?: string;
}
export type PullRequestAction =
  | { kind: 'create'; headOid: string; title: string; body: string; base: string; draft: boolean }
  | { kind: 'comment'; number: number; body: string }
  | { kind: 'reply'; number: number; commentId: number; body: string }
  | { kind: 'review'; number: number; headOid: string; event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; body: string }
  | { kind: 'resolveThread'; number: number; threadId: string; resolved: boolean }
  | { kind: 'merge'; number: number; method: 'squash' | 'merge' | 'rebase'; headOid: string }
  | { kind: 'ready' | 'close' | 'reopen'; number: number }
  | { kind: 'edit'; number: number; title: string; body: string; expectedTitle: string; expectedBody: string }
  | {
      kind: 'inlineComment';
      number: number;
      path: string;
      line: number;
      side: 'LEFT' | 'RIGHT';
      body: string;
      commitOid: string;
    };
export type PrPageItem = PrComment | PrReview | PrThread | PrFile | PrCheck;
export interface PrPage {
  items: PrPageItem[];
  pageInfo: PrPageInfo;
}

export interface PullRequestCatalogItem {
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  url: string;
}
export interface PullRequestCatalogPage {
  items: PullRequestCatalogItem[];
  pageInfo: PrPageInfo;
}
