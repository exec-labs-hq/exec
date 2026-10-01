# P1: Memory search reports no memories when only the query has no match

**Observed:** With active memories in `t3code`, search `violet otter checksum`. The list says `No memories in t3code yet` while the status count still shows existing active memories; the subtitle says `Try searching with different terms.` [Screenshot](/private/tmp/exec-memory-qa-no-match.jpg).

**Expected:** Say `No matching memories` for a nonempty query, with a clear action to clear it. Reserve the no-memories message for an actually empty project/status.

**Inspect:** `apps/desktop/ui/features/memory/screens/MemorySearchScreen.tsx` (`emptyTitle` and `list.query`); `__tests__/MemorySearchScreen.test.tsx`. The current title is derived from project/status but not query.

**Acceptance:** Add a regression case with nonzero counts and zero query results; verify title, subtitle, and clear-search flow. Keep genuine load errors and genuinely empty projects distinct.
