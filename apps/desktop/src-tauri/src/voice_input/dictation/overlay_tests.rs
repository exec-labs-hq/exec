use super::*;

fn showing(overlay: &Overlay, docked: bool) {
    overlay.apply_show(Pill::Listening, docked);
}

#[test]
fn a_take_shows_in_the_corner_tab_or_the_sidebar_never_both() {
    let overlay = Overlay::default();
    showing(&overlay, false);
    assert_eq!(overlay.current().pill, Some(Name::Listening));
    assert_eq!(overlay.current_for_console().pill, None);

    showing(&overlay, true);
    assert_eq!(overlay.current().pill, None);
    assert_eq!(overlay.current_for_console().pill, Some(Name::Listening));
}

#[test]
fn corner_ownership_survives_20s_retry_expiry_audio_release_and_fences_stale_generations() {
    use super::super::machine::Machine;
    use super::super::model::{Effect, Event, Pill, Reason, Timer};

    let mut machine = Machine::default();
    let arming = machine.handle(Event::KeyDown {
        take: "t1".into(),
        allowed: true,
    });
    let epoch = arming
        .iter()
        .find_map(|e| match e {
            Effect::Arm {
                timer: Timer::Threshold,
                epoch,
                ..
            } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    machine.handle(Event::Timer {
        timer: Timer::Threshold,
        epoch,
    });
    machine.handle(Event::KeyUp);
    let failed = machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Timeout,
    });
    let overlay = Overlay::default();
    let (gen1, console_v, companion_v, corner) = overlay.apply_show(Pill::Failed, false);
    assert!(corner);
    assert!(overlay.corner_active());
    assert_eq!(console_v.pill, None);
    assert_eq!(companion_v.pill, Some(Name::Failed));

    let expiry_epoch = failed
        .iter()
        .find_map(|e| match e {
            Effect::Arm {
                timer: Timer::RetryExpiry,
                epoch,
                ..
            } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    let expired = machine.handle(Event::Timer {
        timer: Timer::RetryExpiry,
        epoch: expiry_epoch,
    });
    assert_eq!(
        expired,
        [Effect::HostCancel, Effect::Show(Pill::FailedExpired)]
    );
    let (gen2, console_exp, companion_exp, corner_exp) =
        overlay.apply_show(Pill::FailedExpired, true);
    assert!(
        !overlay.generation_is(gen1),
        "older show generation must be invalidated"
    );
    assert!(overlay.generation_is(gen2));
    assert!(
        corner_exp && overlay.corner_active(),
        "FailedExpired keeps corner ownership even if Console focused meanwhile"
    );
    assert_eq!(console_exp.pill, None);
    assert_eq!(companion_exp.pill, Some(Name::FailedExpired));

    let hide_gen = overlay.apply_hide();
    assert!(
        !overlay.generation_is(gen2),
        "queued show before hide must be a no-op"
    );
    assert!(overlay.generation_is(hide_gen));
    assert!(!overlay.corner_active());
}

#[test]
fn console_and_onboarding_takes_never_claim_corner_ownership() {
    let overlay = Overlay::default();
    overlay.set_onboarding(true);
    let (_, console_v, companion_v, corner) = overlay.apply_show(Pill::Listening, false);
    assert!(!corner && !overlay.corner_active());
    assert_eq!(overlay.current().pill, None);
    assert_eq!(console_v.pill, Some(Name::Listening));
    assert_eq!(companion_v.pill, None);
}

#[test]
fn retry_is_blocked_while_a_voice_call_is_active_but_dismiss_and_copy_remain_allowed() {
    use super::super::{authorize_action, UserAction, NOT_ALLOWED};

    assert_eq!(
        authorize_action("retry", true, false, true, false),
        Err(NOT_ALLOWED),
        "Retry must not start dictation mid-call"
    );
    assert_eq!(
        authorize_action("retry", true, true, false, false),
        Err(NOT_ALLOWED),
        "Onboarding retry must also be blocked mid-call"
    );
    assert_eq!(
        authorize_action("dismiss", false, false, true, false),
        Ok(UserAction::Dismiss)
    );
    assert_eq!(
        authorize_action("copy", false, false, true, false),
        Ok(UserAction::Copy)
    );
    assert_eq!(
        authorize_action("retry", false, false, true, true),
        Ok(UserAction::Retry)
    );
}

#[test]
fn not_configured_pill_claims_full_corner_when_unfocused_and_fences_stale_auto_dismiss() {
    let overlay = Overlay::default();

    // Unfocused: shows in corner companion window with `corner_full() == true`.
    let (gen_corner, console_v, companion_v, corner) =
        overlay.apply_show_name(Name::NotConfigured, false);
    assert!(corner && overlay.corner_active() && overlay.corner_full());
    assert!(overlay.is_not_configured());
    assert_eq!(console_v.pill, None);
    assert_eq!(companion_v.pill, Some(Name::NotConfigured));

    // Focused Console: shows in Console sidebar, NOT corner (`corner_full() == false`).
    let (gen_console, console_v2, companion_v2, corner2) =
        overlay.apply_show_name(Name::NotConfigured, true);
    assert!(!corner2 && !overlay.corner_active() && !overlay.corner_full());
    assert_eq!(console_v2.pill, Some(Name::NotConfigured));
    assert_eq!(companion_v2.pill, None);

    // Stale 5s auto-dismiss from `gen_corner` must NOT hide `gen_console` or a newer Listening take!
    assert_eq!(overlay.apply_hide_if_generation(gen_corner), None);
    assert_eq!(
        overlay.current_for_console().pill,
        Some(Name::NotConfigured)
    );

    let (gen_listening, _, _, _) = overlay.apply_show(Pill::Listening, false);
    assert!(!overlay.corner_full());
    assert_eq!(overlay.apply_hide_if_generation(gen_console), None);
    assert_eq!(overlay.current().pill, Some(Name::Listening));

    // Matching generation hides cleanly.
    assert!(overlay.apply_hide_if_generation(gen_listening).is_some());
    assert_eq!(overlay.current().pill, None);
}

#[test]
fn the_unconfigured_notice_dwells_long_enough_to_read_and_reach() {
    assert_eq!(
        super::dwell::NOT_CONFIGURED_DWELL,
        std::time::Duration::from_secs(8)
    );
}

#[test]
fn a_held_notice_never_times_out_and_release_starts_a_full_new_dwell() {
    let overlay = Overlay::default();
    let (generation, ..) = overlay.apply_show_name(Name::NotConfigured, false);
    let first = overlay.apply_begin_dwell(generation).unwrap();

    // Pointer or focus enters: nothing to re-arm, and the pending timer must do nothing.
    assert_eq!(overlay.apply_hold(true), None);
    assert_eq!(overlay.apply_dwell_hide(generation, first), None);
    assert_eq!(overlay.current().pill, Some(Name::NotConfigured));

    // Leaving restarts the whole dwell; the timer armed before the hold is dead.
    let (same_generation, second) = overlay.apply_hold(false).unwrap();
    assert_eq!(same_generation, generation);
    assert_ne!(second, first);
    assert_eq!(overlay.apply_dwell_hide(generation, first), None);
    assert_eq!(overlay.current().pill, Some(Name::NotConfigured));
    assert!(overlay.apply_dwell_hide(generation, second).is_some());
    assert_eq!(overlay.current().pill, None);
}

#[test]
fn hold_only_applies_to_the_unconfigured_notice_and_a_new_show_clears_it() {
    let overlay = Overlay::default();
    assert_eq!(overlay.apply_hold(true), None, "nothing shown");
    overlay.apply_show(Pill::Listening, false);
    assert_eq!(overlay.apply_hold(true), None, "another pill is never held");

    let (notice, ..) = overlay.apply_show_name(Name::NotConfigured, false);
    assert_eq!(overlay.apply_hold(true), None);
    let (next, ..) = overlay.apply_show_name(Name::NotConfigured, false);
    let dwell = overlay.apply_begin_dwell(next).unwrap();
    assert!(
        overlay.apply_dwell_hide(next, dwell).is_some(),
        "a new show is not held"
    );
    assert_eq!(
        overlay.apply_begin_dwell(notice),
        None,
        "a replaced notice cannot start a dwell"
    );
}
