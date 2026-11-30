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
