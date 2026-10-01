-- Correct the stored Debug-derived origin spelling used by existing rows.
-- This is intentionally limited to pending automatic suggestions.
UPDATE memory_candidates
SET status = 'dismissed', reviewed_at = unixepoch()
WHERE status = 'pending'
  AND origin IN ('deterministicrule', 'deterministic_rule')
  AND kind IN ('failurefix', 'failure_fix');
