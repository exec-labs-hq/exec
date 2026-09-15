use std::sync::Arc;

use crate::event_sink::{emit, EventScope, EventSink};
use crate::paths::VisibleRoots;
use crate::store::loops::WORKER_POOL_SIZE;
use crate::store::Store;

use super::starter;
use super::PassOutcome;

/// Claim and prepare up to a pool's worth of Runs.
///
/// Concurrency is bounded by the pool size, which bounds Git and filesystem work.
/// It is deliberately unrelated to how many Runs may exist: a ready Run owns no
/// process, so it must not hold a worker.
pub async fn worker_pass(
    visible: &VisibleRoots,
    events: Arc<dyn EventSink>,
    store: &Arc<Store>,
    user_id: &str,
) -> PassOutcome {
    let mut tasks = Vec::new();
    let mut claim_failed = false;
    // Settlement failures are collected rather than ignored. A pass that
    // claimed work, did it, and could not record the outcome has not succeeded,
    // whatever the claim and the filesystem managed.
    let settlement_failed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    for slot in 0..WORKER_POOL_SIZE {
        let worker_id = format!("worker-{slot}");
        let claim_store = store.clone();
        let claim_user = user_id.to_string();
        let claim_worker = worker_id.clone();
        let claimed = tokio::task::spawn_blocking(move || {
            claim_store.claim_loop_job(&claim_user, &claim_worker, now_ms())
        })
        .await;
        let job = match claimed {
            Ok(Ok(Some(job))) => job,
            Ok(Ok(None)) => break,
            _ => {
                claim_failed = true;
                break;
            }
        };
        let task_visible = visible.clone();
        let task_store = store.clone();
        let task_user = user_id.to_string();
        let task_failed = settlement_failed.clone();
        let task_events = events.clone();
        tasks.push(tokio::spawn(async move {
            let settlement = starter::prepare(
                task_visible,
                task_store.clone(),
                task_user.clone(),
                job.clone(),
            )
            .await;
            if settlement != starter::Settlement::Ready {
                let record_store = task_store.clone();
                let record_user = task_user.clone();
                let record_job = job.clone();
                let record_settlement = settlement.clone();
                let recorded = tokio::task::spawn_blocking(move || {
                    starter::record_settlement(
                        &record_store,
                        &record_user,
                        &record_job,
                        &record_settlement,
                    )
                })
                .await;
                if !matches!(recorded, Ok(Ok(()))) {
                    task_failed.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
            emit(
                task_events.as_ref(),
                EventScope::Everyone,
                "exec://loop-run-changed",
                serde_json::json!({ "runId": job.run.id }),
            );
        }));
    }
    for task in tasks {
        let _ = task.await;
    }
    if claim_failed {
        return Err("claim_failed");
    }
    if settlement_failed.load(std::sync::atomic::Ordering::Relaxed) {
        return Err("settlement_failed");
    }
    Ok(())
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
