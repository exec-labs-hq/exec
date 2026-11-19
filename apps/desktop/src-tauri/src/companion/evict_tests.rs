use super::{may_evict, should_arm, Observed, IDLE_EVICT};
use std::time::Duration;

fn idle() -> Observed {
    Observed {
        armed_turn: 7,
        latest_turn: 7,
        has_state: false,
        launcher: false,
        menu_open: false,
        visible: false,
        pointer_down: false,
    }
}

#[test]
fn an_untouched_idle_window_is_evicted() {
    assert!(may_evict(idle()));
}

#[test]
fn the_launcher_is_never_evicted() {
    assert!(!may_evict(Observed {
        launcher: true,
        ..idle()
    }));
}

#[test]
fn a_call_state_blocks_eviction() {
    assert!(!may_evict(Observed {
        has_state: true,
        ..idle()
    }));
}

#[test]
fn any_show_or_hide_since_arming_invalidates_the_proposal() {
    assert!(!may_evict(Observed {
        latest_turn: 8,
        ..idle()
    }));
}

#[test]
fn an_open_menu_a_visible_window_or_a_held_pointer_block_eviction() {
    assert!(!may_evict(Observed {
        menu_open: true,
        ..idle()
    }));
    assert!(!may_evict(Observed {
        visible: true,
        ..idle()
    }));
    assert!(!may_evict(Observed {
        pointer_down: true,
        ..idle()
    }));
}

#[test]
fn a_timer_is_armed_only_for_an_enabled_idle_window_that_exists() {
    assert!(should_arm(true, false, false, true));
    assert!(
        !should_arm(false, false, false, true),
        "the disabled mode keeps the previous lifecycle"
    );
    assert!(!should_arm(true, true, false, true));
    assert!(!should_arm(true, false, true, true));
    assert!(!should_arm(true, false, false, false));
}

#[test]
fn the_idle_period_is_ninety_seconds() {
    assert_eq!(IDLE_EVICT, Duration::from_secs(90));
}
