use super::*;

/// Flag bits as macOS reports them, per physical key.
const OPT_AGG: u64 = 0x0008_0000;
const OPT_L: u64 = 0x20;
const OPT_R: u64 = 0x40;
const CMD_AGG: u64 = 0x0010_0000;
const CMD_R: u64 = 0x10;
const CTL_AGG: u64 = 0x0004_0000;
const CTL_R: u64 = 0x2000;

const KC_ROPT: i64 = 61;
const KC_LOPT: i64 = 58;
const KC_RCMD: i64 = 54;
const KC_RCTL: i64 = 62;

const OPT: u64 = OPT_AGG | OPT_R;
const CMD: u64 = CMD_AGG | CMD_R;
const CTL: u64 = CTL_AGG | CTL_R;

fn machine(keys: TalkKeys) -> Chord {
    let mut machine = Chord::default();
    assert_eq!(machine.reconfigure(keys), None);
    machine
}

/// A run of events, keeping only the gestures that came out.
fn run(machine: &mut Chord, events: &[(i64, u64)]) -> Vec<Gesture> {
    events
        .iter()
        .filter_map(|(keycode, flags)| machine.on_flags(*keycode, *flags))
        .collect()
}

const DOWN: Gesture = Gesture::PushToTalkDown;
const UP: Gesture = Gesture::PushToTalkUp;

#[test]
fn an_unconfigured_machine_emits_nothing() {
    let mut machine = Chord::default();
    assert_eq!(machine.on_flags(KC_ROPT, OPT), None);
}

#[test]
fn the_default_is_right_option_and_right_command() {
    assert_eq!(TalkKeys::default(), TalkKeys::OptionCommand);
}

#[test]
fn holding_both_keys_talks_and_letting_go_of_either_ends_it() {
    let mut m = machine(TalkKeys::OptionCommand);
    let option_first = run(
        &mut m,
        &[
            (KC_ROPT, OPT),
            (KC_RCMD, OPT | CMD),
            (KC_RCMD, OPT),
            (KC_ROPT, 0),
        ],
    );
    assert_eq!(option_first, [DOWN, UP]);
    let command_first = run(
        &mut m,
        &[
            (KC_RCMD, CMD),
            (KC_ROPT, CMD | OPT),
            (KC_ROPT, CMD),
            (KC_RCMD, 0),
        ],
    );
    assert_eq!(command_first, [DOWN, UP]);
}

#[test]
fn one_key_alone_never_talks() {
    let mut m = machine(TalkKeys::OptionCommand);
    let out = run(
        &mut m,
        &[(KC_ROPT, OPT), (KC_ROPT, 0), (KC_RCMD, CMD), (KC_RCMD, 0)],
    );
    assert!(out.is_empty());
}

#[test]
fn the_other_key_stays_held_and_the_first_is_pressed_again_to_talk_again() {
    let mut m = machine(TalkKeys::OptionCommand);
    let out = run(
        &mut m,
        &[
            (KC_RCMD, CMD),
            (KC_ROPT, CMD | OPT),
            (KC_ROPT, CMD),
            (KC_ROPT, CMD | OPT),
            (KC_ROPT, CMD),
        ],
    );
    assert_eq!(out, [DOWN, UP, DOWN, UP]);
}

#[test]
fn repeated_flag_events_while_held_do_not_repeat_the_gesture() {
    let mut m = machine(TalkKeys::OptionCommand);
    let out = run(
        &mut m,
        &[
            (KC_ROPT, OPT),
            (KC_RCMD, OPT | CMD),
            (KC_RCMD, OPT | CMD),
            (KC_RCMD, OPT),
            (KC_RCMD, OPT),
        ],
    );
    assert_eq!(out, [DOWN, UP]);
}

