use crate::store::loops::{ClaimedJob, RunStatus};
use crate::store::Store;

use super::locks::now_ms;

/// How a Run's preparation ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Settlement {
    /// The workspace and report exist and the Run is ready to look at.
    Ready,
    /// Something transient failed. The Run goes back to the queue with backoff.
    Requeue(&'static str),
    /// A person has to do something before this can work.
    Blocked(&'static str),
}

pub fn trigger_label(job: &ClaimedJob) -> &'static str {
    use crate::store::loops::TriggerKind;
    match job.run.trigger_kind {
        TriggerKind::GoalInitial => "Goal",
        TriggerKind::Schedule => "Schedule",
        TriggerKind::RunNow => "Run now",
    }
}

/// Apply a settlement that is not `Ready`. `Ready` settles inside `prepare`,
/// where the report record it produced is still in hand.
/// Record how a preparation ended, and report whether the record landed.
///
/// The return value is the point. Every branch here is a database write that
/// can fail, and swallowing that failure left a Run claimed by a worker that
/// has finished, with the pass that owns it reporting success - the one shape
/// of failure the diagnostics existed to catch.
///
/// A write that succeeds and changes nothing is not a failure: it means the
/// claim moved on while this worker was finishing, and the Run now belongs to
/// whoever holds it. Only a write that could not happen is reported here.
pub fn record_settlement(
    store: &Store,
    user_id: &str,
    job: &ClaimedJob,
    settlement: &Settlement,
) -> Result<(), &'static str> {
    let now = now_ms();
    let outcome = match settlement {
        Settlement::Ready => return Ok(()),
        Settlement::Requeue(reason) if job.attempt >= crate::store::loops::MAX_JOB_ATTEMPTS => {
            // Out of attempts. A Run that quietly retried forever would look
            // permanently busy while holding a place nothing is using.
            return store
                .fail_loop_run(
                    user_id,
                    &job.run.id,
                    &job.worker_id,
                    job.fence,
                    RunStatus::Failed,
                    reason,
                    now,
                )
                .map(|_| ())
                .map_err(|_| "settlement_write_failed");
        }
        Settlement::Requeue(reason) => {
            return store
                .requeue_loop_run(
                    user_id,
                    &job.run.id,
                    &job.worker_id,
                    job.fence,
                    reason,
                    job.attempt,
                    now,
                )
                .map(|_| ())
                .map_err(|_| "settlement_write_failed");
        }
        Settlement::Blocked(reason) => (RunStatus::Blocked, *reason),
    };
    store
        .fail_loop_run(
            user_id,
            &job.run.id,
            &job.worker_id,
            job.fence,
            outcome.0,
            outcome.1,
            now,
        )
        .map(|_| ())
        .map_err(|_| "settlement_write_failed")
}
