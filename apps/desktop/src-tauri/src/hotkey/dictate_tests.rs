use super::super::chord::{HotkeyConfig, TalkKeys};
use super::*;

const CTRL_AGG: u64 = 0x0004_0000;
const CTRL_L: u64 = 0x0000_0001;
const CTRL_R: u64 = 0x0000_2000;
const KC_LCTRL: i64 = 59;
const KC_RCTRL: i64 = 62;
const KC_LOPT: i64 = 58;
const LCTRL: u64 = CTRL_AGG | CTRL_L;
const RCTRL: u64 = CTRL_AGG | CTRL_R;

fn chord(key: DictateKey) -> DictateChord {
    let mut chord = DictateChord::default();
    assert_eq!(chord.reconfigure(Some(key)), None);
    chord
}

#[test]
fn it_emits_nothing_until_a_key_is_chosen() {
    let mut chord = DictateChord::default();
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), None);
    assert_eq!(chord.on_other_input(), None);
}

#[test]
fn the_default_is_left_control() {
    assert_eq!(DictateKey::default(), DictateKey::LeftControl);
}

#[test]
fn holding_the_key_dictates_and_letting_go_ends_it() {
    let mut chord = chord(DictateKey::LeftControl);
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), Some(Gesture::DictateDown));
    assert_eq!(chord.on_flags(KC_LCTRL, 0), Some(Gesture::DictateUp));
}

#[test]
fn a_repeated_flags_event_is_not_a_second_press() {
    let mut chord = chord(DictateKey::LeftControl);
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), Some(Gesture::DictateDown));
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), None);
    assert_eq!(chord.on_flags(KC_LCTRL, 0), Some(Gesture::DictateUp));
    assert_eq!(chord.on_flags(KC_LCTRL, 0), None);
}

#[test]
fn the_other_control_key_does_not_count() {
    let mut chord = chord(DictateKey::LeftControl);
    assert_eq!(chord.on_flags(KC_RCTRL, RCTRL), None);
    let mut chord = self::chord(DictateKey::RightControl);
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), None);
    assert_eq!(chord.on_flags(KC_RCTRL, RCTRL), Some(Gesture::DictateDown));
}

#[test]
fn a_held_other_side_key_cannot_hide_the_release() {
    let mut chord = chord(DictateKey::LeftControl);
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), Some(Gesture::DictateDown));
    // Left comes up while right is still down: the aggregate bit is set but this key's bit is not.
    assert_eq!(
        chord.on_flags(KC_LCTRL, CTRL_AGG | CTRL_R),
        Some(Gesture::DictateUp)
    );
}

#[test]
fn another_modifier_changing_is_ignored() {
    let mut chord = chord(DictateKey::LeftControl);
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), Some(Gesture::DictateDown));
    assert_eq!(chord.on_flags(KC_LOPT, LCTRL | 0x0008_0000 | 0x20), None);
}

#[test]
fn another_key_while_held_is_a_shortcut_and_aborts_once() {
    let mut chord = chord(DictateKey::LeftControl);
    assert_eq!(chord.on_other_input(), None, "nothing is held yet");
    chord.on_flags(KC_LCTRL, LCTRL);
    assert_eq!(chord.on_other_input(), Some(Gesture::DictateAbort));
    assert_eq!(
        chord.on_other_input(),
        None,
        "key repeat must not flood the queue"
    );
    assert_eq!(chord.on_flags(KC_LCTRL, 0), Some(Gesture::DictateUp));
}

#[test]
fn a_new_hold_can_abort_again() {
    let mut chord = chord(DictateKey::LeftControl);
    chord.on_flags(KC_LCTRL, LCTRL);
    chord.on_other_input();
    chord.on_flags(KC_LCTRL, 0);
    chord.on_flags(KC_LCTRL, LCTRL);
    assert_eq!(chord.on_other_input(), Some(Gesture::DictateAbort));
}

#[test]
fn changing_the_key_while_held_releases_the_old_one() {
    let mut chord = chord(DictateKey::LeftControl);
    chord.on_flags(KC_LCTRL, LCTRL);
    assert_eq!(
        chord.reconfigure(Some(DictateKey::RightControl)),
        Some(Gesture::DictateUp)
    );
    assert_eq!(
        chord.on_flags(KC_LCTRL, 0),
        None,
        "the old key no longer counts"
    );
}

#[test]
fn turning_dictation_off_while_held_releases_it() {
    let mut chord = chord(DictateKey::LeftControl);
    chord.on_flags(KC_LCTRL, LCTRL);
    assert_eq!(chord.reconfigure(None), Some(Gesture::DictateUp));
    assert_eq!(chord.on_flags(KC_LCTRL, LCTRL), None);
}

#[test]
fn reconfiguring_to_the_same_key_changes_nothing() {
    let mut chord = chord(DictateKey::LeftControl);
    chord.on_flags(KC_LCTRL, LCTRL);
    assert_eq!(chord.reconfigure(Some(DictateKey::LeftControl)), None);
    assert_eq!(chord.on_flags(KC_LCTRL, 0), Some(Gesture::DictateUp));
}

#[test]
fn the_stored_byte_round_trips_and_an_unknown_one_means_off() {
    for key in [
        None,
        Some(DictateKey::LeftControl),
        Some(DictateKey::RightControl),
    ] {
        assert_eq!(DictateKey::from_raw(DictateKey::to_raw(key)), key);
    }
    assert_eq!(DictateKey::from_raw(99), None);
}

#[test]
fn the_shared_config_defaults_to_off_and_applies_a_change() {
    let config = HotkeyConfig::new(TalkKeys::default());
    assert_eq!(config.dictate(), None);
    config.set_dictate(Some(DictateKey::RightControl));
    assert_eq!(config.dictate(), Some(DictateKey::RightControl));
}
