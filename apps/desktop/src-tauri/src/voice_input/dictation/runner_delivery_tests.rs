use super::*;
use crate::voice_input::dictation::machine::Machine;
use crate::voice_input::dictation::model::{Reason, Timer, UserAction};

fn listening() -> Machine {
    let mut machine = Machine::default();
    drop(machine.handle(Event::KeyDown {
        take: "take".into(),
        allowed: true,
    }));
    drop(machine.handle(Event::Timer {
        timer: Timer::Threshold,
        epoch: machine.epoch(),
    }));
    drop(machine.handle(Event::KeyUp));
    machine
}

fn transcript() -> Event {
    Event::Result {
        take: "take".into(),
        text: "user text".into(),
    }
}

fn delivered() -> Event {
    Event::Delivered {
        take: "take".into(),
        outcome: Delivery::Inserted,
    }
}

#[test]
fn cancelling_mid_paste_rejects_its_late_history_completion() {
    let mut machine = listening();
    assert!(machine
        .handle(transcript())
        .iter()
        .any(|effect| matches!(effect, Effect::Deliver { .. })));
    drop(machine.handle(Event::Escape));
    let effects = machine.handle(delivered());
    assert_eq!(accepted_recording(Some("late text"), &effects), None);
}

#[test]
fn a_successful_retry_enters_history_once() {
    let mut machine = listening();
    drop(machine.handle(Event::Failed {
        take: "take".into(),
        reason: Reason::Upstream,
    }));
    assert!(machine
        .handle(Event::Action(UserAction::Retry))
        .contains(&Effect::HostRetry("take".into())));
    drop(machine.handle(transcript()));
    assert_eq!(
        accepted_recording(Some("retried text"), &machine.handle(delivered())),
        Some("retried text")
    );
    assert_eq!(
        accepted_recording(Some("repeated text"), &machine.handle(delivered())),
        None
    );
}
