use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use exec_domain::exec::registered_root;
use exec_domain::reliability::ServiceError;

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
