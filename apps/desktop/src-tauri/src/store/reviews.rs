//! The review coordinator's recovery journal.
//!
//! This module is deliberately small and deliberately not authoritative. The
//! plans service owns plan review batches, runs, and comments. What lives here
//! is only what a native process needs in order to finish, or clean up after,
//! work that its own process epoch started:
//!
//!   - which admissions were requested and whether they were answered,
//!   - which runs this process owns, where each writes its result, and
//!   - whether a validated terminal result is still waiting for delivery.
//!
//! Nothing here holds a prompt, a source path, a patch, raw harness output, a
//! transcript, or a comment body. A journal that carried those would become a
//! second, unowned copy of review content, and the copy would be the one that
//! leaked.

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use super::{db_error, Store};

/// Completed batches retained per worktree.
///
/// History is useful for comparing what successive reviewers said; it is not an
/// archive. Ten is enough to look back over a task's working session without
/// letting a busy worktree accumulate review rows forever.
const RETAINED_BATCHES_PER_WORKTREE: usize = 10;

/// Which domain a review belongs to. The coordinator is one owner for both, so
/// the journal has to say which durable store settles a given row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReviewScope {
    Plan,
    Workspace,
}

impl ReviewScope {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Plan => "plan",
            Self::Workspace => "workspace",
        }
    }
}

/// How far an admission got. `requested` and `preparing` are both live; only
/// `admitted` and `failed` are answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AdmissionPhase {
    Requested,
    Preparing,
    Admitted,
    Failed,
}

impl AdmissionPhase {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Requested => "requested",
            Self::Preparing => "preparing",
            Self::Admitted => "admitted",
            Self::Failed => "failed",
        }
    }

    fn from_str(value: &str) -> Option<Self> {
        match value {
            "requested" => Some(Self::Requested),
            "preparing" => Some(Self::Preparing),
            "admitted" => Some(Self::Admitted),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }

    /// Whether this phase is an answer the caller may observe and stop polling.
    pub(crate) fn is_terminal(self) -> bool {
        matches!(self, Self::Admitted | Self::Failed)
    }
}

/// One admission, as an observer sees it.
///
/// The stored row also holds the owning user and the request hash. Neither is
/// projected: ownership is proven by the query rather than returned for a
/// caller to re-check, and the hash exists only to refuse a reused operation
/// id. Returning either would invite a caller to make a decision the journal
/// has already made.
#[derive(Debug, Clone)]
pub(crate) struct AdmissionRecord {
    pub operation_id: String,
    pub requested_batch_id: String,
    pub scope: ReviewScope,
    pub scope_id: String,
    pub phase: AdmissionPhase,
    pub reason_code: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct RunRecord {
    pub run_id: String,
    pub batch_id: String,
    pub user_id: String,
    pub scope: ReviewScope,
    pub scope_id: String,
    pub reviewer_order: i64,
    pub output_path_relative: String,
    pub process_epoch: String,
    /// A plan request has crossed the native-to-service boundary. Until this
    /// commits, restart knows no request was sent and must not manufacture one.
    pub remote_admission_started: bool,
    /// The owning domain confirmed this exact run. Only confirmed plan runs may
    /// be settled through the service; workspace runs commit this with their
    /// local batch in one transaction.
    pub domain_admitted: bool,
    /// Stop can arrive while a plan request is in flight. Retaining it makes
    /// the eventual idempotent replay settle the run instead of starting it.
    pub stop_requested: bool,
    /// Everything a settlement needs from outside the task that started the run.
    ///
    /// Stop on a queued run, and recovery after a restart, both have to reach
    /// the owning domain without the context the driving task held. These are
    /// bounded identifiers, never content: a workspace run leaves them empty
    /// because SQLite settles it locally.
    pub settlement: Option<PlanSettlementIdentity>,
}

/// The identifiers the plans service needs to settle one run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlanSettlementIdentity {
    pub organization_id: String,
    pub plan_revision_id: String,
    pub harness_id: String,
    pub model_id: String,
}

/// A cleanup obligation created before workspace capture can allocate a source
/// export or Git pin. It contains only stable local identifiers, never source
/// paths or review content.
#[derive(Debug, Clone)]
pub(crate) struct WorkspaceCleanupRecord {
    pub batch_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub tree_oid: Option<String>,
}

/// Claiming an admission has three distinct outcomes, and collapsing any two of
/// them is how a duplicate submission becomes a duplicate provider charge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AdmissionClaim {
    /// This process now owns the admission and must drive it to an answer.
    Claimed,
    /// The identical request is already in flight or already answered. The
    /// caller observes the existing operation rather than starting a second.
    Replay(AdmissionPhase),
    /// The same operation id was reused for different content. Nothing is
    /// started, because the caller and the journal disagree about what was asked.
    Conflict,
}

impl Store {
    /// Claim one admission operation, or report why this process must not.
    ///
    /// The insert is the claim. Doing it before any Git, network, or session
    /// work is what makes an admission recoverable: a crash immediately after
    /// leaves a `requested` row that reconciliation can answer, rather than an
    /// invisible submission the person watches forever.
    pub(crate) fn claim_review_admission(
        &self,
        operation_id: &str,
        requested_batch_id: &str,
        user_id: &str,
        scope: ReviewScope,
        scope_id: &str,
        request_hash: &str,
    ) -> Result<AdmissionClaim, String> {
        let now = chrono::Utc::now().timestamp();
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        Ok(AdmissionPhase::from_str(&phase)
            .map(AdmissionClaim::Replay)
            .unwrap_or(AdmissionClaim::Conflict))
    }

