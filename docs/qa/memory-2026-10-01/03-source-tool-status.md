# P1: Antigravity source says Set up while Memory tools work

**Observed:** Sources > Antigravity > Memory tools displayed `Set up`. In the same signed-in Exec app, Antigravity successfully called `exec/memory_remember`, `exec/memory_search`, and `exec/memory_get`; fresh-session retrieval also worked.

**Expected:** Initial source status reflects actual installed tool configuration, and refresh/reopen retains it. Setup should be offered only when action is needed.

**Inspect:** `apps/desktop/ui/features/memory/screens/SourceDetailScreen.tsx`: `mcpResult` starts `null` and becomes `Configured` only after setup in that component instance. Check the source descriptor/backend configuration probe and `__tests__/SourceDetailScreen.test.tsx`.

**Acceptance:** With tools already configured, opening Sources shows `Configured` without clicking Setup. Missing, approval-needed, and failed states remain accurate. Avoid reconfiguring tools as a status probe.

**Adjacent verification:** The page showed six-digit `Previous sessions` counts for Pi and Antigravity. Confirm these are session counts rather than events, then label the metric accordingly.
