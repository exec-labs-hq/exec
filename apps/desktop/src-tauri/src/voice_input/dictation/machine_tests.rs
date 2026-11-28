use super::*;

pub(super) fn down(take: &str) -> Event {
    Event::KeyDown {
        take: take.into(),
        allowed: true,
    }
}

/// The epoch an `Arm` effect for `timer` carries, so a test can fire exactly that timer.
pub(super) fn armed(effects: &[Effect], timer: Timer) -> u64 {
    effects
        .iter()
        .find_map(|effect| match effect {
            Effect::Arm {
                timer: t, epoch, ..
            } if *t == timer => Some(*epoch),
            _ => None,
        })
        .unwrap_or_else(|| panic!("{timer:?} was not armed in {effects:?}"))
}

pub(super) fn fire(machine: &mut Machine, timer: Timer, epoch: u64) -> Vec<Effect> {
    machine.handle(Event::Timer { timer, epoch })
}

/// Hold the key past the threshold: the machine is Listening on `take`.
pub(super) fn listening(take: &str) -> (Machine, Vec<Effect>) {
    let mut machine = Machine::default();
    let arming = machine.handle(down(take));
    let started = fire(
        &mut machine,
        Timer::Threshold,
        armed(&arming, Timer::Threshold),
    );
    (machine, started)
}

/// Released and the host answered: the machine is Delivering `text`.
pub(super) fn delivering(text: &str) -> (Machine, Vec<Effect>) {
    let (mut machine, _) = listening("t1");
    machine.handle(Event::KeyUp);
    let effects = machine.handle(Event::Result {
        take: "t1".into(),
        text: text.into(),
    });
    (machine, effects)
}

#[test]
fn a_press_waits_for_the_threshold_before_anything_happens() {
    let mut machine = Machine::default();
    let effects = machine.handle(down("t1"));
    assert_eq!(
        effects,
        [Effect::Arm {
            timer: Timer::Threshold,
            ms: THRESHOLD_MS,
            epoch: 1
        }]
    );
}

#[test]
fn a_tap_shorter_than_the_threshold_does_nothing_at_all() {
    let mut machine = Machine::default();
    let arming = machine.handle(down("t1"));
    assert_eq!(machine.handle(Event::KeyUp), [Effect::Hide]);
    assert_eq!(
        fire(
            &mut machine,
            Timer::Threshold,
            armed(&arming, Timer::Threshold)
        ),
        [],
        "the stale timer must be dead"
    );
    assert!(machine.is_idle());
}

#[test]
fn a_shortcut_inside_the_threshold_does_not_start_dictation() {
    let mut machine = Machine::default();
    let arming = machine.handle(down("t1"));
    assert_eq!(machine.handle(Event::Abort), [Effect::Hide]);
    assert_eq!(
        fire(
            &mut machine,
            Timer::Threshold,
            armed(&arming, Timer::Threshold)
        ),
        []
    );
    assert!(machine.is_idle());
}

#[test]
fn holding_past_the_threshold_starts_the_take_with_a_cue_and_the_listening_pill() {
    let (_, started) = listening("t1");
    assert_eq!(
        started[..3],
        [
            Effect::HostStart("t1".into()),
            Effect::Cue(Cue::Start),
            Effect::Show(Pill::Listening)
        ]
    );
    assert!(started.contains(&Effect::Arm {
        timer: Timer::Warn,
        ms: WARN_MS,
        epoch: 2
    }));
    assert!(started.contains(&Effect::Arm {
        timer: Timer::Cap,
        ms: CAP_MS,
        epoch: 2
    }));
}

#[test]
fn releasing_stops_the_take_and_waits_for_the_text() {
    let (mut machine, _) = listening("t1");
    let effects = machine.handle(Event::KeyUp);
    assert_eq!(
        effects[..4],
        [
            Effect::HostStop("t1".into()),
            Effect::Cue(Cue::Stop),
            Effect::Show(Pill::Transcribing),
            Effect::Ended(EndReason::Released)
        ]
    );
    assert!(effects.iter().any(|e| matches!(
        e,
        Effect::Arm {
            timer: Timer::Backstop,
            ..
        }
    )));
}

#[test]
fn the_cap_ends_the_take_exactly_like_a_release() {
    let (mut machine, started) = listening("t1");
    let effects = fire(&mut machine, Timer::Cap, armed(&started, Timer::Cap));
    assert_eq!(effects[0], Effect::HostStop("t1".into()));
    assert_eq!(effects[3], Effect::Ended(EndReason::Cap));
    assert_eq!(
        machine.handle(Event::KeyUp),
        [],
        "letting go after the cap must not stop a second time"
    );
}

#[test]
fn the_warning_comes_before_the_cap_and_does_not_disturb_it() {
    let (mut machine, started) = listening("t1");
    let warned = fire(&mut machine, Timer::Warn, armed(&started, Timer::Warn));
    assert_eq!(
        warned,
        [Effect::Cue(Cue::Warn), Effect::Show(Pill::Warning)]
    );
    let capped = fire(&mut machine, Timer::Cap, armed(&started, Timer::Cap));
    assert_eq!(capped[0], Effect::HostStop("t1".into()));
}
