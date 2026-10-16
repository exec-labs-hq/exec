//! One recovery of a read-only worktree lookup, within its original eight-second budget.
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::super::engine_unavailable;
use exec_domain::reliability::ServiceError;

// DaemonClient's local writer has a separate three-second bound before the response wait.
const WRITE_WAIT: Duration = Duration::from_secs(3);
const RESPONSE_WAIT: Duration = Duration::from_secs(5);

pub(super) fn authority_read_with<T>(
    budget: Duration,
    mut attempt: impl FnMut(Duration) -> Result<T, ServiceError>,
    reconnect: impl FnOnce(Instant) -> Result<(), ServiceError>,
) -> Result<T, ServiceError> {
    let deadline = Instant::now() + budget;
    match attempt(response_budget(deadline)?) {
        Err(error) if error.code == "engine_unavailable" => {
            reconnect(deadline - WRITE_WAIT)?;
            attempt(response_budget(deadline)?)
        }
        result => result,
    }
}

fn response_budget(deadline: Instant) -> Result<Duration, ServiceError> {
    deadline
        .saturating_duration_since(Instant::now())
        .checked_sub(WRITE_WAIT)
        // Zero milliseconds means the client's default 45 seconds, never our remaining budget.
        .filter(|remaining| *remaining >= Duration::from_millis(1))
        .map(|remaining| remaining.min(RESPONSE_WAIT))
        .ok_or_else(engine_unavailable)
}

/// A delayed error from the old connection cannot clear a replacement installed by another caller.
pub(super) fn take_failed_client<T>(
    slot: &Mutex<Option<Arc<T>>>,
    failed: &Arc<T>,
) -> Option<Arc<T>> {
    let mut current = slot.lock().ok()?;
    if current
        .as_ref()
        .is_some_and(|active| Arc::ptr_eq(active, failed))
    {
        current.take()
    } else {
        None
    }
}

#[cfg(test)]
mod tests;
