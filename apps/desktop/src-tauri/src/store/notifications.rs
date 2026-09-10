//! The inbox, as storage.
//!
//! Producers write conditions and events; the person's own state - read,
//! dismissed - is written only by the commands they trigger. Those two sets of
//! columns never cross, which is what keeps a background pass from marking
//! something read on somebody's behalf.
//!
//! Every read here is bounded and indexed. The badge, the three surfaces, and
//! the delivery pass each ask a different question on every refresh, and each
//! has an index that answers it without scanning history.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use crate::notifications::{describe, Interrupt};

use super::{db_error, Store};

/// Rows returned for one page of the inbox.
///
/// Deliberately small: the list is scanned, not read, so a row carries what a
/// line needs and nothing a page might want later.
const PAGE_LIMIT: usize = 50;

/// How many rows one workspace keeps.
///
/// Generous, because a row is tiny and history is occasionally the answer to
/// "when did this start". Bounded, because an inbox nobody prunes is a table
/// that grows for the lifetime of an install.
const RETAINED_ROWS: i64 = 500;

/// What a producer says. One shape for both paths: a single fact and a
/// reconciled condition are the same statement, made once or made repeatedly.
#[derive(Debug, Clone)]
pub struct NotificationWrite {
    pub kind: String,
    /// Identity of the statement. An alert keys on its subject so re-observing
    /// updates one row; an event includes a version or instant so a repeated
    /// pass writes once.
    pub dedupe_key: String,
    pub subject_kind: String,
    pub subject_id: String,
    /// Rows that collapse into one line, such as every task of one plan.
    pub group_key: Option<String>,
    pub project_id: Option<String>,
    pub reason_code: Option<String>,
    /// Ids and counts as JSON. Never prose, never paths, never command output:
    /// the sentence a person reads is built in the interface.
    pub params: String,
    pub item_count: i64,
    pub occurred_at_ms: i64,
}

/// One row, as every surface needs it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRecord {
    pub id: String,
    pub shape: String,
    pub source: String,
    pub kind: String,
    pub severity: String,
    pub subject_kind: String,
    pub subject_id: String,
    pub group_key: Option<String>,
    pub project_id: Option<String>,
    pub reason_code: Option<String>,
    pub params: String,
    pub item_count: i64,
    pub occurred_at_ms: i64,
    pub resolved_at_ms: Option<i64>,
    pub read_at_ms: Option<i64>,
}

/// The counts the chrome needs, resolved in one round trip.
///
/// `unread` and `open_by_source` are different questions and must never be
/// collapsed. Unread clears when somebody looks. Open clears when the problem
/// does. A single number pretending to be both is a badge that never reaches
/// zero, which is a badge people stop seeing.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSummary {
    pub unread: i64,
    pub open_by_source: std::collections::HashMap<String, i64>,
}

/// Which slice of the inbox a surface is asking for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxFilter {
    /// Everything not dismissed.
    All,
    /// Open alerts that need somebody. What the "Needs action" tab shows.
    NeedsAction,
    /// One producer's rows, for the per-source tabs.
    Source,
}

