use super::authority_read_with;
use exec_domain::reliability::ServiceError;
use std::cell::Cell;
use std::time::{Duration, Instant};

const BUDGET: Duration = Duration::from_secs(8);
fn disconnected() -> ServiceError {
    ServiceError::new("engine_unavailable", "Try again.", true)
}

#[test]
fn a_disconnected_read_uses_the_reconnected_client_once() {
    let connected = Cell::new(false);
    let calls = Cell::new(0);
    let recovered = Cell::new(0);
    let result = authority_read_with(
        BUDGET,
        |_| {
            calls.set(calls.get() + 1);
            if connected.get() {
                Ok("current worktree")
            } else {
                Err(disconnected())
            }
        },
        |_| {
            recovered.set(recovered.get() + 1);
            connected.set(true);
            Ok(())
        },
    );
    assert_eq!(result.unwrap(), "current worktree");
    assert_eq!(calls.get(), 2);
    assert_eq!(recovered.get(), 1);
}

#[test]
fn a_live_read_does_not_reconnect() {
    assert_eq!(
        authority_read_with(BUDGET, |_| Ok(42), |_| panic!("unexpected reconnect")).unwrap(),
        42
    );
}

#[test]
fn permission_errors_are_never_replayed() {
    let error = authority_read_with::<()>(
        BUDGET,
        |_| Err(ServiceError::new("forbidden", "Unavailable.", false)),
        |_| panic!("permission failure must not reconnect"),
    )
    .unwrap_err();
    assert_eq!(error.code, "forbidden");
}

#[test]
fn a_second_connection_failure_is_terminal() {
    let calls = Cell::new(0);
    let error = authority_read_with::<()>(
        BUDGET,
        |_| {
            calls.set(calls.get() + 1);
            Err(disconnected())
        },
        |_| Ok(()),
    )
    .unwrap_err();
    assert_eq!(error.code, "engine_unavailable");
    assert_eq!(calls.get(), 2);
}

#[test]
fn reconnect_failure_is_not_replayed() {
    let calls = Cell::new(0);
    let error = authority_read_with::<()>(
        BUDGET,
        |_| {
            calls.set(calls.get() + 1);
            Err(disconnected())
        },
        |_| {
            Err(ServiceError::new(
                "incompatible_engine_version",
                "Restart Exec.",
                false,
            ))
        },
    )
    .unwrap_err();
    assert_eq!(error.code, "incompatible_engine_version");
    assert_eq!(calls.get(), 1);
}

#[test]
fn writes_and_reconnection_share_one_budget() {
    let calls = Cell::new(0);
    let budgets = std::cell::RefCell::new(Vec::new());
    authority_read_with(
        BUDGET,
        |budget| {
            calls.set(calls.get() + 1);
            budgets.borrow_mut().push(budget);
            if calls.get() == 1 {
                Err(disconnected())
            } else {
                Ok(())
            }
        },
        |deadline| {
            assert!(deadline <= Instant::now() + BUDGET - Duration::from_secs(3));
            Ok(())
        },
    )
    .unwrap();
    let budgets = budgets.borrow();
    assert!(budgets[0] <= Duration::from_secs(5));
    assert!(budgets[1] <= budgets[0]);
}

#[test]
fn exhausted_budget_never_dispatches() {
    let result = authority_read_with::<()>(
        Duration::from_secs(3),
        |_| panic!("no budget left for a bounded write and response"),
        |_| panic!("no reconnect budget"),
    );
    assert_eq!(result.unwrap_err().code, "engine_unavailable");
}

#[test]
fn a_sub_millisecond_response_budget_never_becomes_the_default_45_seconds() {
    let result = authority_read_with::<()>(
        Duration::from_secs(3) + Duration::from_micros(100),
        |_| panic!("less than one whole response millisecond"),
        |_| panic!("no reconnect budget"),
    );
    assert_eq!(result.unwrap_err().code, "engine_unavailable");
}

#[test]
fn an_old_failure_preserves_the_reconnected_client() {
    use std::sync::{Arc, Mutex};
    let old = Arc::new(1);
    let replacement = Arc::new(2);
    let slot = Mutex::new(Some(replacement.clone()));
    assert!(super::take_failed_client(&slot, &old).is_none());
    assert!(Arc::ptr_eq(
        slot.lock().unwrap().as_ref().unwrap(),
        &replacement
    ));
    assert!(Arc::ptr_eq(
        &super::take_failed_client(&slot, &replacement).unwrap(),
        &replacement
    ));
    assert!(slot.lock().unwrap().is_none());
}
