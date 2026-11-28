use super::tests::*;
use super::*;

#[test]
fn text_is_delivered_and_a_paste_shows_the_check_then_fades() {
    let (mut machine, delivering) = delivering("hello there");
    assert_eq!(
        delivering[0],
        Effect::Deliver {
            take: "t1".into(),
            text: "hello there".into()
        }
    );
    let done = machine.handle(Event::Delivered {
        take: "t1".into(),
        outcome: Delivery::Inserted,
    });
    assert_eq!(
        done[..2],
        [
            Effect::Delivered(Delivery::Inserted),
            Effect::Show(Pill::Inserted)
        ]
    );
    let fade = armed(&done, Timer::Fade);
    assert_eq!(fire(&mut machine, Timer::Fade, fade), [Effect::Hide]);
    assert!(machine.is_idle());
}

#[test]
fn text_with_no_field_is_kept_and_can_be_copied_many_times() {
    let (mut machine, _) = delivering("hello there");
    let kept = machine.handle(Event::Delivered {
        take: "t1".into(),
        outcome: Delivery::NoTarget,
    });
    assert_eq!(
        kept[..2],
        [
            Effect::Delivered(Delivery::NoTarget),
            Effect::Show(Pill::NoField)
        ]
    );
    assert!(
        kept.contains(&Effect::Copy("hello there".into())),
        "no field means copied at once"
    );
    for _ in 0..2 {
        assert_eq!(
            machine.handle(Event::Action(UserAction::Copy)),
            [Effect::Copy("hello there".into())]
        );
    }
    assert!(!machine.is_idle());
}

#[test]
fn a_paste_that_failed_is_kept_the_same_way_but_counted_as_failed() {
    let (mut machine, _) = delivering("hello");
    let kept = machine.handle(Event::Delivered {
        take: "t1".into(),
        outcome: Delivery::Failed,
    });
    assert_eq!(
        kept[..2],
        [
            Effect::Delivered(Delivery::Failed),
            Effect::Show(Pill::NoField)
        ]
    );
}

#[test]
fn kept_text_is_dismissed_by_the_button_escape_or_time() {
    for end in [Event::Action(UserAction::Dismiss), Event::Escape] {
        let (mut machine, _) = delivering("hello");
        machine.handle(Event::Delivered {
            take: "t1".into(),
            outcome: Delivery::NoTarget,
        });
        assert_eq!(machine.handle(end), [Effect::Hide]);
        assert!(machine.is_idle());
    }
    let (mut machine, _) = delivering("hello");
    let kept = machine.handle(Event::Delivered {
        take: "t1".into(),
        outcome: Delivery::NoTarget,
    });
    assert_eq!(
        fire(&mut machine, Timer::Linger, armed(&kept, Timer::Linger)),
        [Effect::Hide]
    );
}

#[test]
fn silence_ends_quietly_with_nothing_to_paste() {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    assert_eq!(
        machine.handle(Event::Result {
            take: "t1".into(),
            text: "  \n".into()
        }),
        [Effect::Hide]
    );
    assert!(machine.is_idle());
}

#[test]
fn escape_while_listening_or_waiting_cancels_and_counts_once() {
    let (mut machine, _) = listening("t1");
    assert_eq!(
        machine.handle(Event::Escape),
        [
            Effect::HostCancel,
            Effect::Hide,
            Effect::Ended(EndReason::Escape)
        ]
    );
    let (mut machine, _) = listening("t2");
    machine.handle(Event::KeyUp);
    assert_eq!(
        machine.handle(Event::Escape),
        [
            Effect::HostCancel,
            Effect::Hide,
            Effect::Ended(EndReason::Escape)
        ]
    );
    assert!(machine.is_idle());
}

#[test]
fn a_shortcut_after_the_threshold_cancels_the_take() {
    let (mut machine, _) = listening("t1");
    assert_eq!(
        machine.handle(Event::Abort),
        [
            Effect::HostCancel,
            Effect::Hide,
            Effect::Ended(EndReason::Escape)
        ]
    );
    assert_eq!(
        machine.handle(Event::KeyUp),
        [],
        "the release that follows must be ignored"
    );
}

#[test]
fn a_late_result_after_cancel_is_ignored() {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    machine.handle(Event::Escape);
    assert_eq!(
        machine.handle(Event::Result {
            take: "t1".into(),
            text: "late".into()
        }),
        []
    );
}

#[test]
fn a_result_for_another_take_is_ignored() {
    let (mut machine, _) = listening("t2");
    machine.handle(Event::KeyUp);
    assert_eq!(
        machine.handle(Event::Result {
            take: "t1".into(),
            text: "stale".into()
        }),
        []
    );
    assert!(!machine.is_idle());
}

#[test]
fn a_failure_shows_the_failed_pill_cues_an_error_and_explains_it() {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    let effects = machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Offline,
    });
    assert_eq!(
        effects[..4],
        [
            Effect::Cue(Cue::Error),
            Effect::Show(Pill::Failed),
            Effect::Notify(Reason::Offline),
            Effect::Ended(EndReason::Error)
        ]
    );
}

#[test]
fn a_host_that_never_answers_fails_the_take_at_the_backstop() {
    let (mut machine, _) = listening("t1");
    let released = machine.handle(Event::KeyUp);
    let effects = fire(
        &mut machine,
        Timer::Backstop,
        armed(&released, Timer::Backstop),
    );
    assert_eq!(effects[1], Effect::Show(Pill::Failed));
    assert_eq!(effects[2], Effect::Notify(Reason::Timeout));
}

#[test]
fn retry_sends_the_same_take_again_and_a_new_result_is_delivered() {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Upstream,
    });
    let retry = machine.handle(Event::Action(UserAction::Retry));
    assert_eq!(
        retry[..2],
        [
            Effect::HostRetry("t1".into()),
            Effect::Show(Pill::Transcribing)
        ]
    );
    let result = machine.handle(Event::Result {
        take: "t1".into(),
        text: "worked".into(),
    });
    assert_eq!(
        result[0],
        Effect::Deliver {
            take: "t1".into(),
            text: "worked".into()
        }
    );
}

#[test]
fn dismissing_a_failure_frees_the_kept_audio() {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Upstream,
    });
    assert_eq!(
        machine.handle(Event::Action(UserAction::Dismiss)),
        [Effect::HostCancel, Effect::Hide]
    );
}

#[test]
fn a_failure_while_listening_ends_the_take_and_offers_retry() {
    let (mut machine, _) = listening("t1");
    let effects = machine.handle(Event::Failed {
        take: "t1".into(),
        reason: Reason::Mic,
    });
    assert_eq!(effects[1], Effect::Show(Pill::Failed));
    assert_eq!(
        machine.handle(Event::KeyUp),
        [],
        "the key being let go after the failure is ignored"
    );
}

#[test]
fn the_cancel_button_stops_a_take_that_is_still_being_written() {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    assert_eq!(
        machine.handle(Event::Action(UserAction::Dismiss)),
        [
            Effect::HostCancel,
            Effect::Hide,
            Effect::Ended(EndReason::Escape)
        ]
    );
    assert!(machine.is_idle());
}
