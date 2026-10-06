//! Confirmed readiness is cached; startup failure gets a finite retry budget.
use crate::native_notifications::{NativeNotificationError, NotificationReadiness};
use std::sync::Mutex;
use std::time::{Duration, Instant};
const MAX_ATTEMPTS: u8 = 3;
const PERMISSION_PROBE_SPACING: Duration = Duration::from_secs(1);
enum PermissionProbe {
    Idle,
    Checking,
    Deferred {
        after: Instant,
        result: Result<bool, ()>,
    },
}
enum State {
    Idle {
        attempts: u8,
        retry_after: Option<Instant>,
    },
    Starting,
    Ready {
        attempts: u8,
    },
    Exhausted,
}
pub(crate) struct HelperReadiness {
    state: Mutex<State>,
    permission: Mutex<PermissionProbe>,
}
impl Default for HelperReadiness {
    fn default() -> Self {
        Self {
            permission: Mutex::new(PermissionProbe::Idle),
            state: Mutex::new(State::Idle {
                attempts: 0,
                retry_after: None,
            }),
        }
    }
}
impl HelperReadiness {
    /// Pending/denied never spend the helper restart budget. A failed helper
    /// connection does; Busy does not. Ready is rechecked on every claim pass.
    pub(crate) fn authorization_ready(
        &self,
        now: Instant,
        query: impl FnOnce() -> Result<NotificationReadiness, NativeNotificationError>,
    ) -> Result<bool, ()> {
        {
            let mut probe = self.permission.lock().map_err(|_| ())?;
            match *probe {
                PermissionProbe::Checking => return Ok(false),
                PermissionProbe::Deferred { after, result } if now < after => return result,
                _ => *probe = PermissionProbe::Checking,
            }
        }
        let observed = query();
        let helper_unavailable = observed == Err(NativeNotificationError::Unavailable);
        let result = observed
            .map(|status| status == NotificationReadiness::Ready)
            .map_err(|_| ());
        let mut probe = self.permission.lock().map_err(|_| ())?;
        *probe = if result == Ok(true) {
            PermissionProbe::Idle
        } else {
            PermissionProbe::Deferred {
                after: now + PERMISSION_PROBE_SPACING,
                result,
            }
        };
        drop(probe);
        if helper_unavailable {
            self.helper_lost(now)?;
        }
        result
    }

    fn helper_lost(&self, now: Instant) -> Result<(), ()> {
        let mut state = self.state.lock().map_err(|_| ())?;
        if let State::Ready { attempts } = *state {
            *state = if attempts >= MAX_ATTEMPTS {
                State::Exhausted
            } else {
                State::Idle {
                    attempts,
                    retry_after: Some(now + Duration::from_secs(u64::from(attempts))),
                }
            };
        }
        Ok(())
    }

