use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

#[test]
fn failed_query_after_ready_retries_helper_start_with_a_finite_budget() {
    let readiness = HelperReadiness::default();
    let now = Instant::now();
    let boots = AtomicUsize::new(0);
    let boot = || {
        boots.fetch_add(1, Ordering::SeqCst);
        Ok(())
    };
    assert!(readiness.ensure_ready(now, boot).is_ok());
    assert_eq!(
        readiness.authorization_ready(now, || Err(NativeNotificationError::Unavailable)),
        Err(())
    );
    assert!(readiness
        .ensure_ready(now + Duration::from_secs(1), boot)
        .is_ok());
    assert_eq!(boots.load(Ordering::SeqCst), 2);
    assert_eq!(
        readiness.authorization_ready(now + Duration::from_secs(1), || Err(
            NativeNotificationError::Unavailable
        )),
        Err(())
    );
    assert!(readiness
        .ensure_ready(now + Duration::from_secs(3), boot)
        .is_ok());
    assert_eq!(boots.load(Ordering::SeqCst), 3);
    assert_eq!(
        readiness.authorization_ready(now + Duration::from_secs(3), || Err(
            NativeNotificationError::Unavailable
        )),
        Err(())
    );
    assert!(readiness
        .ensure_ready(now + Duration::from_secs(100), boot)
        .is_err());
    assert_eq!(boots.load(Ordering::SeqCst), 3, "retry budget is finite");
}

#[test]
fn busy_query_does_not_spend_the_helper_restart_budget() {
    let readiness = HelperReadiness::default();
    let now = Instant::now();
    assert!(readiness.ensure_ready(now, || Ok(())).is_ok());
    assert_eq!(
        readiness.authorization_ready(now, || Err(NativeNotificationError::Busy)),
        Err(())
    );
    assert!(readiness
        .ensure_ready(now + Duration::from_secs(1), || panic!(
            "the helper is still ready"
        ))
        .is_ok());
}
