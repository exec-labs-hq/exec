import type {
  PullRequestAction,
  PullRequestProvider,
  PullRequestSnapshot,
  PrCollection,
} from '../../../../platform/tauri/git/pull-request-types.js';
import type { PullRequestCapabilities } from '../../../../platform/tauri/git/pull-request-types.js';
import { noProviderCapabilities, githubCapabilities } from './provider-capabilities.js';
// Other provider adapters are retained; we will introduce in future.
const labels: Record<PullRequestProvider, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
  azureDevops: 'Azure DevOps',
  gitea: 'Gitea',
};
export function resolvePullRequestHosting(snapshot: PullRequestSnapshot | null) {
  const provider = snapshot?.provider ?? 'github';
  return {
    provider,
    label: labels[provider],
    repositoryKey: snapshot?.repositoryKey ?? null,
    webBase: snapshot?.webBase ?? (provider === 'github' ? 'https://github.com' : ''),
    capabilities: {
      ...(snapshot && provider === 'github' ? githubCapabilities : noProviderCapabilities),
      ...snapshot?.capabilities,
    },
    requestName: provider === 'gitlab' ? 'merge request' : 'pull request',
  };
}
export function safeProviderLink(url: string, webBase: string): boolean {
  try {
    if (/[\u0000-\u001f\u007f]/.test(url + webBase)) return false;
    const target = new URL(url);
    const base = new URL(webBase);
    return (
      target.protocol === 'https:' &&
      base.protocol === 'https:' &&
      target.origin === base.origin &&
      !target.username &&
      !target.password &&
      !base.username &&
      !base.password
    );
  } catch {
    return false;
  }
}
export function safeCheckLink(url: string): boolean {
  try {
    const value = new URL(url);
    return !/[\u0000-\u001f\u007f]/.test(url) && value.protocol === 'https:' && !value.username && !value.password;
  } catch {
    return false;
  }
}
const actionCapability: Record<Exclude<PullRequestAction['kind'], 'create'>, keyof PullRequestCapabilities> = {
  comment: 'comments',
  reply: 'threads',
  review: 'reviews',
  resolveThread: 'threads',
  merge: 'merge',
  ready: 'draft',
  close: 'lifecycle',
  reopen: 'lifecycle',
  edit: 'edit',
  inlineComment: 'threads',
};
export function canRunPullRequestAction(snapshot: PullRequestSnapshot | null, action: PullRequestAction): boolean {
  if (!snapshot) return false;
  const capabilities = resolvePullRequestHosting(snapshot).capabilities;
  if (capabilities[action.kind] === false) return false;
  if (action.kind === 'ready' && (!capabilities.draft || !capabilities.lifecycle)) return false;
  if (action.kind === 'review' && action.event === 'APPROVE' && !capabilities.approve) return false;
  if (action.kind === 'review' && action.event === 'REQUEST_CHANGES' && !capabilities.requestChanges) return false;
  if (action.kind === 'inlineComment' && !capabilities.inlineComment) return false;
  if (action.kind === 'resolveThread' && !capabilities.resolveThread) return false;
  return action.kind === 'create'
    ? !action.draft || capabilities.draft
    : capabilities[actionCapability[action.kind]] === true;
}
export function canPagePullRequest(snapshot: PullRequestSnapshot | null, collection: PrCollection): boolean {
  const key = collection === 'threadComments' ? 'threads' : collection;
  return resolvePullRequestHosting(snapshot).capabilities[key] === true;
}
