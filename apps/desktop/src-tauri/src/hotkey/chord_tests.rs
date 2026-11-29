use super::*;

/// Flag bits as macOS reports them, per physical key.
const OPT_AGG: u64 = 0x0008_0000;
const OPT_L: u64 = 0x20;
const OPT_R: u64 = 0x40;
const CMD_AGG: u64 = 0x0010_0000;
const CMD_L: u64 = 0x8;
const CMD_R: u64 = 0x10;

const KC_LOPT: i64 = 58;
const KC_ROPT: i64 = 61;
const KC_LCMD: i64 = 55;
const KC_RCMD: i64 = 54;

const LOPT: u64 = OPT_AGG | OPT_L;
const ROPT: u64 = OPT_AGG | OPT_R;
const LCMD: u64 = CMD_AGG | CMD_L;
const RCMD: u64 = CMD_AGG | CMD_R;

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
const TOGGLE: Gesture = Gesture::HandsFreeToggle;

#[test]
fn an_unconfigured_machine_emits_nothing() {
    let mut machine = Chord::default();
    assert_eq!(machine.on_flags(KC_LOPT, LOPT), None);
}

#[test]
fn the_default_is_left_option() {
    assert_eq!(TalkKeys::default(), TalkKeys::LeftOption);
}

#[test]
fn holding_left_option_talks_and_letting_go_ends_it() {
    let mut m = machine(TalkKeys::LeftOption);
    assert_eq!(run(&mut m, &[(KC_LOPT, LOPT), (KC_LOPT, 0)]), [DOWN, UP]);
}

#[test]
fn command_pressed_while_option_is_held_toggles_hands_free_once() {
    let mut m = machine(TalkKeys::LeftOption);
    let out = run(
        &mut m,
        &[
            (KC_LOPT, LOPT),
            (KC_LCMD, LOPT | LCMD),
            // A repeat of the same event is not a second press.
            (KC_LCMD, LOPT | LCMD),
            (KC_LCMD, LOPT),
            (KC_LOPT, 0),
        ],
    );
    assert_eq!(out, [DOWN, TOGGLE, UP]);
}

#[test]
fn a_second_command_press_in_the_same_hold_toggles_again() {
    let mut m = machine(TalkKeys::LeftOption);
    let out = run(
        &mut m,
        &[
            (KC_LOPT, LOPT),
            (KC_LCMD, LOPT | LCMD),
            (KC_LCMD, LOPT),
            (KC_LCMD, LOPT | LCMD),
        ],
    );
    assert_eq!(out, [DOWN, TOGGLE, TOGGLE]);
}

#[test]
fn command_alone_or_held_before_option_never_does_anything() {
    let mut m = machine(TalkKeys::LeftOption);
    assert!(run(&mut m, &[(KC_LCMD, LCMD), (KC_LCMD, 0)]).is_empty());
    // Command already down when Option arrives is a shortcut, not a hands-free request.
    let out = run(&mut m, &[(KC_LCMD, LCMD), (KC_LOPT, LCMD | LOPT)]);
    assert_eq!(out, [DOWN]);
}

#[test]
fn the_other_sides_keys_are_ignored() {
    let mut m = machine(TalkKeys::LeftOption);
    let out = run(
        &mut m,
        &[(KC_ROPT, ROPT), (KC_RCMD, ROPT | RCMD), (KC_ROPT, 0)],
    );
    assert!(out.is_empty());
    let mut m = machine(TalkKeys::RightOption);
    assert_eq!(
        run(
            &mut m,
            &[(KC_ROPT, ROPT), (KC_RCMD, ROPT | RCMD), (KC_ROPT, 0)]
        ),
        [DOWN, TOGGLE, UP]
    );
}

#[test]
fn a_held_other_side_key_does_not_hide_the_release() {
    // Releasing left Option while right Option is still down leaves the aggregate bit set.
    // Reading the aggregate alone would miss the release and leave the microphone open.
    let mut m = machine(TalkKeys::LeftOption);
    let out = run(
        &mut m,
        &[
            (KC_ROPT, OPT_AGG | OPT_R),
            (KC_LOPT, OPT_AGG | OPT_R | OPT_L),
            (KC_LOPT, OPT_AGG | OPT_R),
        ],
    );
    assert_eq!(out, [DOWN, UP]);
}

#[test]
fn a_synthetic_keyboard_with_only_the_aggregate_bits_still_works() {
    let mut m = machine(TalkKeys::LeftOption);
    let out = run(
        &mut m,
        &[
            (KC_LOPT, OPT_AGG),
            (KC_LCMD, OPT_AGG | CMD_AGG),
            (KC_LCMD, OPT_AGG),
            (KC_LOPT, 0),
        ],
    );
    assert_eq!(out, [DOWN, TOGGLE, UP]);
}

