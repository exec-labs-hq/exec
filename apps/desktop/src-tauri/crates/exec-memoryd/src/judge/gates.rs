//! In-memory circuit breaker for synchronous classifier work.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use exec_memory_protocol::JudgeError;

const FAILURE_LIMIT: u8 = 3;
const BREAK_DURATION: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
pub struct Gates {
    classifier: Mutex<ClassifierGate>,
}

#[derive(Default)]
struct ClassifierGate {
    consecutive_failures: u8,
    reopen_at: Option<Instant>,
}

impl Gates {
    pub fn classifier_open(&self) -> bool {
        let mut gate = self
            .classifier
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if gate.reopen_at.is_some_and(|at| at <= Instant::now()) {
            gate.reopen_at = None;
            gate.consecutive_failures = 0;
        }
        gate.reopen_at.is_none()
    }

    pub fn record_success(&self) {
        let mut gate = self
            .classifier
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        gate.consecutive_failures = 0;
        gate.reopen_at = None;
    }

    pub fn record_failure(&self, error: &JudgeError) {
        if !matches!(
            error,
            JudgeError::Unavailable | JudgeError::Timeout | JudgeError::RateLimited
        ) {
            return;
        }
        let mut gate = self
            .classifier
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        gate.consecutive_failures = gate.consecutive_failures.saturating_add(1);
        if gate.consecutive_failures >= FAILURE_LIMIT {
            gate.reopen_at = Some(Instant::now() + BREAK_DURATION);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_infrastructure_failures_open_the_classifier_breaker() {
        let gates = Gates::default();
        for _ in 0..FAILURE_LIMIT {
            gates.record_failure(&JudgeError::Unavailable);
        }
        assert!(!gates.classifier_open());

        let gates = Gates::default();
        for _ in 0..FAILURE_LIMIT {
            gates.record_failure(&JudgeError::SignedOut);
        }
        assert!(gates.classifier_open());
    }
}
