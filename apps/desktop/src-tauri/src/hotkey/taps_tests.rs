use super::*;

/// Presses at `t` and releases `hold` later; returns the release result.
fn tap(d: &mut DoubleTap, t: u64, hold: u64) -> bool {
    d.down(t);
    d.up(t + hold)
}

#[test]
fn two_short_taps_trigger_on_second_release_only() {
    let mut d = DoubleTap::default();
    d.down(1000);
    assert!(!d.up(1100));
    d.down(1300);
    assert!(d.up(1400));
}

#[test]
fn hold_boundary_is_inclusive_at_200() {
    let mut d = DoubleTap::default();
    assert!(!tap(&mut d, 0, 200));
    assert!(tap(&mut d, 300, 200));
}

#[test]
fn first_hold_of_201_cancels() {
    let mut d = DoubleTap::default();
    assert!(!tap(&mut d, 0, 201));
    assert!(!tap(&mut d, 300, 100));
}

#[test]
fn second_hold_of_201_does_not_trigger() {
    let mut d = DoubleTap::default();
    tap(&mut d, 0, 100);
    assert!(!tap(&mut d, 200, 201));
}

#[test]
fn gap_boundary_is_inclusive_at_350() {
    let mut d = DoubleTap::default();
    tap(&mut d, 0, 100);
    assert!(tap(&mut d, 450, 100));
}

#[test]
fn gap_of_351_makes_second_press_a_new_first_tap() {
    let mut d = DoubleTap::default();
    tap(&mut d, 0, 100);
    assert!(!tap(&mut d, 451, 100));
    // That late press counts as a first tap, so one more quick tap completes it.
    assert!(tap(&mut d, 700, 100));
}

#[test]
fn duplicate_down_does_not_restart_the_press() {
    let mut d = DoubleTap::default();
    d.down(0);
    d.down(150);
    // Measured from the first down (210 > 200), so this is a long hold.
    assert!(!d.up(210));
    assert!(!tap(&mut d, 300, 50));
}

#[test]
fn duplicate_down_on_second_press_keeps_original_start() {
    let mut d = DoubleTap::default();
    tap(&mut d, 0, 100);
    d.down(200);
    d.down(390);
    assert!(!d.up(401));
}

#[test]
fn stray_up_never_triggers() {
    let mut d = DoubleTap::default();
    assert!(!d.up(10));
    assert!(!d.up(20));
    tap(&mut d, 100, 50);
    assert!(!d.up(200)); // stray up between taps
    assert!(tap(&mut d, 250, 50)); // the pending first tap survives it
}

#[test]
fn reset_cancels_pending_tap() {
    let mut d = DoubleTap::default();
    tap(&mut d, 1000, 50);
    d.reset();
    assert!(!tap(&mut d, 1200, 50));
}

#[test]
fn reset_while_held_cancels() {
    let mut d = DoubleTap::default();
    tap(&mut d, 1000, 50);
    d.down(1200);
    d.reset();
    assert!(!d.up(1250));
}

#[test]
fn backwards_up_cancels_old_tap() {
    let mut d = DoubleTap::default();
    d.down(1000);
    assert!(!d.up(900));
    assert!(!tap(&mut d, 1100, 50));
}

#[test]
fn backwards_down_cancels_old_tap_and_starts_fresh() {
    let mut d = DoubleTap::default();
    tap(&mut d, 1000, 50);
    d.down(500); // stale: old first tap is dropped, this is a new first press
    assert!(!d.up(550));
    assert!(!d.up(560));
    assert!(tap(&mut d, 700, 50));
}

#[test]
fn equal_timestamps_are_allowed() {
    let mut d = DoubleTap::default();
    d.down(100);
    assert!(!d.up(100));
    d.down(100);
    assert!(d.up(100));
}

#[test]
fn rapid_repeated_double_taps_each_trigger_once() {
    let mut d = DoubleTap::default();
    assert!(!tap(&mut d, 0, 80));
    assert!(tap(&mut d, 200, 80));
    assert!(!tap(&mut d, 400, 80));
    assert!(tap(&mut d, 600, 80));
}

#[test]
fn three_quick_taps_trigger_once_not_twice() {
    let mut d = DoubleTap::default();
    tap(&mut d, 0, 50);
    assert!(tap(&mut d, 150, 50));
    assert!(!tap(&mut d, 300, 50));
}

#[test]
fn long_hold_then_taps_needs_two_fresh_taps() {
    let mut d = DoubleTap::default();
    assert!(!tap(&mut d, 0, 1000));
    assert!(!tap(&mut d, 1100, 50));
    assert!(tap(&mut d, 1250, 50));
}
