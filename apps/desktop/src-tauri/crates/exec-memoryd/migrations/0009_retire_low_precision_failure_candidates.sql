-- The earlier synthesis rule treated any substring "ok" as a successful
-- recovery. Retire its pending deterministic proposals rather than asking a
-- person to review noisy inferred memories. Approved and user-created data is
-- never changed.
UPDATE memory_candidates
SET status = 'dismissed', reviewed_at = unixepoch()
WHERE status = 'pending'
  AND origin = 'deterministic_rule'
  AND kind IN ('failurefix', 'failure_fix');
