//! Bounded backoff for repeated pre-start provider outages.
use std::sync::Mutex;

/// Consecutive pre-start failures within [`OUTAGE_WINDOW_MS`] that trip the breaker.
pub const OUTAGE_THRESHOLD: u32 = 2;
/// Rolling window for counting consecutive pre-start failures (30 seconds).
pub const OUTAGE_WINDOW_MS: i64 = 30_000;
/// Cooldown duration while the outage circuit breaker remains open (60 seconds).
pub const OUTAGE_COOLDOWN_MS: i64 = 60_000;

#[derive(Debug, Default)]
struct BreakerState {
    consecutive_failures: u32,
    first_failure_at_ms: Option<i64>,
    open_until_ms: Option<i64>,
}

/// Circuit breaker preventing a broad provider outage from mass-failing queued workers.
#[derive(Debug, Default)]
pub struct OutageBreaker {
    state: Mutex<BreakerState>,
}

impl OutageBreaker {
    pub fn is_open(&self, now_ms: i64) -> bool {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(until) = guard.open_until_ms {
            if now_ms < until {
                return true;
            }
            guard.open_until_ms = None;
            guard.consecutive_failures = 0;
            guard.first_failure_at_ms = None;
        }
        false
    }

    pub fn record_success(&self) {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        guard.consecutive_failures = 0;
        guard.first_failure_at_ms = None;
        guard.open_until_ms = None;
    }

    pub fn record_failure(&self, now_ms: i64) -> bool {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(first) = guard.first_failure_at_ms {
            if now_ms.saturating_sub(first) > OUTAGE_WINDOW_MS {
                guard.consecutive_failures = 0;
                guard.first_failure_at_ms = Some(now_ms);
            }
        } else {
            guard.first_failure_at_ms = Some(now_ms);
        }
        guard.consecutive_failures = guard.consecutive_failures.saturating_add(1);
        if guard.consecutive_failures >= OUTAGE_THRESHOLD {
            guard.open_until_ms = Some(now_ms.saturating_add(OUTAGE_COOLDOWN_MS));
            return true;
        }
        false
    }
}
