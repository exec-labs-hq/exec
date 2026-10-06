//! The start lane's work result, shared with its monitored regression path.
use super::{HealthFailure, SessionService, PASS_INTERVAL};
use std::time::Duration;

pub(super) fn step(sessions: &SessionService) -> Result<Duration, HealthFailure> {
    Ok(
        if sessions
            .run_one_start_checked()
            .map_err(|_| HealthFailure::Read)?
        {
            Duration::ZERO
        } else {
            PASS_INTERVAL
        },
    )
}
