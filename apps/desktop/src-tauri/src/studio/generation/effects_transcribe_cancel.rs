use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;

use super::super::job::GenerationJob;
use crate::studio::video::{helper::HelperError, job::cancel::CancelToken};

const CANCEL_POLL_INTERVAL: Duration = Duration::from_millis(50);

pub(super) struct AbortOnDrop(tokio::task::JoinHandle<()>);
impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(super) fn transcribe_timeout() -> ServiceError {
    ServiceError::new("timeout", "Transcription timed out.", false)
}

pub(super) fn spawn_helper_cancel_watcher(
    job: Arc<GenerationJob>,
    remaining: Duration,
    helper_cancel: CancelToken,
) -> AbortOnDrop {
    spawn_cancel_watcher_with(job.cancel.clone(), remaining, helper_cancel, move || {
        job.check_local().is_err()
    })
}

fn spawn_cancel_watcher_with(
    job_cancel: CancelToken,
    remaining: Duration,
    helper_cancel: CancelToken,
    fence_broken: impl Fn() -> bool + Send + 'static,
) -> AbortOnDrop {
    AbortOnDrop(tokio::spawn(async move {
        let sleep = tokio::time::sleep(remaining);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                biased;
                () = job_cancel.cancelled() => {
                    helper_cancel.cancel();
                    return;
                }
                () = &mut sleep => {
                    helper_cancel.cancel();
                    return;
                }
                () = tokio::time::sleep(CANCEL_POLL_INTERVAL) => {
                    if fence_broken() {
                        helper_cancel.cancel();
                        return;
                    }
                }
            }
        }
    }))
}

pub(super) fn map_extract_error(job: &GenerationJob, err: HelperError) -> ServiceError {
    match err {
        HelperError::DeadlineExceeded { .. } => transcribe_timeout(),
        HelperError::Cancelled { .. } => job
            .check_local()
            .err()
            .unwrap_or_else(|| ServiceError::new("cancelled", "Transcription was stopped.", false)),
        _ => ServiceError::new(
            "unsupported_format",
            "This media item does not have a readable audio track.",
            false,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn helper_cancel_watcher_propagates_job_cancel_and_deadline_expiry() {
        let job_cancel = CancelToken::new();
        let helper_cancel = CancelToken::new();
        let _guard = spawn_cancel_watcher_with(
            job_cancel.clone(),
            Duration::from_secs(10),
            helper_cancel.clone(),
            || false,
        );
        assert!(!helper_cancel.is_cancelled());
        job_cancel.cancel();
        tokio::time::timeout(Duration::from_secs(1), helper_cancel.cancelled())
            .await
            .expect("job cancel must trip helper CancelToken");

        let deadline_cancel = CancelToken::new();
        let _guard = spawn_cancel_watcher_with(
            CancelToken::new(),
            Duration::from_millis(15),
            deadline_cancel.clone(),
            || false,
        );
        tokio::time::timeout(Duration::from_secs(1), deadline_cancel.cancelled())
            .await
            .expect("deadline expiry must trip helper CancelToken");
    }
}
