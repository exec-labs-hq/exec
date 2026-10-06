//! Scheduler and notice failures keep independent three-pass counters.
use crate::lifecycle::{HealthFailure, HealthLane, HealthReporter};
use exec_domain::loops::schedule::runner::SchedulePassObserver;
use exec_domain::loops::schedule::PassOutcome;
use std::sync::Arc;

pub(crate) struct SchedulerHealth(pub(crate) Arc<HealthReporter>);
impl SchedulePassObserver for SchedulerHealth {
    fn record(&self, name: &'static str, outcome: PassOutcome, at_ms: i64) {
        let lane = match name {
            "scheduler" => HealthLane::Scheduler,
            "notifications" => HealthLane::Notifications,
            _ => return,
        };
        let outcome = outcome.map_err(|reason| {
            if reason == "pass_panicked" {
                HealthFailure::Panic
            } else if reason == "notification_reconcile_failed" {
                HealthFailure::Write
            } else {
                HealthFailure::Read
            }
        });
        self.0.record(lane, outcome, at_ms);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
    struct SignedOut;
    impl AuthSessionPort for SignedOut {
        fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
            Ok(None)
        }
    }
    #[test]
    fn a_good_main_pass_cannot_hide_three_failed_scheduler_passes() {
        let reporter = HealthReporter::new(
            Arc::new(exec_domain::store::Store::open_in_memory().unwrap()),
            Arc::new(exec_domain::event_sink::NullEventSink),
            Arc::new(SignedOut),
        );
        let observer = SchedulerHealth(reporter.clone());
        for now in 1..4 {
            observer.record("scheduler", Err("schedule_read_failed"), now);
        }
        assert!(!reporter.record(HealthLane::Pass, Ok(()), 4).healthy);
        observer.record("scheduler", Ok(()), 5);
        assert!(reporter.record(HealthLane::Pass, Ok(()), 6).healthy);
    }
}
