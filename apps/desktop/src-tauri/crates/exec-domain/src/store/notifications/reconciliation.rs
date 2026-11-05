use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::{db_error, Store};
use super::NotificationWrite;

impl Store {
    /// Write one statement from a producer.
    ///
    /// Idempotent on `dedupe_key`. A repeat of the same statement moves
    /// `observed_at_ms` and nothing else, so re-observing a two-day-old blocked
    /// Run does not present it as new. A changed count or reason is a new
    /// version of the same statement: the row is updated in place and, because
    /// the fact changed, offered for delivery again.
    ///
    /// A resolved alert that becomes true again is reopened rather than
    /// duplicated - the same problem returning is the same row. A dismissal
    /// answered the earlier statement, so a changed or returning statement is
    /// shown again instead of staying hidden behind it.
    pub fn upsert_notification(
        &self,
        user_id: &str,
        organization_id: &str,
        write: &NotificationWrite,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        upsert_within(&connection, user_id, organization_id, write, now_ms)
    }

    /// State every condition currently open for one source, and close the rest.
    ///
    /// The caller must only reach here having actually read its source. Calling
    /// this with an empty list means "nothing is open", which is a fact; calling
    /// it because a read failed would clear a workspace's alerts on a network
    /// blip. Unknown is not resolved.
    ///
    /// Only alerts of this source are touched, so producers cannot resolve each
    /// other's rows, and events are never resolved at all.
    pub fn reconcile_notifications(
        &self,
        user_id: &str,
        organization_id: &str,
        source: &str,
        open: &[NotificationWrite],
        now_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        reconcile_within(&transaction, user_id, organization_id, source, open, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }
}

/// State and close inside a transaction the caller owns, so a producer that
/// reads its own durable facts can write them in the same transaction.
pub(in crate::store) fn reconcile_within(
    connection: &rusqlite::Connection,
    user_id: &str,
    organization_id: &str,
    source: &str,
    open: &[NotificationWrite],
    now_ms: i64,
) -> Result<(), String> {
    for write in open {
        // A statement whose kind belongs to another source would let one
        // producer write rows the next reconcile of that source deletes.
        match crate::notifications::describe(&write.kind) {
            Some(spec) if spec.source == source => {}
            _ => return Err("That notification kind is not available.".to_string()),
        }
        upsert_within(connection, user_id, organization_id, write, now_ms)?;
    }
    let keys: Vec<&str> = open.iter().map(|write| write.dedupe_key.as_str()).collect();
    let placeholders = if keys.is_empty() {
        "SELECT NULL WHERE 0".to_string()
    } else {
        format!("VALUES {}", vec!["(?)"; keys.len()].join(","))
    };
    let sql = format!(
        "UPDATE notifications SET resolved_at_ms = ?1 \
         WHERE user_id = ?2 AND organization_id = ?3 AND source = ?4 \
           AND shape = 'alert' AND resolved_at_ms IS NULL \
           AND dedupe_key NOT IN ({placeholders})"
    );
    let mut values: Vec<&dyn rusqlite::ToSql> = vec![&now_ms, &user_id, &organization_id];
    values.push(&source);
    for key in &keys {
        values.push(key);
    }
    connection
        .execute(&sql, values.as_slice())
        .map_err(db_error)?;
    Ok(())
}

/// The one write, so the single-fact path and the reconciling path cannot
/// diverge in what an upsert means.
pub(in crate::store) fn upsert_within(
    connection: &rusqlite::Connection,
    user_id: &str,
    organization_id: &str,
    write: &NotificationWrite,
    now_ms: i64,
) -> Result<(), String> {
    let Some(spec) = crate::notifications::describe(&write.kind) else {
        // Refused rather than stored: an undescribed kind has no copy, no
        // action, and no policy, so it could only ever be an unreadable row.
        return Err("That notification kind is not available.".to_string());
    };
    if write.params.len() > 4096 {
        return Err("That notification carries too much detail.".to_string());
    }
    let saved_params = super::display::saved_params(write)?;
    let existing: Option<(String, i64, Option<i64>, String)> = connection
        .query_row(
            "SELECT id, item_count, resolved_at_ms, reason_code IS NULL \
             FROM notifications \
             WHERE user_id = ?1 AND organization_id = ?2 AND dedupe_key = ?3",
            params![user_id, organization_id, write.dedupe_key],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get::<_, i64>(3)?.to_string(),
                ))
            },
        )
        .optional()
        .map_err(db_error)?;

    if let Some((id, previous_count, resolved_at, _)) = existing {
        // Something changed about the same statement, or it had ended and is
        // true again. Either way this is news, so it is offered for delivery
        // once more; an unchanged re-observation is not.
        let changed = previous_count != write.item_count || resolved_at.is_some();
        connection
            .execute(
                "UPDATE notifications SET observed_at_ms = ?2, occurred_at_ms = ?3, \
                   item_count = ?4, params = ?5, reason_code = ?6, project_id = ?7, \
                   group_key = ?8, resolved_at_ms = NULL, \
                   version = version + CASE WHEN ?9 THEN 1 ELSE 0 END, \
                   delivered_at_ms = CASE WHEN ?9 THEN NULL ELSE delivered_at_ms END, \
                   read_at_ms = CASE WHEN ?9 THEN NULL ELSE read_at_ms END, \
                   dismissed_at_ms = CASE WHEN ?9 THEN NULL ELSE dismissed_at_ms END \
                 WHERE id = ?1",
                params![
                    id,
                    now_ms,
                    write.occurred_at_ms,
                    write.item_count,
                    saved_params,
                    write.reason_code,
                    write.project_id,
                    write.group_key,
                    changed,
                ],
            )
            .map_err(db_error)?;
        return Ok(());
    }

    connection
        .execute(
            "INSERT INTO notifications(id, user_id, organization_id, shape, source, kind, \
               severity, dedupe_key, subject_kind, subject_id, group_key, project_id, \
               reason_code, params, item_count, version, occurred_at_ms, observed_at_ms) \
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 1, \
                    ?16, ?17)",
            params![
                uuid::Uuid::new_v4().to_string(),
                user_id,
                organization_id,
                spec.shape.as_str(),
                spec.source,
                spec.kind,
                spec.severity.as_str(),
                write.dedupe_key,
                write.subject_kind,
                write.subject_id,
                write.group_key,
                write.project_id,
                write.reason_code,
                saved_params,
                write.item_count,
                write.occurred_at_ms,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}
