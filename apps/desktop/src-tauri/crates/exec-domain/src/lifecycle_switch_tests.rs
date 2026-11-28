use super::{parse, Switch, DEFAULT_ON};
use super::{
    CAPTURE_PARK, COMPANION_EVICT, HARNESS_IDLE, LAZY_AUTH, LAZY_DICTATION, MEDIA_STREAM,
    MEMORYD_INPROC, MOTION_3D, SKILLS_SUMMARY, STUDIO_IDLE,
};

#[test]
fn an_off_by_default_switch_needs_an_explicit_one() {
    for raw in [None, Some(""), Some("  "), Some("0")] {
        assert_eq!(parse(raw, false), Switch::Off, "{raw:?}");
    }
    assert_eq!(parse(Some("1"), false), Switch::On);
    assert_eq!(parse(Some(" 1 "), false), Switch::On);
}

#[test]
fn an_on_by_default_switch_is_on_unless_zero_rolls_it_back() {
    for raw in [None, Some(""), Some("  "), Some("1")] {
        assert_eq!(parse(raw, true), Switch::On, "{raw:?}");
    }
    assert_eq!(parse(Some("0"), true), Switch::Off);
    assert_eq!(parse(Some(" 0 "), true), Switch::Off);
}

#[test]
fn any_other_value_is_invalid_and_never_enables_in_either_default() {
    for raw in ["true", "yes", "2", "-1", "on", "01", "1 0"] {
        assert_eq!(parse(Some(raw), false), Switch::Invalid, "{raw}");
        assert_eq!(parse(Some(raw), true), Switch::Invalid, "{raw}");
    }
}

#[test]
fn only_qualified_switches_ship_on() {
    assert_eq!(
        DEFAULT_ON,
        [
            LAZY_AUTH,
            STUDIO_IDLE,
            HARNESS_IDLE,
            COMPANION_EVICT,
            SKILLS_SUMMARY,
            MOTION_3D,
        ]
    );
    for name in [LAZY_DICTATION, CAPTURE_PARK, MEMORYD_INPROC, MEDIA_STREAM] {
        assert!(!DEFAULT_ON.contains(&name), "{name}");
    }
}

#[test]
fn the_shared_contract_cases_hold() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../../packages/core/src/exec-protocol/lifecycle-switch.cases.json"
    );
    let doc: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("cases file")).expect("json");
    let cases = doc["cases"].as_array().expect("cases");
    assert!(cases.len() >= 20, "the shared table must not be emptied");
    for case in cases {
        let raw = case["raw"].as_str();
        let expected = match case["expect"].as_str().expect("expect") {
            "on" => Switch::On,
            "off" => Switch::Off,
            _ => Switch::Invalid,
        };
        let default_on = case["defaultOn"].as_bool().expect("defaultOn");
        assert_eq!(parse(raw, default_on), expected, "{case}");
    }
}
