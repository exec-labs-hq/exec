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
    assert_eq!(
        machine.handle(down("t2"))[..2],
        [Effect::HostCancel, Effect::Hide]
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
