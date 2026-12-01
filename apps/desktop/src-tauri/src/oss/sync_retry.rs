//! Bounded retry ladder for pushing provider keys to the local API.
//!
//! The ladder runs only while a push is in flight: no timer exists when nothing is syncing. A push stops
//! early when a newer save supersedes it, because that save pushes the latest keys itself.

use std::future::Future;
use std::time::Duration;

/// Attempt delays: immediately, then 250 ms, 750 ms and 2 s later. Four attempts, about three seconds
/// in total, which covers an API that is still booting without ever polling.
pub const LADDER: [Duration; 4] = [
    Duration::ZERO,
    Duration::from_millis(250),
    Duration::from_millis(750),
    Duration::from_millis(2000),
];

/// Why a push to the local API failed. Codes are stable log values and never carry secrets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncError {
    InvalidUrl,
    ClientUnavailable,
    TokenUnavailable,
    Unreachable,
    /// The API answered with this non-success status.
    Rejected(u16),
}

impl SyncError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::InvalidUrl => "invalid_api_base_url",
            Self::ClientUnavailable => "http_client_unavailable",
            Self::TokenUnavailable => "oss_token_unavailable",
            Self::Unreachable => "go_api_unreachable",
            Self::Rejected(_) => "go_api_rejected",
        }
    }

    /// A refused connection, a server error, a throttle or a stale token (the API reloads a freshly
    /// minted token at most once a second) can clear up; a malformed request cannot.
    pub const fn retryable(self) -> bool {
        match self {
            Self::Unreachable => true,
            Self::Rejected(status) => matches!(status, 401 | 408 | 429) || status >= 500,
            Self::InvalidUrl | Self::ClientUnavailable | Self::TokenUnavailable => false,
        }
    }
}

/// How a retried push ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Synced,
    /// A newer save took over before this push succeeded; it will push the latest keys.
    Superseded,
    Failed(SyncError),
}

/// Runs `attempt` along `delays`, stopping on success, on a non-retryable error, or once `superseded()`.
pub async fn push_with_retry<F, Fut>(
    delays: &[Duration],
    superseded: impl Fn() -> bool,
    mut attempt: F,
) -> Outcome
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<(), SyncError>>,
{
    let mut last = SyncError::Unreachable;
    for delay in delays {
        if !delay.is_zero() {
            tokio::time::sleep(*delay).await;
        }
        if superseded() {
            return Outcome::Superseded;
        }
        match attempt().await {
            Ok(()) => return Outcome::Synced,
            Err(error) if !error.retryable() => return Outcome::Failed(error),
            Err(error) => last = error,
        }
    }
    Outcome::Failed(last)
}
