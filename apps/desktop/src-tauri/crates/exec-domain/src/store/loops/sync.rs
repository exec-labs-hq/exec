use super::*;

impl Store {
    // -- outbox --------------------------------------------------------------

    /// Claim one projection to publish.
    ///
    /// At most one row per Loop is in flight, so two updates about one Loop can
    /// neither race nor arrive out of order at the organization's read model.
    ///
    /// Every organization this person belongs to drains here, not only the one
    /// they are looking at. Publishing is background work that owes nothing to
    /// the current screen, and filtering it by the active organization left the
    /// other organizations' changes pending until somebody happened to switch
    /// back to them.
    pub fn claim_loop_sync(
        &self,
        user_id: &str,
        worker_id: &str,
        now_ms: i64,
    ) -> Result<Option<ClaimedSync>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE loop_sync_outbox SET state = 'pending', claimed_by = NULL, \
                   lease_until_ms = NULL, updated_at_ms = ?1 \
                 WHERE state = 'claimed' AND lease_until_ms <= ?1",
                params![now_ms],
            )
            .map_err(db_error)?;
        let claimed: Option<(String, String, String, String, String, i64)> = transaction
            .query_row(
                "SELECT target_kind, target_id, organization_id, loop_id, payload, payload_version \
                 FROM loop_sync_outbox o \
                 WHERE o.state = 'pending' AND o.not_before_ms <= ?1 AND o.user_id = ?2 \
                   AND NOT EXISTS (SELECT 1 FROM loop_sync_outbox busy \
                                   WHERE busy.serial_key = o.serial_key AND busy.state = 'claimed') \
                 ORDER BY o.created_at_ms, o.target_id LIMIT 1",
                params![now_ms, user_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((kind, target_id, organization_id, loop_id, payload, payload_version)) = claimed
        else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        transaction
            .execute(
                "UPDATE loop_sync_outbox SET state = 'claimed', claimed_by = ?3, \
                   lease_until_ms = ?4, attempt = attempt + 1, updated_at_ms = ?5 \
                 WHERE target_kind = ?1 AND target_id = ?2",
                params![kind, target_id, worker_id, now_ms + LEASE_MS, now_ms],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(ClaimedSync {
            target: if kind == "run" {
                SyncTarget::Run
            } else {
                SyncTarget::Loop
            },
            target_id,
            organization_id,
            loop_id,
            payload,
            payload_version,
        }))
    }

    /// Acknowledge a published projection.
    ///
    /// The delete is conditional on the version that was actually sent. If newer
    /// state was queued while the request was in flight, the row survives and is
    /// sent again, which is why an update can be superseded without being lost.
    pub fn acknowledge_loop_sync(
        &self,
        target: SyncTarget,
        target_id: &str,
        payload_version: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let deleted = connection
            .execute(
                "DELETE FROM loop_sync_outbox \
                 WHERE target_kind = ?1 AND target_id = ?2 AND payload_version = ?3",
                params![target.as_str(), target_id, payload_version],
            )
            .map_err(db_error)?;
        if deleted == 0 {
            connection
                .execute(
                    "UPDATE loop_sync_outbox SET state = 'pending', claimed_by = NULL, \
                       lease_until_ms = NULL, attempt = 0, not_before_ms = ?3, updated_at_ms = ?3 \
                     WHERE target_kind = ?1 AND target_id = ?2",
                    params![target.as_str(), target_id, now_ms],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }

    /// Record a failed publish.
    ///
    /// A permanent error dead-letters immediately. Retrying a request the server
    /// has already refused twenty times over an hour helps nobody and hides the
    /// reason it failed behind a wall of attempts.
    pub fn fail_loop_sync(
        &self,
        target: SyncTarget,
        target_id: &str,
        reason_code: &str,
        retryable: bool,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let attempt: i64 = connection
            .query_row(
                "SELECT attempt FROM loop_sync_outbox WHERE target_kind = ?1 AND target_id = ?2",
                params![target.as_str(), target_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or(0);
        if !retryable || attempt >= MAX_SYNC_ATTEMPTS {
            connection
                .execute(
                    "UPDATE loop_sync_outbox SET state = 'dead', claimed_by = NULL, \
                       lease_until_ms = NULL, last_reason_code = ?3, updated_at_ms = ?4 \
                     WHERE target_kind = ?1 AND target_id = ?2",
                    params![target.as_str(), target_id, reason_code, now_ms],
                )
                .map_err(db_error)?;
            return Ok(());
        }
        connection
            .execute(
                "UPDATE loop_sync_outbox SET state = 'pending', claimed_by = NULL, \
                   lease_until_ms = NULL, not_before_ms = ?3, last_reason_code = ?4, \
                   updated_at_ms = ?5 WHERE target_kind = ?1 AND target_id = ?2",
                params![
                    target.as_str(),
                    target_id,
                    now_ms + backoff_ms(attempt),
                    reason_code,
                    now_ms
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Return a dead-lettered projection to the queue at the person's request.
    pub fn retry_loop_sync(
        &self,
        user_id: &str,
        target: SyncTarget,
        target_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE loop_sync_outbox SET state = 'pending', attempt = 0, not_before_ms = ?4, \
                   last_reason_code = NULL, updated_at_ms = ?4 \
                 WHERE target_kind = ?1 AND target_id = ?2 AND user_id = ?3 AND state = 'dead'",
                params![target.as_str(), target_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
