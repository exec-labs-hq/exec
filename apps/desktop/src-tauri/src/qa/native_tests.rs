use super::*;

#[test]
fn pending_screen_retries_then_places() {
    let mut attempts = 0;
    let result = wait_for_screen(Duration::from_secs(1), || {
        attempts += 1;
        Ok(if attempts == 1 { -4 } else { 0 })
    });
    assert!(result.is_ok());
    assert_eq!(attempts, 2);
}

#[test]
fn placement_failures_are_never_retried() {
    for code in [-1, -2, -3, -5, -6, -7, -8, -9, -10] {
        let mut attempts = 0;
        assert!(wait_for_screen(Duration::from_secs(1), || {
            attempts += 1;
            Ok(code)
        })
        .is_err());
        assert_eq!(attempts, 1);
    }
}

#[test]
fn pending_screen_has_a_fixed_deadline() {
    let mut attempts = 0;
    assert!(wait_for_screen(Duration::ZERO, || {
        attempts += 1;
        Ok(-4)
    })
    .unwrap_err()
    .contains("readiness timed out"));
    assert_eq!(attempts, 1);
}

#[test]
fn native_dispatch_failure_stops_placement() {
    assert_eq!(
        wait_for_screen(Duration::from_secs(1), || Err("dispatch failed".into())),
        Err("dispatch failed".into())
    );
}

#[test]
fn terminal_placement_reasons_remain_actionable() {
    for (code, reason) in [
        (-5, "wrong display"),
        (-6, "outside isolated display bounds"),
        (-7, "Exec is the active application"),
        (-8, "foreground application changed"),
        (-9, "pointer moved"),
        (-10, "pointer position unavailable"),
    ] {
        let error = wait_for_screen(Duration::ZERO, || Ok(code)).unwrap_err();
        assert!(error.contains(reason), "{code}: {error}");
        assert!(error.contains(&format!("({code})")));
    }
}