    /// Move a claimed admission to `preparing`. Only a live phase advances, so a
    /// late worker cannot reopen an operation that already answered.
    pub(crate) fn mark_review_admission_preparing(&self, operation_id: &str) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
    pub(crate) fn settle_review_admission(
        &self,
        operation_id: &str,
        admitted: bool,
        reason_code: Option<&str>,
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let phase = if admitted { "admitted" } else { "failed" };
        let reason = if admitted { None } else { reason_code };
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE review_batch_operations \
                 SET phase=?2, reason_code=?3, completed_at=?4 \
                 WHERE operation_id=?1 AND phase IN ('requested','preparing')",
                params![operation_id, phase, reason, now],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    pub(crate) fn review_admission(
        &self,
        operation_id: &str,
        user_id: &str,
    ) -> Result<Option<AdmissionRecord>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
    pub(crate) fn plan_review_admission_for_batch(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<Option<AdmissionRecord>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
    pub(crate) fn unsettled_review_admissions(
        &self,
        user_id: &str,
    ) -> Result<Vec<AdmissionRecord>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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

    /// Record one run this process owns after its domain confirms it.
    ///
    /// Plan admission uses [`record_plan_review_admission_runs`] instead so an
    /// uncertain service response can be replayed exactly after a restart.
    #[cfg(test)]
    pub(crate) fn record_review_run(&self, record: &RunRecord) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO review_run_operations( \
                   run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                   output_path_relative,process_epoch,terminal_delivery_pending,created_at, \
                   organization_id,plan_revision_id,harness_id,model_id, \
                   remote_admission_started,domain_admitted,stop_requested \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17) \
                 ON CONFLICT(run_id) DO UPDATE SET \
                   process_epoch=excluded.process_epoch, \
                   output_path_relative=excluded.output_path_relative",
                params![
                    record.run_id,
                    record.batch_id,
                    record.user_id,
                    record.scope.as_str(),
                    record.scope_id,
                    record.reviewer_order,
                    record.output_path_relative,
                    record.process_epoch,
                    0,
                    now,
                    record.settlement.as_ref().map(|id| &id.organization_id),
                    record.settlement.as_ref().map(|id| &id.plan_revision_id),
                    record.settlement.as_ref().map(|id| &id.harness_id),
                    record.settlement.as_ref().map(|id| &id.model_id),
                    i64::from(record.remote_admission_started),
                    i64::from(record.domain_admitted),
                    i64::from(record.stop_requested),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Persist the exact plan reviewer set before sending it to the service.
    /// The transaction gives recovery either every reviewer to replay or none,
    /// never a partial batch that could receive a different allotment.
    pub(crate) fn record_plan_review_admission_runs(
        &self,
        records: &[RunRecord],
    ) -> Result<(), String> {
        let Some(first) = records.first() else {
            return Err("invalid plan review admission journal".to_string());
        };
        if records.len() > 3
            || records.iter().enumerate().any(|(order, record)| {
                record.scope != ReviewScope::Plan
                    || record.batch_id != first.batch_id
                    || record.user_id != first.user_id
                    || record.scope_id != first.scope_id
                    || record.reviewer_order != order as i64
                    || record.remote_admission_started
                    || record.domain_admitted
                    || record.settlement.is_none()
            })
        {
            return Err("invalid plan review admission journal".to_string());
        }
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        for record in records {
            transaction
                .execute(
                    "INSERT INTO review_run_operations( \
                       run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                       output_path_relative,process_epoch,terminal_delivery_pending,created_at, \
                       organization_id,plan_revision_id,harness_id,model_id, \
                       remote_admission_started,domain_admitted,stop_requested \
                     ) VALUES(?1,?2,?3,'plan',?4,?5,?6,?7,0,?8,?9,?10,?11,?12,0,0,0)",
                    params![
                        record.run_id,
                        record.batch_id,
                        record.user_id,
                        record.scope_id,
                        record.reviewer_order,
                        record.output_path_relative,
                        record.process_epoch,
                        now,
                        record.settlement.as_ref().map(|id| &id.organization_id),
                        record.settlement.as_ref().map(|id| &id.plan_revision_id),
                        record.settlement.as_ref().map(|id| &id.harness_id),
                        record.settlement.as_ref().map(|id| &id.model_id),
                    ],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)
    }

    /// Mark that native is about to send the already-journaled plan request.
    /// The write commits before network I/O, so recovery can distinguish a
    /// process that died before sending from one with an uncertain response.
    pub(crate) fn begin_plan_remote_admission(
        &self,
        operation_id: &str,
        user_id: &str,
        batch_id: &str,
    ) -> Result<bool, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let phase: Option<String> = transaction
            .query_row(
                "SELECT phase FROM review_batch_operations \
                 WHERE operation_id=?1 AND user_id=?2 AND scope='plan' AND requested_batch_id=?3",
                params![operation_id, user_id, batch_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if !matches!(phase.as_deref(), Some("requested" | "preparing")) {
            return Ok(false);
        }
        let changed = transaction
            .execute(
                "UPDATE review_run_operations SET remote_admission_started=1 \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("missing plan review admission journal".to_string());
        }
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Confirm the service admission and answer the local operation together.
    /// A sign-out that won first leaves the operation answered but retains the
    /// now-confirmed run records so they are settled rather than orphaned.
    pub(crate) fn confirm_plan_review_admission(
        &self,
        operation_id: &str,
        user_id: &str,
        batch_id: &str,
        expected_runs: usize,
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let confirmed = transaction
            .execute(
                "UPDATE review_run_operations SET domain_admitted=1 \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        if confirmed != expected_runs {
            return Err("plan review admission journal changed unexpectedly".to_string());
        }
        let admitted = transaction
            .execute(
                "UPDATE review_batch_operations SET phase='admitted', reason_code=NULL, completed_at=?3 \
                 WHERE operation_id=?1 AND user_id=?2 AND phase IN ('requested','preparing')",
                params![operation_id, user_id, now],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(admitted == 1)
    }

    /// Retain a Stop that arrived before the plans service had confirmed a run.
    pub(crate) fn request_stop_for_unconfirmed_plan_run(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<bool, String> {
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE review_run_operations SET stop_requested=1 \
                 WHERE user_id=?1 AND run_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, run_id],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Drop an exact plan intent that is proven never to have reached its
    /// service boundary. The normal cleanup path is intentionally narrower:
    /// confirmed runs stay journaled until their terminal state is accepted.
    pub(crate) fn forget_unconfirmed_plan_review_runs(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "DELETE FROM review_run_operations \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='plan' AND domain_admitted=0",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub(crate) fn set_review_run_delivery_pending(
        &self,
        run_id: &str,
        pending: bool,
    ) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE review_run_operations SET terminal_delivery_pending=?2 WHERE run_id=?1",
                params![run_id, i64::from(pending)],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Forget a run. Called only after durable terminal settlement and raw
    /// artifact cleanup have both succeeded, so a surviving row always means
    /// there is still something to finish or erase.
    pub(crate) fn forget_review_run(&self, run_id: &str) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "DELETE FROM review_run_operations WHERE run_id=?1",
                params![run_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Every run this account has journaled, in a deterministic order.
    ///
    /// Stop reads this rather than the in-memory registry: a run that no task is
    /// driving - queued behind session admission, or left by a process that died
    /// - is exactly the run a signal alone cannot settle.
    pub(crate) fn journaled_runs_for_user(&self, user_id: &str) -> Result<Vec<RunRecord>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                   output_path_relative,process_epoch, \
                   organization_id,plan_revision_id,harness_id,model_id, \
                   remote_admission_started,domain_admitted,stop_requested \
                 FROM review_run_operations WHERE user_id=?1 \
                 ORDER BY created_at, run_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], run_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Runs journaled by an earlier process epoch, which by definition have no
    /// live session behind them.
    pub(crate) fn stale_review_runs(
        &self,
        user_id: &str,
        current_epoch: &str,
    ) -> Result<Vec<RunRecord>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                   output_path_relative,process_epoch, \
                   organization_id,plan_revision_id,harness_id,model_id, \
                   remote_admission_started,domain_admitted,stop_requested \
                 FROM review_run_operations \
                 WHERE user_id=?1 AND process_epoch<>?2 \
                 ORDER BY created_at, run_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, current_epoch], run_from_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Persist a workspace cleanup obligation before capture creates any owned
    /// resource. A conflicting batch id is refused rather than overwritten,
    /// because the existing row may be the only route back to a live Git pin.
    pub(crate) fn record_workspace_review_cleanup(
        &self,
        batch_id: &str,
        user_id: &str,
        thread_id: &str,
        process_epoch: &str,
    ) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO workspace_review_cleanup_operations( \
                   batch_id,user_id,thread_id,process_epoch,created_at \
                 ) VALUES(?1,?2,?3,?4,?5)",
                params![
                    batch_id,
                    user_id,
                    thread_id,
                    process_epoch,
                    chrono::Utc::now().timestamp(),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Add the exact captured tree once it is known. A partial capture leaves
    /// this empty, in which case cleanup resolves the batch's opaque ref first.
    pub(crate) fn set_workspace_review_cleanup_tree(
        &self,
        batch_id: &str,
        tree_oid: &str,
    ) -> Result<(), String> {
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE workspace_review_cleanup_operations SET tree_oid=?2 WHERE batch_id=?1",
                params![batch_id, tree_oid],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("missing workspace review cleanup obligation".to_string());
        }
        Ok(())
    }

    /// Forget only a cleanup obligation whose Git pin and export are proven
    /// absent. This is idempotent so completion can race recovery safely.
    pub(crate) fn forget_workspace_review_cleanup(&self, batch_id: &str) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "DELETE FROM workspace_review_cleanup_operations WHERE batch_id=?1",
                params![batch_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Retire every workspace run journal once the derived batch is terminal
    /// and its one shared export has been verified gone. Keeping only the last
    /// finisher's row would make completed batches accumulate recovery work.
    pub(crate) fn forget_workspace_review_run_journals(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "DELETE FROM review_run_operations \
                 WHERE user_id=?1 AND batch_id=?2 AND scope='workspace'",
                params![user_id, batch_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Cleanup obligations from a dead native process. Current-epoch captures
    /// may still be writing, so they are deliberately invisible to this query.
    pub(crate) fn stale_workspace_review_cleanups(
        &self,
        user_id: &str,
        current_epoch: &str,
    ) -> Result<Vec<WorkspaceCleanupRecord>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT batch_id,user_id,thread_id,tree_oid \
                 FROM workspace_review_cleanup_operations \
                 WHERE user_id=?1 AND process_epoch<>?2 \
                 ORDER BY created_at,batch_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, current_epoch], |row| {
                Ok(WorkspaceCleanupRecord {
                    batch_id: row.get(0)?,
                    user_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    tree_oid: row.get(3)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }
}

// --- workspace source-disclosure consent -------------------------------------
//
// Consent is enforced here rather than remembered in the renderer. A person's
// uncommitted source is only sent to a provider they approved, and an approval
// a caller merely asserts is not an approval - it is a parameter.

impl Store {
    /// Whether this account has approved sending workspace source to a harness
    /// provider at the current consent version.
    pub(crate) fn has_review_consent(
        &self,
        user_id: &str,
        harness_id: &str,
        consent_version: i64,
    ) -> Result<bool, String> {
        let granted: Option<i64> = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .query_row(
                "SELECT consent_version FROM review_provider_consent \
                 WHERE user_id=?1 AND harness_id=?2",
                params![user_id, harness_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // A stored version below the current one is an approval for a narrower
        // disclosure than the one being asked for, so it does not carry over.
        Ok(granted == Some(consent_version))
    }

    pub(crate) fn grant_review_consent(
        &self,
        user_id: &str,
        harness_id: &str,
        consent_version: i64,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO review_provider_consent(user_id,harness_id,consent_version,granted_at) \
                 VALUES(?1,?2,?3,?4) \
                 ON CONFLICT(user_id,harness_id) DO UPDATE SET \
                   consent_version=excluded.consent_version, granted_at=excluded.granted_at",
                params![user_id, harness_id, consent_version, now],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Every harness this account has approved at the current consent version.
    pub(crate) fn review_consented_harnesses(
        &self,
        user_id: &str,
        consent_version: i64,
    ) -> Result<Vec<String>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT harness_id FROM review_provider_consent \
                 WHERE user_id=?1 AND consent_version=?2 ORDER BY harness_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, consent_version], |row| row.get(0))
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    pub(crate) fn revoke_review_consent(&self, user_id: &str) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "DELETE FROM review_provider_consent WHERE user_id=?1",
                params![user_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

// --- workspace review results ------------------------------------------------
//
// Local-only by design. A workspace review describes uncommitted code on one
// person's machine, so its comments and run metadata never leave this device.

/// One reviewer's durable row.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceReviewRun {
    pub id: String,
    pub batch_id: String,
    pub harness_id: String,
    pub model_id: String,
    pub reviewer_order: i64,
    pub comment_limit: i64,
    pub state: String,
    pub reason_code: Option<String>,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
}

/// One submission against one captured tree.
///
/// `state` and `completed_at` are derived from the runs rather than stored, for
/// the same reason the plans service derives them: a stored copy could disagree
/// with the rows it summarizes, and the copy is what the UI would show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceReviewBatch {
    pub id: String,
    pub thread_id: String,
    pub repository_id: String,
    pub base_commit: String,
    pub head_commit: String,
    pub tree_oid: String,
    pub changed_file_count: i64,
    pub created_at: i64,
    pub state: &'static str,
    pub completed_at: Option<i64>,
    pub runs: Vec<WorkspaceReviewRun>,
}

/// One immutable finding.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceReviewComment {
    pub id: String,
    pub run_id: String,
    pub path: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub severity: String,
    pub title: String,
    pub body: String,
    pub harness_id: String,
    pub model_id: String,
}

/// What one reviewer returned, already validated and bounded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorkspaceReviewCommentInput {
    pub id: String,
    pub path: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub severity: String,
    pub title: String,
    pub body: String,
}

/// The facts admission establishes about a batch, before any reviewer starts.
#[derive(Debug, Clone)]
pub(crate) struct WorkspaceReviewAdmission {
    pub batch_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub repository_id: String,
    pub base_commit: String,
    pub head_commit: String,
    pub tree_oid: String,
    pub changed_file_count: i64,
    /// Ordered reviewers as `(run_id, harness_id, model_id, comment_limit)`.
    pub reviewers: Vec<(String, String, String, i64)>,
}

/// Derive a batch's state from its own runs.
///
/// A batch is running until every reviewer is terminal, and completed after
/// that. Neither value is a verdict: whether the reviewers agreed, or whether
/// one of them failed, is answered by the run rows themselves.
fn derive_batch_state(runs: &[WorkspaceReviewRun]) -> (&'static str, Option<i64>) {
    let mut latest = None;
    for run in runs {
        if !matches!(run.state.as_str(), "succeeded" | "failed" | "stopped") {
            return ("running", None);
        }
        latest = latest.max(run.completed_at);
    }
    ("completed", latest)
}

fn insert_workspace_review(
    transaction: &rusqlite::Transaction<'_>,
    admission: &WorkspaceReviewAdmission,
    now: i64,
    process_epoch: Option<&str>,
) -> Result<(), String> {
    transaction
        .execute(
            "INSERT INTO workspace_review_batches( \
               id,user_id,thread_id,repository_id,base_commit,head_commit, \
               tree_oid,changed_file_count,created_at \
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                admission.batch_id,
                admission.user_id,
                admission.thread_id,
                admission.repository_id,
                admission.base_commit,
                admission.head_commit,
                admission.tree_oid,
                admission.changed_file_count,
                now
            ],
        )
        .map_err(db_error)?;
    for (order, (run_id, harness_id, model_id, limit)) in admission.reviewers.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO workspace_review_runs( \
                   id,batch_id,harness_id,model_id,reviewer_order,comment_limit,state \
                 ) VALUES(?1,?2,?3,?4,?5,?6,'queued')",
                params![
                    run_id,
                    admission.batch_id,
                    harness_id,
                    model_id,
                    order as i64,
                    limit
                ],
            )
            .map_err(db_error)?;
        if let Some(process_epoch) = process_epoch {
            transaction
                .execute(
                    "INSERT INTO review_run_operations( \
                       run_id,batch_id,user_id,scope,scope_id,reviewer_order, \
                       output_path_relative,process_epoch,terminal_delivery_pending,created_at, \
                       remote_admission_started,domain_admitted,stop_requested \
                     ) VALUES(?1,?2,?3,'workspace',?4,?5,?6,?7,0,?8,1,1,0)",
                    params![
                        run_id,
                        admission.batch_id,
                        admission.user_id,
                        admission.thread_id,
                        order as i64,
                        crate::review::output::RESULT_FILE,
                        process_epoch,
                        now,
                    ],
                )
                .map_err(db_error)?;
        }
    }
    prune_workspace_reviews(transaction, &admission.user_id, &admission.thread_id)
}

impl Store {
    /// Record one workspace batch and all of its queued reviewers atomically.
    ///
    /// Every reviewer gets a durable row before any harness session exists, so a
    /// run can never start without a row to settle it. Retention runs in the
    /// same transaction: a new review is exactly the moment an old one stops
    /// being worth keeping.
    #[cfg(test)]
    pub(crate) fn admit_workspace_review(
        &self,
        admission: &WorkspaceReviewAdmission,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        insert_workspace_review(&transaction, admission, now, None)?;
        transaction.commit().map_err(db_error)
    }

    /// Commit workspace-domain admission, every queued run, and every native
    /// recovery row in one transaction. A concurrent Stop or sign-out either
    /// wins before this transaction, creating no batch, or waits and then sees
    /// every run it must settle.
    pub(crate) fn admit_workspace_review_with_journal(
        &self,
        operation_id: &str,
        process_epoch: &str,
        admission: &WorkspaceReviewAdmission,
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let admitted = transaction
            .execute(
                "UPDATE review_batch_operations \
                 SET phase='admitted',reason_code=NULL,completed_at=?2 \
                 WHERE operation_id=?1 AND phase IN ('requested','preparing')",
                params![operation_id, now],
            )
            .map_err(db_error)?;
        if admitted != 1 {
            return Ok(false);
        }
        insert_workspace_review(&transaction, admission, now, Some(process_epoch))?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Move one admitted run to running. A compare-and-set, so a run that Stop
    /// settled while its session was being admitted stays settled.
    pub(crate) fn start_workspace_review_run(&self, run_id: &str) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE workspace_review_runs SET state='running', started_at=?2 \
                 WHERE id=?1 AND state='queued'",
                params![run_id, now],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Settle one run exactly once, with whatever it produced.
    ///
    /// The `state IN ('queued','running')` guard is the exactly-once rule:
    /// whichever of success, Stop, and the deadline commits first is the answer,
    /// and a later arrival closes its resources without rewriting it. Returns
    /// whether this call was the one that settled the run.
    pub(crate) fn settle_workspace_review_run(
        &self,
        run_id: &str,
        state: &str,
        reason_code: Option<&str>,
        comments: &[WorkspaceReviewCommentInput],
    ) -> Result<bool, String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE workspace_review_runs SET state=?2, reason_code=?3, completed_at=?4 \
                 WHERE id=?1 AND state IN ('queued','running')",
                params![run_id, state, reason_code, now],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Ok(false);
        }
        // The allotment is enforced here as well as by the validator, because
        // this is the last boundary before storage and it is the one that knows
        // what the run was actually promised.
        let limit: i64 = transaction
            .query_row(
                "SELECT comment_limit FROM workspace_review_runs WHERE id=?1",
                params![run_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if comments.len() as i64 > limit {
            return Err("review run exceeded its comment allotment".into());
        }
        for comment in comments {
            transaction
                .execute(
                    "INSERT INTO workspace_review_comments( \
                       id,run_id,path,start_line,end_line,severity,title,body,created_at \
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![
                        stored_comment_id(run_id, &comment.id),
                        run_id,
                        comment.path,
                        comment.start_line,
                        comment.end_line,
                        comment.severity,
                        comment.title,
                        comment.body,
                        now
                    ],
                )
                .map_err(db_error)?;
        }
        // History changes the moment a batch finishes, not the next time one
        // starts, so the bound is applied here too. Without this a worktree sits
        // one batch over the limit for however long it is between reviews.
        let owner: (String, String) = transaction
            .query_row(
                "SELECT b.user_id, b.thread_id \
                 FROM workspace_review_batches b \
                 JOIN workspace_review_runs r ON r.batch_id = b.id \
                 WHERE r.id=?1",
                params![run_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        prune_workspace_reviews(&transaction, &owner.0, &owner.1)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Recent batches for one worktree, newest first, with derived state.
    pub(crate) fn workspace_review_batches(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<WorkspaceReviewBatch>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut batch_statement = connection
            .prepare(
                "SELECT id,thread_id,repository_id,base_commit,head_commit,tree_oid, \
                   changed_file_count,created_at \
                 FROM workspace_review_batches WHERE user_id=?1 AND thread_id=?2 \
                 ORDER BY created_at DESC, id DESC",
            )
            .map_err(db_error)?;
        let mut run_statement = connection
            .prepare(
                "SELECT id,batch_id,harness_id,model_id,reviewer_order,comment_limit, \
                   state,reason_code,started_at,completed_at \
                 FROM workspace_review_runs WHERE batch_id=?1 ORDER BY reviewer_order",
            )
            .map_err(db_error)?;
        let rows = batch_statement
            .query_map(params![user_id, thread_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        let mut batches = Vec::with_capacity(rows.len());
        for (id, thread, repository, base, head, tree, changed, created) in rows {
            let runs = run_statement
                .query_map(params![id], run_from_workspace_row)
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            let (state, completed_at) = derive_batch_state(&runs);
            batches.push(WorkspaceReviewBatch {
                id,
                thread_id: thread,
                repository_id: repository,
                base_commit: base,
                head_commit: head,
                tree_oid: tree,
                changed_file_count: changed,
                created_at: created,
                state,
                completed_at,
                runs,
            });
        }
        Ok(batches)
    }

    /// Every comment in one batch, with the reviewer that wrote it.
    ///
    /// Ordered by severity first so the reader meets the most serious finding
    /// before the least, then by reviewer order and comment id so the list is
    /// stable across reloads.
    pub(crate) fn workspace_review_comments(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<Vec<WorkspaceReviewComment>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT c.id,c.run_id,c.path,c.start_line,c.end_line,c.severity,c.title,c.body, \
                   r.harness_id,r.model_id \
                 FROM workspace_review_comments c \
                 JOIN workspace_review_runs r ON r.id = c.run_id \
                 JOIN workspace_review_batches b ON b.id = r.batch_id \
                 WHERE b.id=?1 AND b.user_id=?2 \
                 ORDER BY CASE c.severity WHEN 'high' THEN 0 WHEN 'med' THEN 1 ELSE 2 END, \
                   r.reviewer_order, c.id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![batch_id, user_id], |row| {
                Ok(WorkspaceReviewComment {
                    id: row.get(0)?,
                    run_id: row.get(1)?,
                    path: row.get(2)?,
                    start_line: row.get(3)?,
                    end_line: row.get(4)?,
                    severity: row.get(5)?,
                    title: row.get(6)?,
                    body: row.get(7)?,
                    harness_id: row.get(8)?,
                    model_id: row.get(9)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// One batch this account owns, with its runs and derived state.
    ///
    /// Reconciliation needs it: a run left by a dead process can only be
    /// validated against the tree, reviewer, and allotment its batch recorded.
    pub(crate) fn workspace_review_batch(
        &self,
        user_id: &str,
        batch_id: &str,
    ) -> Result<Option<WorkspaceReviewBatch>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let batch = connection
            .query_row(
                "SELECT id,thread_id,repository_id,base_commit,head_commit,tree_oid, \
                   changed_file_count,created_at \
                 FROM workspace_review_batches WHERE id=?1 AND user_id=?2",
                params![batch_id, user_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, i64>(7)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((id, thread, repository, base, head, tree, changed, created)) = batch else {
            return Ok(None);
        };
        let mut statement = connection
            .prepare(
                "SELECT id,batch_id,harness_id,model_id,reviewer_order,comment_limit, \
                   state,reason_code,started_at,completed_at \
                 FROM workspace_review_runs WHERE batch_id=?1 ORDER BY reviewer_order",
            )
            .map_err(db_error)?;
        let runs = statement
            .query_map(params![id], run_from_workspace_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let (state, completed_at) = derive_batch_state(&runs);
        Ok(Some(WorkspaceReviewBatch {
            id,
            thread_id: thread,
            repository_id: repository,
            base_commit: base,
            head_commit: head,
            tree_oid: tree,
            changed_file_count: changed,
            created_at: created,
            state,
            completed_at,
            runs,
        }))
    }

    /// Every batch this account owns whose reviewers have all finished, as
    /// `(batch id, worktree path, tree object)`.
    ///
    /// The set whose Git pins and exports have nothing left to protect. Used by
    /// restart recovery, which is the only moment a pin created by a process
    /// that no longer exists can still be found and removed.
    pub(crate) fn settled_workspace_review_batches(
        &self,
        user_id: &str,
    ) -> Result<Vec<(String, String, String)>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT b.id, t.worktree_path, b.tree_oid \
                 FROM workspace_review_batches b \
                 JOIN threads t ON t.id = b.thread_id \
                 WHERE b.user_id=?1 \
                   AND NOT EXISTS ( \
                     SELECT 1 FROM workspace_review_runs r \
                     WHERE r.batch_id = b.id AND r.state IN ('queued','running') \
                   ) \
                 ORDER BY b.created_at",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Every batch one worktree owns, as `(batch id, tree object)`.
    ///
    /// A lifecycle action needs these before the rows disappear: the on-disk
    /// export and the Git pin are named by them, and once the row is gone
    /// nothing knows which directory or which ref belonged to whom.
    ///
    /// The rows themselves need no explicit deletion. `thread_id` and
    /// `repository_id` cascade in the schema, and so does every child table, so
    /// archiving a worktree or unregistering a repository removes its review
    /// history declaratively rather than through application code that could
    /// forget a table.
    pub(crate) fn workspace_review_batches_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<(String, String)>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT id,tree_oid FROM workspace_review_batches \
                 WHERE user_id=?1 AND thread_id=?2 ORDER BY created_at",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, thread_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Every cleanup obligation one worktree owns, including a capture that
    /// failed before it could create a durable workspace batch. Destructive
    /// lifecycle actions use this alongside batch rows, because both name Git
    /// refs that must be removed while the repository remains reachable.
    pub(crate) fn workspace_review_cleanups_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<(String, Option<String>)>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT batch_id,tree_oid FROM workspace_review_cleanup_operations \
                 WHERE user_id=?1 AND thread_id=?2 ORDER BY created_at,batch_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, thread_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Every worktree in one repository that owns at least one review, as
    /// `(thread id, worktree path)`.
    ///
    /// Unregistering a repository has to release the same resources archiving a
    /// worktree does - live reviewers, exported source, pinned trees - and this
    /// is the only query that can still name them while the repository is
    /// reachable.
    pub(crate) fn workspace_review_worktrees_for_repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Vec<(String, String)>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT t.id,t.worktree_path FROM threads t \
                 WHERE t.user_id=?1 AND t.repository_id=?2 AND ( \
                   EXISTS(SELECT 1 FROM workspace_review_batches b \
                          WHERE b.user_id=t.user_id AND b.thread_id=t.id) \
                   OR EXISTS(SELECT 1 FROM workspace_review_cleanup_operations c \
                             WHERE c.user_id=t.user_id AND c.thread_id=t.id) \
                 ) ORDER BY t.id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, repository_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Settle every unfinished reviewer in one worktree's reviews.
    ///
    /// Used by a destructive lifecycle action, which must not leave a run that
    /// no process is driving looking permanently in progress.
    pub(crate) fn interrupt_workspace_reviews_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
        reason_code: &str,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE workspace_review_runs \
                 SET state='failed', reason_code=?3, completed_at=?4 \
                 WHERE state IN ('queued','running') AND batch_id IN ( \
                   SELECT id FROM workspace_review_batches WHERE user_id=?1 AND thread_id=?2 \
                 )",
                params![user_id, thread_id, reason_code, now],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

/// The stored identity of one comment.
///
/// A reviewer chooses its own comment ids, and two reviewers in the same batch
/// can independently pick `c1`. Scoping the stored id by its run is what keeps
/// two valid results from colliding on a primary key and turning one reviewer's
/// success into an unexplained failure. The separator cannot appear in either
/// half: both are validated as identifiers before they reach storage.
fn stored_comment_id(run_id: &str, comment_id: &str) -> String {
    format!("{run_id}:{comment_id}")
}

/// Keep the newest completed batches for one worktree and drop the rest.
///
/// A batch with any non-terminal run is never pruned, however old it looks. Its
/// reviewer is running right now, and deleting the row it is about to settle
/// would turn a working review into an unexplained disappearance.
///
/// Only rows are removed. A batch's on-disk export is erased when its last run
/// settles, long before it becomes old enough to prune, and anything an
/// interrupted process left behind is removed by the coordinator's process-epoch
/// sweep. Retention is therefore never the owner of a directory.
fn prune_workspace_reviews(
    transaction: &rusqlite::Transaction<'_>,
    user_id: &str,
    thread_id: &str,
) -> Result<(), String> {
    transaction
        .execute(
            "DELETE FROM workspace_review_batches WHERE id IN ( \
               SELECT b.id FROM workspace_review_batches b \
               WHERE b.user_id=?1 AND b.thread_id=?2 \
                 AND NOT EXISTS ( \
                   SELECT 1 FROM workspace_review_runs r \
                   WHERE r.batch_id = b.id AND r.state IN ('queued','running') \
                 ) \
                 AND NOT EXISTS ( \
                   SELECT 1 FROM workspace_review_cleanup_operations c \
                   WHERE c.batch_id = b.id \
                 ) \
               ORDER BY b.created_at DESC, b.id DESC \
               LIMIT -1 OFFSET ?3 \
             )",
            params![user_id, thread_id, RETAINED_BATCHES_PER_WORKTREE as i64],
        )
        .map_err(db_error)?;
    Ok(())
}

fn run_from_workspace_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkspaceReviewRun> {
    Ok(WorkspaceReviewRun {
        id: row.get(0)?,
        batch_id: row.get(1)?,
        harness_id: row.get(2)?,
        model_id: row.get(3)?,
        reviewer_order: row.get(4)?,
        comment_limit: row.get(5)?,
        state: row.get(6)?,
        reason_code: row.get(7)?,
        started_at: row.get(8)?,
        completed_at: row.get(9)?,
    })
}

fn admission_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AdmissionRecord> {
    let scope: String = row.get(2)?;
    let phase: String = row.get(4)?;
    Ok(AdmissionRecord {
        operation_id: row.get(0)?,
        requested_batch_id: row.get(1)?,
        scope: scope_from_str(&scope),
        scope_id: row.get(3)?,
        phase: AdmissionPhase::from_str(&phase).unwrap_or(AdmissionPhase::Requested),
        reason_code: row.get(5)?,
    })
}

fn run_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RunRecord> {
    let scope: String = row.get(3)?;
    let organization_id: Option<String> = row.get(8)?;
    let plan_revision_id: Option<String> = row.get(9)?;
    let harness_id: Option<String> = row.get(10)?;
    let model_id: Option<String> = row.get(11)?;
    let remote_admission_started: i64 = row.get(12)?;
    let domain_admitted: i64 = row.get(13)?;
    let stop_requested: i64 = row.get(14)?;
    // All four or none. A partial identity cannot settle anything, and treating
    // it as usable would send the service a request it must reject.
    let settlement = match (organization_id, plan_revision_id, harness_id, model_id) {
        (Some(organization_id), Some(plan_revision_id), Some(harness_id), Some(model_id)) => {
            Some(PlanSettlementIdentity {
                organization_id,
                plan_revision_id,
                harness_id,
                model_id,
            })
        }
        _ => None,
    };
    Ok(RunRecord {
        run_id: row.get(0)?,
        batch_id: row.get(1)?,
        user_id: row.get(2)?,
        scope: scope_from_str(&scope),
        scope_id: row.get(4)?,
        reviewer_order: row.get(5)?,
        output_path_relative: row.get(6)?,
        process_epoch: row.get(7)?,
        remote_admission_started: remote_admission_started != 0,
        domain_admitted: domain_admitted != 0,
        stop_requested: stop_requested != 0,
        settlement,
    })
}

/// The column is constrained to two values, so an unknown one cannot exist. If
/// a future migration ever adds a third, treating it as `plan` would silently
/// settle it against the wrong store, so the safer default is the domain whose
/// cleanup touches no repository: workspace resources are removed by epoch, and
/// a plan row that is merely re-queried costs one authenticated read.
fn scope_from_str(value: &str) -> ReviewScope {
    match value {
        "workspace" => ReviewScope::Workspace,
        _ => ReviewScope::Plan,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_with_user() -> (Store, String) {
        let store = Store::open_in_memory().expect("in-memory store");
        let user = crate::auth::PublicUser {
            id: "user_review".into(),
            email: "review@acme.test".into(),
            email_verified: true,
            display_name: "Review".into(),
            given_name: "Review".into(),
            family_name: String::new(),
            avatar_url: String::new(),
        };
        store.upsert_user(&user).expect("seed user");
        (store, "user_review".to_string())
    }

    fn claim(store: &Store, user: &str, operation: &str, hash: &str) -> AdmissionClaim {
        store
            .claim_review_admission(
                operation,
                "batch_1",
                user,
                ReviewScope::Plan,
                "plan_1",
                hash,
            )
            .expect("claim")
    }

    #[test]
    fn an_admission_is_claimed_once_and_replayed_thereafter() {
        let (store, user) = store_with_user();

        assert_eq!(
            claim(&store, &user, "op_1", "hash"),
            AdmissionClaim::Claimed
        );
        // The identical resubmission a lost response produces must observe the
        // existing operation, never start a second one.
        assert_eq!(
            claim(&store, &user, "op_1", "hash"),
            AdmissionClaim::Replay(AdmissionPhase::Requested)
        );
        // The same operation id carrying different content is a caller bug, and
        // silently replaying the first request would answer a question nobody
        // asked.
        assert_eq!(
            claim(&store, &user, "op_1", "other-hash"),
            AdmissionClaim::Conflict
        );
    }

    #[test]
    fn an_admission_answers_exactly_once() {
        let (store, user) = store_with_user();
        claim(&store, &user, "op_1", "hash");
        store
            .mark_review_admission_preparing("op_1")
            .expect("preparing");

        assert!(store
            .settle_review_admission("op_1", true, None)
            .expect("admit"));
        // A later refusal - a timeout racing a success, or reconciliation
        // arriving after the fact - must not rewrite the answer.
        assert!(!store
            .settle_review_admission("op_1", false, Some("review_interrupted"))
            .expect("late refusal"));

        let record = store
            .review_admission("op_1", &user)
            .expect("read")
            .expect("row");
        assert_eq!(record.phase, AdmissionPhase::Admitted);
        assert_eq!(record.reason_code, None);
        assert!(record.phase.is_terminal());
        assert!(store
            .unsettled_review_admissions(&user)
            .expect("unsettled")
            .is_empty());
    }

    #[test]
    fn an_unanswered_admission_survives_for_reconciliation() {
        let (store, user) = store_with_user();
        claim(&store, &user, "op_live", "hash");
        store
            .claim_review_admission(
                "op_done",
                "batch_2",
                &user,
                ReviewScope::Workspace,
                "thread_1",
                "hash2",
            )
            .expect("claim");
        store
            .settle_review_admission("op_done", true, None)
            .expect("admit");

        let pending = store.unsettled_review_admissions(&user).expect("unsettled");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].operation_id, "op_live");
        assert_eq!(pending[0].scope, ReviewScope::Plan);
    }

    #[test]
    fn only_runs_from_an_earlier_process_epoch_are_stale() {
        let (store, user) = store_with_user();
        let mut record = RunRecord {
            run_id: "run_old".into(),
            batch_id: "batch_1".into(),
            user_id: user.clone(),
            scope: ReviewScope::Plan,
            scope_id: "plan_1".into(),
            reviewer_order: 0,
            output_path_relative: "run_old.json".into(),
            process_epoch: "epoch-1".into(),
            remote_admission_started: true,
            domain_admitted: true,
            stop_requested: false,
            settlement: None,
        };
        store.record_review_run(&record).expect("old run");
        record.run_id = "run_current".into();
        record.reviewer_order = 1;
        record.process_epoch = "epoch-2".into();
        store.record_review_run(&record).expect("current run");

        let stale = store.stale_review_runs(&user, "epoch-2").expect("stale");
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].run_id, "run_old");

        // A settled run is forgotten only after delivery and cleanup, so
        // forgetting it is what proves both finished.
        store.forget_review_run("run_old").expect("forget");
        assert!(store
            .stale_review_runs(&user, "epoch-2")
            .expect("stale")
            .is_empty());
    }

    // --- workspace review results --------------------------------------------

    /// A user, a repository, and one worktree thread: the minimum a workspace
    /// review needs to exist against.
    fn store_with_worktree() -> (Store, String, String) {
        let (store, user) = store_with_user();
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(
                "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) \
                   VALUES('repo_1','user_review','Exec','local','/tmp/exec','main',1,1); \
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) \
                   VALUES('thread_1','repo_1','user_review','Task',1,1,1,'task','/tmp/exec-wt');",
            )
            .unwrap();
        drop(connection);
        (store, user, "thread_1".to_string())
    }

    fn admission(
        batch_id: &str,
        user: &str,
        reviewers: &[(&str, &str, &str, i64)],
    ) -> WorkspaceReviewAdmission {
        WorkspaceReviewAdmission {
            batch_id: batch_id.into(),
            user_id: user.into(),
            thread_id: "thread_1".into(),
            repository_id: "repo_1".into(),
            base_commit: "base000".into(),
            head_commit: "head000".into(),
            tree_oid: format!("tree-{batch_id}"),
            changed_file_count: 3,
            reviewers: reviewers
                .iter()
                .map(|(run, harness, model, limit)| {
                    ((*run).into(), (*harness).into(), (*model).into(), *limit)
                })
                .collect(),
        }
    }

    fn comment(id: &str, path: Option<&str>) -> WorkspaceReviewCommentInput {
        WorkspaceReviewCommentInput {
            id: id.into(),
            path: path.map(str::to_string),
            start_line: path.map(|_| 42),
            end_line: path.map(|_| 46),
            severity: "high".into(),
            title: "Refresh token can be reused".into(),
            body: "Invalidate the refresh token on logout.".into(),
        }
    }

    #[test]
    fn workspace_admission_commits_domain_rows_and_recovery_rows_together() {
        let (store, user, thread) = store_with_worktree();
        let admission = admission("batch_atomic", &user, &[("run_a", "codex", "gpt-5", 200)]);
        assert_eq!(
            store
                .claim_review_admission(
                    "op_atomic",
                    &admission.batch_id,
                    &user,
                    ReviewScope::Workspace,
                    &thread,
                    "request-hash",
                )
                .expect("claim"),
            AdmissionClaim::Claimed
        );

        assert!(store
            .admit_workspace_review_with_journal("op_atomic", "epoch-1", &admission)
            .expect("atomic admission"));
        assert_eq!(
            store
                .review_admission("op_atomic", &user)
                .expect("admission")
                .expect("row")
                .phase,
            AdmissionPhase::Admitted
        );
        let runs = store.journaled_runs_for_user(&user).expect("journal");
        assert_eq!(runs.len(), 1);
        assert!(runs[0].domain_admitted);
        assert!(runs[0].remote_admission_started);
        assert_eq!(
            store
                .workspace_review_batches(&user, &thread)
                .expect("batches")[0]
                .runs
                .len(),
            1,
            "the operation, domain run, and recovery journal commit as one unit"
        );
    }

    #[test]
    fn answered_workspace_admission_cannot_leave_an_unjournaled_domain_batch() {
        let (store, user, thread) = store_with_worktree();
        let admission = admission(
            "batch_cancelled",
            &user,
            &[("run_a", "codex", "gpt-5", 200)],
        );
        store
            .claim_review_admission(
                "op_cancelled",
                &admission.batch_id,
                &user,
                ReviewScope::Workspace,
                &thread,
                "request-hash",
            )
            .expect("claim");
        store
            .settle_review_admission("op_cancelled", false, Some("review_stopped"))
            .expect("stop");

        assert!(!store
            .admit_workspace_review_with_journal("op_cancelled", "epoch-1", &admission)
            .expect("lost admission"));
        assert!(store
            .workspace_review_batches(&user, &thread)
            .expect("batches")
            .is_empty());
        assert!(store
            .journaled_runs_for_user(&user)
            .expect("journal")
            .is_empty());
    }

    #[test]
    fn plan_intent_remembers_the_exact_replay_and_a_pre_admission_stop() {
        let (store, user) = store_with_user();
        store
            .claim_review_admission(
                "op_plan",
                "batch_plan",
                &user,
                ReviewScope::Plan,
                "plan_1",
                "request-hash",
            )
            .expect("claim");
        let records = ["run_a", "run_b"]
            .iter()
            .enumerate()
            .map(|(order, run_id)| RunRecord {
                run_id: (*run_id).into(),
                batch_id: "batch_plan".into(),
                user_id: user.clone(),
                scope: ReviewScope::Plan,
                scope_id: "plan_1".into(),
                reviewer_order: order as i64,
                output_path_relative: format!("{run_id}.json"),
                process_epoch: "epoch-1".into(),
                remote_admission_started: false,
                domain_admitted: false,
                stop_requested: false,
                settlement: Some(PlanSettlementIdentity {
                    organization_id: "org_1".into(),
                    plan_revision_id: "revision_1".into(),
                    harness_id: "codex".into(),
                    model_id: "gpt-5".into(),
                }),
            })
            .collect::<Vec<_>>();
        store
            .record_plan_review_admission_runs(&records)
            .expect("intent");
        assert!(store
            .begin_plan_remote_admission("op_plan", &user, "batch_plan")
            .expect("mark submitted"));
        assert!(store
            .request_stop_for_unconfirmed_plan_run(&user, "run_b")
            .expect("stop"));
        assert!(store
            .confirm_plan_review_admission("op_plan", &user, "batch_plan", records.len())
            .expect("confirm"));

        let journaled = store.journaled_runs_for_user(&user).expect("journal");
        assert!(journaled
            .iter()
            .all(|record| { record.remote_admission_started && record.domain_admitted }));
        assert!(
            journaled
                .iter()
                .find(|record| record.run_id == "run_b")
                .expect("stopped record")
                .stop_requested
        );
    }

    #[test]
    fn stale_workspace_cleanup_obligation_survives_until_explicitly_retired() {
        let (store, user, thread) = store_with_worktree();
        store
            .record_workspace_review_cleanup("batch_cleanup", &user, &thread, "epoch-old")
            .expect("record cleanup");
        store
            .set_workspace_review_cleanup_tree("batch_cleanup", "tree_1")
            .expect("tree");
        let stale = store
            .stale_workspace_review_cleanups(&user, "epoch-current")
            .expect("stale cleanup");
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].tree_oid.as_deref(), Some("tree_1"));
        assert_eq!(
            store
                .workspace_review_cleanups_for_thread(&user, &thread)
                .expect("thread cleanup"),
            vec![("batch_cleanup".to_string(), Some("tree_1".to_string()))],
            "archive must find captures that failed before a workspace batch existed"
        );
        assert_eq!(
            store
                .workspace_review_worktrees_for_repository(&user, "repo_1")
                .expect("repository cleanup"),
            vec![(thread.clone(), "/tmp/exec-wt".to_string())],
            "repository unregister must find the same pre-admission capture"
        );

        store
            .forget_workspace_review_cleanup("batch_cleanup")
            .expect("retire only after cleanup");
        assert!(store
            .stale_workspace_review_cleanups(&user, "epoch-current")
            .expect("stale cleanup")
            .is_empty());
    }

    #[test]
    fn a_batch_is_running_until_every_reviewer_is_terminal() {
        let (store, user, thread) = store_with_worktree();
        store
            .admit_workspace_review(&admission(
                "batch_1",
                &user,
                &[
                    ("run_a", "codex", "gpt-5", 67),
                    ("run_b", "claude", "opus", 67),
                    ("run_c", "pi", "gpt-5", 66),
                ],
            ))
            .expect("admit");

        let batches = store
            .workspace_review_batches(&user, &thread)
            .expect("read");
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].state, "running");
        assert_eq!(batches[0].runs.len(), 3);
        assert!(
            batches[0].runs.iter().all(|run| run.state == "queued"),
            "every reviewer is durable before any session exists"
        );
        assert_eq!(batches[0].runs[0].reviewer_order, 0);

        assert!(store.start_workspace_review_run("run_a").expect("start"));
        store
            .settle_workspace_review_run(
                "run_a",
                "succeeded",
                None,
                &[comment("c1", Some("src/a.ts"))],
            )
            .expect("settle");
        store
            .settle_workspace_review_run("run_b", "failed", Some("review_timed_out"), &[])
            .expect("settle");

        // One unfinished reviewer keeps the batch running, and a partial batch
        // keeps the comments its finished peers produced.
        let batches = store
            .workspace_review_batches(&user, &thread)
            .expect("read");
        assert_eq!(batches[0].state, "running");
        assert_eq!(
            store
                .workspace_review_comments(&user, "batch_1")
                .expect("comments")
                .len(),
            1
        );

        store
            .settle_workspace_review_run("run_c", "stopped", Some("review_stopped"), &[])
            .expect("settle");
        let batches = store
            .workspace_review_batches(&user, &thread)
            .expect("read");
        assert_eq!(batches[0].state, "completed");
        assert!(batches[0].completed_at.is_some());
    }

    #[test]
    fn a_run_settles_exactly_once_and_within_its_own_allotment() {
        let (store, user, _) = store_with_worktree();
        store
            .admit_workspace_review(&admission(
                "batch_1",
                &user,
                &[("run_a", "codex", "gpt-5", 2)],
            ))
            .expect("admit");

        // One reviewer cannot store more than it was promised, and a refused
        // ingest leaves the run unsettled rather than half-recorded.
        assert!(store
            .settle_workspace_review_run(
                "run_a",
                "succeeded",
                None,
                &[
                    comment("c1", Some("a.ts")),
                    comment("c2", Some("b.ts")),
                    comment("c3", None)
                ],
            )
            .is_err());
        assert_eq!(
            store
                .workspace_review_comments(&user, "batch_1")
                .expect("comments")
                .len(),
            0
        );

        assert!(store
            .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
            .expect("settle"));
        // A late arrival - a timeout racing a success - closes its resources
        // but must not rewrite the outcome or duplicate the comments.
        assert!(!store
            .settle_workspace_review_run("run_a", "failed", Some("review_timed_out"), &[])
            .expect("late settle"));
        let comments = store
            .workspace_review_comments(&user, "batch_1")
            .expect("comments");
        assert_eq!(comments.len(), 1);
        assert_eq!(comments[0].harness_id, "codex");

        // Starting a settled run is a race admission lost, not a transition.
        assert!(!store.start_workspace_review_run("run_a").expect("start"));
    }

    #[test]
    fn history_is_bounded_but_never_removes_a_review_still_running() {
        let (store, user, thread) = store_with_worktree();
        // One running batch, then more completed ones than history retains.
        store
            .admit_workspace_review(&admission(
                "batch_running",
                &user,
                &[("run_live", "codex", "gpt-5", 200)],
            ))
            .expect("admit");
        for index in 0..RETAINED_BATCHES_PER_WORKTREE + 3 {
            let batch = format!("batch_{index}");
            let run = format!("run_{index}");
            store
                .admit_workspace_review(&admission(
                    &batch,
                    &user,
                    &[(run.as_str(), "codex", "gpt-5", 200)],
                ))
                .expect("admit");
            store
                .settle_workspace_review_run(&run, "succeeded", None, &[])
                .expect("settle");
        }

        let batches = store
            .workspace_review_batches(&user, &thread)
            .expect("read");
        assert!(
            batches.iter().any(|batch| batch.id == "batch_running"),
            "a review whose reviewer is still working must never be pruned"
        );
        let completed = batches
            .iter()
            .filter(|batch| batch.state == "completed")
            .count();
        assert_eq!(completed, RETAINED_BATCHES_PER_WORKTREE);
        assert!(
            !batches.iter().any(|batch| batch.id == "batch_0"),
            "the oldest completed review is the first to go"
        );
    }

    #[test]
    fn deleting_a_batch_takes_its_runs_and_comments_with_it() {
        let (store, user, _) = store_with_worktree();
        store
            .admit_workspace_review(&admission(
                "batch_1",
                &user,
                &[("run_a", "codex", "gpt-5", 200)],
            ))
            .expect("admit");
        store
            .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
            .expect("settle");

        // Cleanup needs the identifiers before the rows go, because the on-disk
        // export and the Git pin are named by them and nothing else knows.
        let owned = store
            .workspace_review_batches_for_thread(&user, "thread_1")
            .expect("ids");
        assert_eq!(
            owned,
            vec![("batch_1".to_string(), "tree-batch_1".to_string())]
        );

        // Rows go declaratively with their worktree, through the schema's own
        // cascades, rather than through application code that could forget a
        // table.
        let connection = store.connection.lock().unwrap();
        connection
            .execute("DELETE FROM threads WHERE id='thread_1'", [])
            .unwrap();
        for table in [
            "workspace_review_batches",
            "workspace_review_runs",
            "workspace_review_comments",
        ] {
            let remaining: i64 = connection
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(remaining, 0, "{table} must cascade with the worktree");
        }
    }

    #[test]
    fn workspace_reviews_are_scoped_to_the_account_that_created_them() {
        let (store, user, thread) = store_with_worktree();
        store
            .admit_workspace_review(&admission(
                "batch_1",
                &user,
                &[("run_a", "codex", "gpt-5", 200)],
            ))
            .expect("admit");
        store
            .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
            .expect("settle");

        assert!(store
            .workspace_review_batches("user_someone_else", &thread)
            .expect("read")
            .is_empty());
        assert!(
            store
                .workspace_review_comments("user_someone_else", "batch_1")
                .expect("comments")
                .is_empty(),
            "another account must not read this machine's review of someone's code"
        );
    }

    #[test]
    fn two_reviewers_may_choose_the_same_comment_id() {
        let (store, user, _) = store_with_worktree();
        store
            .admit_workspace_review(&admission(
                "batch_1",
                &user,
                &[
                    ("run_a", "codex", "gpt-5", 100),
                    ("run_b", "claude", "opus", 100),
                ],
            ))
            .expect("admit");

        // Reviewers choose their own comment ids independently, so two of them
        // picking `c1` is ordinary, not a conflict. Before the stored id was
        // scoped by run, the second reviewer's whole result was rejected on a
        // primary key and its run settled as a failure it did not cause.
        store
            .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
            .expect("first reviewer");
        store
            .settle_workspace_review_run("run_b", "succeeded", None, &[comment("c1", Some("b.ts"))])
            .expect("second reviewer");

        let comments = store
            .workspace_review_comments(&user, "batch_1")
            .expect("comments");
        assert_eq!(comments.len(), 2);
        assert_eq!(
            comments
                .iter()
                .map(|comment| comment.id.clone())
                .collect::<std::collections::HashSet<_>>()
                .len(),
            2,
            "each stored comment keeps its own identity"
        );
    }

    #[test]
    fn a_journaled_run_carries_what_a_later_settlement_needs() {
        let (store, user) = store_with_user();
        let identity = PlanSettlementIdentity {
            organization_id: "org_1".into(),
            plan_revision_id: "rev_1".into(),
            harness_id: "codex".into(),
            model_id: "gpt-5".into(),
        };
        store
            .record_review_run(&RunRecord {
                run_id: "run_1".into(),
                batch_id: "batch_1".into(),
                user_id: user.clone(),
                scope: ReviewScope::Plan,
                scope_id: "plan_1".into(),
                reviewer_order: 0,
                output_path_relative: "run_1.json".into(),
                process_epoch: "epoch-1".into(),
                remote_admission_started: true,
                domain_admitted: true,
                stop_requested: false,
                settlement: Some(identity.clone()),
            })
            .expect("journal");

        // Stop on a queued run, and recovery after a restart, both settle from
        // outside the task that started the run. Without these four
        // identifiers there is nothing to settle with.
        let journaled = store.journaled_runs_for_user(&user).expect("read");
        assert_eq!(journaled.len(), 1);
        assert_eq!(journaled[0].settlement.as_ref(), Some(&identity));
        assert!(
            store
                .journaled_runs_for_user("user_someone_else")
                .expect("read")
                .is_empty(),
            "another account must not be able to settle these runs"
        );
    }

    #[test]
    fn consent_is_per_provider_and_expires_with_its_version() {
        let (store, user) = store_with_user();

        assert!(!store.has_review_consent(&user, "codex", 1).expect("read"));
        store
            .grant_review_consent(&user, "codex", 1)
            .expect("grant");
        assert!(store.has_review_consent(&user, "codex", 1).expect("read"));
        assert!(
            !store.has_review_consent(&user, "claude", 1).expect("read"),
            "approving one provider approves only that provider"
        );
        assert!(
            !store.has_review_consent(&user, "codex", 2).expect("read"),
            "a wider disclosure needs its own approval"
        );
        assert!(
            !store
                .has_review_consent("user_someone_else", "codex", 1)
                .expect("read"),
            "consent belongs to the person who gave it"
        );

        assert_eq!(
            store.review_consented_harnesses(&user, 1).expect("list"),
            vec!["codex".to_string()]
        );
        store.revoke_review_consent(&user).expect("revoke");
        assert!(!store.has_review_consent(&user, "codex", 1).expect("read"));
    }

    #[test]
    fn a_pending_delivery_is_remembered_across_a_restart() {
        let (store, user) = store_with_user();
        store
            .record_review_run(&RunRecord {
                run_id: "run_1".into(),
                batch_id: "batch_1".into(),
                user_id: user.clone(),
                scope: ReviewScope::Plan,
                scope_id: "plan_1".into(),
                reviewer_order: 0,
                output_path_relative: "run_1.json".into(),
                process_epoch: "epoch-1".into(),
                remote_admission_started: true,
                domain_admitted: true,
                stop_requested: false,
                settlement: Some(PlanSettlementIdentity {
                    organization_id: "org_1".into(),
                    plan_revision_id: "rev_1".into(),
                    harness_id: "codex".into(),
                    model_id: "gpt-5".into(),
                }),
            })
            .expect("run");
        store
            .set_review_run_delivery_pending("run_1", true)
            .expect("pending");

        let stale = store.stale_review_runs(&user, "epoch-2").expect("stale");
        assert_eq!(stale.len(), 1, "delivery recovery retains the run journal");
    }
}
