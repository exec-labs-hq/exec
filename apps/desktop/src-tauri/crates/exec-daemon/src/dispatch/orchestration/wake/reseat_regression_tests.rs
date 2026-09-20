use super::pump_wakes;
use super::test_support::{services_with_active_run, set_attempt_running, wake_row};

#[test]
fn a_lost_parent_starts_recovery_without_waiting_for_an_anchor() {
    let services = services_with_active_run();
    set_attempt_running(&services);
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='closed' WHERE id='parent-1'",
            [],
        )
        .unwrap();

    pump_wakes(&services);

    let (_, _, spent, skip) = wake_row(&services).expect("recovery attempt");
    assert_eq!(spent, 1, "recovery must consume the bounded wake allowance");
    assert_eq!(skip.as_deref(), Some("reseat_record_unavailable"));
}
