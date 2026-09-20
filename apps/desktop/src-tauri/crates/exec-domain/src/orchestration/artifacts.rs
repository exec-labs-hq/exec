use std::sync::Arc;

use crate::event_sink::EventSink;
use crate::reliability::ServiceError;
use crate::store::orchestration::Admission;
use crate::store::Store;

use super::events::notify_changed_with_sink;
use super::support::{blocking, now_ms};

/// Ensure the durable Goal Run record exists before a newly admitted worker
/// gets a conversation or process that could change the worktree.
pub(super) async fn materialize_before_work(
    events: &dyn EventSink,
    store: &Arc<Store>,
    user_id: &str,
    thread_id: &str,
    admission: &Admission,
) -> Result<(), ServiceError> {
    let materialize_store = store.clone();
    let materialize_user = user_id.to_string();
    let materialize_run = admission.run_id.clone();
    if blocking(move || {
        materialize_store.materialize_run_artifacts(&materialize_user, &materialize_run)
    })
    .await
    .is_ok()
    {
        return Ok(());
    }

    let settle_store = store.clone();
    let worker_id = admission.worker_id.clone();
    let generation = admission.generation;
    let _ = blocking(move || {
        settle_store.settle_worker_attempt(
            &worker_id,
            generation,
            "failed",
            Some("goal_artifacts_unavailable"),
            now_ms(),
        )
    })
    .await;
    notify_changed_with_sink(events, thread_id);
    Err(ServiceError::new(
        "goal_artifacts_unavailable",
        "This Goal's durable record could not be prepared. Try again.",
        true,
    ))
}
