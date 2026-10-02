//! Ordered writer-route execution with a narrowly defined fallback policy.

use std::future::Future;

use exec_memory_protocol::{WriterCandidate, WriterError};

/// Runs writer candidates in configured order. Only an unavailable candidate
/// permits trying the next route; invalid output remains attributable to it.
/// When every candidate is unavailable the first one's reason is reported,
/// because that is the agent the person chose as their primary.
pub(super) async fn run_with_fallback<T, F, Fut>(
    candidates: &[WriterCandidate],
    mut run: F,
) -> Result<T, WriterError>
where
    F: FnMut(WriterCandidate) -> Fut,
    Fut: Future<Output = Result<T, WriterError>>,
{
    let mut first_reason = None;
    for candidate in candidates.iter().cloned() {
        match run(candidate).await {
            Ok(value) => return Ok(value),
            Err(WriterError::Unavailable(reason)) => {
                first_reason.get_or_insert(reason);
            }
            Err(error) => return Err(error),
        }
    }
    Err(WriterError::Unavailable(first_reason.unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use exec_memory_protocol::WriterUnavailable;

    fn candidate(harness_id: &str) -> WriterCandidate {
        WriterCandidate {
            harness_id: harness_id.into(),
            model_id: None,
            model_effort: None,
        }
    }

    #[tokio::test]
    async fn unavailable_primary_uses_the_fallback() {
        let route = [candidate("primary"), candidate("fallback")];
        let mut attempts = Vec::new();

        let result = run_with_fallback(&route, |candidate| {
            attempts.push(candidate.harness_id.clone());
            let result = if candidate.harness_id == "primary" {
                Err(WriterError::Unavailable(WriterUnavailable::NotInstalled))
            } else {
                Ok("fallback lesson")
            };
            async move { result }
        })
        .await;

        assert_eq!(result.unwrap(), "fallback lesson");
        assert_eq!(attempts, ["primary", "fallback"]);
    }

    #[tokio::test]
    async fn bad_output_does_not_try_the_fallback() {
        let route = [candidate("primary"), candidate("fallback")];
        let mut attempts = Vec::new();

        let error = run_with_fallback(&route, |candidate| {
            attempts.push(candidate.harness_id.clone());
            async move { Err::<(), _>(WriterError::BadOutput("invalid lesson".into())) }
        })
        .await
        .unwrap_err();

        assert!(matches!(error, WriterError::BadOutput(message) if message == "invalid lesson"));
        assert_eq!(attempts, ["primary"]);
    }

    #[tokio::test]
    async fn when_every_writer_is_unavailable_the_primary_reason_is_reported() {
        let route = [candidate("primary"), candidate("fallback")];

        let error = run_with_fallback(&route, |candidate| {
            let reason = if candidate.harness_id == "primary" {
                WriterUnavailable::SignedOut
            } else {
                WriterUnavailable::TimedOut
            };
            async move { Err::<(), _>(WriterError::Unavailable(reason)) }
        })
        .await
        .unwrap_err();

        assert_eq!(
            error,
            WriterError::Unavailable(WriterUnavailable::SignedOut)
        );
    }
}
