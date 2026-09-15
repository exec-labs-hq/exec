use super::*;

impl Store {
    /// Take the notifications that are ready to deliver.
    ///
    /// Each row is marked attempted inside this transaction, before the caller
    /// touches the operating system. That accepts a narrow window where a crash
    /// loses a notification, and refuses the alternative where a restart
    /// delivers the same one again and again. The durable attention in the app
    /// does not depend on this at all, so what is lost is a banner, not a fact.
    pub fn claim_loop_notifications(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Vec<RunNotice>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let notices: Vec<RunNotice> = {
            let mut statement = transaction
                .prepare(
                    "SELECT e.run_id, e.run_version, r.loop_id, r.organization_id, \
                            r.repository_id, r.snapshot_name, r.status \
                     FROM loop_notification_effects e \
                     JOIN loop_runs r ON r.id = e.run_id \
                     WHERE e.state = 'pending' AND e.available_at_ms <= ?1 AND r.user_id = ?2 \
                     ORDER BY e.available_at_ms LIMIT 20",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![now_ms, user_id], |row| {
                    let status: String = row.get(6)?;
                    Ok(RunNotice {
                        run_id: row.get(0)?,
                        run_version: row.get(1)?,
                        loop_id: row.get(2)?,
                        organization_id: row.get(3)?,
                        project_id: row.get(4)?,
                        loop_name: row.get(5)?,
                        status: RunStatus::parse(&status).unwrap_or(RunStatus::Ready),
                    })
                })
                .map_err(db_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        for notice in &notices {
            transaction
                .execute(
                    "UPDATE loop_notification_effects SET state = 'attempted', \
                       attempted_at_ms = ?3 WHERE run_id = ?1 AND run_version = ?2",
                    params![notice.run_id, notice.run_version, now_ms],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(notices)
    }
}
