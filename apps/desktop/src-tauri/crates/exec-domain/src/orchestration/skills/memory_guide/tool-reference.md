# Tool reference

In a managed project chat, omit `project` and `project_id` even if you know the repository name or ID. Exec selects this chat's checkout automatically; `scope: "all"` includes its project notes and personal notes.
Start with `memory_overview({"scope":"all"})`, then `memory_retrieve({"query":"distinctive words","scope":"all"})`, replacing the query with relevant words.
Use `memory_retrieve` for all note searches and exact reads. If a tool reports a bound project, retry without project selectors rather than guessing an alias.

## memory_overview

| Parameter | Meaning |
|---|---|
| `scope` | `personal`, `project` or `all` (default) |
| `project` | Unbound chats only, within authorized selection. Omit in bound project chats, even when the name or ID is known. `project_id` is never an agent input. |

Returns `personal_index`, `project_index` (text and absolute path), `counts`, `unreadable`, `project_id`, `project_root`.
A bound session's project index belongs to its own checkout, not the Console union. The tool rebuilds generated indexes, including those with conflict markers.

## memory_retrieve

| Parameter | Meaning |
|---|---|
| `query` | Words to match, at most 2000 |
| `task` | Current work, used when `query` is empty |
| `scope` | `personal`, `project`, `all` (default) |
| `project` | Unbound chats only, within authorized selection. Omit in bound project chats, even when the name or ID is known. `project_id` is never an agent input. |
| `labels` | Up to four, all must match |
| `id` | Exact memory selector; skips ranking, preserves authorization/scope/status |
| `path` | Note filename within an authorized lane; skips ranking, preserves authorization/scope/status. Use the filename from a returned absolute path. |
| `status` | `active` (default), `archived`, `all`; explicit non-active reads still require authorized access |
| `updated_since` | ISO time, updated at or after |
| `sort` | `relevance` (default) or `recent` |
| `limit` | 1 to 20, default 5 |
| `cursor` | The previous `next_cursor`, bound to the same filters and checkout |
| `detail` | `snippet` (default) or `full` |

Returns `items` with `id`, `scope`, absolute `path`, `title`, `labels`, `applies_when`, `revision`, `content_hash`, opaque `read_token`, `created`, `updated`, `status`, `snippet` or `lines`, `score`; plus `total`, `truncated`, `next_cursor`, `mode`.
The token identifies the authorized checkout and read version. It is not a root path and cannot grant another checkout's access.
Private review evidence is never returned to agents. An exact selector cannot bypass a bound project or the selected status.

## memory_remember

This is the revision-2 outcome contract published with the tool descriptor.

| Parameter | Meaning |
|---|---|
| `title` | Required for `new`, `append`, `replace`; at most 80 |
| `lines` | Required for `new`, `append`, `replace`; 1 to 12 |
| `scope` | Required, `personal` or `project`; legacy `global` means personal |
| `labels` | Up to four |
| `applies_when` | At most 200 |
| `refs` | Up to eight |
| `decision` | `{action, target_id}`; `new`, `append`, `replace`, `archive`, `restore`, `skip` |
| `read_token` | Required for an existing-target mutation; obtained from retrieve |
| `expected_revision` | Required with the token; the retrieved revision |
| `expected_content_hash` | Required with the token; the retrieved content hash |
| `dry_run` | Validate and show similar notes, save nothing and consume no save slot |

`archive` and `restore` need only scope, target decision and all three preconditions; they do not need title or lines. `skip` saves nothing.
A target write without the preconditions returns `needs_decision` and `similar`, with no overwrite.
A changed precondition detected before publication returns `conflict` without changing the note. A detectable late editor race also returns conflict and preserves both versions in recovery storage; it cannot be forced. Retrieve again and reconcile before a new decision.

Returns `outcome` (`saved`, `appended`, `replaced`, `archived`, `restored`, `skipped`, `needs_decision`, `refused`, `conflict`), `id`, `revision`, `content_hash`, `read_token`, `path`, `scope`, `similar`, `refused_reason`, `conflict_reason` as applicable.
`refused_reason` is `session_cap`, `invalid`, `secret_detected`, `no_project`, `archived_match`, `incomplete_catalog`, `recovery_conflict`, `unsupported_filesystem` or `resource_limit`. `conflict_reason` distinguishes stale bytes/version, unavailable checkout/token and preserved late edits.
Successful target mutations return fresh read metadata. Neither raw roots nor caller-selected write paths are accepted.
