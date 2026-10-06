use rusqlite::{params, TransactionBehavior};

use super::super::{db_error, Store};
use super::records::read_record;
use super::types::RETAINED_ROWS;
use super::NotificationRecord;

impl Store {
    /// Rows that may contribute to the one banner a delivery pass is allowed.
    ///
    /// Crosses organizations on purpose: a banner is about this computer, and
    /// whichever workspace is selected right now is not what decides whether
    /// something is worth saying. Marking them delivered happens in the same
    /// transaction, so a crash cannot produce the same banner twice.
    ///
    /// The window is what keeps a return from holiday quiet: anything Exec
    /// learned longer ago than this is history, and history belongs in the list
    /// rather than on top of somebody's screen.
    pub fn claim_notification_banners(
        &self,
        user_id: &str,
        window_ms: i64,
        now_ms: i64,
    ) -> Result<Vec<NotificationRecord>, String> {
        self.claim_banners(user_id, window_ms, now_ms, 20)
    }

    pub fn claim_one_notification_banner(
        &self,
        user_id: &str,
        window_ms: i64,
        now_ms: i64,
    ) -> Result<Vec<NotificationRecord>, String> {
        self.claim_banners(user_id, window_ms, now_ms, 1)
    }

    fn claim_banners(
        &self,
        user_id: &str,
        window_ms: i64,
        now_ms: i64,
        limit: i64,
    ) -> Result<Vec<NotificationRecord>, String> {
        let banner_kinds: Vec<&str> = crate::notifications::KINDS
            .iter()
            .filter(|spec| spec.interrupt == crate::notifications::Interrupt::Banner)
            .map(|spec| spec.kind)
            .collect();
        if banner_kinds.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = (4..4 + banner_kinds.len())
            .map(|index| format!("?{index}"))
            .collect::<Vec<_>>()
            .join(",");
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let claimed: Vec<NotificationRecord> = {
            let mut statement = transaction
                .prepare(&format!(
                    "SELECT id, shape, source, kind, severity, subject_kind, subject_id, \
                            group_key, project_id, reason_code, params, item_count, \
                            occurred_at_ms, resolved_at_ms, read_at_ms \
                     FROM notifications \
                     WHERE user_id = ?1 AND delivered_at_ms IS NULL AND read_at_ms IS NULL \
                       AND dismissed_at_ms IS NULL AND resolved_at_ms IS NULL \
                       AND observed_at_ms >= ?2 AND kind IN ({placeholders}) \
                     ORDER BY observed_at_ms ASC LIMIT ?3"
                ))
                .map_err(db_error)?;
            let floor = now_ms - window_ms;
            let mut values: Vec<&dyn rusqlite::ToSql> = vec![&user_id, &floor, &limit];
            for kind in &banner_kinds {
                values.push(kind);
            }
            let rows = statement
                .query_map(values.as_slice(), read_record)
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        for record in &claimed {
            transaction
                .execute(
                    "UPDATE notifications SET delivered_at_ms = ?2 WHERE id = ?1",
                    params![record.id, now_ms],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(claimed)
    }

    /// Keep the inbox bounded, in the order that loses the least.
    ///
    /// Dismissed rows go first, then resolved ones that have been read. An open
    /// alert that still needs somebody is never pruned, at any age and at any
    /// count: it is the one row whose absence would be a lie.
    pub fn prune_notifications(&self, user_id: &str) -> Result<usize, String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "DELETE FROM notifications WHERE id IN ( \
                   SELECT id FROM notifications \
                   WHERE user_id = ?1 \
                     AND NOT (shape = 'alert' AND severity = 'action' \
                              AND resolved_at_ms IS NULL AND dismissed_at_ms IS NULL) \
                   ORDER BY (dismissed_at_ms IS NULL) ASC, \
                            (resolved_at_ms IS NULL) ASC, \
                            occurred_at_ms ASC \
                   LIMIT MAX(0, (SELECT COUNT(*) FROM notifications WHERE user_id = ?1) - ?2) \
                 )",
                params![user_id, RETAINED_ROWS],
            )
            .map_err(db_error)
    }
}
