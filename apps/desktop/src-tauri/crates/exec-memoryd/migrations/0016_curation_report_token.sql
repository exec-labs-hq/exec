-- An issued curation step may be reported only once for its current lease.
ALTER TABLE sync_queue ADD COLUMN report_token TEXT;
