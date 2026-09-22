use std::sync::Arc;

use crate::event_sink::EventSink;
use crate::reliability::ServiceError;
use crate::store::orchestration::Admission;
use crate::store::Store;

use super::events::notify_changed_with_sink;
use super::skills::publish_worker_skill;
use super::support::{blocking, now_ms};

pub(super) struct MaterializedWorkerDirectory {
    pub run_dir: String,
    pub worker_skill_published: bool,
}

/// Ensure the durable Goal Run record exists before a newly admitted worker
/// gets a conversation or process that could change the worktree.
pub(super) async fn materialize_before_work(
    events: &dyn EventSink,
    store: &Arc<Store>,
    user_id: &str,
    thread_id: &str,
    admission: &Admission,
) -> Result<MaterializedWorkerDirectory, ServiceError> {
    let materialize_store = store.clone();
    let materialize_user = user_id.to_string();
    let materialize_run = admission.run_id.clone();
    let materialize_worker = admission.worker_id.clone();
    let directory = blocking(move || {
        materialize_store.materialize_run_artifacts(&materialize_user, &materialize_run)?;
        let worker = materialize_store
            .live_file_channel_worker(&materialize_run, &materialize_worker)?
            .ok_or_else(|| "The file control worker is unavailable.".to_owned())?;
        let worker_skill_published =
            publish_worker_skill(std::path::Path::new(&worker.worktree_path));
        let run_dir = materialize_store.prepare_file_channel_worker_directory(
            &materialize_user,
            &materialize_run,
            &materialize_worker,
        )?;
        Ok::<_, String>(MaterializedWorkerDirectory {
            run_dir,
            worker_skill_published,
        })
    })
    .await;
    if let Ok(directory) = directory {
        return Ok(directory);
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
