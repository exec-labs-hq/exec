use super::*;

#[test]
fn screen_tool_defaults_for_old_settings_and_round_trips_select_area() {
    use crate::screen::ink::ScreenTool;
    let defaults: VoicePreferences = serde_json::from_str("{}").unwrap();
    assert_eq!(defaults.screen_tool, ScreenTool::Pencil);
    let area: VoicePreferences = serde_json::from_str(r#"{"screenTool":"area"}"#).unwrap();
    assert_eq!(area.screen_tool, ScreenTool::Area);
    assert_eq!(serde_json::to_value(area).unwrap()["screenTool"], "area");
}

#[test]
fn voice_is_enabled_by_default_with_valid_preferences() {
    let defaults = VoicePreferences::default();
    assert!(defaults.enabled, "voice is available on the first launch");
    assert_eq!(
        defaults.voice, None,
        "an unset voice follows Exec's default"
    );
    assert_eq!(defaults.talk_keys, TalkKeys::LeftOption);
    assert!(
        defaults.spoken_replies,
        "talking to Exec means it talks back"
    );
    assert_eq!(validate(&defaults), Ok(()));
}

#[test]
fn missing_enabled_uses_the_default_and_explicit_off_is_preserved() {
    let missing: VoicePreferences = serde_json::from_str(r#"{"voice":"Charon"}"#).unwrap();
    assert!(missing.enabled);
    assert_eq!(missing.voice.as_deref(), Some("Charon"));

    let disabled: VoicePreferences = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
    assert!(!disabled.enabled);
}

#[test]
fn every_listed_voice_is_valid_and_others_are_not() {
    for voice in VOICES {
        let preferences = VoicePreferences {
            voice: Some(voice.into()),
            ..Default::default()
        };
        assert_eq!(validate(&preferences), Ok(()));
    }
    for voice in ["", "puck", "nonexistent", "Puck ", "cedar", "marin"] {
        let preferences = VoicePreferences {
            voice: Some(voice.into()),
            ..Default::default()
        };
        assert!(validate(&preferences).is_err(), "{voice:?}");
    }
}

#[test]
fn wire_names_are_camel_case_and_stable() {
    let wire = serde_json::to_value(VoicePreferences::default()).unwrap();
    let mut keys: Vec<&str> = wire
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "dictateKey",
            "dictation",
            "dictationLanguage",
            "dictationSounds",
            "enabled",
            "screenTool",
            "spokenReplies",
            "talkKeys",
            "voice",
            "wakeWord"
        ]
    );
    assert_eq!(wire["talkKeys"], "left_option");
    assert_eq!(wire["dictateKey"], "left_control");
    assert!(wire["dictationLanguage"].is_null());
    assert!(wire["voice"].is_null());
}

#[test]
fn a_partial_or_newer_file_keeps_what_it_has_and_defaults_the_rest() {
    let loaded: VoicePreferences =
        serde_json::from_str(r#"{"enabled":true,"talkKeys":"right_option","fromTheFuture":1}"#)
            .unwrap();
    assert!(loaded.enabled);
    assert_eq!(loaded.talk_keys, TalkKeys::RightOption);
    assert_eq!(loaded.voice, None);
    assert!(
        loaded.spoken_replies,
        "a file from before spoken replies existed keeps them on"
    );
}

#[test]
fn an_unknown_key_or_voice_type_is_an_error_not_a_silent_default() {
    assert!(serde_json::from_str::<VoicePreferences>(r#"{"talkKeys":"bogus"}"#).is_err());
    assert!(serde_json::from_str::<VoicePreferences>(r#"{"voice":7}"#).is_err());
}

#[test]
fn a_file_from_the_single_key_build_keeps_its_other_choices_and_takes_the_new_default_keys() {
    let loaded: VoicePreferences = serde_json::from_str(
        r#"{"enabled":true,"holdKey":"right_control","handsFreeChord":true,"voice":"cedar"}"#,
    )
    .unwrap();
    assert!(loaded.enabled);
    assert_eq!(loaded.voice.as_deref(), Some("cedar"));
    assert_eq!(loaded.talk_keys, TalkKeys::LeftOption);
}