#[test]
fn a_held_left_key_does_not_hide_the_right_keys_release() {
    // Releasing right Option while left Option is still down leaves the aggregate bit set.
    // Reading the aggregate alone would miss the release and leave the microphone open.
    let mut m = machine(TalkKeys::OptionCommand);
    let out = run(
        &mut m,
        &[
            (KC_LOPT, OPT_AGG | OPT_L),
            (KC_ROPT, OPT_AGG | OPT_L | OPT_R),
            (KC_RCMD, OPT_AGG | OPT_L | OPT_R | CMD),
            (KC_ROPT, OPT_AGG | OPT_L | CMD),
        ],
    );
    assert_eq!(out, [DOWN, UP]);
}

#[test]
fn the_left_key_in_place_of_the_right_never_talks() {
    let mut m = machine(TalkKeys::OptionCommand);
    let out = run(
        &mut m,
        &[(KC_LOPT, OPT_AGG | OPT_L), (KC_RCMD, OPT_AGG | OPT_L | CMD)],
    );
    assert!(out.is_empty());
}

#[test]
fn a_synthetic_keyboard_with_only_the_aggregate_bits_still_works() {
    let mut m = machine(TalkKeys::OptionCommand);
    let out = run(
        &mut m,
        &[
            (KC_ROPT, OPT_AGG),
            (KC_RCMD, OPT_AGG | CMD_AGG),
            (KC_RCMD, OPT_AGG),
        ],
    );
    assert_eq!(out, [DOWN, UP]);
}

#[test]
fn every_choice_talks_on_its_own_pair_and_ignores_the_third_key() {
    let cases = [
        (
            TalkKeys::OptionControl,
            (KC_ROPT, OPT),
            (KC_RCTL, CTL),
            (KC_RCMD, CMD),
        ),
        (
            TalkKeys::CommandControl,
            (KC_RCMD, CMD),
            (KC_RCTL, CTL),
            (KC_ROPT, OPT),
        ),
    ];
    for (keys, first, second, third) in cases {
        let mut m = machine(keys);
        let out = run(
            &mut m,
            &[first, (second.0, first.1 | second.1), (second.0, first.1)],
        );
        assert_eq!(out, [DOWN, UP], "{keys:?}");
        let mut m = machine(keys);
        assert!(run(&mut m, &[third, (third.0, 0)]).is_empty(), "{keys:?}");
    }
}

#[test]
fn changing_the_keys_mid_hold_releases_the_microphone_once() {
    let mut m = machine(TalkKeys::OptionCommand);
    run(&mut m, &[(KC_ROPT, OPT), (KC_RCMD, OPT | CMD)]);
    assert_eq!(m.reconfigure(TalkKeys::CommandControl), Some(UP));
    // The old keys' later release is no longer ours, and the same choice again changes nothing.
    assert_eq!(m.on_flags(KC_ROPT, CMD), None);
    assert_eq!(m.reconfigure(TalkKeys::CommandControl), None);
}

#[test]
fn changing_the_keys_while_idle_releases_nothing() {
    let mut m = machine(TalkKeys::OptionCommand);
    assert_eq!(m.reconfigure(TalkKeys::OptionControl), None);
}

#[test]
fn the_shared_config_round_trips_every_choice() {
    let config = HotkeyConfig::new(TalkKeys::OptionCommand);
    for keys in TalkKeys::ALL {
        config.set(keys);
        assert_eq!(config.keys(), keys);
    }
}

#[test]
fn an_unknown_stored_byte_falls_back_to_the_default_keys() {
    assert_eq!(TalkKeys::from_raw(200), TalkKeys::OptionCommand);
}

#[test]
fn the_wire_names_are_stable() {
    assert_eq!(
        serde_json::to_string(&TalkKeys::CommandControl).unwrap(),
        "\"command_control\""
    );
    assert_eq!(
        serde_json::from_str::<TalkKeys>("\"option_control\"").unwrap(),
        TalkKeys::OptionControl
    );
    // A single-key choice from an older build is refused here; the settings file turns that into
    // the default rather than failing to load.
    assert!(serde_json::from_str::<TalkKeys>("\"right_option\"").is_err());
}
