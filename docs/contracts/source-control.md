# Workspace source control IPC

All commands use `invokeFinite` and the authenticated daemon Git dispatcher.
Every `worktree_path` must belong to a repository registered to the current
account. Request envelopes use snake_case and reject unknown fields; nested
request/action models and responses use camelCase. These additive commands are
listed in `packages/core/src/exec-protocol/operations.contract.json` and its
generated protocol inventory.

GitHub.com is the only enabled hosting provider. GitLab, Bitbucket Cloud, Azure
DevOps and Gitea adapters remain in source for future introduction. Every hosted
entry point returns `provider_not_enabled` for those providers before account
lookup or network activity, including self-hosted GitLab/Gitea remotes. The UI
shows future availability without hosted actions. This gate does not restrict
local Git operations or ordinary folders.

| Commands | Envelope beyond `worktree_path` | Result |
| --- | --- | --- |
| `git_workspace_snapshot` | None | Repository/folder state, revision, branches, files, recent commits, stashes and operation. |
| `git_workspace_action` | `action` | Null after completion. Non-fetch writes require the observed `expectedRevision`; initialization is explicit. |
| `git_workspace_diff` | `path`, `staged` | Bounded literal-path patch. |
| `git_workspace_history` | `request` with skip, limit, allRefs, expectedHead | Parent-aware commits, hasMore and pinned head. |
| `git_workspace_compare` | `request` with base | Immutable base/head/merge-base OIDs and changed files. |
| `git_workspace_commit_diff` | `request` with oid, optional baseOid/path | Bounded immutable commit/base patch. |
| `git_pr_snapshot` | Optional `number` | Provider, repositoryKey, webBase, defaultBranch, capabilities and nullable pullRequest. Without a number, discover this branch's request. |
| `git_pr_list` | `repository_key`, `request` with optional cursor | Up to 30 open repository PR summaries and pageInfo. |
| `git_pr_page` | `repository_key`, `request` with number, collection, cursor, optional threadId/headOid | Collection items and pageInfo. Checks require headOid. |
| `git_pr_file_patch` | `repository_key`, `request` with number, path, headOid | Actual remote patch and tooLarge. |
| `git_pr_check_log` | `repository_key`, `request` with number and runId | Bounded text excerpt and truncated. |
| `git_pr_action` | `repository_key`, `action` | Provider-specific confirmation or null. |
| `git_pr_advanced_action` | `repository_key`, `action` | Provider-specific confirmation or null. |

The renderer treats `repositoryKey` and continuation cursors as opaque.
Native verifies the selected repository before continuations and effects.
Creation verifies the current branch and commit; reviews, patches, checks and
merges verify the inspected remote commit. Local revisions bind confirmations
to observed file/index/stash state. Unsaved editor buffers also block actions
that stage or rewrite those files.

Snapshot capabilities are authoritative. Unsupported provider actions remain
unavailable in the renderer and fail closed in native code. Credentials stay
native. Requests never follow redirects or leave the validated provider API
repository path. Mutation admission remains held until subprocess/network work
ends even if the caller disappears. Uncertain write outcomes require explicit
reconciliation; the UI preserves drafts and does not automatically repeat them.

PR catalog cursors bind repository identity, page/offset limits and previous
page fingerprints. Other collections expose explicit continuations, including
comments inside long review threads. Limits and partial/truncated outputs must
remain visible. An ordinary folder requires explicit initialization; a local
repository without a remote still supports staging, commits and history.
