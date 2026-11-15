use super::*;

#[test]
fn defaults_are_safe_and_valid() {
    let defaults = VoicePreferences::default();
    assert!(!defaults.enabled, "voice must not listen until turned on");
    assert_eq!(
        defaults.voice, None,
        "an unset voice follows Exec's default"
    );
    assert_eq!(defaults.talk_keys, TalkKeys::OptionCommand);
    assert!(
        defaults.spoken_replies,
        "talking to Exec means it talks back"
    );
    assert_eq!(validate(&defaults), Ok(()));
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
    assert_eq!(keys, ["enabled", "spokenReplies", "talkKeys", "voice"]);
    assert_eq!(wire["talkKeys"], "option_command");
    assert!(wire["voice"].is_null());
}

#[test]
fn a_partial_or_newer_file_keeps_what_it_has_and_defaults_the_rest() {
    let loaded: VoicePreferences =
        serde_json::from_str(r#"{"enabled":true,"talkKeys":"option_control","fromTheFuture":1}"#)
            .unwrap();
    assert!(loaded.enabled);
    assert_eq!(loaded.talk_keys, TalkKeys::OptionControl);
    assert_eq!(loaded.voice, None);
    assert!(
        loaded.spoken_replies,
        "a file from before spoken replies existed keeps them on"
    );
}

#[test]
fn an_unknown_key_or_voice_type_is_an_error_not_a_silent_default() {
    assert!(serde_json::from_str::<VoicePreferences>(r#"{"talkKeys":"left_option"}"#).is_err());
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
    assert_eq!(loaded.talk_keys, TalkKeys::OptionCommand);
}
