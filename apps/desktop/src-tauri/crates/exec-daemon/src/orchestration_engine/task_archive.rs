//! Task cleanup shares the tick lock so no copied launch can outlive archival.
use std::sync::Arc;

use exec_domain::harness_host::runtime::{
    close_conversation_for_archive, close_thread_sessions_for_archive, HarnessHostRuntime,
};
use exec_domain::reliability::ServiceError;
use tokio::runtime::Handle;
use tokio::sync::OwnedRwLockWriteGuard;

use super::{OrchestrationEngine, TICK_LOCK};

impl OrchestrationEngine {
    /// Called on a blocking worker. Acquire the engine lock before the thread
    /// lease: a live tick may need that thread's execution admission to finish.
    pub(crate) fn close_task_for_archive(
        &self,
        harness: Arc<HarnessHostRuntime>,
        runtime: &Handle,
        user: &str,
        thread: &str,
        conversation: &str,
    ) -> Result<OwnedRwLockWriteGuard<()>, ServiceError> {
        let personal = self
            .store
            .prepare_personal_task_archive(user, conversation, now())
            .map_err(|_| pending())?;
        let _tick = personal.then(|| TICK_LOCK.lock().unwrap_or_else(|error| error.into_inner()));
        if personal {
            // The accepted Run-wide gate prevents new worker delivery. Finish
            // stops before WRITE: a close may await attachment while its owner
            // finishes acquiring thread READ.
            // A branch stop accepted earlier may own some targets. One sweep
            // finishes it; one further pass records and stops the remainder.
            for _ in 0..2 {
                self.store
                    .prepare_personal_task_archive(user, conversation, now())
                    .map_err(|_| pending())?;
                self.close_pass(now()).map_err(|_| pending())?;
                if self
                    .store
                    .personal_task_archive_ready(user, conversation)
                    .map_err(|_| pending())?
                {
                    break;
                }
            }
        }
        let lease = runtime.block_on(harness.admit_thread_archive(user, thread));
        if personal {
            // Recheck under WRITE, which fences root resume and user turns
            // through the final close enumeration and marker commit.
            if !self
                .store
                .personal_task_archive_ready(user, conversation)
                .map_err(|_| pending())?
            {
                return Err(pending());
            }
            // An ended attempt can still own a live managed attachment after a
            // startup/stop race. Enumerate raw owned rows, including hidden children.
            runtime.block_on(close_thread_sessions_for_archive(
                harness,
                user.into(),
                thread.into(),
            ))?;
        } else {
            runtime.block_on(close_conversation_for_archive(
                harness,
                user.into(),
                conversation.into(),
            ))?;
        }
        Ok(lease)
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn pending() -> ServiceError {
    ServiceError::new(
        "task_archive_pending",
        "This task is still stopping. Try again.",
        true,
    )
}

#[cfg(test)]
#[path = "task_archive_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "task_archive_ended_tests.rs"]
mod ended_tests;
