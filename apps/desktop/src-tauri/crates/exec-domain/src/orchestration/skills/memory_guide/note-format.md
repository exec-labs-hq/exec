# Note format

One note is `<slug>-<id8>.md`. The first frontmatter block holds metadata; body text is never metadata.

```text
---
exec-memory: 2
id: mem_ea2db427-d086-4870-abc6-725251e8a263
scope: project
title: Build only after script edits
status: active
labels: build node
applies_when: package.json scripts change
ref: apps/desktop/package.json
revision: 3
created: 2026-10-05T10:12:00Z
created_by: agent:claude_code
updated: 2026-10-07T09:00:00Z
updated_by: user
archived_at:
superseded_by:
---
```

- Format `2` is supported. Unknown formats, duplicate keys except `ref`, bad required fields, conflict markers, oversized files and a scope that disagrees with the lane are unreadable.
- `status` is `active`, `archived` or `superseded`; active reads exclude the other two.
- Header keys are one per line. `ref` may repeat up to eight times.
- `revision` increases on Exec content/status changes. A human edit can leave it unchanged; retrieve returns a content hash and opaque read token for safe writes.
- `created`, `updated` and a nonempty `archived_at` use UTC `YYYY-MM-DDTHH:MM:SSZ`.
- `created_by` and `updated_by` are `user`, `agent` or `agent:<harness>`.
- Personal directories are private (`0700`); personal notes, indexes and temporary files are `0600`. Project files use repository permissions.

## Body and revisions

Keep one fact per line, at most 12 lines. Source annotations may end a line, and `[[slug-id8]]` links another note.
Content revisions are newest first, capped at 50 entries:

```text
## Revisions
- r3 | 2026-10-07T09:00:00Z | user | ui | edited | tightened line 1
- r2 | 2026-10-06T14:30:00Z | agent:codex | mcp | appended
- r1 | 2026-10-05T10:12:00Z | agent:claude_code | mcp | created
```

Content actions are `created`, `appended`, `replaced`, `edited`, `archived`, `restored`, `superseded`.
Counts, ratings, last-used times and non-content audit events such as confirmations and blocked attempts live in runtime storage.
The Console combines that audit history with note revisions using the existing event shapes; the revision log alone is not the full history.

## MEMORY.md

Generated from readable notes. `## Index` lists active notes and `## Archived - skip` lists archived ones; superseded entries are marked to skip.
Call `memory_overview` to rebuild an index with conflict markers. Never edit or delete it as an agent.
A conflicting note is reported as unreadable and preserved for the person to resolve.
