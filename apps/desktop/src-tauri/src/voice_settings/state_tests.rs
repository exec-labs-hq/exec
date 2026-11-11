use super::*;
use crate::hotkey::TalkKeys;

fn data_root(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("exec-voice-state-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn a_first_run_has_safe_defaults_and_the_default_hotkey() {
    let state = VoiceSettingsState::open(&data_root("first-run"));
    assert_eq!(state.get(), VoicePreferences::default());
    assert_eq!(state.hotkey().keys(), TalkKeys::OptionCommand);
}

#[test]
fn set_saves_applies_the_hotkey_and_survives_a_relaunch() {
    let root = data_root("persist");
    let state = VoiceSettingsState::open(&root);
    let hotkey = state.hotkey();
    let next = VoicePreferences {
        enabled: true,
        talk_keys: TalkKeys::CommandControl,
        voice: Some("cedar".into()),
        spoken_replies: false,
    };
    assert_eq!(state.set(next.clone()).unwrap(), next);
    // The handle the tap thread already holds sees the change at once.
    assert_eq!(hotkey.keys(), TalkKeys::CommandControl);
    // A relaunch reads the same values back, hotkey included.
    let relaunched = VoiceSettingsState::open(&root);
    assert_eq!(relaunched.get(), next);
    assert_eq!(relaunched.hotkey().keys(), TalkKeys::CommandControl);
}

#[test]
fn an_invalid_value_is_refused_and_changes_nothing() {
    let root = data_root("invalid");
    let state = VoiceSettingsState::open(&root);
    let bad = VoicePreferences {
        voice: Some("nonexistent".into()),
        talk_keys: TalkKeys::CommandControl,
        ..Default::default()
    };
    let error = state.set(bad).unwrap_err();
    assert_eq!(error.code, "invalid_arguments");
    assert_eq!(state.get(), VoicePreferences::default());
    assert_eq!(state.hotkey().keys(), TalkKeys::OptionCommand);
    assert!(
        !root.join(FILE_NAME).exists(),
        "a refused value must not be saved"
    );
}

#[test]
fn a_failed_write_leaves_the_running_settings_untouched() {
    let root = data_root("unwritable");
    let state = VoiceSettingsState::open(&root);
    // A directory where the file belongs makes the replace step fail.
    std::fs::create_dir_all(root.join(FILE_NAME)).unwrap();
    let next = VoicePreferences {
        talk_keys: TalkKeys::CommandControl,
        ..Default::default()
    };
    let error = state.set(next).unwrap_err();
    assert_eq!(error.code, "storage_unavailable");
    assert!(error.retryable);
    assert_eq!(state.hotkey().keys(), TalkKeys::OptionCommand);
    assert_eq!(state.get(), VoicePreferences::default());
}

#[test]
fn the_view_carries_every_offered_voice_and_the_wire_names_the_page_reads() {
    let wire = serde_json::to_value(view(VoicePreferences::default())).unwrap();
    let mut keys: Vec<&str> = wire
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(keys, ["active", "preferences", "voices"]);
    assert_eq!(wire["voices"].as_array().unwrap().len(), VOICES.len());
    assert_eq!(wire["voices"][0], "marin");
}

/// Flag bits as macOS reports them for the keys this test presses.
const OPT: (i64, u64) = (61, 0x0008_0000 | 0x40);
const CMD: (i64, u64) = (54, 0x0010_0000 | 0x10);
const CTL: (i64, u64) = (62, 0x0004_0000 | 0x2000);

/// The promise of the Shortcuts setting: save a different pair on the Voice page and that pair
/// talks on the very next event, with no restart. Mirrors the tap, which re-reads the shared
/// config before every key event (`hotkey/fn_key.rs`).
#[test]
fn a_saved_shortcut_changes_which_physical_keys_talk_on_the_next_event() {
    use crate::hotkey::chord::{Chord, Gesture};

    let state = VoiceSettingsState::open(&data_root("flow"));
    let config = state.hotkey();
    let mut chord = Chord::default();
    // `held` is every key down after this event, as the OS reports it.
    let mut event = |key: (i64, u64), held: &[(i64, u64)]| {
        chord.reconfigure(config.keys());
        chord.on_flags(key.0, held.iter().fold(0, |flags, (_, bits)| flags | bits))
    };

    assert_eq!(event(OPT, &[OPT]), None, "one key alone does nothing");
    assert_eq!(
        event(CMD, &[OPT, CMD]),
        Some(Gesture::PushToTalkDown),
        "Right Option + Right Command talks by default"
    );
    assert_eq!(event(CMD, &[OPT]), Some(Gesture::PushToTalkUp));
    assert_eq!(event(OPT, &[]), None);

    let chosen = VoicePreferences {
        talk_keys: TalkKeys::CommandControl,
        ..state.get()
    };
    state.set(chosen).unwrap();

    assert_eq!(event(OPT, &[OPT]), None);
    assert_eq!(
        event(CMD, &[OPT, CMD]),
        None,
        "the old pair no longer talks"
    );
    assert_eq!(event(CMD, &[CMD]), None);
    assert_eq!(event(OPT, &[CMD]), None);
    assert_eq!(
        event(CTL, &[CMD, CTL]),
        Some(Gesture::PushToTalkDown),
        "the saved pair talks at once"
    );
    assert_eq!(event(CTL, &[CMD]), Some(Gesture::PushToTalkUp));
}