    /// Probe before taking any durable banner claim. This never retries delivery.
    /// One caller boots; others return unavailable immediately. A failed daemon
    /// lifetime gets at most three boot probes, with 1s then 2s minimum spacing.
    pub(crate) fn ensure_ready(
        &self,
        now: Instant,
        boot: impl FnOnce() -> Result<(), ()>,
    ) -> Result<(), ()> {
        let attempt = {
            let mut state = self.state.lock().map_err(|_| ())?;
            match *state {
                State::Ready { .. } => return Ok(()),
                State::Starting | State::Exhausted => return Err(()),
                State::Idle {
                    retry_after: Some(after),
                    ..
                } if now < after => return Err(()),
                State::Idle { attempts, .. } => {
                    let next = attempts + 1;
                    *state = State::Starting;
                    next
                }
            }
        };
        let result = boot();
        let mut state = self.state.lock().map_err(|_| ())?;
        *state = if result.is_ok() {
            State::Ready { attempts: attempt }
        } else if attempt >= MAX_ATTEMPTS {
            State::Exhausted
        } else {
            State::Idle {
                attempts: attempt,
                retry_after: Some(now + Duration::from_secs(u64::from(attempt))),
            }
        };
        result
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    #[test]
    fn a_transient_readiness_error_recovers_before_any_banner_claim() {
        let readiness = HelperReadiness::default();
        let boot_calls = AtomicUsize::new(0);
        let claims = AtomicUsize::new(0);
        let now = Instant::now();
        let first = readiness.ensure_ready(now, || {
            boot_calls.fetch_add(1, Ordering::SeqCst);
            Err(())
        });
        if first.is_ok() {
            claims.fetch_add(1, Ordering::SeqCst);
        }
        assert!(first.is_err());
        assert_eq!(claims.load(Ordering::SeqCst), 0);
        let second = readiness.ensure_ready(now + Duration::from_secs(1), || {
            boot_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        });
        if second.is_ok() {
            claims.fetch_add(1, Ordering::SeqCst);
        }
        assert!(
            second.is_ok(),
            "a transient boot failure must not poison readiness"
        );
        assert_eq!(boot_calls.load(Ordering::SeqCst), 2);
        assert_eq!(claims.load(Ordering::SeqCst), 1);
        assert!(readiness
            .ensure_ready(now + Duration::from_secs(2), || panic!(
                "confirmed readiness is cached"
            ))
            .is_ok());
    }
}
#[cfg(test)]
mod bounds_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    #[test]
    fn failures_are_spaced_and_stop_after_three_actual_boot_attempts() {
        let readiness = HelperReadiness::default();
        let calls = AtomicUsize::new(0);
        let now = Instant::now();
        for second in [0, 0, 1, 1, 2, 3, 3, 10, 10000] {
            assert!(readiness
                .ensure_ready(now + Duration::from_secs(second), || {
                    calls.fetch_add(1, Ordering::SeqCst);
                    Err(())
                })
                .is_err());
        }
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }
    #[test]
    fn an_inflight_boot_does_not_start_another_or_block_the_second_caller() {
        let readiness = HelperReadiness::default();
        let now = Instant::now();
        assert!(readiness
            .ensure_ready(now, || {
                assert!(readiness
                    .ensure_ready(now, || panic!("only one boot at a time"))
                    .is_err());
                Ok(())
            })
            .is_ok());
    }
}

#[cfg(test)]
mod permission_tests {
    use super::*;
    #[test]
    fn deferred_statuses_are_spaced_but_ready_is_always_rechecked() {
        let readiness = HelperReadiness::default();
        let now = Instant::now();
        assert_eq!(
            readiness.authorization_ready(now, || Ok(NotificationReadiness::Pending)),
            Ok(false)
        );
        assert_eq!(
            readiness.authorization_ready(now, || panic!("pending probes are spaced")),
            Ok(false)
        );
        assert_eq!(
            readiness.authorization_ready(now + Duration::from_secs(1), || Ok(
                NotificationReadiness::Denied
            )),
            Ok(false)
        );
        assert_eq!(
            readiness.authorization_ready(now + Duration::from_secs(1), || panic!(
                "denied probes are spaced"
            )),
            Ok(false)
        );
        assert_eq!(
            readiness.authorization_ready(now + Duration::from_secs(2), || Ok(
                NotificationReadiness::Ready
            )),
            Ok(true)
        );
        assert_eq!(
            readiness.authorization_ready(now + Duration::from_secs(2), || Ok(
                NotificationReadiness::Denied
            )),
            Ok(false)
        );
    }
    #[test]
    fn permission_uncertainty_reports_failure_without_spending_startup_attempts() {
        let readiness = HelperReadiness::default();
        let now = Instant::now();
        assert_eq!(
            readiness.authorization_ready(now, || Err(NativeNotificationError::Unavailable)),
            Err(())
        );
        assert_eq!(
            readiness.authorization_ready(now, || panic!("errors are spaced")),
            Err(())
        );
        for second in [1, 2, 3, 4, 5] {
            assert_eq!(
                readiness.authorization_ready(now + Duration::from_secs(second), || Ok(
                    NotificationReadiness::Pending
                )),
                Ok(false)
            );
        }
        assert!(readiness.ensure_ready(now, || Ok(())).is_ok());
    }
}

#[cfg(test)]
#[path = "notification_readiness_helper_exit_tests.rs"]
mod helper_exit_tests;
