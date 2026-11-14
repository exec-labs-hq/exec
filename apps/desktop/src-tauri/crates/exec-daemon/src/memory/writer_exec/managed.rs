//! A managed coding agent answering through a private harness-host session.

use std::path::Path;

use exec_domain::harness_host::runtime::operations::discovery::harness_inventory;
use exec_domain::harness_host::runtime::{
    close_scoped_session, interrupt_scoped_session, open_scoped_session,
    read_scoped_session_output, send_scoped_session_text_with_effort, ScopedSessionKind,
    ScopedSessionSignal, HARNESS_TIMEOUT_CODE,
};
use exec_domain::reliability::ServiceError;
use exec_memory_protocol::{WriterCandidate, WriterError, WriterRequest, WriterUnavailable};
use tokio::sync::mpsc::UnboundedReceiver;
use uuid::Uuid;

use super::{Attempt, WriterExecutor, WRITER_DEADLINE};
use crate::memory::writer_failure;

impl WriterExecutor {
    pub(super) async fn managed_answer(
        &self,
        user_id: &str,
        run_directory: &Path,
        request: &WriterRequest,
        candidate: &WriterCandidate,
        prompt: &str,
        attempt: Attempt,
    ) -> Result<String, WriterError> {
        self.require_ready(user_id, &candidate.harness_id)
            .await
            .map_err(WriterError::Unavailable)?;
        let owner_id = format!("{}:{}", attempt.owner_prefix(), request.job_id);
        let mut watcher = None;
        let session = open_scoped_session(
            self.runtime.clone(),
            user_id.to_owned(),
            owner_id.clone(),
            format!("{}:{}", attempt.owner_prefix(), Uuid::new_v4()),
            run_directory.to_string_lossy().into_owned(),
            candidate.harness_id.clone(),
            candidate.model_id.clone(),
            ScopedSessionKind::MemoryLesson,
            Some(&mut watcher),
        )
        .await
        .map_err(|error| WriterError::Unavailable(session_failure(&error)))?;
        let session_id = session.binding.session_id;
        if !self.is_current_account(user_id) {
            let _ = close_scoped_session(self.runtime.clone(), user_id, &session_id).await;
            return Err(WriterError::Unavailable(WriterUnavailable::AccountChanged));
        }
        let sent = send_scoped_session_text_with_effort(
            self.runtime.clone(),
            user_id.to_owned(),
            &owner_id,
            &session_id,
            prompt.to_owned(),
            candidate.model_effort.clone(),
        )
        .await;
        let outcome = match sent {
            Ok(_) => wait_for_writer_turn(watcher).await,
            Err(error) => Err(session_failure(&error)),
        };
        let account_active = self.is_current_account(user_id);
        if outcome.is_err() || !account_active {
            interrupt_scoped_session(self.runtime.clone(), user_id, &session_id).await;
        }
        let output = match outcome {
            Ok(()) if account_active => {
                read_scoped_session_output(self.runtime.clone(), user_id, &owner_id, &session_id)
                    .await
                    .map_err(writer_output_failure)
            }
            Ok(()) => Err(WriterError::Unavailable(WriterUnavailable::AccountChanged)),
            Err(reason) => Err(WriterError::Unavailable(reason)),
        };
        // A session that cannot be closed may still hold the run directory, so
        // the answer is discarded rather than trusted.
        if close_scoped_session(self.runtime.clone(), user_id, &session_id)
            .await
            .is_err()
        {
            return Err(WriterError::Unavailable(WriterUnavailable::Failed));
        }
        output
    }

    /// Refuses a route to an agent that is switched off, missing or signed out
    /// before a session is opened, so the Memory page can say which. A host
    /// that cannot answer is not treated as a reason: opening the session
    /// reports its own failure.
    async fn require_ready(
        &self,
        user_id: &str,
        harness_id: &str,
    ) -> Result<(), WriterUnavailable> {
        let Ok(inventory) = harness_inventory(
            self.runtime.clone(),
            user_id.to_owned(),
            Some(harness_id.to_owned()),
        )
        .await
        else {
            return Ok(());
        };
        let Some(item) = inventory
            .items
            .iter()
            .find(|item| item.harness_id.0 == harness_id)
        else {
            return Err(WriterUnavailable::Unsupported);
        };
        writer_failure::from_inventory(self.runtime.clone(), user_id, item)
            .await
            .map_or(Ok(()), Err)
    }
}

/// A timeout is the only host failure with its own label; the rest are the
/// agent failing for a reason it did not give Exec.
fn session_failure(error: &ServiceError) -> WriterUnavailable {
    if error.code == HARNESS_TIMEOUT_CODE {
        WriterUnavailable::TimedOut
    } else {
        WriterUnavailable::Failed
    }
}

/// A retryable read failure may succeed elsewhere; a missing answer is the
/// agent's output being wrong, which the one repair attempt can address.
fn writer_output_failure(error: ServiceError) -> WriterError {
    if error.retryable {
        WriterError::Unavailable(session_failure(&error))
    } else {
        WriterError::BadOutput("writer answer was unavailable".into())
    }
}

async fn wait_for_writer_turn(
    mut watcher: Option<UnboundedReceiver<ScopedSessionSignal>>,
) -> Result<(), WriterUnavailable> {
    let Some(watcher) = watcher.as_mut() else {
        return Err(WriterUnavailable::Failed);
    };
    match tokio::time::timeout(WRITER_DEADLINE, watcher.recv()).await {
        Ok(Some(ScopedSessionSignal::TurnCompleted)) => Ok(()),
        Ok(_) => Err(WriterUnavailable::Failed),
        Err(_) => Err(WriterUnavailable::TimedOut),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retryable_output_failure_keeps_fallback_available() {
        let error = ServiceError::new(HARNESS_TIMEOUT_CODE, "timed out", true);
        assert_eq!(
            writer_output_failure(error),
            WriterError::Unavailable(WriterUnavailable::TimedOut)
        );
        let error = ServiceError::new("harness_request_failed", "gone", true);
        assert_eq!(
            writer_output_failure(error),
            WriterError::Unavailable(WriterUnavailable::Failed)
        );
    }

    #[test]
    fn missing_answer_uses_the_one_repair_attempt() {
        let error = ServiceError::new("harness_request_failed", "missing answer", false);
        assert!(matches!(
            writer_output_failure(error),
            WriterError::BadOutput(_)
        ));
    }
}
