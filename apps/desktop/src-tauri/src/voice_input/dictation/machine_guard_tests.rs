use super::tests::*;
use super::*;

#[test]
fn a_new_press_replaces_what_the_last_take_left_on_screen() {
    let (mut machine, _) = delivering("hello");
    machine.handle(Event::Delivered {
        take: "t1".into(),
        outcome: Delivery::NoTarget,
    });
    let effects = machine.handle(down("t2"));
    assert_eq!(effects[0], Effect::Hide);
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Upstream,
    });
    let arming = machine.handle(down("t2"));
    let started = fire(
        &mut machine,
        Timer::Threshold,
        armed(&arming, Timer::Threshold),
    );
    assert_eq!(
        started[..2],
        [Effect::HostCancel, Effect::HostStart("t2".into())]
    );
}

#[test]
fn a_press_while_a_take_is_in_flight_is_not_a_new_take() {
    let (mut machine, _) = listening("t1");
    assert_eq!(machine.handle(down("t2")), []);
    machine.handle(Event::KeyUp);
    assert_eq!(machine.handle(down("t2")), [], "while waiting for the text");
    machine.handle(Event::Result {
        take: "t1".into(),
        text: "x".into(),
    });
    assert_eq!(machine.handle(down("t2")), [], "while pasting");
}

#[test]
fn a_press_that_is_not_allowed_does_nothing() {
    let mut machine = Machine::default();
    assert_eq!(
        machine.handle(Event::KeyDown {
            take: "t1".into(),
            allowed: false
        }),
        []
    );
    assert!(machine.is_idle());
}

#[test]
fn an_outside_cancel_ends_a_take_and_invalidates_a_paste_callback() {
    let (mut machine, _) = listening("t1");
    assert_eq!(
        machine.handle(Event::Escape),
        [
            Effect::HostCancel,
            Effect::Hide,
            Effect::Ended(EndReason::Escape)
        ]
    );
    let (mut machine, _) = delivering("hello");
    assert!(machine.handle(Event::Escape).contains(&Effect::Hide));
    assert!(machine.is_idle());
    assert_eq!(
        machine.handle(Event::Delivered {
            take: "t1".into(),
            outcome: Delivery::Inserted
        }),
        []
    );
}

#[test]
fn a_delivery_for_another_take_is_ignored() {
    let (mut machine, _) = delivering("hello");
    assert_eq!(
        machine.handle(Event::Delivered {
            take: "other".into(),
            outcome: Delivery::Inserted
        }),
        []
    );
}

#[test]
fn timers_from_an_earlier_phase_never_act() {
    let (mut machine, started) = listening("t1");
    machine.handle(Event::KeyUp);
    assert_eq!(
        fire(&mut machine, Timer::Cap, armed(&started, Timer::Cap)),
        [],
        "the cap of a take that already ended"
    );
    assert_eq!(
        fire(&mut machine, Timer::Warn, armed(&started, Timer::Warn)),
        []
    );
}

#[test]
fn delivering_has_a_deadline_and_a_late_callback_cannot_replace_copy() {
    let (mut machine, effects) = delivering("keep this");
    let epoch = armed(&effects, Timer::Backstop);
    let expired = fire(&mut machine, Timer::Backstop, epoch);
    assert!(expired.contains(&Effect::Delivered(Delivery::Failed)));
    assert!(expired.contains(&Effect::Show(Pill::NoField)));
    assert_eq!(
        machine.handle(Event::Delivered {
            take: "t1".into(),
            outcome: Delivery::Inserted,
        }),
        []
    );
    assert_eq!(
        machine.handle(Event::Action(UserAction::Copy)),
        [Effect::Copy("keep this".into())]
    );
}

#[test]
fn abandoned_arming_retires_the_prepared_overlay() {
    for cancel in [Event::KeyUp, Event::Abort, Event::Escape] {
        let mut machine = Machine::default();
        machine.handle(down("short"));
        assert_eq!(machine.handle(cancel), [Effect::Hide]);
        assert!(machine.is_idle());
    }
}

#[test]
fn a_delivery_deadline_from_an_earlier_take_cannot_end_a_new_delivery() {
    let (mut machine, effects) = delivering("old");
    let old_epoch = armed(&effects, Timer::Backstop);
    machine.handle(Event::Escape);
    let arming = machine.handle(down("new"));
    fire(
        &mut machine,
        Timer::Threshold,
        armed(&arming, Timer::Threshold),
    );
    machine.handle(Event::KeyUp);
    machine.handle(Event::Result {
        take: "new".into(),
        text: "new text".into(),
    });
    assert_eq!(fire(&mut machine, Timer::Backstop, old_epoch), []);
    assert!(machine.is_delivering());
}

#[test]
fn native_copy_availability_tracks_only_kept_text_and_rechecks_stale_clicks() {
    let (mut machine, _) = delivering("copy me");
    assert!(!machine.can_copy());
    machine.handle(Event::Delivered {
        take: "t1".into(),
        outcome: Delivery::NoTarget,
    });
    assert!(machine.can_copy());
    assert_eq!(
        machine.handle(Event::Action(UserAction::Copy)),
        [Effect::Copy("copy me".into())]
    );
    assert!(machine.can_copy());
    machine.handle(Event::Escape);
    assert!(!machine.can_copy());
    assert_eq!(machine.handle(Event::Action(UserAction::Copy)), []);
    machine.handle(down("next"));
    assert!(!machine.can_copy());
}

#[test]
fn a_failure_stays_visible_after_the_retry_deadline() {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    let failed = machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Timeout,
    });
    let epoch = armed(&failed, Timer::RetryExpiry);
    assert_eq!(
        fire(&mut machine, Timer::RetryExpiry, epoch),
        [Effect::HostCancel, Effect::Show(Pill::FailedExpired)]
    );
    assert!(!machine.is_idle());
    assert!(fire(&mut machine, Timer::RetryExpiry, epoch).is_empty());
    assert!(machine.handle(Event::Action(UserAction::Retry)).is_empty());
    assert_eq!(
        machine.handle(Event::Action(UserAction::Dismiss)),
        [Effect::Hide]
    );
    assert!(machine.is_idle());
}

#[test]
fn a_new_take_works_after_a_failure_outlives_its_retry_audio() {
    let (mut machine, _) = listening("t1");
    let failed = machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Upstream,
    });
    let arming = machine.handle(down("t2"));
    fire(
        &mut machine,
        Timer::RetryExpiry,
        armed(&failed, Timer::RetryExpiry),
    );
    assert_eq!(
        arming.len(),
        1,
        "the warning stays visible while the new take arms"
    );
    let started = fire(
        &mut machine,
        Timer::Threshold,
        armed(&arming, Timer::Threshold),
    );
    assert_eq!(started[0], Effect::HostStart("t2".into()));
    assert!(started.contains(&Effect::Show(Pill::Listening)));
}

#[test]
fn a_control_tap_or_shortcut_does_not_dismiss_a_failure() {
    for cancel in [Event::KeyUp, Event::Abort] {
        let (mut machine, _) = listening("t1");
        machine.handle(Event::Failed {
            take: "t1".into(),
            reason: Reason::Offline,
        });
        assert!(!machine.handle(down("shortcut")).contains(&Effect::Hide));
        assert_eq!(machine.handle(cancel), [Effect::Disarm(Timer::Threshold)]);
        assert_eq!(
            machine.handle(Event::Action(UserAction::Retry))[0],
            Effect::HostRetry("t1".into())
        );
    }
}
