import { errorMessage } from '../../../../platform/tauri/operations.js';
import type { GitWorkspaceAction } from '../../../../platform/tauri/git/source-control-types.js';

/** Preserve actionable recovery without displaying command output or provider errors. */
const recovery: Readonly<Record<string, string>> = {
  provider_not_enabled:
    'Support for other Git hosting providers will be introduced in a future update. Local Git remains available.',
  publish_required: 'Publish this branch and its latest commits before creating a pull request.',
  review_ambiguous: 'Several pull requests use this branch. Open the one you want by number.',
  review_changed: 'This pull request changed. Refresh before continuing.',
  provider_not_found: 'This repository or pull request is unavailable. Check the remote and request number.',
  provider_pr_changed: 'This request was edited elsewhere. Refresh and review your draft before saving.',
  provider_invalid_response: 'The hosting response could not be verified. Refresh and try again.',
  provider_response_invalid: 'The hosting response could not be verified. Refresh and try again.',
  provider_rate_limited: 'The hosting provider needs a pause. Try again later.',
  hosting_deadline_elapsed: 'This hosting request took too long. Refresh before trying again.',
  provider_outcome_unknown:
    'The hosting provider may have completed this action. Refresh and check its result before submitting again.',
  provider_partial_success: 'Part of this action completed. Refresh and check the result before submitting again.',
  creation_unconfirmed:
    'The pull request may have been created. Refresh and check the hosting website before creating another.',
  provider_repository_changed: 'The hosting repository changed. Refresh before continuing.',
  provider_host_mismatch:
    'The connected account belongs to another hosting server. Check the remote and account settings.',
  provider_auth_required: 'Connect an account for this hosting provider, then refresh pull requests.',
  provider_unsupported_action: 'This action is not available for this hosting provider. Continue on its website.',
  provider_remote_required: 'Connect a GitHub.com remote to use pull requests. Local Git work is still available.',
  provider_unavailable: 'Could not reach the hosting provider. Check your connection and refresh.',
  provider_permission: 'Your hosting account cannot perform this action. Check repository access.',
  provider_stale_head: 'The branch changed. Refresh and inspect its latest commits before continuing.',
  provider_head_changed: 'New commits are available. Refresh and inspect them before continuing.',
  provider_action_blocked: 'The hosting provider could not apply this action. Refresh and check its requirements.',
  remote_required: 'Connect a Git remote before syncing. You can still stage files and commit locally.',
  github_cli_missing: 'Install GitHub CLI and run gh auth login, then refresh pull requests.',
  github_sign_in: 'Run gh auth login to connect your GitHub account, then refresh pull requests.',
  github_remote_required: 'Pull requests need a GitHub.com remote. Local source control is still available.',
  github_permission: 'Your GitHub account cannot perform this action. Check repository access.',
  github_pr_missing: 'This pull request is unavailable. Check the number and refresh.',
  github_pr_ambiguous: 'More than one pull request uses this branch. Open one by its number.',
  github_unavailable: 'Could not reach GitHub. Check your connection and refresh.',
  github_busy: 'A pull request action is still running. Wait for it to finish, then refresh.',
  github_outcome_unknown:
    'GitHub may have completed this action. Refresh and check the result before submitting again.',
  github_stale_check: 'The pull request changed. Refresh before reading or rerunning this check.',
  github_stale_head: 'New commits are available. Refresh and review them before submitting.',
  github_head_changed: 'New commits are available. Refresh and review them before continuing.',
  github_pr_changed: 'This pull request was edited elsewhere. Refresh and review your draft before saving.',
  github_timeout: 'GitHub took too long to respond. Refresh to check the latest state.',
  github_not_found: 'This GitHub item is unavailable. Refresh and check your repository access.',
  github_file_missing: 'This file is no longer in the pull request. Refresh its files before continuing.',
  github_diff_limit: 'This pull request has too many files to preview here. Open it on GitHub to continue.',
  host_unresponsive: 'Exec stopped responding. Refresh and check the result before trying again.',
  github_publish_required: 'Publish or push the current branch before creating its pull request.',
  github_merge_blocked: 'GitHub requires more checks or reviews before this pull request can merge.',
  github_action_blocked: 'GitHub could not apply this action. Refresh and check the pull request requirements.',
  github_response_too_large: 'This response is too large. Open the pull request on GitHub for the full result.',
  git_outcome_unknown: 'This repository action could not be confirmed. Restart Exec before trying again.',
  git_busy: 'Another repository action is running. Wait for it to finish, then refresh.',
  repository_busy: 'Another repository action is running. Wait for it to finish, then refresh.',
  repository_changed: 'The repository changed. Refresh and check your selection before trying again.',
  output_too_large: 'This result is too large to display. Narrow the selection and try again.',
  timed_out: 'This action took too long. Refresh and check the result before trying again.',
  invalid_input: 'Check the selected files, branch and message, then try again.',
};

/** Git exits non-zero for ordinary reasons; the action tells the person what to check. */
const gitFailure: Readonly<Record<string, string>> = {
  initialize: "Git couldn't initialize this folder. Check that it is writable, then try again.",
  stage: "Git couldn't update these files. Refresh and try again.",
  unstage: "Git couldn't update these files. Refresh and try again.",
  discard: "Git couldn't discard these edits. Refresh and try again.",
  commit: "Git couldn't create the commit. A commit hook may have failed. Check the repository, then try again.",
  fetch: "Git couldn't reach the remote. Check your connection and sign-in, then try again.",
  pull: "Git couldn't update this branch. It may have diverged from its remote. Fetch, then rebase or merge, and try again.",
  push: "Git couldn't push this branch. The remote may have newer commits. Fetch and pull, then try again.",
  switchBranch: "Git couldn't switch branches. Commit, stash or discard conflicting changes, then try again.",
  createBranch: "Git couldn't create that branch. It may already exist.",
  renameBranch: "Git couldn't rename this branch. The name may already be in use.",
  rebase: "Git couldn't rebase this branch. Check the base branch, then try again.",
  stashSave: "Git couldn't save your work to a stash. Refresh and try again.",
  stashApply: "Git couldn't apply this stash. Your files may conflict with it.",
  stashPop: "Git couldn't apply this stash. Your files may conflict with it.",
  stashDrop: "Git couldn't remove this stash. Refresh and try again.",
  continueOperation: "Git couldn't continue. Resolve and stage every conflicting file first.",
  abortOperation: "Git couldn't cancel this operation. Refresh and try again.",
};

export function sourceControlError(reason: unknown, action?: GitWorkspaceAction['kind']): string {
  const code = reason && typeof reason === 'object' && 'code' in reason ? reason.code : null;
  if (typeof code !== 'string') return errorMessage(reason);
  if (code === 'process_failed' && action && gitFailure[action]) return gitFailure[action];
  if (code === 'idle_timed_out')
    return 'Git stopped responding and was cancelled. Check your connection, then refresh and try again.';
  return recovery[code] ?? errorMessage(reason);
}

export function hasUnknownOutcome(reason: unknown): boolean {
  return (
    !!reason &&
    typeof reason === 'object' &&
    'code' in reason &&
    (reason.code === 'host_unresponsive' ||
      reason.code === 'github_outcome_unknown' ||
      reason.code === 'git_outcome_unknown' ||
      reason.code === 'provider_outcome_unknown' ||
      reason.code === 'creation_unconfirmed' ||
      reason.code === 'provider_partial_success')
  );
}
