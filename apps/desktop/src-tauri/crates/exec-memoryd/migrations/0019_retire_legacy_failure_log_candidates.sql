-- 0009 and 0010 retired low-precision failure-fix proposals by kind. Rows that
-- were renamed to the legacy origin before that kind existed survived as
-- "Fix for <tool>" suggestions whose body is a raw log, not a lesson. Retire
-- only those pending automatic suggestions. Approved memories, scan proposals,
-- and anything a person edited are never changed.
UPDATE memory_candidates
SET status = 'dismissed', reviewed_at = unixepoch()
WHERE status = 'pending'
  AND origin = 'legacy'
  AND title GLOB 'Fix for *'
  AND body LIKE 'When encountering:%'
  AND body LIKE '%Solution applied successfully%';
