//! Organizations are gone: Exec is for individuals. Every local table that
//! stamped an owning organization drops that column, and the indexes that
//! included it are rebuilt without it.
//!
//! Notifications were unique per `(user, organization, dedupe_key)`, so the same
//! notice could exist once per organization. It is now unique per
//! `(user, dedupe_key)`; keep the latest event or user lifecycle change.
//! Observation and delivery times are bookkeeping, not meaningful updates.
//! Legacy rows have no updated-at field; version and id break equal-time ties.
pub(in crate::store) const SQL: &str = r#"
DROP INDEX mcp_clients_owner;
ALTER TABLE mcp_clients DROP COLUMN organization_id;
CREATE INDEX mcp_clients_owner ON mcp_clients(user_id,created_at_ms);

ALTER TABLE runs DROP COLUMN organization_id;
ALTER TABLE loops DROP COLUMN organization_id;

DROP INDEX notifications_identity_idx;
DROP INDEX notifications_inbox_idx;
DROP INDEX notifications_unread_idx;
DROP INDEX notifications_open_idx;
DELETE FROM notifications
 WHERE id IN (
   SELECT id FROM (
     SELECT id, ROW_NUMBER() OVER (
       PARTITION BY user_id, dedupe_key
       ORDER BY MAX(occurred_at_ms, COALESCE(resolved_at_ms, occurred_at_ms),
                    COALESCE(read_at_ms, occurred_at_ms),
                    COALESCE(dismissed_at_ms, occurred_at_ms)) DESC,
                version DESC, id DESC
     ) AS duplicate_rank
     FROM notifications
   ) WHERE duplicate_rank > 1
 );
ALTER TABLE notifications DROP COLUMN organization_id;
CREATE UNIQUE INDEX notifications_identity_idx
  ON notifications(user_id, dedupe_key);
CREATE INDEX notifications_inbox_idx
  ON notifications(user_id, occurred_at_ms DESC, id DESC)
  WHERE dismissed_at_ms IS NULL;
CREATE INDEX notifications_unread_idx
  ON notifications(user_id)
  WHERE read_at_ms IS NULL AND dismissed_at_ms IS NULL AND resolved_at_ms IS NULL;
CREATE INDEX notifications_open_idx
  ON notifications(user_id, source)
  WHERE shape = 'alert' AND resolved_at_ms IS NULL AND dismissed_at_ms IS NULL;

DROP INDEX usage_events_sync_idx;
ALTER TABLE usage_events DROP COLUMN organization_id;
CREATE INDEX usage_events_sync_idx
  ON usage_events(synced_at, unsendable_reason, created_at);
"#;