/// Where a page of the inbox continues from.
#[derive(Debug, Clone)]
pub struct InboxCursor {
    pub occurred_at_ms: i64,
    pub id: String,
}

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
    /// duplicated - the same problem returning is the same row.
    pub(crate) fn upsert_notification(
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
    pub(crate) fn reconcile_notifications(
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
        for write in open {
            // A statement whose kind belongs to another source would let one
            // producer write rows the next reconcile of that source deletes.
            match describe(&write.kind) {
                Some(spec) if spec.source == source => {}
                _ => return Err("That notification kind is not available.".to_string()),
            }
            upsert_within(&transaction, user_id, organization_id, write, now_ms)?;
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
        transaction
            .execute(&sql, values.as_slice())
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    /// One page of the inbox.
    ///
    /// The order is the whole reading experience and it is expressed once, here:
    /// open alerts that need somebody first and oldest-first among themselves,
    /// because the thing waiting longest is the thing most likely forgotten;
    /// then everything unread, newest first; then read; then resolved, quietly
    /// last. Keyset paging on `(occurred_at_ms, id)` keeps a long history from
    /// being read to show its first page.
    pub(crate) fn list_notifications(
        &self,
        user_id: &str,
        organization_id: &str,
        filter: InboxFilter,
        source: Option<&str>,
        after: Option<InboxCursor>,
    ) -> Result<Vec<NotificationRecord>, String> {
        let connection = self.lock_connection()?;
        let mut clauses =
            String::from("user_id = ?1 AND organization_id = ?2 AND dismissed_at_ms IS NULL");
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
    pub(crate) fn notification_summary(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<NotificationSummary, String> {
        let connection = self.lock_connection()?;
        let unread: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM notifications \
                 WHERE user_id = ?1 AND organization_id = ?2 \
                   AND read_at_ms IS NULL AND dismissed_at_ms IS NULL \
                   AND resolved_at_ms IS NULL",
                params![user_id, organization_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let mut statement = connection
            .prepare(
                "SELECT source, COUNT(*) FROM notifications \
                 WHERE user_id = ?1 AND organization_id = ?2 AND shape = 'alert' \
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
    pub(crate) fn mark_notifications_read(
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
                     WHERE user_id = ?1 AND organization_id = ?2 AND read_at_ms IS NULL",
                    params![user_id, organization_id, now_ms],
                )
                .map_err(db_error)?;
        } else {
            for id in ids {
                transaction
                    .execute(
                        "UPDATE notifications SET read_at_ms = ?4 \
                         WHERE id = ?1 AND user_id = ?2 AND organization_id = ?3 \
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
    pub(crate) fn dismiss_notification(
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
                 WHERE id = ?1 AND user_id = ?2 AND organization_id = ?3",
                params![id, user_id, organization_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }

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
    pub(crate) fn claim_notification_banners(
        &self,
        user_id: &str,
        window_ms: i64,
        now_ms: i64,
    ) -> Result<Vec<NotificationRecord>, String> {
        let banner_kinds: Vec<&str> = crate::notifications::KINDS
            .iter()
            .filter(|spec| spec.interrupt == Interrupt::Banner)
            .map(|spec| spec.kind)
            .collect();
        if banner_kinds.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = vec!["?"; banner_kinds.len()].join(",");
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
                     ORDER BY observed_at_ms ASC LIMIT 20"
                ))
                .map_err(db_error)?;
            let floor = now_ms - window_ms;
            let mut values: Vec<&dyn rusqlite::ToSql> = vec![&user_id, &floor];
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
    pub(crate) fn prune_notifications(&self, user_id: &str) -> Result<usize, String> {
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

fn read_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotificationRecord> {
    Ok(NotificationRecord {
        id: row.get(0)?,
        shape: row.get(1)?,
        source: row.get(2)?,
        kind: row.get(3)?,
        severity: row.get(4)?,
        subject_kind: row.get(5)?,
        subject_id: row.get(6)?,
        group_key: row.get(7)?,
        project_id: row.get(8)?,
        reason_code: row.get(9)?,
        params: row.get(10)?,
        item_count: row.get(11)?,
        occurred_at_ms: row.get(12)?,
        resolved_at_ms: row.get(13)?,
        read_at_ms: row.get(14)?,
    })
}

/// The one write, so the single-fact path and the reconciling path cannot
/// diverge in what an upsert means.
fn upsert_within(
    connection: &rusqlite::Connection,
    user_id: &str,
    organization_id: &str,
    write: &NotificationWrite,
    now_ms: i64,
) -> Result<(), String> {
    let Some(spec) = describe(&write.kind) else {
        // Refused rather than stored: an undescribed kind has no copy, no
        // action, and no policy, so it could only ever be an unreadable row.
        return Err("That notification kind is not available.".to_string());
    };
    if write.params.len() > 4096 {
        return Err("That notification carries too much detail.".to_string());
    }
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
                   read_at_ms = CASE WHEN ?9 THEN NULL ELSE read_at_ms END \
                 WHERE id = ?1",
                params![
                    id,
                    now_ms,
                    write.occurred_at_ms,
                    write.item_count,
                    write.params,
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
                write.params,
                write.item_count,
                write.occurred_at_ms,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests::store_with_conversation;

    const NOW: i64 = 1_757_000_000_000;

    fn write(kind: &str, subject: &str) -> NotificationWrite {
        NotificationWrite {
            kind: kind.into(),
            dedupe_key: format!("{kind}:{subject}"),
            subject_kind: "loop_run".into(),
            subject_id: subject.into(),
            group_key: Some("loop:loop-1".into()),
            project_id: Some("repository-1".into()),
            reason_code: Some("workspace_has_unsaved_work".into()),
            params: "{\"label\":\"Nightly deps\"}".into(),
            item_count: 1,
            occurred_at_ms: NOW,
        }
    }

    /// The distinction the whole design rests on. An alert is a condition, so
    /// re-observing it must not grow a list and its ending must clear it
    /// without anybody clicking. An event happened, so nothing that comes later
    /// may take it away.
    #[test]
    fn an_alert_ends_by_itself_and_an_event_never_does() {
        let store = store_with_conversation();
        let open = vec![write("loops.run.blocked", "run-1")];

        for _ in 0..3 {
            store
                .reconcile_notifications("user-1", "org-1", "loops", &open, NOW)
                .unwrap();
        }
        store
            .upsert_notification("user-1", "org-1", &write("loops.run.ready", "run-2"), NOW)
            .unwrap();
        let rows = store
            .list_notifications("user-1", "org-1", InboxFilter::All, None, None)
            .unwrap();
        assert_eq!(
            rows.len(),
            2,
            "observing a condition three times is one row"
        );
        assert_eq!(
            store
                .notification_summary("user-1", "org-1")
                .unwrap()
                .unread,
            2,
        );

        // The condition ends. Nobody dismissed anything.
        store
            .reconcile_notifications("user-1", "org-1", "loops", &[], NOW + 1_000)
            .unwrap();
        let rows = store
            .list_notifications("user-1", "org-1", InboxFilter::All, None, None)
            .unwrap();
        let alert = rows
            .iter()
            .find(|row| row.kind == "loops.run.blocked")
            .unwrap();
        assert!(alert.resolved_at_ms.is_some(), "the alert closed itself");
        let event = rows
            .iter()
            .find(|row| row.kind == "loops.run.ready")
            .unwrap();
        assert!(event.resolved_at_ms.is_none(), "the event still happened");
        let summary = store.notification_summary("user-1", "org-1").unwrap();
        assert_eq!(summary.unread, 1, "a problem that ended stops asking");
        assert_eq!(summary.open_by_source.get("loops"), None);
    }

    /// Reconciling one source must not touch another's rows, and a workspace is
    /// a boundary even for the same account.
    #[test]
    fn reconciling_one_source_leaves_every_other_row_alone() {
        let store = store_with_conversation();
        store
            .reconcile_notifications(
                "user-1",
                "org-1",
                "loops",
                &[write("loops.run.blocked", "run-1")],
                NOW,
            )
            .unwrap();
        let mut plan = write("plans.blocked", "plan-1");
        plan.subject_kind = "plan".into();
        plan.group_key = Some("plan:plan-1".into());
        store
            .reconcile_notifications("user-1", "org-1", "plans", &[plan], NOW)
            .unwrap();

        store
            .reconcile_notifications("user-1", "org-1", "plans", &[], NOW + 1)
            .unwrap();
        let summary = store.notification_summary("user-1", "org-1").unwrap();
        assert_eq!(summary.open_by_source.get("loops"), Some(&1));
        assert_eq!(summary.open_by_source.get("plans"), None);

        // A kind that belongs to another source cannot be written through this
        // source, or the next reconcile of that source would delete it.
        assert!(store
            .reconcile_notifications(
                "user-1",
                "org-1",
                "plans",
                &[write("loops.run.blocked", "run-9")],
                NOW,
            )
            .is_err());
        // And nothing undescribed can be stored at all.
        assert!(store
            .upsert_notification("user-1", "org-1", &write("made.up.kind", "x"), NOW)
            .is_err());
    }
}
