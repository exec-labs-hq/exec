# P2 quality: Preview suggestions are hard to evaluate as lessons

**Observed:** `t3code` Preview showed six suggestions. Examples included raw failure-style titles such as `Fix for bash`, data-dump-like text, and broad `Across projects` scope. Opening a legacy suggestion showed `Why this was suggested: This older suggestion is waiting for review`, which provides no evidence or rationale. [Screenshot](/private/tmp/exec-memory-qa-preview.jpg).

**Expected:** A candidate states a reusable rule, the situation where it applies, and why the evidence supports it. Project-derived candidates should not default to broad scope without justification.

**Inspect:** `apps/desktop/ui/features/memory/components/CandidateDraftForm.tsx` (`suggestionReason` is generic); `CandidateDetailScreen.tsx`, `CandidateEvidenceSection.tsx`, and candidate generation/legacy import in the Memory backend. Separate legacy-data cleanup from current-generation quality.

**Acceptance:** Test representative failure logs and old suggestions: weak candidates are filtered or clearly labeled for rewrite; the review page shows concrete source evidence. Do not auto-approve existing user candidates.
