use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use super::rows::admission_from_row;
use super::types::{AdmissionClaim, AdmissionPhase, AdmissionRecord, ReviewScope};

impl Store {
    /// Claim one admission operation, or report why this process must not.
    ///
    /// The insert is the claim. Doing it before any Git, network, or session
    /// work is what makes an admission recoverable: a crash immediately after
    /// leaves a `requested` row that reconciliation can answer, rather than an
    /// invisible submission the person watches forever.
    pub fn claim_review_admission(
        &self,
        operation_id: &str,
        requested_batch_id: &str,
        user_id: &str,
        scope: ReviewScope,
        scope_id: &str,
        request_hash: &str,
    ) -> Result<AdmissionClaim, String> {
        let now = chrono::Utc::now().timestamp();
        let connection = self.lock_connection()?;
        let inserted = connection
            .execute(
                "INSERT OR IGNORE INTO review_batch_operations( \
                   operation_id,requested_batch_id,user_id,scope,scope_id,request_hash,phase,created_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,'requested',?7)",
                params![
                    operation_id,
                    requested_batch_id,
                    user_id,
                    scope.as_str(),
                    scope_id,
                    request_hash,
                    now
                ],
            )
            .map_err(db_error)?;
        if inserted == 1 {
            return Ok(AdmissionClaim::Claimed);
        }
        let existing: Option<(String, String, String, String)> = connection
            .query_row(
                "SELECT requested_batch_id,user_id,request_hash,phase \
                 FROM review_batch_operations WHERE operation_id=?1",
                params![operation_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((batch, owner, hash, phase)) = existing else {
            // The row vanished between the insert and the read, which only a
            // concurrent cleanup can do. Refusing is correct: this process
            // cannot prove it owns the operation.
            return Ok(AdmissionClaim::Conflict);
        };
        if batch != requested_batch_id || owner != user_id || hash != request_hash {
            return Ok(AdmissionClaim::Conflict);
        }
        Ok(AdmissionPhase::parse(&phase)
            .map(AdmissionClaim::Replay)
            .unwrap_or(AdmissionClaim::Conflict))
    }

    /// Move a claimed admission to `preparing`. Only a live phase advances, so a
    /// late worker cannot reopen an operation that already answered.
    pub fn mark_review_admission_preparing(&self, operation_id: &str) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE review_batch_operations SET phase='preparing' \
                 WHERE operation_id=?1 AND phase='requested'",
                params![operation_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Answer an admission exactly once.
    ///
    /// The `phase IN ('requested','preparing')` guard is the exactly-once rule:
    /// whichever of admission, refusal, and reconciliation commits first is the
    /// answer, and the losers close their resources without rewriting it.
    /// Returns whether this call was the one that settled it.
    pub fn settle_review_admission(
        &self,
        operation_id: &str,
        admitted: bool,
        reason_code: Option<&str>,
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let phase = if admitted { "admitted" } else { "failed" };
        let reason = if admitted { None } else { reason_code };
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE review_batch_operations \
                 SET phase=?2, reason_code=?3, completed_at=?4 \
                 WHERE operation_id=?1 AND phase IN ('requested','preparing')",
                params![operation_id, phase, reason, now],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    pub fn review_admission(
        &self,
        operation_id: &str,
        user_id: &str,
    ) -> Result<Option<AdmissionRecord>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT operation_id,requested_batch_id,scope,scope_id,phase,reason_code \
                 FROM review_batch_operations WHERE operation_id=?1 AND user_id=?2",
                params![operation_id, user_id],
                admission_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Read the one plan admission that owns an exact locally journaled batch.
    /// Batch identifiers are generated per submission, and retaining the scope
    /// predicate keeps a workspace batch with a coincidental id out of service
    /// recovery.
    pub fn plan_review_admission_for_batch(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<Option<AdmissionRecord>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT operation_id,requested_batch_id,scope,scope_id,phase,reason_code \
                 FROM review_batch_operations \
                 WHERE user_id=?1 AND requested_batch_id=?2 AND scope='plan' \
                 ORDER BY created_at DESC LIMIT 1",
                params![user_id, batch_id],
                admission_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Every admission this user left unanswered, oldest first.
    ///
    /// Reconciliation processes these once per process epoch. Ordering is
    /// deterministic so a repeated recovery does the same work in the same
    /// order and its logs can be compared.
    pub fn unsettled_review_admissions(
        &self,
        user_id: &str,
    ) -> Result<Vec<AdmissionRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT operation_id,requested_batch_id,scope,scope_id,phase,reason_code \
                 FROM review_batch_operations \
                 WHERE user_id=?1 AND phase IN ('requested','preparing') \
                 ORDER BY created_at, operation_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], admission_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }
}
