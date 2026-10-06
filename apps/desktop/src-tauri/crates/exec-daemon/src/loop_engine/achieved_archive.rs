//! Finite reconciliation of achievement cleanup through the existing archive.

use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
use exec_domain::store::loops::achieved_archive::{AchievedArchive, ArchiveStage};
use exec_domain::store::Store;

#[path = "achieved_archive_daemon.rs"]
mod daemon;
pub(super) use daemon::DaemonArchive;

const OPERATION_LIMIT_MS: i64 = 600_000;
const CANCELLATION_GRACE_MS: i64 = 30_000;
const STARTS_PER_PASS: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ArchiveOperation {
    Pending,
    Succeeded,
    Failed,
    Missing,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum ArchiveStartError {
    Authority,
    Failed,
}

/// Starts accept quickly; slow snapshot/removal work belongs to the existing
/// supervised operation. All calls run on the engine's blocking worker lane.
pub(super) trait ArchiveEffects: AuthSessionPort {
    fn start(
        &self,
        task: &AchievedArchive,
        account: &AccountLease,
    ) -> Result<String, ArchiveStartError>;
    fn status(&self, user_id: &str, operation_id: &str) -> Result<ArchiveOperation, &'static str>;
    fn cancel(&self, user_id: &str, operation_id: &str, account: &AccountLease);
}

#[cfg(test)]
pub(super) struct NoArchive;
#[cfg(test)]
impl ArchiveEffects for NoArchive {
    fn start(&self, _: &AchievedArchive, _: &AccountLease) -> Result<String, ArchiveStartError> {
        Err(ArchiveStartError::Failed)
    }
    fn status(&self, _: &str, _: &str) -> Result<ArchiveOperation, &'static str> {
        Ok(ArchiveOperation::Missing)
    }
    fn cancel(&self, _: &str, _: &str, _: &AccountLease) {}
}
#[cfg(test)]
impl AuthSessionPort for NoArchive {
    fn current_account(
        &self,
    ) -> Result<Option<AccountLease>, exec_domain::auth_session::AccountError> {
        Ok(Some(AccountLease {
            user_id: "user-1".into(),
            epoch: 1,
        }))
    }
}

pub(super) fn reconcile_achieved_archives(
    store: &Store,
    effects: &dyn ArchiveEffects,
    now_ms: i64,
) -> Result<Vec<String>, String> {
    let mut changed = Vec::new();
    let mut starts = 0;
    let Some(account) = effects.current_account().map_err(authority_error)? else {
        return Ok(changed);
    };
    for candidate in store.achieved_archive_candidates(&account.user_id, now_ms, 20)? {
        if candidate.thread_state == "active"
            && matches!(
                candidate.ledger.stage,
                ArchiveStage::Ready | ArchiveStage::Failed
            )
            && starts >= STARTS_PER_PASS
        {
            continue;
        }
        effects.validate(&account).map_err(authority_error)?;
        let Some(task) = store.claim_achieved_archive(&candidate, now_ms)? else {
            continue;
        };
        let fresh = matches!(
            candidate.ledger.stage,
            ArchiveStage::Ready | ArchiveStage::Failed
        ) && task.ledger.stage == ArchiveStage::Reserved;
        let (stage, id) = if task.thread_state == "archived" {
            (ArchiveStage::Done, None)
        } else if fresh {
            if let Err(error) = effects.validate(&account) {
                store.release_unstarted_achieved_archive(&candidate, &task, now_ms)?;
                return Err(authority_error(error));
            }
            match effects.start(&task, &account) {
                Ok(id) => {
                    starts += 1;
                    (ArchiveStage::Running, Some(id))
                }
                Err(ArchiveStartError::Authority) => {
                    store.release_unstarted_achieved_archive(&candidate, &task, now_ms)?;
                    return Err(authority_error(AccountError::Unavailable));
                }
                Err(ArchiveStartError::Failed) => {
                    starts += 1;
                    (ArchiveStage::Failed, None)
                }
            }
        } else {
            reconcile_pending(effects, &task, &account, now_ms)?
        };
        if store.record_achieved_archive(&task, stage, id.as_deref(), now_ms)? {
            changed.push(task.run_id);
        }
    }
    Ok(changed)
}

fn authority_error(_: AccountError) -> String {
    "Exec could not verify the active account.".into()
}

fn reconcile_pending(
    effects: &dyn ArchiveEffects,
    task: &AchievedArchive,
    account: &AccountLease,
    now_ms: i64,
) -> Result<(ArchiveStage, Option<String>), String> {
    let elapsed = now_ms.saturating_sub(task.ledger.attempt_at_ms);
    let status = task
        .ledger
        .operation_id
        .as_deref()
        .map(|id| effects.status(&task.user_id, id))
        .unwrap_or(Ok(ArchiveOperation::Missing));
    Ok(match status {
        Ok(ArchiveOperation::Succeeded) => (ArchiveStage::Done, None),
        Ok(ArchiveOperation::Failed | ArchiveOperation::Missing)
            if task.thread_state == "active" =>
        {
            (ArchiveStage::Failed, None)
        }
        _ => {
            if elapsed >= OPERATION_LIMIT_MS {
                if let Some(id) = task.ledger.operation_id.as_deref() {
                    effects.validate(account).map_err(authority_error)?;
                    effects.cancel(&task.user_id, id, account);
                }
            }
            let stage = if elapsed >= OPERATION_LIMIT_MS + CANCELLATION_GRACE_MS {
                // An uncertain operation is never overlapped with another one.
                // Preserve the workspace rather than silently retry forever.
                ArchiveStage::Exhausted
            } else {
                ArchiveStage::Waiting
            };
            (stage, None)
        }
    })
}

#[cfg(test)]
#[path = "archive_authority_checked_tests.rs"]
mod authority_checked_tests;
#[cfg(test)]
#[path = "achieved_archive_git_tests.rs"]
mod git_tests;
#[cfg(test)]
#[path = "achieved_archive_tests.rs"]
mod tests;