#[test]
fn changing_the_keys_mid_hold_releases_the_microphone_once() {
    let mut m = machine(TalkKeys::LeftOption);
    run(&mut m, &[(KC_LOPT, LOPT)]);
    assert_eq!(m.reconfigure(TalkKeys::RightOption), Some(UP));
    // The old key's later release is no longer ours, and the same choice again changes nothing.
    assert_eq!(m.on_flags(KC_LOPT, 0), None);
    assert_eq!(m.reconfigure(TalkKeys::RightOption), None);
}

#[test]
fn changing_the_keys_while_idle_releases_nothing() {
    let mut m = machine(TalkKeys::LeftOption);
    assert_eq!(m.reconfigure(TalkKeys::RightOption), None);
}

#[test]
fn the_shared_config_round_trips_every_choice() {
    let config = HotkeyConfig::new(TalkKeys::LeftOption);
    for keys in TalkKeys::ALL {
        config.set(keys);
        assert_eq!(config.keys(), keys);
    }
}

#[test]
fn an_unknown_stored_byte_falls_back_to_the_default_keys() {
    assert_eq!(TalkKeys::from_raw(200), TalkKeys::LeftOption);
}

#[test]
fn the_wire_names_are_stable() {
    assert_eq!(
        serde_json::to_string(&TalkKeys::RightOption).unwrap(),
        "\"right_option\""
    );
    assert_eq!(
        serde_json::from_str::<TalkKeys>("\"left_option\"").unwrap(),
        TalkKeys::LeftOption
    );
    // A pair saved by an older build moves to the default, so the rest of the file still loads.
    for old in ["option_command", "option_control", "command_control"] {
        let json = format!("\"{old}\"");
        assert_eq!(
            serde_json::from_str::<TalkKeys>(&json).unwrap(),
            TalkKeys::LeftOption
        );
    }
    assert!(serde_json::from_str::<TalkKeys>("\"bogus\"").is_err());
}

#[test]
fn voice_keys_start_locked_at_boot_until_unlocked_and_always_admit_endings() {
    let config = HotkeyConfig::new(TalkKeys::default());
    assert!(config.is_paused(), "voice keys must start locked at boot");
    assert!(!config.is_unlocked(), "is_unlocked must start false");
    for gesture in [
        Gesture::PushToTalkDown,
        Gesture::HandsFreeToggle,
        Gesture::DictateDown,
    ] {
        assert!(
            !config.admits(gesture),
            "{gesture:?} must be refused while locked at boot"
        );
    }
    for gesture in [
        Gesture::PushToTalkUp,
        Gesture::Escape,
        Gesture::DictateUp,
        Gesture::DictateAbort,
    ] {
        assert!(
            config.admits(gesture),
            "{gesture:?} must always be admitted even while locked"
        );
    }
    config.set_paused(false);
    assert!(!config.is_paused());
    assert!(config.is_unlocked());
    assert!(config.admits(Gesture::PushToTalkDown));
    config.set_paused(true);
    assert!(config.is_paused());
    assert!(!config.is_unlocked());
    assert!(!config.admits(Gesture::PushToTalkDown));
}

#[test]
fn pausing_refuses_every_start_but_never_an_ending() {
    let config = HotkeyConfig::new(TalkKeys::default());
    assert!(config.is_paused(), "locked at boot before Console unlocks");
    for gesture in [
        Gesture::PushToTalkDown,
        Gesture::HandsFreeToggle,
        Gesture::DictateDown,
    ] {
        assert!(
            !config.admits(gesture),
            "{gesture:?} must not start while locked at boot"
        );
    }
    config.set_paused(false);
    for gesture in [
        Gesture::PushToTalkDown,
        Gesture::HandsFreeToggle,
        Gesture::DictateDown,
    ] {
        assert!(config.admits(gesture), "{gesture:?} runs once unlocked");
    }
    config.set_paused(true);
    for gesture in [
        Gesture::PushToTalkDown,
        Gesture::HandsFreeToggle,
        Gesture::DictateDown,
    ] {
        assert!(
            !config.admits(gesture),
            "{gesture:?} must not start while paused"
        );
    }
    for gesture in [
        Gesture::PushToTalkUp,
        Gesture::Escape,
        Gesture::DictateUp,
        Gesture::DictateAbort,
    ] {
        assert!(
            config.admits(gesture),
            "{gesture:?} must still end what is open"
        );
    }
    config.set_paused(false);
    assert!(config.admits(Gesture::PushToTalkDown));
}
