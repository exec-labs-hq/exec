# P3 copy: Empty states ignore the selected Memory status

**Observed:** Archived 0 showed `Nothing archived` followed by `Lessons your coding agents can use will appear here`, although archived lessons are not available to agents. After archiving two QA memories, Active 0 said `No memories in t3code yet` despite Archived 2.

**Expected:** Use status-specific copy: `No active memories` when archived items exist; Archived 0 should explain that archived lessons appear here. Keep no-match search copy separate (see `02-search-empty-state.md`).

**Inspect:** `apps/desktop/ui/features/memory/screens/MemorySearchScreen.tsx` computes title from `status` but reuses one description and ignores archived count for Active 0.

**Acceptance:** Cover Active 0/Archived 2, Active 0/Archived 0, Archived 0, and a nonmatching query in component tests.
