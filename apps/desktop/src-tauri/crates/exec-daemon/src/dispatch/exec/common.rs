use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use exec_domain::exec::{registered_root, PlanImplementationWorktreeResult};
use exec_domain::reliability::ServiceError;
use exec_domain::store::{PlanImplementationWorktree, PlanImplementationWorktreeClaimError};

use crate::services::Services;

static NEXT_REVISION_SEQUENCE: AtomicU64 = AtomicU64::new(1);

pub(super) fn authorized_root(
    services: &Services,
    worktree_path: String,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    services.runtime.block_on(registered_root(
        worktree_path,
        services.store.clone(),
        user_id,
    ))
}

pub(super) fn internal(_: String) -> ServiceError {
    ServiceError::internal()
}

pub(super) fn invalid_request() -> ServiceError {
    exec_domain::exec::invalid_request()
}

pub(super) fn simple_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '-'))
}

pub(super) fn implementation_result(
    worktree: PlanImplementationWorktree,
) -> PlanImplementationWorktreeResult {
    PlanImplementationWorktreeResult {
        plan_id: worktree.plan_id,
        thread_id: worktree.thread_id,
        worktree_path: worktree.worktree_path,
        confirmed_plan_revision_id: worktree.confirmed_plan_revision_id,
    }
}

pub(super) fn claim_error(error: PlanImplementationWorktreeClaimError) -> ServiceError {
    match error {
        PlanImplementationWorktreeClaimError::Conflict => ServiceError::new(
            "conflict",
            "This plan already has an active implementation workspace. Reopen it and try again.",
            false,
        ),
        PlanImplementationWorktreeClaimError::ThreadUnavailable => ServiceError::new(
            "not_found",
            "The implementation workspace is no longer available. Try again.",
            false,
        ),
        PlanImplementationWorktreeClaimError::Internal => ServiceError::internal(),
    }
}

/// A daemon owns one data root at a time, so wall-clock nanoseconds plus the
/// process id and monotonically increasing sequence are unique for this root.
pub(super) fn next_revision_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let sequence = NEXT_REVISION_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    format!("rev_{nanos}-{}-{sequence}", std::process::id())
}
