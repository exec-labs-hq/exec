use super::{may_evict, should_arm, Observed, Timer, IDLE_EVICT};
use std::time::{Duration, Instant};

fn idle() -> Observed {
    Observed {
        armed_turn: 7,
        latest_turn: 7,
        has_state: false,
        launcher: false,
        dictation_corner: false,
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
    assert!(should_arm(true, false, false, false, true));
    assert!(
        !should_arm(false, false, false, false, true),
        "the disabled mode keeps the previous lifecycle"
    );
    assert!(!should_arm(true, true, false, false, true));
    assert!(!should_arm(true, false, true, false, true));
    assert!(!should_arm(true, false, false, false, false));
}

#[test]
fn the_idle_period_is_ninety_seconds() {
    assert_eq!(IDLE_EVICT, Duration::from_secs(90));
}

#[test]
fn corner_dictation_blocks_arming_and_90s_eviction_even_when_launcher_is_disabled() {
    assert!(
        !should_arm(true, false, false, true, true),
        "must not arm 90s eviction while corner dictation owns the window"
    );
    let t0 = Instant::now();
    let mut timer = Timer::new();
    assert!(timer.arm_at(t0, 11));
    assert_eq!(
        timer.poll_at(t0 + Duration::from_secs(30)),
        Err(Duration::from_secs(60))
    );
    let proposed_turn = timer
        .poll_at(t0 + IDLE_EVICT)
        .expect("90s deadline reached");
    assert_eq!(proposed_turn, 11);
    assert!(
        !may_evict(Observed {
            armed_turn: proposed_turn,
            latest_turn: 11,
            launcher: false,
            dictation_corner: true,
            visible: false,
            ..idle()
        }),
        "90s eviction proposal must be refused if corner dictation is active"
    );
}
