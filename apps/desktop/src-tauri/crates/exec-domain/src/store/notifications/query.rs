use rusqlite::{params, TransactionBehavior};

use super::super::{db_error, Store};
use super::records::read_record;
use super::types::PAGE_LIMIT;
use super::{InboxCursor, InboxFilter, NotificationRecord, NotificationSummary};

impl Store {
    /// One page of the inbox.
    ///
    /// A person's own Loop notices live in the local partition (`organization_id`
    /// of `''`) and are visible whichever workspace is active, so every read and
    /// write here covers the active workspace and that partition.
    ///
    /// The order is the whole reading experience and it is expressed once, here:
    /// open alerts that need somebody first and oldest-first among themselves,
    /// because the thing waiting longest is the thing most likely forgotten;
    /// then everything unread, newest first; then read; then resolved, quietly
    /// last. Keyset paging on `(occurred_at_ms, id)` keeps a long history from
    /// being read to show its first page.
    pub fn list_notifications(
        &self,
        user_id: &str,
        organization_id: &str,
        filter: InboxFilter,
        source: Option<&str>,
        after: Option<InboxCursor>,
    ) -> Result<Vec<NotificationRecord>, String> {
        let connection = self.lock_connection()?;
        let mut clauses = String::from(
            "user_id = ?1 AND organization_id IN (?2, '') AND dismissed_at_ms IS NULL",
        );
        if filter == InboxFilter::NeedsAction {
            clauses.push_str(
                " AND shape = 'alert' AND severity = 'action' AND resolved_at_ms IS NULL",
            );
        }
        let mut next = 3;
        if after.is_some() {
            clauses.push_str(&format!(
                " AND (occurred_at_ms < ?{next} OR (occurred_at_ms = ?{next} AND id < ?{}))",
                next + 1
            ));
            next += 2;
        }
        if filter == InboxFilter::Source {
            clauses.push_str(&format!(" AND source = ?{next}"));
        }
        let sql = format!(
            "SELECT id, shape, source, kind, severity, subject_kind, subject_id, group_key, \
                    project_id, reason_code, params, item_count, occurred_at_ms, \
                    resolved_at_ms, read_at_ms \
             FROM notifications WHERE {clauses} \
             ORDER BY CASE \
                        WHEN resolved_at_ms IS NOT NULL THEN 3 \
                        WHEN shape = 'alert' AND severity = 'action' THEN 0 \
                        WHEN read_at_ms IS NULL THEN 1 \
                        ELSE 2 END ASC, \
                      CASE WHEN shape = 'alert' AND severity = 'action' \
                             AND resolved_at_ms IS NULL \
                           THEN occurred_at_ms ELSE -occurred_at_ms END ASC, \
                      id DESC \
             LIMIT {PAGE_LIMIT}"
        );
        // Bound positionally in the order the clauses were assembled, so the
        // statement never carries a placeholder it does not reference.
        let mut values: Vec<Box<dyn rusqlite::ToSql>> = vec![
            Box::new(user_id.to_string()),
            Box::new(organization_id.to_string()),
        ];
        if let Some(cursor) = after {
            values.push(Box::new(cursor.occurred_at_ms));
            values.push(Box::new(cursor.id));
        }
        if filter == InboxFilter::Source {
            values.push(Box::new(source.unwrap_or_default().to_string()));
        }
        let bound: Vec<&dyn rusqlite::ToSql> = values.iter().map(|value| value.as_ref()).collect();
        let mut statement = connection.prepare(&sql).map_err(db_error)?;
        let rows = statement
            .query_map(bound.as_slice(), read_record)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// The badge, and the per-source rail counts.
    pub fn notification_summary(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<NotificationSummary, String> {
        let connection = self.lock_connection()?;
        let unread: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM notifications \
                 WHERE user_id = ?1 AND organization_id IN (?2, '') \
                   AND read_at_ms IS NULL AND dismissed_at_ms IS NULL \
                   AND resolved_at_ms IS NULL",
                params![user_id, organization_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let mut statement = connection
            .prepare(
                "SELECT source, COUNT(*) FROM notifications \
                 WHERE user_id = ?1 AND organization_id IN (?2, '') AND shape = 'alert' \
                   AND severity = 'action' AND resolved_at_ms IS NULL \
                   AND dismissed_at_ms IS NULL \
                 GROUP BY source",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, organization_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(db_error)?;
        Ok(NotificationSummary {
            unread,
            open_by_source: rows.collect::<rusqlite::Result<_>>().map_err(db_error)?,
        })
    }

    /// Mark rows read. Empty ids means everything in this workspace.
    ///
    /// Only ever moves from unread to read, and only for rows this account owns
    /// in the workspace it is looking at.
    pub fn mark_notifications_read(
        &self,
        user_id: &str,
        organization_id: &str,
        ids: &[String],
        now_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if ids.is_empty() {
            transaction
                .execute(
                    "UPDATE notifications SET read_at_ms = ?3 \
                     WHERE user_id = ?1 AND organization_id IN (?2, '') AND read_at_ms IS NULL",
                    params![user_id, organization_id, now_ms],
                )
                .map_err(db_error)?;
        } else {
            for id in ids {
                transaction
                    .execute(
                        "UPDATE notifications SET read_at_ms = ?4 \
                         WHERE id = ?1 AND user_id = ?2 AND organization_id IN (?3, '') \
                           AND read_at_ms IS NULL",
                        params![id, user_id, organization_id, now_ms],
                    )
                    .map_err(db_error)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    /// Take one row out of every list.
    ///
    /// Dismissing is the person's answer to a statement, so it also marks it
    /// read: a row cannot be gone from the list and still counted in the badge.
    pub fn dismiss_notification(
        &self,
        user_id: &str,
        organization_id: &str,
        id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE notifications \
                 SET dismissed_at_ms = ?4, read_at_ms = COALESCE(read_at_ms, ?4) \
                 WHERE id = ?1 AND user_id = ?2 AND organization_id IN (?3, '')",
                params![id, user_id, organization_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
