use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;

#[derive(Clone, Copy)]
pub(crate) struct Deadline(pub(crate) Instant);

impl Deadline {
    pub(crate) fn command() -> Self {
        Self(Instant::now() + Duration::from_secs(42))
    }

    pub(crate) fn remaining(self, maximum: Duration) -> Result<Duration, ServiceError> {
        let remaining = self
            .0
            .saturating_duration_since(Instant::now())
            .min(maximum);
        if remaining.is_zero() {
            Err(super::host::errors::timeout())
        } else {
            Ok(remaining)
        }
    }
}
