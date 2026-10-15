use super::*;
use std::time::Duration;

fn record(owner: &AuthorityObservation, pass: AuthorityPass, durations: [u64; 3]) {
    let mut clock = owner.pass(pass);
    let started = clock.active.as_ref().unwrap().last;
    let mut elapsed = 0;
    for (index, duration) in durations.into_iter().enumerate() {
        elapsed += duration;
        clock.mark_at(index, started + Duration::from_millis(elapsed));
    }
}

#[test]
fn shared_fixed_passes_preserve_exact_disjoint_arithmetic() {
    let owner = AuthorityObservation::observed();
    owner.admission_finished(11.0);
    record(&owner, AuthorityPass::Initial, [1, 2, 3]);
    record(&owner.clone(), AuthorityPass::BeforeEffect, [4, 5, 6]);
    record(&owner, AuthorityPass::Final, [7, 8, 9]);
    assert_eq!(
        owner.values(),
        Some(serde_json::json!({
            "admissionMs":11.0,
            "passes":[
                {"nativeSessionMs":1.0,"daemonRoundTripMs":2.0,"nativePathMs":3.0},
                {"nativeSessionMs":4.0,"daemonRoundTripMs":5.0,"nativePathMs":6.0},
                {"nativeSessionMs":7.0,"daemonRoundTripMs":8.0,"nativePathMs":9.0}
            ]
        }))
    );
}

#[test]
fn incomplete_and_failed_passes_never_supply_a_record() {
    let owner = AuthorityObservation::observed();
    owner.admission_finished(0.0);
    record(&owner, AuthorityPass::Initial, [1, 1, 1]);
    let mut failed = owner.pass(AuthorityPass::BeforeEffect);
    let started = failed.active.as_ref().unwrap().last;
    failed.mark_at(0, started + Duration::from_millis(1));
    drop(failed);
    record(&owner, AuthorityPass::Final, [1, 1, 1]);
    assert!(owner.values().is_none());
    let no_admission = AuthorityObservation::observed();
    for pass in [
        AuthorityPass::Initial,
        AuthorityPass::BeforeEffect,
        AuthorityPass::Final,
    ] {
        record(&no_admission, pass, [0, 0, 0]);
    }
    assert!(no_admission.values().is_none());
}

#[test]
fn malformed_admission_and_duplicate_completion_never_supply_a_record() {
    for invalid in [f64::NAN, f64::INFINITY, -1.0] {
        let owner = AuthorityObservation::observed();
        owner.admission_finished(invalid);
        for pass in [
            AuthorityPass::Initial,
            AuthorityPass::BeforeEffect,
            AuthorityPass::Final,
        ] {
            record(&owner, pass, [0, 0, 0]);
        }
        assert!(owner.values().is_none());
    }
    let duplicate = AuthorityObservation::observed();
    duplicate.admission_finished(0.0);
    duplicate.admission_finished(0.0);
    assert!(duplicate.active.as_ref().unwrap().lock().unwrap().invalid);
    let duplicate_pass = AuthorityObservation::observed();
    record(&duplicate_pass, AuthorityPass::Initial, [0, 0, 0]);
    record(&duplicate_pass, AuthorityPass::Initial, [0, 0, 0]);
    assert!(
        duplicate_pass
            .active
            .as_ref()
            .unwrap()
            .lock()
            .unwrap()
            .invalid
    );
}

#[test]
fn backward_and_out_of_order_boundaries_invalidate_the_shared_owner() {
    for index in [0, 1] {
        let owner = AuthorityObservation::observed();
        let mut clock = owner.pass(AuthorityPass::Initial);
        let started = clock.active.as_ref().unwrap().last;
        let now = if index == 0 {
            started - Duration::from_millis(1)
        } else {
            started
        };
        clock.mark_at(index, now);
        assert!(clock.active.is_none());
        assert!(owner.active.as_ref().unwrap().lock().unwrap().invalid);
    }
}

#[test]
fn inactive_callers_allocate_no_shared_owner_and_start_no_clock() {
    let owner = AuthorityObservation::inert();
    assert!(owner.active.is_none());
    owner.admission_finished(1.0);
    for pass in [
        AuthorityPass::Initial,
        AuthorityPass::BeforeEffect,
        AuthorityPass::Final,
    ] {
        let mut clock = owner.pass(pass);
        clock.native_session_finished();
        clock.daemon_finished();
        clock.native_path_finished();
        assert!(clock.active.is_none());
    }
    assert!(owner.values().is_none());
}

#[test]
fn poisoned_observation_is_unavailable_without_panicking() {
    let owner = AuthorityObservation::observed();
    let shared = owner.active.as_ref().unwrap().clone();
    let _ = std::panic::catch_unwind(|| {
        let _guard = shared.lock().unwrap();
        panic!("private observer fixture poison");
    });
    owner.admission_finished(0.0);
    record(&owner, AuthorityPass::Initial, [0, 0, 0]);
    assert!(owner.values().is_none());
}
